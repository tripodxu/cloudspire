import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { ApiError } from '../middleware/errorHandler.js'

export const HISTORY_SCAN_BYTES = 16 * 1024 * 1024
/** Scan ceiling for the full-history read. It may walk much further than a
 * single page because its output budget is `HISTORY_FULL_BYTES`, but the I/O
 * per request still needs a hard cap: one bounded read is a synchronous walk
 * with no other yield point. */
export const HISTORY_FULL_SCAN_BYTES = 64 * 1024 * 1024
export const HISTORY_SEMANTIC_RECORD_BYTES = 8 * 1024 * 1024
export const HISTORY_RECORD_BYTES = 1024 * 1024
export const HISTORY_PAGE_BYTES = 256 * 1024
export const HISTORY_PAGE_RECORDS = 200
export const HISTORY_PAGE_ROWS = 500
/** Single-request ceiling for the "load the whole transcript at once" path.
 * The desktop timeline reads this in one shot so it never has to stitch pages
 * together; past the budget the reader still returns the newest slice and
 * reports `historyComplete: false` instead of failing with 413. */
export const HISTORY_FULL_BYTES = 32 * 1024 * 1024
/** Row ceiling for the full-history path. The byte budget is the real bound;
 * this only stops pathological all-tiny-record transcripts from building a
 * six-figure-entry array. */
export const HISTORY_FULL_ROWS = 250_000

/**
 * `follow` (only with `direction: 'newer'`): read past the cursor's snapshot
 * size to what is on disk now, through complete lines only. A reconnecting
 * client uses it to fetch just what was appended since its last page.
 */
type Cursor = { version: 1; dev: string; ino: string; size: number; mtime: string; offset: number; skipping: boolean; skipAnchor?: number; direction?: 'older' | 'newer'; follow?: true; fingerprints?: { prefix: string; tail: string; boundary: string } }
export type HistoryPageInfo = {
  previousCursor?: string | null
  nextCursor: string | null
  /**
   * A follow cursor at the end of the last complete line this page covers (or
   * inside an oversized record it is skipping). Present on the newest page and
   * on every follow page.
   */
  tailCursor?: string
  /** False when a follow read stopped at its page or scan budget before the tail. */
  tailComplete?: boolean
  hasMore: boolean
  contentTruncated?: boolean
  historyComplete: boolean
  sourceVersion: string
  scannedBytes: number
  contextScanBytes?: number
  /** Transcript bytes read to locate an initial message, outside the page budget. */
  anchorScanBytes?: number
  omittedOversizedEntries: number
  oversizedRecords?: OversizedRecordSummary[]
}
export type BoundedHistoryEntry = { entry: Record<string, unknown>; byteStart: number; byteEnd: number }

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

// A fixed admission budget prevents repeated tab switches from queuing unlimited
// scans. Waiters are removed on abort, not just ignored when their scan completes.
type Waiter = { start: () => void; reject: (reason: unknown) => void; signal?: AbortSignal; abort: () => void }
const pools = {
  page: { active: 0, capacity: 2, queueCapacity: 8, waiting: [] as Waiter[] },
  context: { active: 0, capacity: 1, queueCapacity: 4, waiting: [] as Waiter[] },
  recovery: { active: 0, capacity: 1, queueCapacity: 2, waiting: [] as Waiter[] },
  metadata: { active: 0, capacity: 8, queueCapacity: 128, waiting: [] as Waiter[] },
}

// A large projection runs on the same event loop as the page reader. Give
// queued file reads and cursor checks time to finish between indexing batches.
// Always advance one batch after the pause, even under continuous scrolling.
export function yieldToHistoryReaders(): Promise<void> {
  return new Promise(resolve => {
    if (pools.page.active || pools.context.active) setTimeout(resolve, 12)
    else setImmediate(resolve)
  })
}

async function acquire(signal: AbortSignal | undefined, lane: keyof typeof pools): Promise<() => void> {
  aborted(signal)
  const pool = pools[lane]
  if (pool.active >= pool.capacity) {
    if (pool.waiting.length >= pool.queueCapacity) throw new ApiError(429, 'History reader is busy; retry shortly', 'HISTORY_BUSY')
    await new Promise<void>((resolve, reject) => {
      const item: Waiter = { start: resolve, reject, signal, abort: () => {} }
      item.abort = () => {
        const index = pool.waiting.indexOf(item)
        if (index >= 0) pool.waiting.splice(index, 1)
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
      }
      pool.waiting.push(item)
      signal?.addEventListener('abort', item.abort, { once: true })
    })
  } else pool.active++
  return () => {
    const next = pool.waiting.shift()
    if (next) {
      next.signal?.removeEventListener('abort', next.abort)
      next.start()
    } else pool.active--
  }
}

export async function withHistoryReadBudget<T>(signal: AbortSignal | undefined, read: () => Promise<T>, lane: keyof typeof pools = 'page'): Promise<T> {
  const release = await acquire(signal, lane)
  try { aborted(signal); return await read() } finally { release() }
}

function decodeCursor(value: string): Cursor {
  try {
    if (value.length > 2048) throw new Error('long cursor')
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor
    if (cursor.version !== 1 || typeof cursor.dev !== 'string' || typeof cursor.ino !== 'string' || typeof cursor.mtime !== 'string' ||
      !Number.isSafeInteger(cursor.size) || cursor.size < 0 || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > cursor.size || typeof cursor.skipping !== 'boolean' || (cursor.skipAnchor !== undefined && (!Number.isSafeInteger(cursor.skipAnchor) || cursor.skipAnchor < 0 || cursor.skipAnchor > cursor.size)) || (cursor.direction !== undefined && cursor.direction !== 'older' && cursor.direction !== 'newer')) throw new Error('invalid cursor')
    if (cursor.fingerprints && !['prefix', 'tail', 'boundary'].every(key => /^[a-f0-9]{64}$/.test((cursor.fingerprints as Record<string, string>)[key] ?? ''))) throw new Error('invalid cursor fingerprints')
    if (cursor.follow !== undefined && (cursor.follow !== true || cursor.direction !== 'newer' || !cursor.fingerprints)) throw new Error('invalid follow cursor')
    return cursor
  } catch { throw ApiError.badRequest('Invalid history cursor') }
}

/** Produce a display preview without dropping a message's identity. Durable
 * replay and semantic state reducers always receive the original record. */
export function displayPreview(entry: Record<string, unknown>): Record<string, unknown> {
  let truncated = false
  let remaining = 48 * 1024
  let nodes = 2048
  const preview = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') {
      const limit = Math.max(0, Math.min(16 * 1024, remaining))
      remaining -= Math.min(value.length, limit)
      if (value.length > limit) { truncated = true; return value.slice(0, limit) + '\n… [truncated preview]' }
      return value
    }
    if (!value || typeof value !== 'object') return value
    if (--nodes < 0) { truncated = true; return '[truncated preview]' }
    if (depth > 12) { truncated = true; return '[truncated preview]' }
    if (Array.isArray(value)) {
      if (value.length > 256) truncated = true
      return value.slice(0, 256).map(item => preview(item, depth + 1))
    }
    const pairs = Object.entries(value)
    if (pairs.length > 256) truncated = true
    return Object.fromEntries(pairs.slice(0, 256).map(([key, child]) => [key,
      ['id', 'type', 'role', 'name', 'tool_use_id', 'agentId', 'backgroundTaskId', 'background_task_id'].includes(key) && typeof child === 'string' && child.length <= 4096
        ? child : preview(child, depth + 1)]))
  }
  // Structural ids and usage are independent of the potentially huge body.
  const message = entry.message as Record<string, unknown> | undefined
  const result = { ...entry, ...(entry.content !== undefined ? { content: preview(entry.content, 0) } : {}), ...(message ? { message: { ...message, content: preview(message.content, 0) } } : {}),
    ...(entry.toolUseResult !== undefined ? { toolUseResult: preview(entry.toolUseResult, 0) } : {}) }
  return truncated ? { ...result, bodyTruncated: true } : result
}

