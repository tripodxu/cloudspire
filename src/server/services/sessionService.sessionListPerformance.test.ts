import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { SessionService } from './sessionService.js'
import { openLocalIndexDatabase, type LocalIndexDatabase } from './localIndex/database.js'
import { createSessionIndex, type LocalIndexGateway } from './localIndex/sessionIndex.js'
import { createSessionProjector } from './localIndex/sessionProjector.js'
import type { LocalIndexStatus } from './localIndex/types.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'

describe('indexed session list empty-page performance', () => {
  let configDir: string
  let previousHome: string | undefined
  let previousConfigDir: string | undefined
  let database: LocalIndexDatabase | undefined

  beforeEach(async () => {
    previousHome = process.env.HOME
    previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa004-session-list-'))
    process.env.HOME = configDir
    process.env.CLAUDE_CONFIG_DIR = configDir
  })

  afterEach(async () => {
    database?.close()
    database = undefined
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
    await fs.rm(configDir, { recursive: true, force: true })
  })

  async function fixture(teamWorkers = false) {
    const workDir = path.join(configDir, 'workspace')
    const projectPath = sanitizePath(workDir)
    await fs.mkdir(workDir)
    await fs.mkdir(path.join(configDir, 'projects', projectPath), { recursive: true })
    database = openLocalIndexDatabase({ path: path.join(configDir, 'index.sqlite') })
    const index = createSessionIndex(database)
    const projector = createSessionProjector({ database, index, scope: configDir })
    const ids = []
    for (let n = 0; n < 6; n += 1) {
      const sessionId = `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
      ids.push(sessionId)
      const filePath = path.join(configDir, 'projects', projectPath, `${sessionId}.jsonl`)
      const timestamp = new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString()
      // Synthetic history: enough body data to prove an empty-page fallback
      // parses real transcripts, without a CPU/wall-clock threshold.
      await fs.writeFile(filePath, [
        { type: 'session-meta', workDir, ...(teamWorkers ? { entrypoint: 'claude-desktop-team-worker' } : {}) },
        { type: 'user', timestamp, message: { role: 'user', content: `Session ${n}` } },
        { type: 'assistant', timestamp, message: { role: 'assistant', content: 'x'.repeat(256 * 1024) } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
      const stat = await fs.stat(filePath)
      await projector.projectSource({
        path: filePath, sessionId, projectPath, modifiedAtMs: stat.mtimeMs,
        fallbackCreatedAt: stat.birthtime.toISOString(), fallbackModifiedAt: stat.mtime.toISOString(),
        fallbackWorkDir: workDir,
      })
    }
    const status: LocalIndexStatus = {
      mode: 'on', state: 'ready', discovered: 6, indexed: 6, degradedSources: 0,
      databaseBytes: 0, walBytes: 0, lastUpdatedAt: '2026-01-01T00:10:00.000Z', lastErrorCode: null,
    }
    const gateway: LocalIndexGateway = {
      ...index, getMode: () => 'on', getPublicStatus: () => status, isSessionScopeReady: () => true,
      start: async () => {}, stop: async () => {}, rebuild: async () => status,
    }
    return { gateway, ids, workDir }
  }

  it.each(['past-end', 'zero-limit', 'unmatched-project', 'workers-only'] as const)(
    'does not discover or parse historical transcripts for a ready %s page',
    async (scenario) => {
      const { gateway } = await fixture(scenario === 'workers-only')
      let now = 1_000
      const service = new SessionService(gateway, { now: () => now })
      const internals = service as unknown as {
        discoverSessionFiles: (...args: unknown[]) => Promise<unknown>
        scanSessionListSummary: (...args: unknown[]) => Promise<unknown>
      }
      const discover = spyOn(internals, 'discoverSessionFiles')
      const scan = spyOn(internals, 'scanSessionListSummary')
      const options = scenario === 'past-end' ? { limit: 20, offset: 6 }
        : scenario === 'zero-limit' ? { limit: 0 }
          : scenario === 'unmatched-project' ? { project: path.join(configDir, 'missing-workspace') }
            : { limit: 20 }
      try {
        const result = await service.listSessions(options)
        expect(result).toEqual({ sessions: [], total: scenario === 'past-end' || scenario === 'zero-limit' ? 6 : 0 })
        // Expire the legacy page cache and make concurrent requests. A ready
        // empty page remains authoritative regardless of fallback cache warmth.
        now += 6_000
        expect(await Promise.all([service.listSessions(options), service.listSessions(options)])).toEqual([result, result])
        expect(scan).not.toHaveBeenCalled()
        expect(discover).not.toHaveBeenCalled()
      } finally {
        discover.mockRestore()
        scan.mockRestore()
      }
    },
  )

  it('scans file-mode session lists with bounded concurrency and stable ordering', async () => {
    const projectA = 'workspace-a'
    const projectB = 'workspace-b'
    const projectADir = path.join(configDir, 'projects', projectA)
    const projectBDir = path.join(configDir, 'projects', projectB)
    await fs.mkdir(projectADir, { recursive: true })
    await fs.mkdir(projectBDir, { recursive: true })
    const sessionIds: string[] = []
    for (let n = 0; n < 300; n += 1) {
      const sessionId = `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`
      sessionIds.push(sessionId)
      const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
      const isWorker = n === 0
      const filePath = path.join(n % 2 === 0 ? projectADir : projectBDir, `${sessionId}.jsonl`)
      await fs.writeFile(filePath, [
        { type: 'session-meta', workDir: path.join(configDir, n % 2 === 0 ? projectA : projectB) },
        {
          type: 'user',
          timestamp,
          entrypoint: isWorker ? 'claude-desktop-team-worker' : undefined,
          message: { role: 'user', content: `Session ${n}` },
        },
        { type: 'assistant', timestamp, message: { role: 'assistant', content: `Reply ${n}` } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    }
    const service = new SessionService({ getMode: () => 'off' } as unknown as LocalIndexGateway)
    const internals = service as unknown as {
      scanSessionListSummary: (...args: unknown[]) => Promise<unknown>
    }
    const originalScan = internals.scanSessionListSummary.bind(service)
    let inFlight = 0
    let maxInFlight = 0
    const scan = spyOn(internals, 'scanSessionListSummary').mockImplementation(async (...args: unknown[]) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        return await originalScan(...args)
      } finally {
        inFlight -= 1
      }
    })
    try {
      const firstPage = await service.listSessions({ limit: 20, offset: 0 })
      expect(firstPage.total).toBe(299)
      expect(firstPage.sessions.map(session => session.id)).toEqual(
        sessionIds.slice(1).reverse().slice(0, 20),
      )
      expect(maxInFlight).toBeGreaterThan(1)
      expect(maxInFlight).toBeLessThanOrEqual(8)

      const secondPage = await service.listSessions({ limit: 1, offset: 298 })
      expect(secondPage.total).toBe(299)
      expect(secondPage.sessions.map(session => session.id)).toEqual([sessionIds[1]])
    } finally {
      scan.mockRestore()
    }
  })

  it('passes numeric Stats compatible with local-index summary lookups and propagates HISTORY_BUSY', async () => {
    const projectDir = path.join(configDir, 'projects', 'numeric-stat-project')
    await fs.mkdir(projectDir, { recursive: true })
    const sessionId = '11111111-2222-4222-8222-222222222222'
    const filePath = path.join(projectDir, `${sessionId}.jsonl`)
    await fs.writeFile(filePath, [
      { type: 'session-meta', workDir: path.join(configDir, 'numeric-stat-project') },
      { type: 'user', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: 'Hello' } },
      { type: 'assistant', timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: 'Hi' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')

    const expectedStat = await fs.stat(filePath)
    let observedStat: { size: unknown; mtimeMs: unknown; ctimeMs: unknown; isFile: boolean } | null = null
    const service = new SessionService({
      getMode: () => 'off',
      getFileListSummary: (_file: string, stat: { size: number; mtimeMs: number; ctimeMs: number; isFile: () => boolean }) => {
        observedStat = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, isFile: stat.isFile() }
        return {
          title: 'From compatible cache',
          createdAt: '2026-01-01T00:00:00.000Z',
          modifiedAt: '2026-01-01T00:00:01.000Z',
          messageCount: 2,
          workDir: path.join(configDir, 'numeric-stat-project'),
          agentProfile: 'standard' as const,
          isTeamWorker: false,
        }
      },
    } as unknown as LocalIndexGateway)

    const listed = await service.listSessions({ limit: 10 })
    expect(listed.total).toBe(1)
    expect(listed.sessions[0]?.title).toBe('From compatible cache')
    expect(observedStat).toEqual({
      size: expectedStat.size,
      mtimeMs: expectedStat.mtimeMs,
      ctimeMs: expectedStat.ctimeMs,
      isFile: true,
    })

    const busyService = new SessionService({ getMode: () => 'off' } as unknown as LocalIndexGateway)
    const internals = busyService as unknown as {
      scanSessionListSummary: (...args: unknown[]) => Promise<unknown>
    }
    const busySpy = spyOn(internals, 'scanSessionListSummary').mockRejectedValue(
      new (await import('../middleware/errorHandler.js')).ApiError(429, 'History reader is busy', 'HISTORY_BUSY'),
    )
    try {
      await expect(busyService.listSessions({ limit: 10 })).rejects.toMatchObject({
        statusCode: 429,
        code: 'HISTORY_BUSY',
      })
    } finally {
      busySpy.mockRestore()
    }
  })

  it('still falls back if an empty index page was returned during a read failure', async () => {
    const { gateway, ids } = await fixture()
    gateway.listSessions = () => {
      gateway.getPublicStatus = () => ({
        ...gatewayStatus, state: 'degraded', lastErrorCode: 'LOCAL_INDEX_READ_FAILED',
      })
      return { sessions: [], total: 0 }
    }
    const gatewayStatus = gateway.getPublicStatus()
    const result = await new SessionService(gateway).listSessions({ limit: 20 })
    expect(result.total).toBe(6)
    expect(result.sessions.map(session => session.id)).toEqual([...ids].reverse())
  })

})
