import type { WorkspaceDiffFile } from './workspaceDiffModel'
import type {
  WorkspaceCodeHighlightResult,
  WorkspaceDiffHighlightResult,
} from './workspaceDiffHighlighter'

const WORKSPACE_DIFF_HIGHLIGHT_CACHE_SIZE = 100
const WORKSPACE_DIFF_HIGHLIGHT_CACHE_WEIGHT = 100_000
const WORKSPACE_DIFF_HIGHLIGHT_MAX_ENTRY_WEIGHT = 20_000
const WORKSPACE_CODE_HIGHLIGHT_CACHE_SIZE = 200
const WORKSPACE_CODE_HIGHLIGHT_CACHE_WEIGHT = 120_000
const WORKSPACE_CODE_HIGHLIGHT_MAX_ENTRY_WEIGHT = 20_000
const WORKSPACE_DIFF_HIGHLIGHT_TIMEOUT_MS = 15_000
export const WORKSPACE_DIFF_HIGHLIGHT_WORKER_IDLE_MS = 45_000

interface HighlightRequest {
  cacheKey: string
  files: WorkspaceDiffFile[]
  path: string
}

interface PendingRequest {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timeoutId: ReturnType<typeof setTimeout>
}

interface CachedHighlight {
  result: WorkspaceDiffHighlightResult
  weight: number
}

interface CachedCodeHighlight {
  result: WorkspaceCodeHighlightResult
  weight: number
}

const cache = new Map<string, CachedHighlight>()
const pendingByCacheKey = new Map<string, Promise<WorkspaceDiffHighlightResult>>()
const codeCache = new Map<string, CachedCodeHighlight>()
const pendingCodeByCacheKey = new Map<string, Promise<WorkspaceCodeHighlightResult>>()
const pendingById = new Map<number, PendingRequest>()
let worker: Worker | null = null
let workerIdleTimer: ReturnType<typeof setTimeout> | null = null
let requestId = 0
let cacheWeight = 0
let codeCacheWeight = 0

function clearWorkerIdleTimer() {
  if (workerIdleTimer !== null) {
    clearTimeout(workerIdleTimer)
    workerIdleTimer = null
  }
}

function terminateIdleWorker() {
  clearWorkerIdleTimer()
  if (!worker || pendingById.size > 0) return
  const idleWorker = worker
  worker = null
  try {
    idleWorker.terminate()
  } catch {
    // Ignore errors from test doubles.
  }
}

function scheduleWorkerIdleTermination() {
  clearWorkerIdleTimer()
  if (!worker || pendingById.size > 0) return
  workerIdleTimer = setTimeout(() => {
    workerIdleTimer = null
    terminateIdleWorker()
  }, WORKSPACE_DIFF_HIGHLIGHT_WORKER_IDLE_MS)
}

function createPlainHighlightResult(): WorkspaceDiffHighlightResult {
  return {
    engine: 'plain',
    tokensByRowId: {},
    wordRangesByRowId: {},
  }
}

function createPlainCodeHighlightResult(): WorkspaceCodeHighlightResult {
  return {
    engine: 'plain',
    tokensByLine: [],
  }
}

async function highlightOnMainThread(files: WorkspaceDiffFile[], path: string) {
  if (!import.meta.env.VITEST) return createPlainHighlightResult()
  const { highlightWorkspaceDiff } = await import('./workspaceDiffHighlighter')
  return highlightWorkspaceDiff({ files, path })
}

async function highlightCodeOnMainThread(value: string, language: string) {
  if (!import.meta.env.VITEST) return createPlainCodeHighlightResult()
  const { highlightWorkspaceCode } = await import('./workspaceDiffHighlighter')
  return highlightWorkspaceCode({ value, language })
}

function failHighlightWorker(activeWorker: Worker, message: string) {
  if (worker !== activeWorker) return false
  clearWorkerIdleTimer()
  worker = null
  activeWorker.terminate()
  const error = new Error(message)
  pendingById.forEach((pending) => {
    clearTimeout(pending.timeoutId)
    pending.reject(error)
  })
  pendingById.clear()
  return true
}