/** Ceilings for a caller-supplied page budget (e.g. the trajectory ledger,
 * whose rows are far more compact than chat messages). */
export const HISTORY_PAGE_BUDGET_MAX = { records: 1000, bytes: 2 * 1024 * 1024, rows: 2000 } as const
export type HistoryPageBudget = { records?: number; bytes?: number; rows?: number }

function clampBudget(value: number | undefined, fallback: number, max: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.min(max, Math.floor(value)) : fallback
}

/** Bytes of an oversized record's line head reported by `captureOversized`. */
export const HISTORY_OVERSIZED_HEAD_BYTES = 64 * 1024
/** An oversized record that was skipped (and still counted as omitted): its
 * exact line range and the first `HISTORY_OVERSIZED_HEAD_BYTES` of the line,
 * which may end mid-character or mid-token. */
export type OversizedHistoryRecord = { byteStart: number; byteEnd: number; head: string }
export type OversizedRecordSummary = {
  byteStart: number
  byteEnd: number
  lineBytes: number
  uuid?: string
  type?: string
  timestamp?: string
  toolUseId?: string
  initialCursor?: string
  headPreview: string
  tailPreview: string
}
export type OversizedRecordChunk = {
  byteStart: number
  byteEnd: number
  lineBytes: number
  sourceVersion: string
  offset: number
  chunk: string
  chunkBytes: number
  hasMore: boolean
  nextOffset: number | null
  nextCursor: string | null
  uuid?: string
  type?: string
  timestamp?: string
  toolUseId?: string
}
export const HISTORY_OVERSIZED_CHUNK_DEFAULT_BYTES = 256 * 1024
export const HISTORY_OVERSIZED_CHUNK_MAX_BYTES = 1024 * 1024

function firstBytes(parts: Buffer[], limit: number): Buffer {
  const picked: Buffer[] = []
  let length = 0
  for (const part of parts) {
    if (length >= limit) break
    const slice = part.subarray(0, limit - length)
    picked.push(slice)
    length += slice.length
  }
  return Buffer.concat(picked, length)
}

type HistoryPageReadOptions = {
  cursor?: string; limit?: number; signal?: AbortSignal; full?: boolean; budget?: HistoryPageBudget
  /** Trusted internal locator. HTTP callers supply an ID, never a file offset. */
  anchor?: { byteStart: number; sourceVersion: string }
  /** Report complete oversized records (with a bounded line head) in `oversized`. */
  captureOversized?: boolean
  /** Page-path byte cost of one parsed record; defaults to its serialized length. */
  measure?: (entry: Record<string, unknown>, rawBytes?: number) => number
}

type HistorySlice = {
  entries: BoundedHistoryEntry[]
  page: HistoryPageInfo
  oversized?: OversizedHistoryRecord[]
}

export async function readBoundedHistoryPage(
  filePath: string,
  options: HistoryPageReadOptions = {},
): Promise<HistorySlice> {
  if (options.limit !== undefined && (!Number.isFinite(options.limit) || options.limit < 1)) throw new ApiError(400, 'History limit must be a positive finite number', 'INVALID_HISTORY_LIMIT')
  if (!options.anchor) return readHistorySlice(filePath, options)
  if (options.cursor || options.full) throw ApiError.badRequest('An anchor requires an initial paged read')

  // Read the target first. Spend only the remaining record, render and I/O
  // budgets on context before it, using the very same validated page reader.
  const maxRecords = clampBudget(options.budget?.records, HISTORY_PAGE_RECORDS, HISTORY_PAGE_BUDGET_MAX.records)
  const limit = Math.min(maxRecords, Math.floor(options.limit ?? maxRecords))
  const newerLimit = options.anchor.byteStart ? limit - Math.floor(limit / 3) : limit
  const remaining = {
    bytes: clampBudget(options.budget?.bytes, HISTORY_PAGE_BYTES, HISTORY_PAGE_BUDGET_MAX.bytes),
    rows: clampBudget(options.budget?.rows, HISTORY_PAGE_ROWS, HISTORY_PAGE_BUDGET_MAX.rows),
    scan: HISTORY_SCAN_BYTES,
  }
  const newer = await readHistorySlice(filePath, { ...options, limit: newerLimit }, remaining)
  const cursor = newer.page.nextCursor
  const olderLimit = limit - newer.entries.length
  if (!cursor || !olderLimit || remaining.bytes <= 0 || remaining.rows <= 0 ||
      remaining.scan < 128 * 1024 || !newer.entries.length) return newer

  const older = await readHistorySlice(filePath, {
    ...options, anchor: undefined, cursor, limit: olderLimit,
  }, remaining)
  const omitted = older.page.omittedOversizedEntries + newer.page.omittedOversizedEntries
  const truncated = older.page.contentTruncated || newer.page.contentTruncated
  return {
    entries: [...older.entries, ...newer.entries],
    page: {
      ...newer.page,
      nextCursor: older.page.nextCursor,
      hasMore: older.page.hasMore,
      historyComplete: !older.page.nextCursor && !newer.page.previousCursor && !omitted && !truncated,
      ...(truncated ? { contentTruncated: true } : {}),
      scannedBytes: older.page.scannedBytes + newer.page.scannedBytes,
      omittedOversizedEntries: omitted,
    },
    ...(options.captureOversized ? { oversized: [...(older.oversized ?? []), ...(newer.oversized ?? [])] } : {}),
  }
}

