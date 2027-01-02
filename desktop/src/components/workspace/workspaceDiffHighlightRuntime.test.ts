import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceDiff } from './workspaceDiffModel'
import {
  WORKSPACE_DIFF_HIGHLIGHT_WORKER_IDLE_MS,
  createWorkspaceDiffHighlightCacheKey,
  getCachedWorkspaceCodeHighlight,
  requestWorkspaceCodeHighlight,
  requestWorkspaceDiffHighlight,
  trimWorkspaceDiffHighlightRuntime,
} from './workspaceDiffHighlightRuntime'

const highlightWorkspaceDiffSpy = vi.hoisted(() => vi.fn())
const highlightWorkspaceCodeSpy = vi.hoisted(() => vi.fn())

vi.mock('./workspaceDiffHighlighter', () => ({
  highlightWorkspaceDiff: highlightWorkspaceDiffSpy,
  highlightWorkspaceCode: highlightWorkspaceCodeSpy,
}))

const files = parseWorkspaceDiff([
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-const before = true',
  '+const after = true',
].join('\n'))

const highlighted = {
  engine: 'shiki' as const,
  tokensByRowId: {},
  wordRangesByRowId: {},
}

const plain = {
  engine: 'plain' as const,
  tokensByRowId: {},
  wordRangesByRowId: {},
}

