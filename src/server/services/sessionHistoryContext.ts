import { createHash } from 'node:crypto'
import { Database } from 'bun:sqlite'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HISTORY_PAGE_BYTES,
  HISTORY_SEMANTIC_RECORD_BYTES,
  withHistoryReadBudget,
  type BoundedHistoryEntry,
  type HistoryPageInfo,
} from './boundedSessionHistory.js'
import { streamSessionMetadata } from './sessionMetadataReader.js'
import { ApiError } from '../middleware/errorHandler.js'

/** `hidden` marks an unowned sidechain record that a root-only view must not show. */
type Context = { owner?: string; hidden: boolean }
type Cache = { database: Database; directory: string; identity: string; size: number; mtime: string; offset: number; fingerprint?: string }
type Flight = { promise: Promise<void>; controller: AbortController; users: number }
const cache = new Map<string, Cache>()
const flights = new Map<string, Flight>()
// A version proves only the maximum gap between LFs. Do not retain records,
// page visibility, or any ownership decisions between requests.
const verifiedLineBounds = new Map<string, { version: string; ctime: bigint; fingerprint: string }>()

/** Release temporary SQLite handles after history readers have stopped. */
export function closeHistoryContexts(): void {
  verifiedLineBounds.clear()
  for (const [key, entry] of cache) {
    entry.database.close()
    cache.delete(key)
    rmSync(entry.directory, { recursive: true, force: true })
  }
}

/** Release only idle temporary SQLite handles that have no active reader flight. */
export function trimIdleHistoryContexts(): void {
  for (const key of [...verifiedLineBounds.keys()]) {
    if (!flights.has(key)) verifiedLineBounds.delete(key)
  }
  for (const [key, entry] of cache) {
    if (flights.has(key)) continue
    entry.database.close()
    cache.delete(key)
    rmSync(entry.directory, { recursive: true, force: true })
  }
}
process.once('exit', closeHistoryContexts)

async function sourceAnchors(filePath: string, size: number, signal?: AbortSignal, opened?: Awaited<ReturnType<typeof open>>): Promise<string> {
  const handle = opened ?? await open(filePath, 'r')
  try {
    const hash = createHash('sha256')
    for (const offset of [0, Math.max(0, size - 4096)]) {
      const bytes = Buffer.alloc(Math.min(4096, size - offset))
      let read = 0
      while (read < bytes.length) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const result = await handle.read(bytes, read, bytes.length - read, offset + read)
        if (!result.bytesRead) throw new ApiError(409, 'History changed during context validation', 'HISTORY_CHANGED')
        read += result.bytesRead
      }
      hash.update(bytes)
    }
    return hash.digest('hex')
  } finally { if (!opened) await handle.close() }
}

function resolveOwnership(entry: Record<string, unknown>, inherited: string | undefined, agentId: string | undefined) {
  const explicit = typeof entry.parent_tool_use_id === 'string' && entry.parent_tool_use_id ? entry.parent_tool_use_id : undefined
  const owner = explicit ?? (entry.isSidechain === true ? inherited : undefined)
  return { owner, hidden: entry.isSidechain === true && !owner, chain: agentId ?? inherited }
}

async function validateSource(filePath: string, identity: string, targetSize: number, mtime: string | undefined, signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  const current = await stat(filePath, { bigint: true })
  if (`${current.dev}:${current.ino}` !== identity || Number(current.size) < targetSize || (Number(current.size) === targetSize && String(current.mtimeNs) !== mtime)) {
    throw new ApiError(409, 'Session history changed during context lookup', 'HISTORY_CHANGED')
  }
  return current
}

/** A complete bounded snapshot already contains every ancestor in file order.
 * Retain only active Agent chains for this pass, never the transcript or a second index. */