async function readHistorySlice(
  filePath: string,
  options: HistoryPageReadOptions,
  remaining?: { bytes: number; rows: number; scan: number },
): Promise<HistorySlice> {
  const full = options.full === true
  return withHistoryReadBudget(options.signal, async () => {
    const handle = await open(filePath, 'r')
    try {
      aborted(options.signal)
      const stat = await handle.stat({ bigint: true })
      const current = { dev: String(stat.dev), ino: String(stat.ino), size: Number(stat.size), mtime: String(stat.mtimeNs) }
      const { anchor } = options
      const cursor: Cursor = options.cursor ? decodeCursor(options.cursor) : {
        version: 1, ...current, offset: anchor?.byteStart ?? current.size, skipping: false,
        ...(anchor ? { direction: 'newer' as const } : {}),
      }
      if (cursor.dev !== current.dev || cursor.ino !== current.ino || current.size < cursor.size || (current.size === cursor.size && current.mtime !== cursor.mtime)) throw new ApiError(409, 'Session history changed; reload the newest page', 'HISTORY_CHANGED')
      let scannedBytes = 0
      if (anchor) {
        const stale = () => new ApiError(409, 'Session history anchor changed', 'HISTORY_CHANGED')
        if (anchor.sourceVersion !== `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}` ||
            !Number.isSafeInteger(anchor.byteStart) || anchor.byteStart < 0 || anchor.byteStart >= current.size) throw stale()
        if (anchor.byteStart) {
          const boundary = Buffer.alloc(1)
          scannedBytes += (await handle.read(boundary, 0, 1, anchor.byteStart - 1)).bytesRead
          if (boundary[0] !== 10) throw stale()
        }
      }
      // Hash fixed-size anchors, never the whole transcript. Anchors include the
      // original EOF and the requested boundary so truncate/regrow cannot be
      // silently accepted merely because inode is unchanged and size increased.
      // `counted: false` is for the outgoing tail cursor only: it is not part of
      // reading this page, so `scannedBytes` stays what the page itself cost.
      const fingerprintAt = async (start: number, size: number, counted = true): Promise<string> => {
        const bytes = Buffer.alloc(Math.min(4096, size - start))
        let read = 0
        while (read < bytes.length) {
          aborted(options.signal)
          const part = await handle.read(bytes, read, bytes.length - read, start + read)
          if (!part.bytesRead) throw new ApiError(409, 'Session history changed during validation', 'HISTORY_CHANGED')
          read += part.bytesRead
        }
        if (counted) scannedBytes += read
        return createHash('sha256').update(bytes).digest('hex')
      }
      const fingerprint = (start: number) => fingerprintAt(start, cursor.size)
      const sourceFingerprints = async () => ({ prefix: await fingerprint(0), tail: await fingerprint(Math.max(0, cursor.size - 4096)) })
      const boundaryFingerprint = (offset: number) => fingerprint(Math.max(0, Math.min(offset - 2048, cursor.size - 4096)))
      if (!cursor.fingerprints && options.cursor && current.size > cursor.size) throw new ApiError(409, 'Legacy history cursor cannot validate append; reload the newest page', 'HISTORY_CHANGED')
      const sourceAnchors = await sourceFingerprints()
      if (cursor.fingerprints && (cursor.fingerprints.prefix !== sourceAnchors.prefix || cursor.fingerprints.tail !== sourceAnchors.tail || cursor.fingerprints.boundary !== await boundaryFingerprint(cursor.offset))) throw new ApiError(409, 'Session history was rewritten; reload the newest page', 'HISTORY_CHANGED')
      const newer = cursor.direction === 'newer'
      const follow = cursor.follow === true
      // A follow read continues to the bytes on disk at the start of this request.
      const readLimit = follow ? current.size : cursor.size
      let stoppedAtPartialLine = false
      // A follow page's records lie past the cursor's snapshot; its version names
      // the snapshot it actually read so context projection indexes that far.
      const sourceVersion = follow
        ? `${cursor.dev}:${cursor.ino}:${current.size}:${current.mtime}`
        : `${cursor.dev}:${cursor.ino}:${cursor.size}:${cursor.mtime}`
      let position = cursor.offset
      let buffer = Buffer.alloc(0)
      let bufferStart = -1
      let bufferEnd = -1
      let skipping = cursor.skipping
      let skipAnchor = cursor.skipAnchor
      let omitted = 0
      let outputBytes = 0
      let renderedRows = 0
      let yieldCounter = 0
      const entries: BoundedHistoryEntry[] = []
      const oversizedRecords: OversizedHistoryRecord[] = []
      const capture = options.captureOversized === true
      // The page path stops at the first UI screenful; the full path keeps
      // walking to the head of the file, bounded by record/byte/row budgets
      // instead of a page boundary. Rows default high because the byte budget
      // is the real bound for ordinary transcripts.
      // A page budget override only widens the ordinary page path, clamped to
      // HISTORY_PAGE_BUDGET_MAX; it never applies to the full-history path.
      const budget = options.full ? undefined : options.budget
      const pageRecords = clampBudget(budget?.records, HISTORY_PAGE_RECORDS, HISTORY_PAGE_BUDGET_MAX.records)
      const recordLimit = Math.max(1, Math.min(options.full ? Number.MAX_SAFE_INTEGER : pageRecords, Math.floor(options.limit ?? (options.full ? HISTORY_FULL_ROWS : pageRecords))))
      const byteBudget = options.full ? HISTORY_FULL_BYTES : remaining?.bytes ?? clampBudget(budget?.bytes, HISTORY_PAGE_BYTES, HISTORY_PAGE_BUDGET_MAX.bytes)
      const rowBudget = options.full ? HISTORY_FULL_ROWS : remaining?.rows ?? clampBudget(budget?.rows, HISTORY_PAGE_ROWS, HISTORY_PAGE_BUDGET_MAX.rows)
      const scanBudget = options.full ? HISTORY_FULL_SCAN_BYTES : remaining?.scan ?? HISTORY_SCAN_BYTES
      const load = async (): Promise<boolean> => {
        // Reserve enough I/O for post-read source anchors and both outgoing
        // boundary hashes; validation is part of the same request byte budget.
        const capacity = Math.min(64 * 1024, scanBudget - 64 * 1024 - scannedBytes)
        if (capacity <= 0) return false
        const start = newer ? position : Math.max(0, position - capacity)
        const end = newer ? Math.min(readLimit, position + capacity) : position
        if (end <= start) return false
        buffer = Buffer.allocUnsafe(end - start)
        let read = 0
        while (read < buffer.length) {
          aborted(options.signal)
          const part = await handle.read(buffer, read, buffer.length - read, start + read)
          if (!part.bytesRead) throw new ApiError(409, 'History changed during read', 'HISTORY_CHANGED')
          read += part.bytesRead
        }
        scannedBytes += read
        bufferStart = start; bufferEnd = end
        return true
      }
      while ((newer ? position < readLimit : position > 0) && entries.length < recordLimit) {
        aborted(options.signal)
        const boundary = position
        let parts: Buffer[] = []
        let bytes = 0
        let complete = false
        let oversized = skipping
        let end = position
        let start = position
        let first = true
        // Oversized line head: forward keeps the first bytes once; backward
        // keeps the two most recent (earliest-in-file) parts.
        let head: Buffer | undefined
        let headParts: Buffer[] = []
        while (!complete) {
          if ((!buffer.length || (newer ? position >= bufferEnd : position <= bufferStart)) && !await load()) break
          if (newer) {
            const local = position - bufferStart
            const newline = buffer.indexOf(10, local)
            const stop = newline < 0 ? buffer.length : newline
            const part = buffer.subarray(local, stop)
            bytes += part.length
            if (!oversized && bytes <= HISTORY_SEMANTIC_RECORD_BYTES) parts.push(part)
            else if (!oversized) {
              if (capture && !skipping) head = firstBytes([...parts, part], HISTORY_OVERSIZED_HEAD_BYTES)
              oversized = true; parts = []
            }
            position = bufferStart + stop + (newline < 0 ? 0 : 1)
            end = bufferStart + stop
            // A snapshot read treats its EOF as a line end. A follow read never
            // consumes a line the writer has not finished: it would be lost.
            complete = newline >= 0 || (!follow && position === cursor.size)
          } else {
            let local = position - bufferStart
            if (first && local > 0 && buffer[local - 1] === 10) { local--; position--; end-- }
            const newline = local > 0 ? buffer.lastIndexOf(10, local - 1) : -1
            const stop = newline + 1
            const part = buffer.subarray(stop, local)
            bytes += part.length
            if (!oversized && bytes <= HISTORY_SEMANTIC_RECORD_BYTES) parts.push(part)
            else if (!oversized) {
              // The part read last is the earliest in the line so far.
              if (capture && !skipping) headParts = parts.slice(-1)
              oversized = true; parts = []
            }
            if (capture && oversized && !skipping) headParts = [part, ...headParts.slice(0, 1)]
            position = bufferStart + stop
            start = position
            complete = newline >= 0 || position === 0
          }
          first = false
        }
        if (!complete) {
          // An oversized line is counted once and skipped, across requests when
          // the scan budget runs out inside it (`skipping` in the cursor).
          if (oversized) {
            if (!skipping) {
              omitted++
              skipAnchor = newer ? boundary : end
            }
            skipping = true
          }
          else {
            // Only a follow read that reached what is on disk stopped at the
            // writer's unfinished line; one out of scan budget has not reached the tail.
            stoppedAtPartialLine = follow && position >= readLimit
            position = boundary
          }
          break
        }
        if (oversized) {
          if (!skipping) {
            omitted++
            if (capture) {
              const lineHead = newer ? head : firstBytes(headParts, HISTORY_OVERSIZED_HEAD_BYTES)
              oversizedRecords.push({ byteStart: newer ? boundary : start, byteEnd: end, head: lineHead?.toString('utf8') ?? '' })
            }
          } else if (capture && skipAnchor !== undefined) {
            const byteStart = newer ? skipAnchor : start
            const byteEnd = newer ? end : skipAnchor
            if (byteEnd > byteStart) {
              oversizedRecords.push({ byteStart, byteEnd, head: '' })
            }
          }
          skipping = false
          skipAnchor = undefined
          continue
        }
        if (!bytes) continue
        const raw = parts.length === 1 ? parts[0]! : Buffer.concat(newer ? parts : parts.reverse(), bytes)
        let entry: Record<string, unknown>
        try { entry = JSON.parse(raw.toString('utf8')) } catch { omitted++; continue }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        // Page whole records instead of shortening display fields. Image data,
        // tool inputs and trailing reference envelopes must remain parseable.
        // A record above the ordinary page budget owns its page; the reader's
        // semantic record and scan limits still bound memory and I/O.
        const entryBytes = options.measure && !options.full ? options.measure(entry, bytes) : bytes
        const content = (entry.message as { content?: unknown } | undefined)?.content
        // Each assistant block/tool result may become a separate UI row. Stop
        // before the complete record instead of clipping rows behind a cursor.
        const rowCost = Array.isArray(content) ? Math.max(1, content.length) : 1
        const pageHasRows = entries.length > 0 || (remaining !== undefined && !anchor)
        if ((outputBytes + entryBytes > byteBudget || renderedRows + rowCost > rowBudget) && pageHasRows) { position = boundary; break }
        renderedRows += rowCost
        entries.push({ entry, byteStart: newer ? boundary : start, byteEnd: end })
        outputBytes += entryBytes
        if (++yieldCounter % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      }
      const after = await handle.stat({ bigint: true })
      if (after.ino !== stat.ino || after.size < stat.size || (after.size === stat.size && after.mtimeNs !== stat.mtimeNs)) throw new ApiError(409, 'Session history changed during read', 'HISTORY_CHANGED')
      const lower = newer ? cursor.offset : position
      const upper = newer ? position : cursor.offset
      const afterAnchors = await sourceFingerprints()
      if (sourceAnchors.prefix !== afterAnchors.prefix || sourceAnchors.tail !== afterAnchors.tail) throw new ApiError(409, 'Session history was rewritten during read', 'HISTORY_CHANGED')
      const encode = async (offset: number, direction: 'older' | 'newer', continuation = false) => Buffer.from(JSON.stringify({ ...cursor, follow: undefined, offset, direction, skipping: continuation, ...(continuation && skipAnchor !== undefined ? { skipAnchor } : { skipAnchor: undefined }), fingerprints: { ...sourceAnchors, boundary: await boundaryFingerprint(offset) } })).toString('base64url')
      const nextCursor = lower > 0 ? await encode(lower, 'older', !newer && skipping) : null
      const previousCursor = upper < cursor.size ? await encode(upper, 'newer', newer && skipping) : null
      // A follow cursor is its own snapshot: its size is the end of the last
      // complete line, so the next read validates exactly the bytes seen here.
      // Inside an oversized line it carries `skipping`, so the next read continues past it.
      const encodeTail = async (offset: number, continuation = false) => {
        const tailStart = Math.max(0, offset - 4096)
        const prefixFp = await fingerprintAt(0, offset, false)
        const tailFp = tailStart === 0 ? prefixFp : await fingerprintAt(tailStart, offset, false)
        return Buffer.from(JSON.stringify({
          version: 1, dev: cursor.dev, ino: cursor.ino, size: offset, mtime: current.mtime, offset,
          skipping: continuation, ...(continuation && skipAnchor !== undefined ? { skipAnchor } : {}), direction: 'newer', follow: true,
          fingerprints: {
            prefix: prefixFp,
            tail: tailFp,
            boundary: tailFp,
          },
        })).toString('base64url')
      }
      let tail: { tailCursor: string; tailComplete: boolean } | undefined
      if (follow) {
        tail = { tailCursor: await encodeTail(position, skipping), tailComplete: stoppedAtPartialLine || position >= readLimit }
      } else if (!full && upper === cursor.size) {
        const end = await lastLineEnd(handle, cursor.size, options.signal)
        if (end !== undefined) tail = { tailCursor: await encodeTail(end), tailComplete: true }
      }
      if (remaining) {
        remaining.bytes -= outputBytes
        remaining.rows -= renderedRows
        remaining.scan -= scannedBytes
      }
      const contentTruncated = entries.some(item => item.entry.bodyTruncated === true)
      return { entries: newer ? entries : entries.reverse(), page: {
        nextCursor, previousCursor,
        ...(tail ?? {}),
        hasMore: lower > 0, historyComplete: lower === 0 && upper === cursor.size && omitted === 0 && !contentTruncated,
        ...(contentTruncated ? { contentTruncated: true } : {}),
        sourceVersion, scannedBytes, omittedOversizedEntries: omitted,
      }, ...(capture ? { oversized: newer ? oversizedRecords : oversizedRecords.reverse() } : {}) }
    } finally { await handle.close() }
  })
}

/** End of the last complete line at or before `size`, looking back at most 64 KiB. */
async function lastLineEnd(handle: Awaited<ReturnType<typeof open>>, size: number, signal?: AbortSignal): Promise<number | undefined> {
  if (size === 0) return 0
  const start = Math.max(0, size - 64 * 1024)
  const bytes = Buffer.allocUnsafe(size - start)
  let read = 0
  while (read < bytes.length) {
    aborted(signal)
    const part = await handle.read(bytes, read, bytes.length - read, start + read)
    if (!part.bytesRead) throw new ApiError(409, 'History changed during read', 'HISTORY_CHANGED')
    read += part.bytesRead
  }
  const newline = bytes.lastIndexOf(10)
  return newline >= 0 ? start + newline + 1 : start === 0 ? 0 : undefined
}

/** Forward reducer source: never retain an unbounded JSONL line or source file. */
export async function streamBoundedHistory(filePath: string, onEntry: (entry: Record<string, unknown>, completeLine: boolean, byteStart: number) => void, signal?: AbortSignal, options: { startOffset?: number; endOffset?: number; onSkipped?: () => void; maxRecordBytes?: number } = {}): Promise<{ sourceVersion: string; omittedRecords: number; oversizedRecords: number; scannedBytes: number; nextOffset: number }> {
  const handle = await open(filePath, 'r')
  try {
    const stat = await handle.stat({ bigint: true })
    const size = Math.min(Number(stat.size), options.endOffset ?? Number(stat.size))
    const firstOffset = options.startOffset ?? 0
    let lineStart = firstOffset
    let nextOffset = firstOffset
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let parts: Buffer[] = []
    let length = 0
    let skipping = false
    let omittedRecords = 0
    let oversizedRecords = 0
    let lineYieldCounter = 0
    const flush = (completeLine = true, directSlice?: Buffer) => {
      if (skipping) { omittedRecords++; oversizedRecords++; options.onSkipped?.() }
      else if (directSlice ? directSlice.length > 0 : length > 0) {
        let entry: unknown
        try {
          const slice = directSlice ?? (parts.length === 1 ? parts[0]! : Buffer.concat(parts, length))
          entry = JSON.parse(slice.toString('utf8'))
        } catch { omittedRecords++; options.onSkipped?.() }
        // Consumer failures (limits, cancellation, I/O) must propagate. They
        // are not malformed JSON and must never become a successful snapshot.
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) onEntry(entry as Record<string, unknown>, completeLine, lineStart)
      }
      parts = []; length = 0; skipping = false
    }
    for (let offset = firstOffset; offset < size;) {
      aborted(signal)
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - offset), offset)
      if (!bytesRead) throw new ApiError(409, 'Session history changed during recovery', 'HISTORY_CHANGED')
      offset += bytesRead
      let start = 0
      while (start < bytesRead) {
        aborted(signal)
        const found = chunk.indexOf(10, start)
        const end = found >= 0 && found < bytesRead ? found : bytesRead
        const lineComplete = end < bytesRead
        if (!skipping) {
          const segLen = end - start
          length += segLen
          if (length > (options.maxRecordBytes ?? HISTORY_RECORD_BYTES)) { skipping = true; parts = [] }
          else if (lineComplete && parts.length === 0) {
            flush(true, chunk.subarray(start, end))
            start = end + 1
            lineStart = offset - bytesRead + end + 1
            nextOffset = lineStart
            if (++lineYieldCounter % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve))
            continue
          } else {
            parts.push(Buffer.from(chunk.subarray(start, end)))
          }
        }
        start = end + 1
        if (lineComplete) {
          flush()
          lineStart = offset - bytesRead + end + 1
          nextOffset = lineStart
          if (++lineYieldCounter % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve))
        }
      }
    }
    if (length || skipping) flush(false)
    const after = await handle.stat({ bigint: true })
    if (after.size < stat.size || (after.size === stat.size && after.mtimeNs !== stat.mtimeNs)) throw new ApiError(409, 'Session changed during recovery; retry', 'HISTORY_CHANGED')
    return { sourceVersion: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`, omittedRecords, oversizedRecords, scannedBytes: size - firstOffset, nextOffset }
  } finally { await handle.close() }
}

type OversizedChunkCursor = {
  version: 1
  byteStart: number
  byteEnd: number
  rawPos: number
  offset: number
  sourceVersion: string
  group?: number
}

function encodeOversizedChunkCursor(cursor: OversizedChunkCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeOversizedChunkCursor(raw: string): OversizedChunkCursor {
  try {
    if (raw.length > 2048) throw new Error('long cursor')
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as OversizedChunkCursor
    if (
      parsed.version !== 1 ||
      !Number.isSafeInteger(parsed.byteStart) || parsed.byteStart < 0 ||
      !Number.isSafeInteger(parsed.byteEnd) || parsed.byteEnd <= parsed.byteStart ||
      !Number.isSafeInteger(parsed.rawPos) || parsed.rawPos < parsed.byteStart || parsed.rawPos > parsed.byteEnd ||
      !Number.isSafeInteger(parsed.offset) || parsed.offset < 0 ||
      typeof parsed.sourceVersion !== 'string' || !parsed.sourceVersion ||
      (parsed.group !== undefined && (!Number.isSafeInteger(parsed.group) || parsed.group < 0))
    ) throw new Error('invalid cursor')
    return parsed
  } catch {
    throw ApiError.badRequest('Invalid oversized record cursor')
  }
}

function trimUtf8End(buffer: Buffer): Buffer {
  let end = buffer.length
  if (end === 0) return buffer
  // Inspect up to the last 3 bytes for an incomplete UTF-8 sequence.
  let i = end - 1
  let continuations = 0
  while (i >= Math.max(0, end - 4) && (buffer[i]! & 0xc0) === 0x80) {
    continuations++
    i--
  }
  if (i < 0) return buffer.subarray(0, 0)
  const lead = buffer[i]!
  let expected = 1
  if (lead < 0x80) expected = 1
  else if ((lead & 0xe0) === 0xc0) expected = 2
  else if ((lead & 0xf0) === 0xe0) expected = 3
  else if ((lead & 0xf8) === 0xf0) expected = 4
  else return buffer.subarray(0, i)
  if (continuations + 1 < expected) return buffer.subarray(0, i)
  return buffer
}

function trimUtf8Start(buffer: Buffer): Buffer {
  let start = 0
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++
  return buffer.subarray(start)
}

async function readExactRange(
  handle: Awaited<ReturnType<typeof open>>,
  start: number,
  length: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0)
  const buf = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    aborted(signal)
    const part = await handle.read(buf, total, length - total, start + total)
    if (!part.bytesRead) throw new ApiError(409, 'Session history changed during read', 'HISTORY_CHANGED')
    total += part.bytesRead
  }
  return buf
}

async function validateLineBounds(
  handle: Awaited<ReturnType<typeof open>>,
  fileSize: number,
  byteStart: number,
  byteEnd: number,
  signal?: AbortSignal,
): Promise<void> {
  if (!Number.isSafeInteger(byteStart) || !Number.isSafeInteger(byteEnd) || byteStart < 0 || byteEnd <= byteStart || byteEnd > fileSize) {
    throw ApiError.notFound('Oversized history record not found')
  }
  if (byteStart > 0) {
    const prev = await readExactRange(handle, byteStart - 1, 1, signal)
    if (prev[0] !== 10) throw ApiError.notFound('Oversized history record boundary mismatch')
  }
  if (byteEnd < fileSize) {
    const next = await readExactRange(handle, byteEnd, 1, signal)
    if (next[0] !== 10 && next[0] !== 13) throw ApiError.notFound('Oversized history record boundary mismatch')
  }
}

const METADATA_ONLY_KEYS = new Set([
  'uuid', 'parentUuid', 'type', 'role', 'timestamp', 'cwd', 'sessionId',
  'tool_use_id', 'id', 'name', 'version', 'gitBranch', 'slug', 'requestId',
  'media_type', 'data', 'signature', 'subtype', 'source',
])

type TextRange = { start: number; end: number }
type Payload = { toolUseId?: string; ranges: TextRange[] }
type RecordLayout = {
  metadata: Pick<OversizedRecordSummary, 'uuid' | 'type' | 'timestamp'>
  payloads: Payload[]
}
type Visibility = (
  entry: Record<string, unknown>,
  context: { filePath: string; sourceVersion: string; byteStart: number; signal?: AbortSignal },
) => Promise<boolean>

// Remember offsets only, never transcript bodies. Reuse across chunks only for
// the exact same file version and projection. Appends invalidate the cache.
const MAX_RECORD_LAYOUT_CACHE = 8
const recordLayoutCache = new Map<string, { visible?: Visibility; layout: RecordLayout }>()

/** Clear cached oversized-record UTF-8/JSON layout summaries during idle trims. */
export function clearRecordLayoutCache(): void {
  recordLayoutCache.clear()
}

function isHexDigitByte(b: number): boolean {
  return (b >= 48 && b <= 57) || (b >= 65 && b <= 70) || (b >= 97 && b <= 102)
}

function isSimpleEscapeByte(b: number): boolean {
  return b === 34 || b === 92 || b === 47 || b === 98 || b === 102 || b === 110 || b === 114 || b === 116
}

async function inspectRecord(
  handle: Awaited<ReturnType<typeof open>>,
  filePath: string,
  version: string,
  byteStart: number,
  byteEnd: number,
  visible?: Visibility,
  signal?: AbortSignal,
): Promise<RecordLayout> {
  const key = JSON.stringify([filePath, version, byteStart, byteEnd])
  const cachedLayout = recordLayoutCache.get(key)
  if (cachedLayout && cachedLayout.visible === visible) {
    recordLayoutCache.delete(key)
    recordLayoutCache.set(key, cachedLayout)
    return cachedLayout.layout
  }

  // Substitute numbered string tokens, including keys, then let JSON.parse
  // resolve the structure. Keep a short projection for transcript filters and
  // original byte ranges for streaming. Flags/IDs can follow arbitrarily long
  // strings and neither key order nor strings resembling JSON affect paths.
  const tokens: Array<TextRange & { value: string }> = []
  const invalid = () => new ApiError(422, 'Invalid oversized history record', 'INVALID_HISTORY_RECORD')
  let skeleton = ''
  let start = -1
  let escaped = false
  let unicodeDigits = 0
  let preview = ''
  let previewEnd = 0
  let previewBytes = 0
  for (let pos = byteStart; pos < byteEnd; pos += 65536) {
    const bytes = await readExactRange(handle, pos, Math.min(65536, byteEnd - pos), signal)
    const len = bytes.length
    for (let i = 0; i < len; i++) {
      const b = bytes[i]!
      if (start < 0) {
        if (b === 34) {
          start = pos + i + 1
          preview = ''
          previewEnd = 0
        } else {
          if (b === 10 || skeleton.length >= HISTORY_RECORD_BYTES) throw invalid()
          skeleton += String.fromCharCode(b)
        }
        continue
      }
      // Fast interior scan once preview cap (4096) is already filled: avoid
      // per-byte String.fromCharCode and RegExp overhead across 10-50 MiB strings.
      if (!escaped && !unicodeDigits && preview.length >= 4096) {
        while (i < len) {
          const c = bytes[i]!
          if (c < 32) throw invalid()
          if (c === 34 || c === 92) break
          i++
        }
        if (i >= len) break
        const stopByte = bytes[i]!
        if (stopByte === 92) {
          escaped = true
          continue
        }
        const end = pos + i
        const prefix = trimUtf8End(Buffer.from(preview.slice(0, previewEnd), 'latin1')).toString('utf8')
        previewBytes += preview.length
        if (tokens.length >= 16384 || previewBytes > HISTORY_SEMANTIC_RECORD_BYTES) throw invalid()
        tokens.push({ start, end, value: JSON.parse('"' + prefix + '"') })
        skeleton += '"' + (tokens.length - 1) + '"'
        start = -1
        continue
      }
      if (!escaped && !unicodeDigits && b === 34) {
        const end = pos + i
        const prefix = trimUtf8End(Buffer.from(preview.slice(0, previewEnd), 'latin1')).toString('utf8')
        previewBytes += preview.length
        if (tokens.length >= 16384 || previewBytes > HISTORY_SEMANTIC_RECORD_BYTES) throw invalid()
        tokens.push({ start, end, value: JSON.parse('"' + prefix + '"') })
        skeleton += '"' + (tokens.length - 1) + '"'
        start = -1
      } else {
        if (b < 32) throw invalid()
        if (unicodeDigits) {
          if (!isHexDigitByte(b)) throw invalid()
          unicodeDigits--
        } else if (escaped) {
          if (b === 117) unicodeDigits = 4
          else if (!isSimpleEscapeByte(b)) throw invalid()
          escaped = false
        } else escaped = b === 92
        if (preview.length < 4096) {
          preview += String.fromCharCode(b)
          if (!escaped && !unicodeDigits) previewEnd = preview.length
        }
      }
    }
  }
  if (start !== -1) throw invalid()

  const spans = new WeakMap<object, Map<string, TextRange>>()
  function restore(node: unknown, depth = 0): unknown {
    if (depth > 128) throw invalid()
    if (typeof node === 'string') return tokens[Number(node)]!.value
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(child => restore(child, depth + 1))
    const result: Record<string, unknown> = Object.create(null)
    const ranges = new Map<string, TextRange>()
    for (const [index, child] of Object.entries(node)) {
      const field = tokens[Number(index)]!.value
      result[field] = restore(child, depth + 1)
      if (typeof child === 'string') {
        const { start, end } = tokens[Number(child)]!
        ranges.set(field, { start, end })
      } else ranges.delete(field)
    }
    spans.set(result, ranges)
    return result
  }

  let parsed: unknown
  try { parsed = JSON.parse(skeleton) } catch { throw invalid() }
  const entry = restore(parsed) as Record<string, unknown>
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid()
  // Some visibility predicates match a closing tag or parse a collaboration
  // envelope. Keep its end too, without materializing a large string.
  if (visible && entry.message && typeof entry.message === 'object') {
    const message = entry.message as Record<string, unknown>
    const range = spans.get(message)?.get('content')
    if (range && range.end - range.start > 4096) {
      const tail = await readExactRange(handle, range.end - 1024, 1024, signal)
      message.content = String(message.content) + unescapeJsonPreviewTail(trimUtf8Start(tail).toString('utf8'))
    }
  }
  const allowed = visible
    ? await visible(entry, { filePath, sourceVersion: version, byteStart, signal })
    : !entry.isMeta
  if (!allowed) return { metadata: {}, payloads: [] }

  const payloads: Payload[] = []
  const asString = (value: unknown) => typeof value === 'string' ? value : undefined
  function collect(node: unknown, toolUseId?: string): void {
    if (Array.isArray(node)) {
      for (const child of node) collect(child, toolUseId)
      return
    }
    if (!node || typeof node !== 'object') return
    const block = node as Record<string, unknown>
    const owner = asString(block.tool_use_id) ?? toolUseId
    for (const field of ['content', 'text', 'thinking', 'stdout', 'stderr', 'output']) {
      const range = spans.get(block)?.get(field)
      if (range) {
        let payload = payloads.find(item => item.toolUseId === owner)
        if (!payload) {
          payload = { toolUseId: owner, ranges: [] }
          payloads.push(payload)
        }
        payload.ranges.push(range)
      } else if (field === 'content') collect(block.content, owner)
    }
  }
  collect(entry.message ?? entry, asString(entry.tool_use_id))
  if (!entry.message && !payloads.length) {
    // Legacy custom records without a message may carry one nonstandard field.
    const longest = [...(spans.get(entry) ?? [])]
      .filter(([field]) => !METADATA_ONLY_KEYS.has(field))
      .map(([, range]) => range)
      .sort((a, b) => (b.end - b.start) - (a.end - a.start))[0]
    if (longest) payloads.push({ ranges: [longest] })
  }
  if (payloads.length > HISTORY_PAGE_RECORDS) throw invalid()
  const metadata = {
    uuid: asString(entry.uuid),
    type: asString(entry.type),
    timestamp: asString(entry.timestamp),
  }
  const layout = { metadata, payloads }
  recordLayoutCache.delete(key)
  recordLayoutCache.set(key, { visible, layout })
  while (recordLayoutCache.size > MAX_RECORD_LAYOUT_CACHE) {
    const oldest = recordLayoutCache.keys().next()
    if (oldest.done) break
    recordLayoutCache.delete(oldest.value)
  }
  return layout
}

/**
 * Stream-decode one or more JSON payload string values starting at `rawPos`
 * (inside the opening `"`) within `[byteStart, byteEnd)` in bounded memory.
 * Hitting a closing quote advances to any
 * subsequent text block for this tool (e.g. multi-block `tool_result.content`),
 * emitting UTF-8 codepoint-aligned chunks in O(N) total time and O(chunk) memory.
 */
const ESC_QUOTE_BUF = Buffer.from('"')
const ESC_BACKSLASH_BUF = Buffer.from('\\')
const ESC_SLASH_BUF = Buffer.from('/')
const ESC_BS_BUF = Buffer.from('\b')
const ESC_FF_BUF = Buffer.from('\f')
const ESC_LF_BUF = Buffer.from('\n')
const ESC_CR_BUF = Buffer.from('\r')
const ESC_TAB_BUF = Buffer.from('\t')

function utf8Width(lead: number): number {
  if ((lead & 0xe0) === 0xc0) return 2
  if ((lead & 0xf0) === 0xe0) return 3
  if ((lead & 0xf8) === 0xf0) return 4
  return 1
}

async function decodeJsonStringChunk(
  handle: Awaited<ReturnType<typeof open>>,
  options: {
    byteEnd: number
    startRawPos: number
    startDecodedOffset: number
    targetOffset: number
    maxLength: number
    ranges: TextRange[]
    signal?: AbortSignal
  },
): Promise<{ chunk: string; chunkBytes: number; hasMore: boolean; nextOffset: number | null; nextRawPos: number | null }> {
  const { byteEnd, targetOffset, maxLength, ranges, signal } = options
  const BUF_SIZE = 64 * 1024
  let buf = Buffer.alloc(0)
  let bufFileStart = options.startRawPos
  let cursor = 0 // index within buf
  let decodedOffset = options.startDecodedOffset
  // One output buffer per page. Even a one-byte request must make progress
  // when the next code point is wider than the requested page.
  const output = Buffer.allocUnsafe(Math.max(4, maxLength))
  let outBytes = 0
  const finish = (nextRawPos: number | null) => ({
    chunk: output.toString('utf8', 0, outBytes),
    chunkBytes: outBytes,
    hasMore: nextRawPos !== null,
    nextOffset: nextRawPos === null ? null : decodedOffset,
    nextRawPos,
  })

  const seekTo = (filePos: number) => {
    buf = Buffer.alloc(0)
    bufFileStart = filePos
    cursor = 0
  }

  const ensureBytes = async (needed: number): Promise<boolean> => {
    while (buf.length - cursor < needed) {
      const nextReadPos = bufFileStart + buf.length
      if (nextReadPos >= byteEnd) return buf.length - cursor >= needed
      aborted(signal)
      const remaining = buf.subarray(cursor)
      const toRead = Math.min(BUF_SIZE, byteEnd - nextReadPos)
      const fresh = Buffer.allocUnsafe(remaining.length + toRead)
      if (remaining.length > 0) remaining.copy(fresh, 0)
      let got = 0
      while (got < toRead) {
        aborted(signal)
        const part = await handle.read(fresh, remaining.length + got, toRead - got, nextReadPos + got)
        if (!part.bytesRead) throw new ApiError(409, 'Session history changed during read', 'HISTORY_CHANGED')
        got += part.bytesRead
      }
      bufFileStart += cursor
      buf = fresh.subarray(0, remaining.length + got)
      cursor = 0
    }
    return true
  }

  let segment = ranges.findIndex(range => options.startRawPos >= range.start && options.startRawPos <= range.end)
  if (segment < 0) throw ApiError.badRequest('Invalid oversized record position')
  const findNextSegment = (afterClosingQuotePos: number): number | null => {
    if (afterClosingQuotePos !== ranges[segment]!.end + 1) throw ApiError.badRequest('Invalid oversized record boundary')
    return ranges[++segment]?.start ?? null
  }

  const finishAtCapacity = async () => {
    if (cursor === buf.length && !(await ensureBytes(1))) return finish(null)
    return finish(buf[cursor] === 0x22
      ? findNextSegment(bufFileStart + cursor + 1)
      : bufFileStart + cursor)
  }

  const parseHex4 = (offset: number): number | null => {
    let val = 0
    for (let i = 0; i < 4; i++) {
      const c = buf[offset + i]!
      let d: number
      if (c >= 0x30 && c <= 0x39) d = c - 0x30
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10
      else return null
      val = (val << 4) | d
    }
    return val
  }

  let yieldCount = 0
  while (true) {
    if (cursor === buf.length && !(await ensureBytes(1))) {
      break
    }
    const b = buf[cursor]!
    if (b === 0x22) { // closing '"'
      const nextSeg = findNextSegment(bufFileStart + cursor + 1)
      if (nextSeg !== null) {
        seekTo(nextSeg)
        continue
      }
      return finish(null)
    }

    // Copy contiguous UTF-8 runs, including non-ASCII text, without a promise
    // and Buffer per character. A direct seek rounds up to the next complete
    // character, whereas the end of a page rounds down.
    if (b !== 0x5c) {
      // A refill can move cursor back to zero. Compute the run limits after it.
      if (b >= 0x80 && cursor + utf8Width(b) > buf.length && !(await ensureBytes(utf8Width(b)))) {
        throw new ApiError(422, 'Truncated UTF-8 in oversized history record', 'INVALID_HISTORY_RECORD')
      }
      const skipping = decodedOffset < targetOffset
      const budget = skipping ? targetOffset - decodedOffset : maxLength - outBytes
      const limit = Math.min(buf.length, cursor + budget)
      let end = cursor
      // Search a fresh page once. Do not rescan the remaining buffer for
      // every escape in JSON-heavy output. UTF-8 cannot contain either byte
      // inside a multibyte sequence.
      if (!skipping && cursor === 0 && limit >= 256) {
        const run = buf.subarray(0, limit)
        if (!run.includes(0x5c) && !run.includes(0x22)) {
          const complete = trimUtf8End(run)
          if (isUtf8(complete)) end = complete.length
        }
      }
      while (end < limit) {
        const lead = buf[end]!
        if (lead === 0x22 || lead === 0x5c) break
        if (lead < 0x80) {
          end++
          continue
        }
        const width = utf8Width(lead)
        if (end + width > buf.length) break
        if (!skipping && end + width > limit && (outBytes > 0 || end > cursor)) break
        end += width
      }
      if (end === cursor) return finishAtCapacity()
      if (!skipping) outBytes += buf.copy(output, outBytes, cursor, end)
      decodedOffset += end - cursor
      cursor = end
      if (outBytes >= maxLength) return finishAtCapacity()
      if (++yieldCount % 128 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      continue
    }

    const atomRawStart = bufFileStart + cursor
    let atomUtf8: Buffer
    let atomRawLen: number

    // JSON escape sequence
    if (cursor + 2 > buf.length && !(await ensureBytes(2))) throw new ApiError(422, 'Truncated escape in oversized history record', 'INVALID_HISTORY_RECORD')
    const esc = buf[cursor + 1]!
    if (esc === 0x22) { atomUtf8 = ESC_QUOTE_BUF; atomRawLen = 2 }
    else if (esc === 0x5c) { atomUtf8 = ESC_BACKSLASH_BUF; atomRawLen = 2 }
    else if (esc === 0x2f) { atomUtf8 = ESC_SLASH_BUF; atomRawLen = 2 }
    else if (esc === 0x62) { atomUtf8 = ESC_BS_BUF; atomRawLen = 2 }
    else if (esc === 0x66) { atomUtf8 = ESC_FF_BUF; atomRawLen = 2 }
    else if (esc === 0x6e) { atomUtf8 = ESC_LF_BUF; atomRawLen = 2 }
    else if (esc === 0x72) { atomUtf8 = ESC_CR_BUF; atomRawLen = 2 }
    else if (esc === 0x74) { atomUtf8 = ESC_TAB_BUF; atomRawLen = 2 }
    else if (esc === 0x75) { // \uXXXX (possibly surrogate pair)
      if (!(await ensureBytes(6))) throw new ApiError(422, 'Truncated unicode escape in oversized history record', 'INVALID_HISTORY_RECORD')
      const codeUnit = parseHex4(cursor + 2)
      if (codeUnit === null) throw new ApiError(422, 'Invalid unicode escape in oversized history record', 'INVALID_HISTORY_RECORD')
      if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && (await ensureBytes(12)) && buf[cursor + 6] === 0x5c && buf[cursor + 7] === 0x75) {
        const lowUnit = parseHex4(cursor + 8)
        if (lowUnit !== null && lowUnit >= 0xdc00 && lowUnit <= 0xdfff) {
          const codePoint = 0x10000 + ((codeUnit - 0xd800) << 10) + (lowUnit - 0xdc00)
          atomUtf8 = Buffer.from(String.fromCodePoint(codePoint), 'utf8')
          atomRawLen = 12
        } else {
          atomUtf8 = Buffer.from(String.fromCharCode(codeUnit), 'utf8')
          atomRawLen = 6
        }
      } else {
        atomUtf8 = Buffer.from(String.fromCharCode(codeUnit), 'utf8')
        atomRawLen = 6
      }
    } else {
      throw new ApiError(422, 'Invalid escape sequence in oversized history record', 'INVALID_HISTORY_RECORD')
    }

    if (decodedOffset < targetOffset) {
      decodedOffset += atomUtf8.length
      cursor += atomRawLen
      continue
    }
    if (outBytes + atomUtf8.length > maxLength && outBytes > 0) {
      return finish(atomRawStart)
    }
    atomUtf8.copy(output, outBytes)
    outBytes += atomUtf8.length
    decodedOffset += atomUtf8.length
    cursor += atomRawLen
    if (outBytes >= maxLength) {
      return finishAtCapacity()
    }
  }

  return finish(null)
}

function unescapeJsonPreviewTail(rawTail: string): string {
  // Trim any dangling leading half-escape (e.g. "n" after an omitted backslash, or stray trailing "\")
  let candidate = rawTail
  // Drop any partial escape sequence at the very beginning (up to 6 chars after an unmatched backslash or partial \uXXXX)
  const firstSafe = candidate.indexOf('\n')
  if (firstSafe >= 0 && firstSafe < 16) candidate = candidate.slice(firstSafe + 1)
  candidate = candidate.replace(/^[^"\\]{0,5}(?=\\)/, '')
  if (candidate.startsWith('\\')) {
    const afterEscape = /^\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])/.exec(candidate)
    if (!afterEscape) candidate = candidate.slice(1)
  }
  // Safely unescape standard JSON sequences without throwing on any truncated edge
  return candidate.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (_m, hex: string | undefined, ch: string | undefined) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16))
    switch (ch) {
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      case 'b': return '\b'
      case 'f': return '\f'
      case '"': return '"'
      case '\\': return '\\'
      case '/': return '/'
      default: return ch ?? ''
    }
  })
}