describe.sequential('workspaceDiffHighlightRuntime', () => {
  beforeEach(() => {
    trimWorkspaceDiffHighlightRuntime({ clearCache: true })
    highlightWorkspaceDiffSpy.mockReset()
    highlightWorkspaceDiffSpy.mockResolvedValue(highlighted)
    highlightWorkspaceCodeSpy.mockReset()
    highlightWorkspaceCodeSpy.mockResolvedValue({ engine: 'shiki', tokensByLine: [[{ content: 'const x = 1', color: '#123456' }]] })
  })

  afterEach(() => {
    trimWorkspaceDiffHighlightRuntime({ clearCache: true })
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('builds stable content-aware cache keys', () => {
    expect(createWorkspaceDiffHighlightCacheKey('src/a.ts', 'one'))
      .toBe(createWorkspaceDiffHighlightCacheKey('src/a.ts', 'one'))
    expect(createWorkspaceDiffHighlightCacheKey('src/a.ts', 'one'))
      .not.toBe(createWorkspaceDiffHighlightCacheKey('src/a.ts', 'two'))
    expect(createWorkspaceDiffHighlightCacheKey('src/a.ts', 'one'))
      .not.toBe(createWorkspaceDiffHighlightCacheKey('src/b.ts', 'one'))
    expect(createWorkspaceDiffHighlightCacheKey('src/a.ts', '10fv6kn0uwrauy0osy0nl0b9tpfg'))
      .not.toBe(createWorkspaceDiffHighlightCacheKey('src/a.ts', '03rslpn0g53pe61v1qjpx1d4vzcg'))
  })

  it('does not retain an oversized token result in the LRU cache', async () => {
    const originalWorker = globalThis.Worker
    vi.stubGlobal('Worker', undefined)
    const oversized = {
      ...highlighted,
      tokensByRowId: {
        row: Array.from({ length: 20_001 }, () => ({ content: 'x' })),
      },
    }
    highlightWorkspaceDiffSpy.mockResolvedValue(oversized)
    const request = { cacheKey: 'runtime-oversized', files, path: 'src/a.ts' }

    await requestWorkspaceDiffHighlight(request)
    await requestWorkspaceDiffHighlight(request)

    expect(highlightWorkspaceDiffSpy).toHaveBeenCalledTimes(2)
    vi.stubGlobal('Worker', originalWorker)
  })

  it('deduplicates pending work and reuses its cached result without a Worker', async () => {
    const originalWorker = globalThis.Worker
    vi.stubGlobal('Worker', undefined)
    let resolveHighlight: ((value: typeof highlighted) => void) | undefined
    highlightWorkspaceDiffSpy.mockReturnValue(new Promise((resolve) => {
      resolveHighlight = resolve
    }))
    const request = { cacheKey: 'runtime-fallback', files, path: 'src/a.ts' }

    const first = requestWorkspaceDiffHighlight(request)
    const second = requestWorkspaceDiffHighlight(request)
    expect(first).toBe(second)
    await vi.waitFor(() => expect(highlightWorkspaceDiffSpy).toHaveBeenCalledOnce())

    resolveHighlight?.(highlighted)
    await expect(first).resolves.toBe(highlighted)
    await expect(requestWorkspaceDiffHighlight(request)).resolves.toBe(highlighted)
    expect(highlightWorkspaceDiffSpy).toHaveBeenCalledOnce()
    vi.stubGlobal('Worker', originalWorker)
  })

  it('accepts highlighted results from the worker boundary', async () => {
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage(message: { id: number }) {
        queueMicrotask(() => {
          this.onmessage?.({
            data: { id: message.id, result: highlighted },
          } as MessageEvent)
          this.onerror?.()
        })
      }

      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker)

    await expect(requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker',
      files,
      path: 'src/a.ts',
    })).resolves.toBe(highlighted)
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
  })

  it('falls back to plain text without replaying Shiki when the worker crashes', async () => {
    class FailingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage() {
        queueMicrotask(() => this.onerror?.())
      }

      terminate() {}
    }
    vi.stubGlobal('Worker', FailingWorker)

    await expect(requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-error',
      files,
      path: 'src/a.ts',
    })).resolves.toEqual(plain)
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
  })

  it('cleans up unreadable worker messages without replaying Shiki', async () => {
    class UnreadableWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage() {
        queueMicrotask(() => this.onmessageerror?.())
      }

      terminate() {}
    }
    vi.stubGlobal('Worker', UnreadableWorker)

    await expect(requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-message-error',
      files,
      path: 'src/a.ts',
    })).resolves.toEqual(plain)
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
  })

  it('cleans up a synchronous postMessage failure without replaying Shiki', async () => {
    class ThrowingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage() {
        throw new Error('clone failed')
      }

      terminate() {}
    }
    vi.stubGlobal('Worker', ThrowingWorker)

    await expect(requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-post-error',
      files,
      path: 'src/a.ts',
    })).resolves.toEqual(plain)
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
  })

  it('times out an unresponsive worker and clears its pending request', async () => {
    vi.useFakeTimers()
    class SilentWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null

      postMessage() {}

      terminate() {}
    }
    vi.stubGlobal('Worker', SilentWorker)

    const request = requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-timeout',
      files,
      path: 'src/a.ts',
    })
    await vi.advanceTimersByTimeAsync(15_000)

    await expect(request).resolves.toEqual(plain)
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
  })

  it('terminates an idle highlight worker after the idle timeout and on memory trim', async () => {
    vi.useFakeTimers()
    let terminated = 0
    let created = 0
    class IdleWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null
      constructor() { created += 1 }
      postMessage(message: { id: number }) {
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: message.id, result: highlighted } } as MessageEvent)
        })
      }
      terminate() { terminated += 1 }
    }
    vi.stubGlobal('Worker', IdleWorker)

    await requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-idle-1',
      files,
      path: 'src/a.ts',
    })
    expect(created).toBe(1)
    expect(terminated).toBe(0)

    await vi.advanceTimersByTimeAsync(WORKSPACE_DIFF_HIGHLIGHT_WORKER_IDLE_MS)
    expect(terminated).toBe(1)

    // New request transparently spawns a fresh worker, then trim kills it immediately.
    await requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-worker-idle-2',
      files,
      path: 'src/a.ts',
    })
    expect(created).toBe(2)
    trimWorkspaceDiffHighlightRuntime()
    expect(terminated).toBe(2)
  })

  it('routes code highlighting through the worker and caches only shiki results', async () => {
    const messages: unknown[] = []
    const shikiCode = {
      engine: 'shiki' as const,
      tokensByLine: [[{ content: 'const a = 1', color: '#112233' }]],
    }
    const plainCode = {
      engine: 'plain' as const,
      tokensByLine: [],
    }
    class CodeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      onmessageerror: (() => void) | null = null
      postMessage(message: { kind?: string; id: number; language?: string; value?: string }) {
        messages.push(message)
        const result = message.language === 'plain' ? plainCode : shikiCode
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: message.id, result } } as MessageEvent)
        })
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', CodeWorker)

    const first = await requestWorkspaceCodeHighlight({ value: 'const a = 1', language: 'typescript' })
    expect(first).toBe(shikiCode)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ kind: 'code', value: 'const a = 1', language: 'typescript' })
    expect(getCachedWorkspaceCodeHighlight('typescript', 'const a = 1')).toBe(shikiCode)

    const second = await requestWorkspaceCodeHighlight({ value: 'const a = 1', language: 'typescript' })
    expect(second).toBe(shikiCode)
    expect(messages).toHaveLength(1)
    expect(highlightWorkspaceCodeSpy).not.toHaveBeenCalled()

    await expect(requestWorkspaceCodeHighlight({ value: 'plain text', language: 'plain' })).resolves.toBe(plainCode)
    expect(getCachedWorkspaceCodeHighlight('plain', 'plain text')).toBeNull()
  })

  it('returns plain fallbacks without loading main-thread Shiki outside Vitest when Worker is unavailable', async () => {
    vi.stubGlobal('Worker', undefined)
    vi.stubEnv('VITEST', '')

    await expect(requestWorkspaceDiffHighlight({
      cacheKey: 'runtime-no-worker-prod-diff',
      files,
      path: 'src/a.ts',
    })).resolves.toEqual(plain)
    await expect(requestWorkspaceCodeHighlight({
      value: 'const a = 1',
      language: 'typescript',
    })).resolves.toEqual({ engine: 'plain', tokensByLine: [] })
    expect(highlightWorkspaceDiffSpy).not.toHaveBeenCalled()
    expect(highlightWorkspaceCodeSpy).not.toHaveBeenCalled()
  })
})