export async function visitCompleteHistoryContexts(
  filePath: string,
  sourceVersion: string,
  entries: readonly BoundedHistoryEntry[],
  agentToolId: (entry: Record<string, unknown>) => string | undefined,
  visit: (entry: Record<string, unknown>, context: Context) => void,
  signal?: AbortSignal,
) {
  const [dev, ino, size, mtime] = sourceVersion.split(':')
  await validateSource(filePath, `${dev}:${ino}`, Number(size), mtime, signal)
  const parents = new Map<string, string>()
  for (const { entry } of entries) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    const inherited = typeof entry.parentUuid === 'string' ? parents.get(entry.parentUuid) : undefined
    const context = resolveOwnership(entry, inherited, agentToolId(entry))
    if (typeof entry.uuid === 'string') {
      if (context.chain !== undefined) parents.set(entry.uuid, context.chain)
      else parents.delete(entry.uuid) // A repeated UUID replaces its earlier ancestry.
    }
    visit(entry, context)
  }
}

/**
 * Only sidechains can inherit an owner. If a large page needs no ancestors,
 * avoid indexing the entire transcript just to retrieve its own root records.
 * An existing index still handles incremental appends, including partial EOFs.
 * Return null whenever the normal metadata scanner must decide.
 */
export async function validateRootHistoryPage(
  filePath: string,
  page: HistoryPageInfo,
  entries: readonly BoundedHistoryEntry[],
  signal?: AbortSignal,
): Promise<number | null> {
  const [dev, ino, size, mtime] = page.sourceVersion.split(':')
  const targetSize = Number(size)
  if (targetSize <= HISTORY_PAGE_BYTES || page.historyComplete || page.omittedOversizedEntries || page.contentTruncated
    || cache.has(filePath) || flights.has(filePath) || !entries.length || entries.some(({ entry }) => entry.isSidechain === true)) return null

  return withHistoryReadBudget(signal, async () => {
    const identity = `${dev}:${ino}`
    const before = await validateSource(filePath, identity, targetSize, mtime, signal)
    const handle = await open(filePath, 'r')
    try {
      const fingerprint = await sourceAnchors(filePath, targetSize, signal, handle)
      let scannedBytes = 0
      let probe = Buffer.allocUnsafe(4096)
      const read = async (offset: number, length: number) => {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
        const { bytesRead } = await handle.read(probe, 0, length, offset)
        scannedBytes += bytesRead
        return bytesRead === length
      }
      // The reader splits inner lines on LF. Check the outer boundaries too:
      // a legacy cursor could otherwise point inside another JSON record.
      const first = entries[0]!.byteStart
      const last = entries[entries.length - 1]!.byteEnd
      if (first > 0 && (!await read(first - 1, 1) || probe[0] !== 10)) return null
      if (last < targetSize && (!await read(last, 1) || probe[0] !== 10)) return null

      // Keep validating cursor boundaries even on a hit. An append, rewrite
      // or a cursor referring to an older prefix must prove its own bounds.
      const known = verifiedLineBounds.get(filePath)
      if (known?.version === page.sourceVersion && Number(before.size) === targetSize &&
        known.ctime === before.ctimeNs && known.fingerprint === fingerprint) {
        const after = await validateSource(filePath, identity, targetSize, mtime, signal)
        if (after.size === before.size && after.ctimeNs === before.ctimeNs) return scannedBytes
      }

      // A record over the semantic limit invokes the streaming metadata parser
      // and can raise a metadata-budget error even outside this page. Prove every
      // gap between known line breaks is within the limit, or fall back. The last
      // LF in each window becomes the next range's starting boundary.
      let start = 0
      while (targetSize - start > HISTORY_SEMANTIC_RECORD_BYTES) {
        const offset = start + HISTORY_SEMANTIC_RECORD_BYTES - probe.length
        if (!await read(offset, probe.length)) return null
        const newline = probe.lastIndexOf(10)
        if (newline === -1) {
          // A window can be inside a normal tool result. Retry with one
          // reader-sized block before paying for an entire index build.
          if (probe.length === 64 * 1024) return null
          probe = Buffer.allocUnsafe(64 * 1024)
          continue
        }
        start = offset + newline + 1
      }
      if (fingerprint !== await sourceAnchors(filePath, targetSize, signal, handle)) {
        throw new ApiError(409, 'History was rewritten during context scan', 'HISTORY_CHANGED')
      }
      const after = await validateSource(filePath, identity, targetSize, mtime, signal)
      if (targetSize > HISTORY_SEMANTIC_RECORD_BYTES && Number(after.size) === targetSize &&
        after.ctimeNs === before.ctimeNs) {
        verifiedLineBounds.delete(filePath)
        if (verifiedLineBounds.size >= 16) verifiedLineBounds.delete(verifiedLineBounds.keys().next().value!)
        verifiedLineBounds.set(filePath, { version: page.sourceVersion, ctime: after.ctimeNs, fingerprint })
      }
      return scannedBytes
    } finally { await handle.close() }
  }, 'context')
}