export async function summarizeOversizedHistoryRecords(
  filePath: string,
  record: OversizedHistoryRecord,
  signal?: AbortSignal,
  visible?: Visibility,
): Promise<OversizedRecordSummary[]> {
  const handle = await open(filePath, 'r')
  try {
    aborted(signal)
    const stat = await handle.stat({ bigint: true })
    const sourceVersion = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
    const { byteStart, byteEnd } = record
    await validateLineBounds(handle, Number(stat.size), byteStart, byteEnd, signal)
    const { metadata, payloads } = await withHistoryReadBudget(signal, () =>
      inspectRecord(handle, filePath, sourceVersion, byteStart, byteEnd, visible, signal),
    )
    const summaries: OversizedRecordSummary[] = []
    for (const [group, { toolUseId, ranges }] of payloads.entries()) {
      const rawPos = ranges[0]!.start
      const head = await decodeJsonStringChunk(handle, {
        byteEnd,
        startRawPos: rawPos,
        startDecodedOffset: 0,
        targetOffset: 0,
        maxLength: 2048,
        ranges,
        signal,
      })
      const last = ranges[ranges.length - 1]!
      const tailReadLen = Math.min(2048, last.end - last.start)
      const tailBytes = await readExactRange(handle, last.end - tailReadLen, tailReadLen, signal)
      const tailPreview = last.end - last.start === tailReadLen
        ? (JSON.parse('"' + tailBytes.toString('utf8') + '"') as string).slice(-1024)
        : unescapeJsonPreviewTail(trimUtf8Start(tailBytes).toString('utf8')).slice(-1024)
      summaries.push({
        byteStart,
        byteEnd,
        lineBytes: byteEnd - byteStart,
        ...metadata,
        toolUseId,
        ...(payloads.length > 1 ? {
          initialCursor: encodeOversizedChunkCursor({ version: 1, byteStart, byteEnd, group, rawPos, offset: 0, sourceVersion }),
        } : {}),
        headPreview: head.chunk,
        tailPreview,
      })
    }
    return summaries
  } catch (error) {
    // Corrupt lines stay counted as omitted. Do not expose an unverified
    // locator, and do not make neighboring messages unreadable.
    if (error instanceof ApiError && error.code === 'INVALID_HISTORY_RECORD') return []
    throw error
  } finally {
    await handle.close()
  }
}

