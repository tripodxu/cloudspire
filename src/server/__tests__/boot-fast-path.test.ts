import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { tryHandleAgentsReadFastPath } from '../api/agentsReadFastPath.js'
import { tryHandleSessionsReadFastPath } from '../api/sessionsReadRoutes.js'
import { trimIdleServerMemory } from '../index.js'
import { handleApiRequest } from '../router.js'
import {
  isServerStarted,
  markServerStarted,
  markServerStopped,
} from '../runtimeLoadState.js'
import {
  readOversizedHistoryRecordChunk,
  summarizeOversizedHistoryRecord,
} from '../services/boundedSessionHistory.js'
import { openLocalIndexDatabase } from '../services/localIndex/database.js'
import { openSearchContentDatabase } from '../services/localIndex/searchContentDatabase.js'
import {
  countUtcCalendarDaysInclusive,
  processedStatsToClaudeCodeStats,
  resolveStatsDateRange,
} from '../services/localIndex/statsMath.js'
import { OfficialUsageService } from '../services/officialUsageService.js'
import { openTargetService } from '../services/openTargetService.js'
import { aggregateRollingLocalTokens } from '../services/rollingTokenUsage.js'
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
      CLOUDSPIRE_PET_ACCESS_TOKEN: process.env.CLOUDSPIRE_PET_ACCESS_TOKEN,
    }
    process.env.HOME = tmpRoot
    process.env.USERPROFILE = tmpRoot
    process.env.CLAUDE_CONFIG_DIR = configDir
    delete process.env.CLOUDSPIRE_PET_ACCESS_TOKEN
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
    expect(fast!.map((cmd) => cmd.name)).toEqual(['batch', 'debug', 'extreme-weather-diagnosis', 'simplify', 'update-config'])

    // Lean profile and antigravity bypass fast path.
    expect(tryFastBundledSlashCommands(workspaceDir, { agentProfile: 'lean' })).toBeNull()
    expect(tryFastBundledSlashCommands(workspaceDir, { providerId: 'antigravity-acp' })).toBeNull()

    // Clean mentions fast path returns bundled defaults only.
    const cleanMentions = await listCapabilityMentions(workspaceDir)
    expect(cleanMentions.skills.map((skill) => skill.name)).toEqual(['extreme-weather-diagnosis', 'simplify', 'update-config'])
    expect(cleanMentions.skills[0]).toMatchObject({
      source: 'bundled', modelText: 'Use the Skill tool with skill: "extreme-weather-diagnosis" for this request.',
      description: fast?.find(cmd => cmd.name === 'extreme-weather-diagnosis')?.description,
    })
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

  it('covers all sessionsReadRoutes branches including validation, pet projection, history, and prompt-history', async () => {
    const call = (urlStr: string, init?: RequestInit) => {
      const url = new URL(urlStr)
      const segments = url.pathname.split('/').filter(Boolean)
      return tryHandleSessionsReadFastPath(new Request(url, init), url, segments)
    }

    // Standard list & parameter validation errors
    expect((await call('http://127.0.0.1:3456/api/sessions?limit=5&offset=0&archived=false'))!.status).toBe(200)
    expect((await call('http://127.0.0.1:3456/api/sessions?archived=true'))!.status).toBe(200)
    expect((await call('http://127.0.0.1:3456/api/sessions?archived=invalid'))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions?limit=-1'))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions?offset=-1'))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions?view=sidebar&perProjectLimit=0'))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions?view=sidebar&perProjectLimit=abc'))!.status).toBe(400)

    // Pet-token projection
    process.env.CLOUDSPIRE_PET_ACCESS_TOKEN = 'pet-secret-token'
    const petRes = await call('http://127.0.0.1:3456/api/sessions?limit=100', {
      headers: { Authorization: 'Bearer pet-secret-token' },
    })
    expect(petRes!.status).toBe(200)
    const petJson = await petRes!.json() as { sessions: unknown[]; total: number }
    expect(Array.isArray(petJson.sessions)).toBe(true)
    delete process.env.CLOUDSPIRE_PET_ACCESS_TOKEN

    // live-status & power-activity fast paths
    const liveRes = await call('http://127.0.0.1:3456/api/sessions/live-status')
    if (liveRes) expect(liveRes.status).toBe(200)
    const powerRes = await call('http://127.0.0.1:3456/api/sessions/power-activity')
    if (powerRes) {
      expect(powerRes.status).toBe(200)
      expect(powerRes.headers.get('Cache-Control')).toBe('no-store')
    }

    // project-history & recent-history
    expect((await call(`http://127.0.0.1:3456/api/sessions/project-history?projectRoot=${encodeURIComponent(workspaceDir)}&limit=10&archived=false&beforeModifiedAt=2026-12-24T00:00:00Z&beforeId=id-1`))!.status).toBe(200)
    expect((await call('http://127.0.0.1:3456/api/sessions/project-history?limit=bad'))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions/recent-history?limit=10&archived=true&beforeModifiedAt=2026-12-24T00:00:00Z&beforeId=id-1'))!.status).toBe(200)
    expect((await call('http://127.0.0.1:3456/api/sessions/recent-history?limit=bad'))!.status).toBe(400)

    // prompt-history POST validation + happy path + GET
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history', { method: 'POST', body: '{bad-json' }))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history', { method: 'POST', body: '[]' }))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history', { method: 'POST', body: JSON.stringify({ display: '   ' }) }))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history', { method: 'POST', body: JSON.stringify({ display: 'hi', project: 123 }) }))!.status).toBe(400)
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history', { method: 'POST', body: JSON.stringify({ display: 'hi', sessionId: 456 }) }))!.status).toBe(400)
    const postOk = await call('http://127.0.0.1:3456/api/sessions/prompt-history', {
      method: 'POST',
      body: JSON.stringify({ display: 'hello prompt', project: workspaceDir, sessionId: 'sess-prompt' }),
    })
    expect(postOk!.status).toBe(200)
    const getHistoryRes = await call(`http://127.0.0.1:3456/api/sessions/prompt-history?project=${encodeURIComponent(workspaceDir)}&sessionId=sess-prompt&limit=5&sessionOnly=1`)
    expect(getHistoryRes!.status).toBe(200)
    expect((await call('http://127.0.0.1:3456/api/sessions/prompt-history?limit=bad'))!.status).toBe(400)
  })

  it('summarizes and stream-decodes oversized JSONL records across escapes, multibyte UTF-8, cursors, and errors', async () => {
    const file = path.join(tmpRoot, 'oversized.jsonl')
    const smallLine = JSON.stringify({ uuid: 'u0', type: 'user', message: { role: 'user', content: 'short' } })
    // Payload containing plain ASCII, all JSON escapes, \uXXXX + surrogate pair, and raw 2/3/4-byte UTF-8.
    const rawText = [
      'A'.repeat(4200),
      'quote:" slash:\\ fwd:/ bs:\b ff:\f nl:\n cr:\r tab:\t',
      'utf8: é 中文 🙂',
      'tail-end-marker',
    ].join(' | ')
    // Also inject an explicit \u0041 and surrogate pair \ud83d\ude42 inside the raw JSON string.
    const serialized = JSON.stringify({
      uuid: 'ov-1',
      type: 'user',
      timestamp: '2026-12-24T00:00:00.000Z',
      tool_use_id: 'tu-ov',
      content: rawText,
    }).replace('tail-end-marker', '\\u0041\\ud83d\\ude42tail-end-marker')
    const noStringLine = JSON.stringify({ n: 12345 })
    const badEscLine = `{"uuid":"bad","content":"${'x'.repeat(4200)}\\q"}`

    const content = `${smallLine}\n${serialized}\n${noStringLine}\n${badEscLine}\n`
    writeFileSync(file, content, 'utf8')

    const byteStart = Buffer.byteLength(`${smallLine}\n`, 'utf8')
    const byteEnd = byteStart + Buffer.byteLength(serialized, 'utf8')
    const summary = await summarizeOversizedHistoryRecord(file, { byteStart, byteEnd, head: '' })
    expect(summary.uuid).toBe('ov-1')
    expect(summary.type).toBe('user')
    expect(summary.toolUseId).toBe('tu-ov')
    expect(summary.headPreview.startsWith('AAAA')).toBe(true)
    expect(summary.tailPreview).toContain('tail-end-marker')

    // Stream all chunks with a tiny 96-byte budget to exercise ASCII fast path,
    // escape decoding, surrogate pairs, multibyte boundary splits, and cursor chaining.
    let assembled = ''
    let cursor: string | undefined
    let firstVersion = ''
    let chunks = 0
    while (true) {
      const page = await readOversizedHistoryRecordChunk(file, cursor
        ? { cursor, length: 96 }
        : { byteStart, byteEnd, offset: 0, length: 96 })
      if (!firstVersion) firstVersion = page.sourceVersion
      assembled += page.chunk
      chunks += 1
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull()
        break
      }
      expect(page.nextCursor).toBeTruthy()
      cursor = page.nextCursor!
      if (chunks > 200) throw new Error('Too many chunks')
    }
    const expectedDecoded = rawText.replace('tail-end-marker', 'A🙂tail-end-marker')
    expect(assembled).toBe(expectedDecoded)
    expect(chunks).toBeGreaterThan(20)

    // Direct non-zero offset without cursor exercises targetOffset skipping across ASCII + escapes.
    const midOffset = Buffer.byteLength('A'.repeat(4200) + ' | ', 'utf8')
    const midChunk = await readOversizedHistoryRecordChunk(file, {
      byteStart,
      byteEnd,
      offset: midOffset,
      length: 80,
      sourceVersion: firstVersion,
    })
    expect(midChunk.chunk).toContain('quote:"')

    // Error paths: missing bounds, invalid offset/length/cursor, version mismatch, bad bounds, no string, bad escape.
    await expect(readOversizedHistoryRecordChunk(file, {})).rejects.toThrow()
    await expect(readOversizedHistoryRecordChunk(file, { byteStart, byteEnd, offset: -1 })).rejects.toThrow()
    await expect(readOversizedHistoryRecordChunk(file, { byteStart, byteEnd, length: 0 })).rejects.toThrow()
    await expect(readOversizedHistoryRecordChunk(file, { cursor: 'not-valid-cursor' })).rejects.toThrow()
    await expect(readOversizedHistoryRecordChunk(file, { byteStart, byteEnd, sourceVersion: '0:0:1:0' })).rejects.toThrow()
    await expect(readOversizedHistoryRecordChunk(file, { byteStart: byteStart + 1, byteEnd })).rejects.toThrow()

    const noStrStart = byteEnd + 1
    const noStrEnd = noStrStart + Buffer.byteLength(noStringLine, 'utf8')
    await expect(readOversizedHistoryRecordChunk(file, { byteStart: noStrStart, byteEnd: noStrEnd })).rejects.toThrow()

    const badStart = noStrEnd + 1
    const badEnd = badStart + Buffer.byteLength(badEscLine, 'utf8')
    await expect(readOversizedHistoryRecordChunk(file, { byteStart: badStart, byteEnd: badEnd, length: 8192 })).rejects.toThrow()
  })

  it('evicts prepared SQLite statements past LRU cap and supports passive checkpoint and shrinkMemory', () => {
    const localDb = openLocalIndexDatabase({ path: path.join(tmpRoot, 'index-lru.sqlite') })
    const searchDb = openSearchContentDatabase({ path: path.join(tmpRoot, 'search-lru.sqlite') })
    try {
      for (let i = 0; i < 135; i += 1) {
        const rowA = localDb.read((db) => db.get<{ v: number }>(`SELECT ${i} AS v`))
        const rowB = searchDb.read((db) => db.get<{ v: number }>(`SELECT ${i} AS v`))
        expect(rowA?.v).toBe(i)
        expect(rowB?.v).toBe(i)
      }
      // Cache hit promotion path on both DBs.
      expect(localDb.read((db) => db.get<{ v: number }>('SELECT 134 AS v'))?.v).toBe(134)
      expect(searchDb.read((db) => db.get<{ v: number }>('SELECT 134 AS v'))?.v).toBe(134)

      expect(localDb.checkpointPassive?.().busy).toBeGreaterThanOrEqual(0)
      expect(searchDb.checkpointPassive().busy).toBeGreaterThanOrEqual(0)
      for (const index of [localDb, searchDb]) {
        index.write(db => db.exec('CREATE TEMP TABLE notes (body TEXT)'))
        for (const word of ['first', 'second', 'third']) {
          index.write(db => db.run('INSERT INTO notes VALUES (?)', word))
          expect(index.read(db => db.all('SELECT body FROM notes WHERE body LIKE ?', word + '%'))).toEqual([{ body: word }])
          index.shrinkMemory?.()
          expect(index.read(db => db.get('SELECT 134 AS v'))).toEqual({ v: 134 })
        }
        expect(index.read(db => db.get('SELECT 0 AS v'))).toEqual({ v: 0 })
      }
      localDb.shrinkMemory?.()
      searchDb.shrinkMemory?.()
      expect(localDb.getStorageStats?.().databaseBytes).toBeGreaterThan(0)
      expect(searchDb.getStorageStats().databaseBytes).toBeGreaterThan(0)
    } finally {
      localDb.close()
      searchDb.close()
    }
    // Calling shrinkMemory after close is a safe no-op.
    localDb.shrinkMemory?.()
    searchDb.shrinkMemory?.()
  })

  it('routes lightweight API endpoints via dynamic imports and tracks server runtime load state', async () => {
    markServerStarted()
    expect(isServerStarted()).toBe(true)
    markServerStopped()
    expect(isServerStarted()).toBe(false)

    const getRoute = (pathname: string) => {
      const url = new URL(`http://127.0.0.1:3456${pathname}`)
      return handleApiRequest(new Request(url), url)
    }

    const routes = [
      '/api/browser-use/config',
      `/api/skills/commands?cwd=${encodeURIComponent(workspaceDir)}`,
      `/api/skills/mentions?cwd=${encodeURIComponent(workspaceDir)}`,
      `/api/agents?cwd=${encodeURIComponent(workspaceDir)}`,
      '/api/sessions?view=sidebar',
      '/api/desktop-ui/preferences',
      '/api/themes',
      '/api/models',
      '/api/status',
      '/api/h5-access',
      '/api/scheduled-tasks',
      '/api/open-targets',
      '/api/memory',
      '/api/voice/catalog',
      '/api/traces/settings',
      '/api/diagnostics/events',
      '/api/activity-stats',
      '/api/mobile-update/status',
    ]
    // Keep the real router and handler, but never probe the host's installed
    // applications or spawn a sequence of where/which processes in this test.
    const targets = spyOn(openTargetService, 'listTargets').mockResolvedValue({
      platform: process.platform, targets: [], primaryTargetId: null, cachedAt: 0, ttlMs: 1000,
    })
    try {
      for (const route of routes) {
        const res = await getRoute(route)
        expect(res.status, route).toBeLessThan(500)
      }
      expect(targets).toHaveBeenCalledTimes(1)
    } finally {
      targets.mockRestore()
    }

    const missing = await getRoute('/api/definitely-unknown-route')
    expect(missing.status).toBe(404)

    // Invalid absolute and relative cwd on /api/skills/commands must return HTTP 400.
    const missingAbsCwd = path.join(tmpRoot, 'does-not-exist')
    expect((await getRoute(`/api/skills/commands?cwd=${encodeURIComponent(missingAbsCwd)}`)).status).toBe(400)
    expect((await getRoute('/api/skills/commands?cwd=relative-dir')).status).toBe(400)
    const filePath = path.join(workspaceDir, 'not-a-dir.txt')
    writeFileSync(filePath, 'hi', 'utf8')
    expect((await getRoute(`/api/skills/commands?cwd=${encodeURIComponent(filePath)}`)).status).toBe(400)

    // Exercise rollingTokenUsage and OfficialUsageService default local aggregator in isolated tmpRoot.
    const rolling = await aggregateRollingLocalTokens({ windowHours: 5, now: new Date('2026-12-24T12:00:00Z') })
    expect(rolling.totalTokens).toBe(0)
    const usageService = new OfficialUsageService({ fetchImpl: async () => new Response('{}', { status: 200 }) })
    expect(usageService).toBeTruthy()
  })

  it('streams multi-block oversized tool_result records completely without duplicating toolUseResult', async () => {
    const file = path.join(tmpRoot, 'multiblock-oversized.jsonl')
    const block1 = 'A'.repeat(5000)
    const block2 = 'B'.repeat(200_000) + 'TAIL_END'
    const record = JSON.stringify({
      type: 'user',
      uuid: 'multi-1',
      cwd: '/long/metadata/' + 'm'.repeat(6000),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu-multi',
            content: [
              { type: 'text', text: block1 },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD'.repeat(2000) } },
              { type: 'text', text: block2 },
            ],
          },
        ],
      },
      toolUseResult: { stdout: 'DUPLICATE_SHOULD_NOT_APPEND' },
    })
    writeFileSync(file, `${record}\n`, 'utf8')
    const byteEnd = Buffer.byteLength(record, 'utf8')

    let assembled = ''
    let cursor: string | undefined
    let pages = 0
    while (true) {
      const page = await readOversizedHistoryRecordChunk(file, cursor
        ? { cursor, length: 65_536 }
        : { byteStart: 0, byteEnd, offset: 0, length: 65_536 })
      assembled += page.chunk
      pages += 1
      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull()
        break
      }
      cursor = page.nextCursor!
      if (pages > 30) throw new Error('Too many pages')
    }
    expect(assembled).toBe(block1 + block2)
    expect(assembled.endsWith('TAIL_END')).toBe(true)
    expect(assembled).not.toContain('DUPLICATE_SHOULD_NOT_APPEND')

    // Direct offset into second block without cursor also lands accurately.
    const direct = await readOversizedHistoryRecordChunk(file, {
      byteStart: 0,
      byteEnd,
      offset: block1.length + block2.length - 8,
      length: 64,
    })
    expect(direct.chunk).toBe('TAIL_END')
    expect(direct.hasMore).toBe(false)

    // Non-standard key falls back to longest-string scanning cleanly.
    const fallbackFile = path.join(tmpRoot, 'fallback-oversized.jsonl')
    const fallbackBody = `FB_${'z'.repeat(6000)}_END`
    const fallbackRecord = JSON.stringify({ type: 'custom', uuid: 'fb-1', customBlob: fallbackBody })
    writeFileSync(fallbackFile, `${fallbackRecord}\n`, 'utf8')
    const fbChunk = await readOversizedHistoryRecordChunk(fallbackFile, {
      byteStart: 0,
      byteEnd: Buffer.byteLength(fallbackRecord, 'utf8'),
      offset: 0,
      length: 8192,
    })
    expect(fbChunk.chunk).toBe(fallbackBody)
    expect(fbChunk.hasMore).toBe(false)
  })

  it('starts CronScheduler and configures its executor on cold server boot when scheduled_tasks.json exists', async () => {
    const net = await import('node:net')
    const srv = net.createServer()
    const port = await new Promise<number>((resolvePort) => {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as { port: number }
        srv.close(() => resolvePort(addr.port))
      })
    })
    writeFileSync(
      path.join(configDir, 'scheduled_tasks.json'),
      JSON.stringify({
        tasks: [{
          id: 'cold-boot-disabled',
          name: 'cold boot test',
          enabled: false,
          cron: '0 0 1 1 *',
          prompt: 'noop',
          createdAt: '2026-01-01T00:00:00.000Z',
        }],
      }),
      'utf8',
    )
    const logPath = path.join(tmpRoot, 'cold-cron-server.log')
    const proc = Bun.spawn(
      ['bun', 'run', 'src/server/index.ts', '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          HOME: tmpRoot,
          USERPROFILE: tmpRoot,
          CLAUDE_CONFIG_DIR: configDir,
          SERVER_PORT: String(port),
          DISABLE_TELEMETRY: '1',
        },
        stdout: Bun.file(logPath),
        stderr: 'ignore',
      },
    )
    try {
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline) {
        try {
          if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break
        } catch { /* booting */ }
        await Bun.sleep(50)
      }
      let started = false
      const cronDeadline = Date.now() + 5_000
      while (Date.now() < cronDeadline) {
        const logText = await Bun.file(logPath).text().catch(() => '')
        if (logText.includes('[CronScheduler] Starting')) {
          started = true
          break
        }
        await Bun.sleep(100)
      }
      expect(started).toBe(true)
      const listRes = await fetch(`http://127.0.0.1:${port}/api/scheduled-tasks`)
      expect(listRes.status).toBe(200)
      expect(await listRes.text()).toContain('cold-boot-disabled')
    } finally {
      proc.kill()
      await proc.exited
    }
  })

  it('keeps extracted leaf modules in parity and runs idle-trim and CLI-stop hooks without WebSocket runtime', async () => {
    const { COST_TIER_3_15, COST_HAIKU_55, getPromptLengthCosts } = await import('../../utils/modelCostTiers.js')
    const { COST_TIER_3_15: refTier, COST_HAIKU_55: refHaiku, getPromptLengthCosts: refPromptCosts } = await import('../../utils/modelCost.js')
    const { OPENAI_CODEX_REDIRECT_PATH } = await import('../../services/openaiAuth/constants.js')
    const { OPENAI_CODEX_REDIRECT_PATH: refRedirect } = await import('../../services/openaiAuth/client.js')
    const { migrateFileHistorySnapshot } = await import('../../utils/fileHistorySnapshot.js')
    const {
      notifyCliSessionStopped,
      registerCliSessionStoppedListener,
      registerIdleTrimParticipant,
    } = await import('../runtimeLoadState.js')
    const { openTraceIndexDatabase } = await import('../services/localIndex/traceDatabase.js')
    const { measureEntryWithMediaRefs } = await import('../services/toolImageMedia.js')

    expect(COST_TIER_3_15).toBe(refTier)
    expect(COST_HAIKU_55).toBe(refHaiku)
    expect(getPromptLengthCosts(COST_HAIKU_55, 200_000)).toEqual(refPromptCosts(refHaiku, 200_000))
    expect(OPENAI_CODEX_REDIRECT_PATH).toBe(refRedirect)
    expect(migrateFileHistorySnapshot({
      messageId: 'm1' as never,
      trackedFileBackups: {},
      timestamp: new Date('2026-01-01T00:00:00.000Z'),
    }).schemaVersion).toBe(2)
    expect(migrateFileHistorySnapshot({
      messageId: 'm2' as never,
      schemaVersion: 3,
      trackedFileBackups: {},
      timestamp: new Date('2026-01-01T00:00:00.000Z'),
    }).schemaVersion).toBe(3)

    let trimmed = 0
    let stopped = 0
    const unregTrim = registerIdleTrimParticipant({ trimIdleCaches: () => { trimmed += 1 } })
    const unregStop = registerCliSessionStoppedListener(() => { stopped += 1 })
    try {
      trimIdleServerMemory()
      notifyCliSessionStopped()
      expect(trimmed).toBe(1)
      expect(stopped).toBe(1)
    } finally {
      unregTrim()
      unregStop()
    }

    const traceDb = openTraceIndexDatabase({ path: path.join(tmpRoot, 'trace-lru.sqlite') })
    try {
      for (let i = 0; i < 140; i++) {
        expect(traceDb.read(op => op.get<{ v: number }>(`SELECT ${i} AS v`)?.v)).toBe(i)
      }
      expect(() => traceDb.shrinkMemory()).not.toThrow()
      expect(traceDb.read(op => op.get<{ v: number }>('SELECT 42 AS v')?.v)).toBe(42)
    } finally {
      traceDb.close()
    }

    const sampleEntry = {
      type: 'user',
      uuid: 'u1',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'plain text result' }],
      },
    }
    const rawBytes = Buffer.byteLength(JSON.stringify(sampleEntry))
    expect(measureEntryWithMediaRefs(sampleEntry, rawBytes)).toBe(measureEntryWithMediaRefs(sampleEntry))
  })

  it('imports sessionsReadRoutes without eagerly loading heavy provider, context, proxy, or UI-preferences modules', () => {
    const child = Bun.spawnSync([process.execPath, '-e', `
      const { tryHandleSessionsReadFastPath } = await import('./src/server/api/sessionsReadRoutes.ts')
      const url = new URL('http://127.0.0.1:3456/api/sessions?view=sidebar')
      const res = await tryHandleSessionsReadFastPath(new Request(url), url, ['api', 'sessions'])
      const loaded = [
        './src/server/services/providerService.ts',
        './src/server/services/openaiOfficialProvider.ts',
        './src/server/services/grokOfficialProvider.ts',
        './src/utils/context.ts',
        './src/server/services/desktopUiPreferencesService.ts',
        './src/server/services/diagnosticsService.ts',
        './src/server/services/promptHistoryService.ts',
      ].filter((spec) => Boolean(require.cache[require.resolve(spec)]))
      console.log(JSON.stringify({ status: res?.status, loaded }))
    `], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOME: tmpRoot,
        USERPROFILE: tmpRoot,
        CLAUDE_CONFIG_DIR: configDir,
      },
    })
    expect(child.exitCode).toBe(0)
    expect(JSON.parse(child.stdout.toString())).toEqual({
      status: 200,
      loaded: [],
    })
  })
})