function getResultWeight(cacheKey: string, result: WorkspaceDiffHighlightResult) {
  const tokenCount = Object.values(result.tokensByRowId)
    .reduce((total, tokens) => total + tokens.length, 0)
  const wordRangeCount = Object.values(result.wordRangesByRowId)
    .reduce((total, ranges) => total + ranges.length, 0)
  return Math.ceil(cacheKey.length / 80) + tokenCount + wordRangeCount
}

function setCached(cacheKey: string, result: WorkspaceDiffHighlightResult) {
  const weight = getResultWeight(cacheKey, result)
  if (weight > WORKSPACE_DIFF_HIGHLIGHT_MAX_ENTRY_WEIGHT) return

  const previous = cache.get(cacheKey)
  if (previous) cacheWeight -= previous.weight
  cache.delete(cacheKey)
  cache.set(cacheKey, { result, weight })
  cacheWeight += weight
  while (
    cache.size > WORKSPACE_DIFF_HIGHLIGHT_CACHE_SIZE
    || cacheWeight > WORKSPACE_DIFF_HIGHLIGHT_CACHE_WEIGHT
  ) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cacheWeight -= cache.get(oldestKey)?.weight ?? 0
    cache.delete(oldestKey)
  }
}

function getCodeResultWeight(cacheKey: string, result: WorkspaceCodeHighlightResult) {
  let tokenCount = 0
  for (let i = 0; i < result.tokensByLine.length; i += 1) {
    tokenCount += result.tokensByLine[i]!.length
  }
  return Math.ceil(cacheKey.length / 80) + tokenCount
}

function setCachedCode(cacheKey: string, result: WorkspaceCodeHighlightResult) {
  const weight = getCodeResultWeight(cacheKey, result)
  if (weight > WORKSPACE_CODE_HIGHLIGHT_MAX_ENTRY_WEIGHT) return

  const previous = codeCache.get(cacheKey)
  if (previous) codeCacheWeight -= previous.weight
  codeCache.delete(cacheKey)
  codeCache.set(cacheKey, { result, weight })
  codeCacheWeight += weight
  while (
    codeCache.size > WORKSPACE_CODE_HIGHLIGHT_CACHE_SIZE
    || codeCacheWeight > WORKSPACE_CODE_HIGHLIGHT_CACHE_WEIGHT
  ) {
    const oldestKey = codeCache.keys().next().value
    if (oldestKey === undefined) break
    codeCacheWeight -= codeCache.get(oldestKey)?.weight ?? 0
    codeCache.delete(oldestKey)
  }
}

function getWorker() {
  if (worker) return worker
  if (typeof Worker === 'undefined') return null

  try {
    const nextWorker = new Worker(new URL('./workspaceDiffHighlight.worker.ts', import.meta.url), { type: 'module' })
    worker = nextWorker
    nextWorker.onmessage = (event: MessageEvent<{
      id: number
      result?: unknown
      error?: string
    }>) => {
      const pending = pendingById.get(event.data.id)
      if (!pending) return
      pendingById.delete(event.data.id)
      clearTimeout(pending.timeoutId)
      if (pendingById.size === 0) scheduleWorkerIdleTermination()
      if (event.data.result) pending.resolve(event.data.result)
      else pending.reject(new Error(event.data.error || 'Diff highlighting failed'))
    }
    nextWorker.onerror = () => failHighlightWorker(nextWorker, 'Diff highlighting worker failed')
    nextWorker.onmessageerror = () => failHighlightWorker(nextWorker, 'Diff highlighting worker returned an unreadable result')
    return nextWorker
  } catch {
    return null
  }
}

function highlightInWorker(files: WorkspaceDiffFile[], path: string) {
  const activeWorker = getWorker()
  if (!activeWorker) return highlightOnMainThread(files, path)

  clearWorkerIdleTimer()
  requestId += 1
  const id = requestId
  return new Promise<WorkspaceDiffHighlightResult>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      const pending = pendingById.get(id)
      if (!pending) return
      if (!failHighlightWorker(activeWorker, 'Diff highlighting worker timed out')) {
        pendingById.delete(id)
        pending.reject(new Error('Diff highlighting worker timed out'))
      }
    }, WORKSPACE_DIFF_HIGHLIGHT_TIMEOUT_MS)
    pendingById.set(id, {
      resolve: resolve as (result: unknown) => void,
      reject,
      timeoutId,
    })
    try {
      activeWorker.postMessage({ id, files, path })
    } catch (error) {
      if (!failHighlightWorker(activeWorker, 'Diff highlighting worker rejected the request')) {
        clearTimeout(timeoutId)
        pendingById.delete(id)
        reject(error instanceof Error ? error : new Error('Diff highlighting worker rejected the request'))
      }
    }
  }).catch(() => createPlainHighlightResult())
}