/** Disk-backed visibility/ownership scalars. Payload records never enter this
 * index. Only append suffixes are scanned after the initial bounded build. */
export async function readHistoryContexts(options: {
  filePath: string
  sourceVersion: string
  offsets: number[]
  signal?: AbortSignal
  includeUnownedSidechains?: boolean
  agentToolId: (entry: Record<string, unknown>) => string | undefined
}): Promise<{ contexts: Map<number, Context>; scannedBytes: number }> {
  if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
  const [dev, ino, size, mtime] = options.sourceVersion.split(':')
  const targetSize = Number(size)
  const identity = `${dev}:${ino}`
  let scannedBytes = 0
  const validate = async (signal?: AbortSignal) => {
    const current = await validateSource(options.filePath, identity, targetSize, mtime, signal)
    const state = cache.get(options.filePath)
    const indexedSize = state?.size
    const rewrittenGrowth = state?.fingerprint && Number(current.size) > state.size
      ? state.fingerprint !== await sourceAnchors(options.filePath, state.size, signal) : false
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    const valid = !!state && !rewrittenGrowth && state.identity === identity && Number(current.size) >= state.size
      && (Number(current.size) !== state.size || String(current.mtimeNs) === state.mtime)
    return { state, indexedSize, valid }
  }
  const ensure = async (signal: AbortSignal) => withHistoryReadBudget(signal, async () => {
    const validated = await validate(signal)
    let state = validated.state
    if (state && !validated.valid) {
      cache.delete(options.filePath)
      state.database.close()
      await rm(state.directory, { recursive: true, force: true })
      state = undefined
    }
    if (!state) {
      while (cache.size >= 4) {
        const key = cache.keys().next().value!
        const evicted = cache.get(key)!
        cache.delete(key)
        evicted.database.close()
        await rm(evicted.directory, { recursive: true, force: true })
      }
      const directory = await mkdtemp(join(tmpdir(), 'claude-history-context-'))
      const database = new Database(join(directory, 'context.sqlite'))
      database.exec('PRAGMA journal_mode=OFF; PRAGMA cache_size=-512; PRAGMA temp_store=FILE; CREATE TABLE parents (id TEXT PRIMARY KEY, chain TEXT); CREATE TABLE context (offset INTEGER PRIMARY KEY, owner TEXT, unowned_sidechain INTEGER)')
      state = { database, directory, identity, size: 0, mtime: mtime!, offset: 0 }
      cache.set(options.filePath, state)
    }
    cache.delete(options.filePath)
    cache.set(options.filePath, state)
    if (state.size >= targetSize) return
    const getParent = state.database.query('SELECT chain FROM parents WHERE id = ?')
    const saveParent = state.database.query('INSERT OR REPLACE INTO parents VALUES (?, ?)')
    const saveContext = state.database.query('INSERT OR REPLACE INTO context VALUES (?, ?, ?)')
    const originalOffset = state.offset
    try {
      const fingerprint = await sourceAnchors(options.filePath, targetSize, signal)
      state.database.exec('BEGIN')
      const result = await streamSessionMetadata(options.filePath, (entry, _completeLine, offset) => {
        const inherited = typeof entry.parentUuid === 'string' ? (getParent.get(entry.parentUuid) as { chain?: string } | null)?.chain : undefined
        const { owner, hidden, chain } = resolveOwnership(entry, inherited ?? undefined, options.agentToolId(entry))
        if (typeof entry.uuid === 'string') saveParent.run(entry.uuid, chain ?? null)
        // Root-only ownership filtering: a dedicated child transcript legitimately
        // lacks its parent's Agent call, so the flag is kept per record.
        saveContext.run(offset, owner ?? null, hidden ? 1 : 0)
      }, signal, { startOffset: originalOffset, endOffset: targetSize })
      if (fingerprint !== await sourceAnchors(options.filePath, targetSize, signal)) throw new ApiError(409, 'History was rewritten during context scan', 'HISTORY_CHANGED')
      state.database.exec('COMMIT')
      state.fingerprint = fingerprint
      state.size = targetSize
      state.mtime = mtime!
      state.offset = result.nextOffset
      scannedBytes += result.scannedBytes
    } catch (error) {
      try { state.database.exec('ROLLBACK') } catch { /* Validation may fail before BEGIN. */ }
      // journal_mode=OFF cannot guarantee rollback restoration after a failed
      // build; discard this regenerable index entirely.
      cache.delete(options.filePath)
      state.database.close()
      await rm(state.directory, { recursive: true, force: true })
      throw error
    }
  }, 'context')
  // 热缓存只做轻量校验，不占用全局扫描队列；校验期间被淘汰或更新时重新读取。
  while (true) {
    if (cache.has(options.filePath) && !flights.has(options.filePath)) {
      const { state, indexedSize, valid } = await validate(options.signal)
      if (state && valid && state.size >= targetSize && state.size === indexedSize && cache.get(options.filePath) === state && !flights.has(options.filePath)) {
        cache.delete(options.filePath)
        cache.set(options.filePath, state)
        const query = state.database.query('SELECT owner, unowned_sidechain FROM context WHERE offset = ?')
        const contexts = new Map<number, Context>()
        for (const offset of options.offsets) {
          const row = query.get(offset) as { owner: string | null; unowned_sidechain: number } | null
          if (!row) throw new ApiError(409, 'History context is unavailable; reload the page', 'HISTORY_CHANGED')
          contexts.set(offset, { owner: row.owner ?? undefined, hidden: !options.includeUnownedSidechains && row.unowned_sidechain === 1 })
        }
        return { contexts, scannedBytes }
      }
    }
    // 同一文件共享构建；取消一个订阅者不会取消其他读者。
    let flight = flights.get(options.filePath)
    if (flight?.controller.signal.aborted) {
      await flight.promise.catch(() => {})
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
      continue
    }
    if (!flight) {
      if (flights.size >= 5) throw new ApiError(429, 'History context reader is busy', 'HISTORY_BUSY')
      const controller = new AbortController()
      flight = { controller, users: 0, promise: Promise.resolve() }
      const currentFlight = flight
      flight.promise = ensure(controller.signal).finally(() => { if (flights.get(options.filePath) === currentFlight) flights.delete(options.filePath) })
      flights.set(options.filePath, flight)
    }
    flight.users++
    const joined = flight
    await new Promise<void>((resolve, reject) => {
      let done = false
      const finish = (error?: unknown) => {
        if (done) return
        done = true
        options.signal?.removeEventListener('abort', abort)
        joined.users--
        if (!joined.users && error) joined.controller.abort(error)
        if (error) reject(error); else resolve()
      }
      const abort = () => finish(options.signal?.reason ?? new DOMException('Aborted', 'AbortError'))
      options.signal?.addEventListener('abort', abort, { once: true })
      joined.promise.then(() => finish(), error => finish(error))
      if (options.signal?.aborted) abort()
    })
  }
}