export async function summarizeOversizedHistoryRecord(
  filePath: string,
  record: OversizedHistoryRecord,
  signal?: AbortSignal,
): Promise<OversizedRecordSummary> {
  const [first] = await summarizeOversizedHistoryRecords(filePath, record, signal)
  if (!first) throw ApiError.notFound('Oversized history record not found')
  return first
}

export async function readOversizedHistoryRecordChunk(
  filePath: string,
  options: {
    byteStart?: number
    byteEnd?: number
    offset?: number
    length?: number
    cursor?: string
    sourceVersion?: string
    visible?: Visibility
    signal?: AbortSignal
  },
): Promise<OversizedRecordChunk> {
  const parsedCursor = options.cursor ? decodeOversizedChunkCursor(options.cursor) : null
  const byteStart = parsedCursor ? parsedCursor.byteStart : options.byteStart
  const byteEnd = parsedCursor ? parsedCursor.byteEnd : options.byteEnd
  if (byteStart === undefined || byteEnd === undefined) {
    throw ApiError.badRequest('Either cursor or byteStart and byteEnd are required')
  }
  const offset = parsedCursor ? parsedCursor.offset : (options.offset ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw ApiError.badRequest('Invalid oversized record offset')
  }
  const requestedLength = options.length ?? HISTORY_OVERSIZED_CHUNK_DEFAULT_BYTES
  if (!Number.isFinite(requestedLength) || requestedLength < 1) {
    throw ApiError.badRequest('Invalid oversized record length')
  }
  const maxLength = Math.min(HISTORY_OVERSIZED_CHUNK_MAX_BYTES, Math.floor(requestedLength))

  return withHistoryReadBudget(options.signal, async () => {
    const handle = await open(filePath, 'r')
    try {
      aborted(options.signal)
      const stat = await handle.stat({ bigint: true })
      const fileSize = Number(stat.size)
      const currentVersion = `${stat.dev}:${stat.ino}:${fileSize}:${stat.mtimeNs}`
      const expectedVersion = parsedCursor?.sourceVersion ?? options.sourceVersion
      if (expectedVersion) {
        const [dev, ino, prevSizeStr, prevMtime] = expectedVersion.split(':')
        const prevSize = Number(prevSizeStr)
        if (dev !== String(stat.dev) || ino !== String(stat.ino) || fileSize < prevSize || (fileSize === prevSize && prevMtime !== String(stat.mtimeNs))) {
          throw new ApiError(409, 'Session history changed; reload the page', 'HISTORY_CHANGED')
        }
      }
      await validateLineBounds(handle, fileSize, byteStart, byteEnd, options.signal)
      const lineBytes = byteEnd - byteStart
      const { metadata, payloads } = await inspectRecord(handle, filePath, currentVersion, byteStart, byteEnd, options.visible, options.signal)
      const group = parsedCursor?.group ?? 0
      const payload = payloads[group]
      if (!payload) throw ApiError.notFound('Oversized record has no expandable text payload')

      const decoded = await decodeJsonStringChunk(handle, {
        byteEnd,
        startRawPos: parsedCursor?.rawPos ?? payload.ranges[0]!.start,
        startDecodedOffset: parsedCursor ? parsedCursor.offset : 0,
        targetOffset: offset,
        maxLength,
        ranges: payload.ranges,
        signal: options.signal,
      })

      const after = await handle.stat({ bigint: true })
      if (after.ino !== stat.ino || after.size < stat.size || (after.size === stat.size && after.mtimeNs !== stat.mtimeNs)) {
        throw new ApiError(409, 'Session history changed during read', 'HISTORY_CHANGED')
      }

      const nextCursor = decoded.hasMore && decoded.nextRawPos !== null && decoded.nextOffset !== null
        ? encodeOversizedChunkCursor({
            version: 1,
            byteStart,
            byteEnd,
            rawPos: decoded.nextRawPos,
            offset: decoded.nextOffset,
            sourceVersion: expectedVersion ?? currentVersion,
            group,
          })
        : null

      return {
        byteStart,
        byteEnd,
        lineBytes,
        sourceVersion: expectedVersion ?? currentVersion,
        offset,
        chunk: decoded.chunk,
        chunkBytes: decoded.chunkBytes,
        hasMore: decoded.hasMore,
        nextOffset: decoded.nextOffset,
        nextCursor,
        ...metadata,
        toolUseId: payload.toolUseId,
      }
    } finally {
      await handle.close()
    }
  }, 'page')
}