function highlightCodeInWorker(value: string, language: string) {
  const activeWorker = getWorker()
  if (!activeWorker) return highlightCodeOnMainThread(value, language)

  clearWorkerIdleTimer()
  requestId += 1
  const id = requestId
  return new Promise<WorkspaceCodeHighlightResult>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      const pending = pendingById.get(id)
      if (!pending) return
      if (!failHighlightWorker(activeWorker, 'Code highlighting worker timed out')) {
        pendingById.delete(id)
        pending.reject(new Error('Code highlighting worker timed out'))
      }
    }, WORKSPACE_DIFF_HIGHLIGHT_TIMEOUT_MS)
    pendingById.set(id, {
      resolve: resolve as (result: unknown) => void,
      reject,
      timeoutId,
    })
    try {
      activeWorker.postMessage({ kind: 'code', id, value, language })
    } catch (error) {
      if (!failHighlightWorker(activeWorker, 'Code highlighting worker rejected the request')) {
        clearTimeout(timeoutId)
        pendingById.delete(id)
        reject(error instanceof Error ? error : new Error('Code highlighting worker rejected the request'))
      }
    }
  }).catch(() => createPlainCodeHighlightResult())
}

export function createWorkspaceCodeHighlightCacheKey(language: string, value: string) {
  return `${language}\0${value}`
}

export function getCachedWorkspaceCodeHighlight(
  language: string,
  value: string,
): WorkspaceCodeHighlightResult | null {
  const cacheKey = createWorkspaceCodeHighlightCacheKey(language, value)
  const cached = codeCache.get(cacheKey)
  if (!cached) return null
  // Refresh LRU recency.
  codeCache.delete(cacheKey)
  codeCache.set(cacheKey, cached)
  return cached.result
}

export function requestWorkspaceCodeHighlight({
  value,
  language,
}: {
  value: string
  language: string
}): Promise<WorkspaceCodeHighlightResult> {
  const cacheKey = createWorkspaceCodeHighlightCacheKey(language, value)
  const cached = codeCache.get(cacheKey)
  if (cached) {
    setCachedCode(cacheKey, cached.result)
    return Promise.resolve(cached.result)
  }

  const existing = pendingCodeByCacheKey.get(cacheKey)
  if (existing) return existing

  const request = highlightCodeInWorker(value, language)
    .then((result) => {
      if (result.engine === 'shiki') setCachedCode(cacheKey, result)
      return result
    })
    .finally(() => pendingCodeByCacheKey.delete(cacheKey))
  pendingCodeByCacheKey.set(cacheKey, request)
  return request
}

export function createWorkspaceDiffHighlightCacheKey(path: string, value: string) {
  return `${path}\0${value}`
}

export function requestWorkspaceDiffHighlight({ cacheKey, files, path }: HighlightRequest) {
  const cached = cache.get(cacheKey)
  if (cached) {
    setCached(cacheKey, cached.result)
    return Promise.resolve(cached.result)
  }

  const existing = pendingByCacheKey.get(cacheKey)
  if (existing) return existing

  const request = highlightInWorker(files, path)
    .then((result) => {
      setCached(cacheKey, result)
      return result
    })
    .finally(() => pendingByCacheKey.delete(cacheKey))
  pendingByCacheKey.set(cacheKey, request)
  return request
}

/**
 * Release the idle Shiki highlight worker (a second V8 isolate + Oniguruma WASM)
 * and optionally evict cached diff highlights on memory-trim events.
 */
export function trimWorkspaceDiffHighlightRuntime(options?: { clearCache?: boolean }): void {
  terminateIdleWorker()
  if (options?.clearCache !== false) {
    cache.clear()
    cacheWeight = 0
    codeCache.clear()
    codeCacheWeight = 0
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('cloudspire:trim-memory-cache', () => {
    trimWorkspaceDiffHighlightRuntime({ clearCache: true })
  })
}
