import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpenTargetService } from '../services/openTargetService.js'
import { parseRegQueryPathOutput } from '../services/desktopCliLauncherService.js'
import { ManagedSettingsService } from '../services/managedSettingsService.js'

describe('D1 startup and deduplication regressions', () => {
  let tempDir = ''
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR

  afterEach(async () => {
    ManagedSettingsService.clearReadCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('deduplicates concurrent openTargetService.listTargets calls into one probe pass', async () => {
    let probes = 0
    const service = createOpenTargetService({
      platform: 'win32',
      pathExists: async () => {
        probes += 1
        await Bun.sleep(10)
        return false
      },
      resolveCommand: async () => {
        probes += 1
        return null
      },
      commandExists: async () => false,
    })

    const [a, b, c] = await Promise.all([
      service.listTargets(),
      service.listTargets(),
      service.listTargets(),
    ])
    expect(a).toEqual(b)
    expect(b).toEqual(c)
    const probesAfterFirstBurst = probes
    expect(probesAfterFirstBurst).toBeGreaterThan(0)

    // Subsequent call within TTL uses cache with zero extra probes.
    await service.listTargets()
    expect(probes).toBe(probesAfterFirstBurst)
  })

  it('keeps the deferred desktop launcher until the server stops, independently of memory timers', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d1-boot-'))
    process.env.CLAUDE_CONFIG_DIR = tempDir
    const { startServer, stopServerRuntimeForShutdown } = await import('../index.js')
    const scheduled = spyOn(globalThis, 'setTimeout')
    const cancelled = spyOn(globalThis, 'clearTimeout')
    try {
      const server = startServer(0, '127.0.0.1')
      try {
        const idx = scheduled.mock.calls.findIndex(([, delay]) => delay === 6000)
        expect(idx).toBeGreaterThanOrEqual(0)
        const timer = scheduled.mock.results[idx]!.value
        expect(cancelled).not.toHaveBeenCalledWith(timer)
        server.stop(true)
        expect(cancelled).toHaveBeenCalledWith(timer)
      } finally {
        server.stop(true)
      }
    } finally {
      scheduled.mockRestore()
      cancelled.mockRestore()
      await stopServerRuntimeForShutdown()
    }
  })

  it('parses Windows reg.exe HKCU\\Environment Path output accurately', () => {
    const sample = [
      '',
      'HKEY_CURRENT_USER\\Environment',
      '    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;C:\\Users\\demo\\bin',
      '',
    ].join('\r\n')
    expect(parseRegQueryPathOutput(sample)).toBe('%USERPROFILE%\\.local\\bin;C:\\Users\\demo\\bin')
    expect(parseRegQueryPathOutput('ERROR: The system was unable to find the specified registry key')).toBeNull()
  })

  it('checks a worker against one parent snapshot before touching a missing working directory', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d1-parent-'))
    process.env.CLAUDE_CONFIG_DIR = tempDir
    const { conversationService } = await import('../services/conversationService.js')
    const { sessionService } = await import('../services/sessionService.js')
    const parent = spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue(null)
    try {
      await expect(conversationService.startSession('worker', join(tempDir, 'absent'), 'ws://127.0.0.1:1/', {
        teamWorker: { parentSessionId: 'lead', memberId: 'child', teamName: 'test', name: 'fixture', systemPrompt: 'test' },
      })).rejects.toMatchObject({ code: 'WORKDIR_INVALID' })
      expect(parent.mock.calls).toEqual([['lead']])
    } finally {
      parent.mockRestore()
    }
  })

  it('finds a late transcript among unrelated roots and preserves strict absence checks', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d1-projects-'))
    process.env.CLAUDE_CONFIG_DIR = tempDir
    const { SessionService } = await import('../services/sessionService.js')
    const service = new SessionService()
    const projects = join(tempDir, 'projects')
    const id = 'ab123456-1234-4321-8123-456789abcdef'
    for (let i = 0; i < 19; i++) await mkdir(join(projects, 'p' + i), { recursive: true })
    await writeFile(join(projects, 'not-a-directory'), 'placeholder')
    const target = join(projects, 'p18', id + '.jsonl')
    await writeFile(target, '{"type":"session-meta","workDir":"fixture"}\n')
    expect((await service.findSessionFile(id))?.filePath).toBe(target)
    expect(await service.hasSessionStrict(id)).toBe(true)
    await rm(target)
    expect(await service.hasSessionStrict(id)).toBe(false)
    await mkdir(target)
    await expect(service.hasSessionStrict(id)).rejects.toMatchObject({ code: 'INVALID_SESSION_TRANSCRIPT' })
  })

  it('caches ManagedSettingsService reads across unchanged mtime/size and invalidates on write or external edit', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d1-settings-'))
    process.env.CLAUDE_CONFIG_DIR = tempDir
    ManagedSettingsService.clearReadCache()

    const svc = new ManagedSettingsService()
    await svc.updateSettings((cur) => ({
      settings: { ...cur, theme: 'white', marker: 1 },
      result: true,
    }))

    const first = await svc.readSettings()
    expect(first.marker).toBe(1)
    // Mutating returned object must not poison cache.
    first.marker = 999
    const second = await svc.readSettings()
    expect(second.marker).toBe(1)

    // Write invalidates cache immediately.
    await svc.updateSettings((cur) => ({
      settings: { ...cur, marker: 2 },
      result: true,
    }))
    expect((await svc.readSettings()).marker).toBe(2)

    // External modification with different size invalidates cache via stat check.
    const settingsFile = join(tempDir, 'cloudspire', 'settings.json')
    await writeFile(settingsFile, JSON.stringify({ theme: 'dark', marker: 333333 }, null, 2))
    expect((await svc.readSettings()).marker).toBe(333333)
    const stamp = new Date('2020-01-01T00:00:00Z')
    await utimes(settingsFile, stamp, stamp)
    expect((await svc.readSettings()).marker).toBe(333333)
    await Bun.sleep(16)
    await writeFile(settingsFile, JSON.stringify({ theme: 'dark', marker: 444444 }, null, 2))
    await utimes(settingsFile, stamp, stamp)
    expect((await svc.readSettings()).marker).toBe(444444)
  })
})
