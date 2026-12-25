import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceService } from '../services/workspaceService.js'

describe('D2 workspace lifecycle and deduplication regressions', () => {
  let tempDir = ''

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = ''
    }
  })

  it('deduplicates concurrent getStatus calls for the same session and mode', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d2-ws-'))
    let resolveCalls = 0
    const service = new WorkspaceService(async () => {
      resolveCalls += 1
      await Bun.sleep(15)
      return tempDir
    })

    const [a, b, c] = await Promise.all([
      service.getStatus('s1', { includeChangedFiles: false }),
      service.getStatus('s1', { includeChangedFiles: false }),
      service.getStatus('s1', { includeChangedFiles: false }),
    ])
    expect(resolveCalls).toBe(1)
    expect(a.workDir).toBe(tempDir)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
  })

  it('shares a single directory watcher across two subscribers and preserves watcher when one unsubscribes', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-d2-watch-'))
    const service = new WorkspaceService(async () => tempDir)
    const abortA = new AbortController()
    const abortB = new AbortController()
    const changesB: string[][] = []

    const stopA = await service.watchDirectories('sA', [''], () => {}, abortA.signal)
    const stopB = await service.watchDirectories('sB', [''], (event) => {
      changesB.push(event.paths)
    }, abortB.signal)
    expect(service.getSharedDirectoryWatcherCountForTests()).toBe(1)

    // Closing tab A must NOT dispose the watcher still held by tab B.
    stopA()
    expect(service.getSharedDirectoryWatcherCountForTests()).toBe(1)

    await writeFile(join(tempDir, 'probe.txt'), 'hello', 'utf8')
    const deadline = Date.now() + 3_000
    while (changesB.length === 0 && Date.now() < deadline) {
      await Bun.sleep(50)
    }
    expect(changesB.length).toBeGreaterThan(0)

    stopB()
    expect(service.getSharedDirectoryWatcherCountForTests()).toBe(0)
  })
})
