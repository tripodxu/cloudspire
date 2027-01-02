import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleFilesystemRoute } from '../api/filesystem.js'
import { serveFileWithRange } from '../api/previewFs.js'
import { ConversationService } from '../services/conversationService.js'
import {
  activeProviderNeedsProxy,
  clearProvidersFileCacheForTests,
  readActiveProviderManagedEnv,
  readSavedProviderRuntime,
} from '../services/providerRuntimeEnv.js'
import { TeamWatcher } from '../services/teamWatcher.js'

let tempRoot: string
let origConfigDir: string | undefined

beforeEach(() => {
  tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wave4-perf-')))
  origConfigDir = process.env.CLAUDE_CONFIG_DIR
  clearProvidersFileCacheForTests()
})

afterEach(() => {
  clearProvidersFileCacheForTests()
  if (origConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = origConfigDir
  }
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function writeProviderFixture(configDir: string, activeId: string, baseUrl: string, backdateMs = 0): string {
  const dir = path.join(configDir, 'cloudspire')
  fs.mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, 'providers.json')
  const payload = {
    schemaVersion: 3,
    activeId,
    providers: [
      {
        id: 'prov-a',
        presetId: 'custom',
        name: 'Provider A',
        apiKey: 'sk-test-a',
        baseUrl,
        runtimeKind: 'anthropic_compatible',
        apiFormat: 'openai_chat',
        models: {
          main: 'gpt-test-a',
          haiku: 'gpt-test-a',
          sonnet: 'gpt-test-a',
          opus: 'gpt-test-a',
        },
      },
      {
        id: 'prov-b',
        presetId: 'custom',
        name: 'Provider B',
        apiKey: 'sk-test-b',
        baseUrl: 'https://b.invalid/v1',
        runtimeKind: 'anthropic_compatible',
        apiFormat: 'anthropic',
        models: {
          main: 'claude-test-b',
          haiku: 'claude-test-b',
          sonnet: 'claude-test-b',
          opus: 'claude-test-b',
        },
      },
    ],
  }
  fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8')
  if (backdateMs > 0) {
    const past = new Date(Date.now() - backdateMs)
    fs.utimesSync(filePath, past, past)
  }
  return filePath
}

describe('Wave 4 server async I/O and hot-path optimizations', () => {
  test('providerRuntimeEnv caches unchanged providers.json and invalidates immediately on rewrite', () => {
    const configDir = path.join(tempRoot, 'cfg')
    writeProviderFixture(configDir, 'prov-a', 'https://a.invalid/v1', 5_000)

    const readSpy = spyOn(fs, 'readFileSync')
    try {
      const env1 = readActiveProviderManagedEnv(configDir, { serverPort: 4321 })
      const env2 = readActiveProviderManagedEnv(configDir, { serverPort: 4321 })
      const saved = readSavedProviderRuntime(configDir, 'prov-a')
      const needsProxy = activeProviderNeedsProxy(configDir)

      expect(env1?.ANTHROPIC_MODEL).toBe('gpt-test-a')
      expect(env2?.ANTHROPIC_MODEL).toBe('gpt-test-a')
      expect(saved?.provider.id).toBe('prov-a')
      expect(saved?.needsProxy).toBe(true)
      expect(needsProxy).toBe(true)
      // All 4 reads hit the single cached parse instead of 4 readFileSync calls.
      expect(readSpy).toHaveBeenCalledTimes(1)

      // Immediate rewrite (fresh mtime < 50ms) bypasses cache and reflects new active provider.
      writeProviderFixture(configDir, 'prov-b', 'https://a.invalid/v1', 0)
      const env3 = readActiveProviderManagedEnv(configDir, { serverPort: 4321 })
      expect(env3?.ANTHROPIC_MODEL).toBe('claude-test-b')
      expect(activeProviderNeedsProxy(configDir)).toBe(false)
    } finally {
      readSpy.mockRestore()
    }
  })

  test('ConversationService.retainSdkMessage avoids JSON.stringify on normal frames and tracks batch eviction bytes', () => {
    const service = new ConversationService() as unknown as {
      retainSdkMessage: (session: Record<string, unknown>, message: unknown, rawBytes: number) => void
    }
    const session: Record<string, unknown> = {
      sdkMessages: [] as unknown[],
      sdkMessageBytes: 0,
    }

    const stringifySpy = spyOn(JSON, 'stringify')
    try {
      for (let i = 0; i < 120; i++) {
        service.retainSdkMessage(session, { type: 'stream_event', seq: i }, 100)
      }
      // Normal frames <= MAX_CAPTURED_SDK_MESSAGE_BYTES reuse rawBytes directly.
      expect(stringifySpy).toHaveBeenCalledTimes(0)
      expect((session.sdkMessages as unknown[]).length).toBeLessThanOrEqual(120)
      expect(session.sdkMessageBytes).toBe((session.sdkMessages as unknown[]).length * 100)

      // Oversized message triggers compaction and stays within byte budget.
      const huge = { type: 'assistant', result: 'x'.repeat(200_000) }
      service.retainSdkMessage(session, huge, 200_100)
      expect(stringifySpy).toHaveBeenCalledTimes(1)
      const tail = (session.sdkMessages as Array<Record<string, unknown>>).at(-1)
      expect(tail?.truncated).toBe(true)
      expect(tail?.originalBytes).toBe(200_100)
      expect(typeof session.sdkMessageBytes).toBe('number')
      expect((session.sdkMessageBytes as number)).toBeGreaterThan(0)
    } finally {
      stringifySpy.mockRestore()
    }
  })

  test('TeamWatcher async polling detects create, workbench task update, and delete', async () => {
    const configDir = path.join(tempRoot, 'teams-cfg')
    process.env.CLAUDE_CONFIG_DIR = configDir
    const teamDir = path.join(configDir, 'teams', 'alpha-team')
    const tasksDir = path.join(configDir, 'tasks', 'alpha-team')
    const inboxDir = path.join(teamDir, 'inboxes')
    fs.mkdirSync(inboxDir, { recursive: true })
    fs.mkdirSync(tasksDir, { recursive: true })

    const configPath = path.join(teamDir, 'config.json')
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        name: 'alpha-team',
        leadSessionId: 'lead-1',
        createdAt: 1700000000000,
        members: [{ agentId: 'lead@alpha-team', name: 'team-lead', isActive: true }],
      }),
      'utf8',
    )
    fs.writeFileSync(path.join(tasksDir, '1.json'), JSON.stringify({ id: '1', status: 'pending' }), 'utf8')

    const events: Array<{ type: string; teamName?: string }> = []
    const watcher = new TeamWatcher(
      (msg) => {
        events.push({ type: msg.type, teamName: 'teamName' in msg ? msg.teamName : undefined })
      },
      {
        getWorkbench: async () => null,
        markWorkbenchArchiveDeleted: async () => {},
      },
    )

    await watcher.checkNow()
    expect(events.map((e) => e.type)).toContain('team_created')

    // Task file change triggers team_workbench_updated
    fs.writeFileSync(path.join(tasksDir, '1.json'), JSON.stringify({ id: '1', status: 'completed' }), 'utf8')
    await watcher.checkNow()
    expect(events.map((e) => e.type)).toContain('team_workbench_updated')

    // Removing the team directory triggers team_deleted
    fs.rmSync(teamDir, { recursive: true, force: true })
    await watcher.checkNow()
    expect(events.map((e) => e.type)).toContain('team_deleted')
  })

  test('serveFileWithRange and filesystem browse work cleanly with async fs.promises', async () => {
    const sampleFile = path.join(tempRoot, 'sample.txt')
    fs.writeFileSync(sampleFile, '0123456789abcdef', 'utf8')

    const fullRes = await serveFileWithRange(sampleFile)
    expect(fullRes.status).toBe(200)
    expect(await fullRes.text()).toBe('0123456789abcdef')

    const rangeRes = await serveFileWithRange(
      sampleFile,
      new Headers({ range: 'bytes=4-9' }),
    )
    expect(rangeRes.status).toBe(206)
    expect(await rangeRes.text()).toBe('456789')

    const badRangeRes = await serveFileWithRange(
      sampleFile,
      new Headers({ range: 'bytes=999-1000' }),
    )
    expect(badRangeRes.status).toBe(416)

    // Verify filesystem route responds asynchronously (403 outside allowed roots or 200 inside /tmp)
    const browseUrl = new URL(`http://127.0.0.1/api/filesystem/browse?path=${encodeURIComponent(os.homedir())}&maxResults=5`)
    const browseRes = await handleFilesystemRoute('/api/filesystem/browse', browseUrl)
    expect(browseRes.status).toBe(200)
    const payload = (await browseRes.json()) as { entries: unknown[] }
    expect(Array.isArray(payload.entries)).toBe(true)
  })
})
