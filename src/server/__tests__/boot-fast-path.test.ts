import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { tryHandleAgentsReadFastPath } from '../api/agentsReadFastPath.js'
import { tryHandleSessionsReadFastPath } from '../api/sessionsReadRoutes.js'
import { trimIdleServerMemory } from '../index.js'
import {
  countUtcCalendarDaysInclusive,
  processedStatsToClaudeCodeStats,
  resolveStatsDateRange,
} from '../services/localIndex/statsMath.js'
import {
  listCapabilityMentions,
  tryFastBundledSlashCommands,
} from '../services/capabilityMentionService.js'
import {
  countUtcCalendarDaysInclusive as refCountUtcCalendarDaysInclusive,
  processedStatsToClaudeCodeStats as refProcessedStatsToClaudeCodeStats,
  resolveStatsDateRange as refResolveStatsDateRange,
  type ProcessedStats,
} from '../../utils/stats.js'

describe('server boot fast paths', () => {
  let tmpRoot: string
  let configDir: string
  let workspaceDir: string
  let savedEnv: Record<string, string | undefined>

  beforeEach(() => {
    tmpRoot = mkdtempSync(path.join(tmpdir(), 'cloudspire-boot-fast-path-'))
    configDir = path.join(tmpRoot, 'claude')
    workspaceDir = path.join(tmpRoot, 'workspace')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workspaceDir, { recursive: true })
    savedEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    }
    process.env.HOME = tmpRoot
    process.env.USERPROFILE = tmpRoot
    process.env.CLAUDE_CONFIG_DIR = configDir
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('serves built-in agents from fast path on clean workspace and falls back when custom agents or overrides exist', async () => {
    const cleanUrl = new URL(`http://127.0.0.1:3456/api/agents?cwd=${encodeURIComponent(workspaceDir)}`)
    const cleanRes = await tryHandleAgentsReadFastPath(
      new Request(cleanUrl),
      cleanUrl,
      ['api', 'agents'],
    )
    expect(cleanRes).not.toBeNull()
    expect(cleanRes!.status).toBe(200)
    const body = await cleanRes!.json() as {
      availableTools: string[]
      activeAgents: Array<{ agentType: string; isActive: boolean; overridable: boolean }>
      allAgents: Array<{ agentType: string }>
    }
    expect(body.availableTools.length).toBeGreaterThan(0)
    expect(body.activeAgents.length).toBeGreaterThan(0)
    expect(body.activeAgents.every((agent) => agent.isActive && agent.overridable)).toBe(true)
    expect(body.allAgents.length).toBe(body.activeAgents.length)

    // Non-GET or sub-route must return null for full handler.
    expect(
      await tryHandleAgentsReadFastPath(
        new Request(cleanUrl, { method: 'POST' }),
        cleanUrl,
        ['api', 'agents'],
      ),
    ).toBeNull()
    expect(
      await tryHandleAgentsReadFastPath(
        new Request('http://127.0.0.1:3456/api/agents/custom'),
        new URL('http://127.0.0.1:3456/api/agents/custom'),
        ['api', 'agents', 'custom'],
      ),
    ).toBeNull()

    // Presence of custom project agents dir forces fallback to full loader.
    mkdirSync(path.join(workspaceDir, '.claude', 'agents'), { recursive: true })
    expect(
      await tryHandleAgentsReadFastPath(
        new Request(cleanUrl),
        cleanUrl,
        ['api', 'agents'],
      ),
    ).toBeNull()

    // Settings overrides also force fallback.
    rmSync(path.join(workspaceDir, '.claude'), { recursive: true, force: true })
    writeFileSync(
      path.join(configDir, 'settings.json'),
      JSON.stringify({ builtInAgentOverrides: { Explore: { model: 'haiku' } } }),
      'utf8',
    )
    expect(
      await tryHandleAgentsReadFastPath(
        new Request(cleanUrl),
        cleanUrl,
        ['api', 'agents'],
      ),
    ).toBeNull()
  })

  it('serves bundled slash commands and mentions on clean workspace and falls back when local capabilities exist', async () => {
    const fast = tryFastBundledSlashCommands(workspaceDir, {})
    expect(fast).not.toBeNull()
    expect(fast!.map((cmd) => cmd.name)).toEqual(['batch', 'debug', 'simplify', 'update-config'])

    // Lean profile and antigravity bypass fast path.
    expect(tryFastBundledSlashCommands(workspaceDir, { agentProfile: 'lean' })).toBeNull()
    expect(tryFastBundledSlashCommands(workspaceDir, { providerId: 'antigravity-acp' })).toBeNull()

    // Clean mentions fast path returns bundled defaults only.
    const cleanMentions = await listCapabilityMentions(workspaceDir)
    expect(cleanMentions.skills.map((skill) => skill.name)).toEqual(['simplify', 'update-config'])
    expect(cleanMentions.plugins).toEqual([])

    // Enabling computer-use config bypasses fast slash command path.
    mkdirSync(path.join(configDir, 'cloudspire'), { recursive: true })
    writeFileSync(
      path.join(configDir, 'cloudspire', 'computer-use-config.json'),
      JSON.stringify({ enabled: true }),
      'utf8',
    )
    expect(tryFastBundledSlashCommands(workspaceDir, {})).toBeNull()

    // Project commands dir also bypasses fast path.
    rmSync(path.join(configDir, 'cloudspire'), { recursive: true, force: true })
    mkdirSync(path.join(workspaceDir, '.claude', 'commands'), { recursive: true })
    expect(tryFastBundledSlashCommands(workspaceDir, {})).toBeNull()
  })

  it('handles sessions read fast path routes and returns null for session detail routes', async () => {
    const sidebarUrl = new URL('http://127.0.0.1:3456/api/sessions?view=sidebar')
    const sidebarRes = await tryHandleSessionsReadFastPath(
      new Request(sidebarUrl),
      sidebarUrl,
      ['api', 'sessions'],
    )
    expect(sidebarRes).not.toBeNull()
    expect(sidebarRes!.status).toBe(200)

    const badViewUrl = new URL('http://127.0.0.1:3456/api/sessions?view=unknown')
    const badViewRes = await tryHandleSessionsReadFastPath(
      new Request(badViewUrl),
      badViewUrl,
      ['api', 'sessions'],
    )
    expect(badViewRes!.status).toBe(400)

    const detailUrl = new URL('http://127.0.0.1:3456/api/sessions/session-123')
    const detailRes = await tryHandleSessionsReadFastPath(
      new Request(detailUrl),
      detailUrl,
      ['api', 'sessions', 'session-123'],
    )
    expect(detailRes).toBeNull()
  })

  it('keeps localIndex statsMath in exact parity with utils/stats and trims idle memory safely', () => {
    const now = new Date('2026-12-24T12:00:00.000Z')
    expect(countUtcCalendarDaysInclusive('2026-12-01T10:00:00Z', '2026-12-24T01:00:00Z'))
      .toBe(refCountUtcCalendarDaysInclusive('2026-12-01T10:00:00Z', '2026-12-24T01:00:00Z'))
    expect(countUtcCalendarDaysInclusive(null, '2026-12-24T01:00:00Z')).toBe(0)

    for (const range of ['7d', '30d', 'all'] as const) {
      expect(resolveStatsDateRange(range, now)).toEqual(refResolveStatsDateRange(range, now))
    }

    const processed: ProcessedStats = {
      dailyActivity: [
        { date: '2026-12-23', messageCount: 4, sessionCount: 1, toolCallCount: 2 },
        { date: '2026-12-24', messageCount: 9, sessionCount: 2, toolCallCount: 3 },
      ],
      dailyModelTokens: [
        { date: '2026-12-24', tokensByModel: { 'claude-sonnet-4-5': 1234 } },
      ],
      modelUsage: {
        'claude-sonnet-4-5': {
          inputTokens: 1000,
          outputTokens: 234,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 0.01,
          contextWindow: 200000,
          maxOutputTokens: 16384,
        },
      },
      sessionStats: [
        { sessionId: 's1', duration: 120_000, messageCount: 4, timestamp: '2026-12-23T08:00:00.000Z' },
        { sessionId: 's2', duration: 300_000, messageCount: 9, timestamp: '2026-12-24T10:00:00.000Z' },
      ],
      hourCounts: { 8: 4, 10: 9 },
      totalMessages: 13,
      toolUsage: { Read: 5 },
      skillUsage: { simplify: 1 },
      totalSpeculationTimeSavedMs: 0,
    }

    expect(processedStatsToClaudeCodeStats(processed, now, { shotStatsEnabled: false }))
      .toEqual(refProcessedStatsToClaudeCodeStats(processed, now, { shotStatsEnabled: false }))

    expect(() => trimIdleServerMemory()).not.toThrow()
  })
})
