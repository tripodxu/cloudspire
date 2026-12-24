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

export async function readBoundedHistoryPage(filePath: string, options: {
  cursor?: string; limit?: number; signal?: AbortSignal; full?: boolean; budget?: HistoryPageBudget
  /** Report complete oversized records (with a bounded line head) in `oversized`. */
  captureOversized?: boolean
  /** Page-path byte cost of one parsed record; defaults to its serialized length. */
  measure?: (entry: Record<string, unknown>) => number
} = {}): Promise<{ entries: BoundedHistoryEntry[]; page: HistoryPageInfo; oversized?: OversizedHistoryRecord[] }> {
  if (options.limit !== undefined && (!Number.isFinite(options.limit) || options.limit < 1)) throw new ApiError(400, 'History limit must be a positive finite number', 'INVALID_HISTORY_LIMIT')
  const full = options.full === true
  return withHistoryReadBudget(options.signal, async () => {
    const handle = await open(filePath, 'r')
    try {
      aborted(options.signal)
      const stat = await handle.stat({ bigint: true })
      const current = { dev: String(stat.dev), ino: String(stat.ino), size: Number(stat.size), mtime: String(stat.mtimeNs) }
      const cursor: Cursor = options.cursor ? decodeCursor(options.cursor) : { version: 1, ...current, offset: current.size, skipping: false }
      if (cursor.dev !== current.dev || cursor.ino !== current.ino || current.size < cursor.size || (current.size === cursor.size && current.mtime !== cursor.mtime)) throw new ApiError(409, 'Session history changed; reload the newest page', 'HISTORY_CHANGED')
      let scannedBytes = 0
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
      const byteBudget = options.full ? HISTORY_FULL_BYTES : clampBudget(budget?.bytes, HISTORY_PAGE_BYTES, HISTORY_PAGE_BUDGET_MAX.bytes)
      const rowBudget = options.full ? HISTORY_FULL_ROWS : clampBudget(budget?.rows, HISTORY_PAGE_ROWS, HISTORY_PAGE_BUDGET_MAX.rows)
      const scanBudget = options.full ? HISTORY_FULL_SCAN_BYTES : HISTORY_SCAN_BYTES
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
        const entryBytes = options.measure && !options.full ? options.measure(entry) : Buffer.byteLength(JSON.stringify(entry))
        const content = (entry.message as { content?: unknown } | undefined)?.content
        // Each assistant block/tool result may become a separate UI row. Stop
        // before the complete record instead of clipping rows behind a cursor.
        const rowCost = Array.isArray(content) ? Math.max(1, content.length) : 1
        if ((outputBytes + entryBytes > byteBudget || renderedRows + rowCost > rowBudget) && entries.length) { position = boundary; break }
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
      const encodeTail = async (offset: number, continuation = false) => Buffer.from(JSON.stringify({
        version: 1, dev: cursor.dev, ino: cursor.ino, size: offset, mtime: current.mtime, offset,
        skipping: continuation, ...(continuation && skipAnchor !== undefined ? { skipAnchor } : {}), direction: 'newer', follow: true,
        fingerprints: {
          prefix: await fingerprintAt(0, offset, false),
          tail: await fingerprintAt(Math.max(0, offset - 4096), offset, false),
          boundary: await fingerprintAt(Math.max(0, offset - 4096), offset, false),
        },
      })).toString('base64url')
      let tail: { tailCursor: string; tailComplete: boolean } | undefined
      if (follow) {
        tail = { tailCursor: await encodeTail(position, skipping), tailComplete: stoppedAtPartialLine || position >= readLimit }
      } else if (!full && upper === cursor.size) {
        const end = await lastLineEnd(handle, cursor.size, options.signal)
        if (end !== undefined) tail = { tailCursor: await encodeTail(end), tailComplete: true }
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
    const flush = (completeLine = true) => {
      if (skipping) { omittedRecords++; oversizedRecords++; options.onSkipped?.() }
      else if (length) {
        let entry: unknown
        try {
          entry = JSON.parse((parts.length === 1 ? parts[0]! : Buffer.concat(parts, length)).toString('utf8'))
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
        if (!skipping) {
          length += end - start
          if (length > (options.maxRecordBytes ?? HISTORY_RECORD_BYTES)) { skipping = true; parts = [] }
          else parts.push(Buffer.from(chunk.subarray(start, end)))
        }
        start = end + 1
        if (end < bytesRead) {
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
  mode?: 'payload' | 'fallback'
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
      (parsed.mode !== undefined && parsed.mode !== 'payload' && parsed.mode !== 'fallback')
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

function extractHeadMetadata(headText: string): { uuid?: string; type?: string; timestamp?: string; toolUseId?: string } {
  const matchString = (key: string): string | undefined => {
    const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\]){1,512})"`)
    const match = pattern.exec(headText)
    if (!match) return undefined
    try { return JSON.parse(`"${match[1]}"`) as string } catch { return undefined }
  }
  return {
    ...(matchString('uuid') ? { uuid: matchString('uuid') } : {}),
    ...(matchString('type') ? { type: matchString('type') } : {}),
    ...(matchString('timestamp') ? { timestamp: matchString('timestamp') } : {}),
    ...(matchString('tool_use_id') ? { toolUseId: matchString('tool_use_id') } : {}),
  }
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

const PAYLOAD_TEXT_KEYS = new Set(['text', 'content', 'stdout', 'stderr', 'output', 'thinking'])
const METADATA_ONLY_KEYS = new Set([
  'uuid', 'parentUuid', 'type', 'role', 'timestamp', 'cwd', 'sessionId',
  'tool_use_id', 'id', 'name', 'version', 'gitBranch', 'slug', 'requestId',
  'media_type', 'data', 'signature', 'subtype', 'source',
])

/**
 * Scan forward from `scanStart` within `[scanStart, byteEnd)` in bounded 64 KiB
 * buffers to locate the file byte offset right after the opening `"` of the
 * next payload text string value (e.g., `"text":"..."`, `"content":"..."`,
 * `"stdout":"..."`, `"stderr":"..."`, `"output":"..."`, `"thinking":"..."`).
 * Stops before a trailing top-level `"toolUseResult"` sibling when `stopAtToolUseResult`
 * is true so duplicate tool output mirrors are not streamed twice.
 */
async function findNextPayloadStringStart(
  handle: Awaited<ReturnType<typeof open>>,
  scanStart: number,
  byteEnd: number,
  options: { stopAtToolUseResult: boolean; signal?: AbortSignal },
): Promise<number | null> {
  const BUF_SIZE = 64 * 1024
  let buf = Buffer.alloc(0)
  let bufFileStart = scanStart
  let cursor = 0

  const ensureBytes = async (needed: number): Promise<boolean> => {
    while (buf.length - cursor < needed) {
      const nextReadPos = bufFileStart + buf.length
      if (nextReadPos >= byteEnd) return buf.length - cursor >= needed
      aborted(options.signal)
      const remaining = buf.subarray(cursor)
      const toRead = Math.min(BUF_SIZE, byteEnd - nextReadPos)
      const fresh = Buffer.allocUnsafe(remaining.length + toRead)
      if (remaining.length > 0) remaining.copy(fresh, 0)
      let got = 0
      while (got < toRead) {
        aborted(options.signal)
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

  const skipWhitespace = async (): Promise<number | null> => {
    while (await ensureBytes(1)) {
      const b = buf[cursor]!
      if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) {
        cursor++
        continue
      }
      return b
    }
    return null
  }

  let yieldCount = 0
  while (await ensureBytes(1)) {
    const b = buf[cursor]!
    if (b !== 0x22) { // wait for '"'
      cursor++
      continue
    }
    // Opening '"' of a JSON string (either an object key or a string value).
    cursor++
    let keyCapture = ''
    let keyOverflow = false
    let escaped = false
    while (true) {
      if (!(await ensureBytes(1))) return null
      const c = buf[cursor]!
      cursor++
      if (escaped) {
        escaped = false
        if (!keyOverflow) {
          keyCapture += String.fromCharCode(c)
          if (keyCapture.length > 48) keyOverflow = true
        }
        continue
      }
      if (c === 0x5c) { // '\\'
        escaped = true
        continue
      }
      if (c === 0x22) { // closing '"'
        break
      }
      if (!keyOverflow) {
        keyCapture += String.fromCharCode(c)
        if (keyCapture.length > 48) keyOverflow = true
      }
      // Fast-skip long non-key string runs once past 48 bytes.
      if (keyOverflow) {
        while (cursor < buf.length) {
          const nb = buf[cursor]!
          if (nb === 0x5c || nb === 0x22) break
          cursor++
        }
      }
    }
    if (++yieldCount % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve))

    const nextByte = await skipWhitespace()
    if (nextByte !== 0x3a) { // not ':' -> was a value string, keep scanning
      continue
    }
    // Consume ':' and inspect the value token.
    cursor++
    const valueByte = await skipWhitespace()
    if (valueByte === null) return null

    if (!keyOverflow && options.stopAtToolUseResult && keyCapture === 'toolUseResult') {
      return null
    }
    if (!keyOverflow && PAYLOAD_TEXT_KEYS.has(keyCapture) && valueByte === 0x22) {
      return bufFileStart + cursor + 1
    }
    // If value is a non-payload string, skip over it cleanly so its contents
    // cannot look like JSON tokens; if array/object/primitive, keep scanning inside.
    if (valueByte === 0x22) {
      cursor++
      let valEsc = false
      while (true) {
        if (!(await ensureBytes(1))) return null
        const vc = buf[cursor]!
        cursor++
        if (valEsc) { valEsc = false; continue }
        if (vc === 0x5c) { valEsc = true; continue }
        if (vc === 0x22) break
        while (cursor < buf.length) {
          const nb = buf[cursor]!
          if (nb === 0x5c || nb === 0x22) break
          cursor++
        }
      }
    }
  }
  return null
}

/**
 * Fallback locator for custom JSONL records that have no standard text/content
 * payload key: returns the longest non-metadata string value inside `[byteStart, byteEnd)`.
 */
async function findLongestFallbackStringStart(
  handle: Awaited<ReturnType<typeof open>>,
  byteStart: number,
  byteEnd: number,
  signal?: AbortSignal,
): Promise<number | null> {
  const BUF_SIZE = 64 * 1024
  let buf = Buffer.alloc(0)
  let bufFileStart = byteStart
  let cursor = 0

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

  const skipWhitespace = async (): Promise<number | null> => {
    while (await ensureBytes(1)) {
      const b = buf[cursor]!
      if (b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a) { cursor++; continue }
      return b
    }
    return null
  }

  let longestStart: number | null = null
  let longestLen = -1
  let lastKey: string | null = null
  while (await ensureBytes(1)) {
    const b = buf[cursor]!
    if (b !== 0x22) { cursor++; continue }
    const contentStart = bufFileStart + cursor + 1
    cursor++
    let preview = ''
    let overflow = false
    let len = 0
    let esc = false
    while (true) {
      if (!(await ensureBytes(1))) return longestStart
      const c = buf[cursor]!
      cursor++
      if (esc) { esc = false; len++; continue }
      if (c === 0x5c) { esc = true; len++; continue }
      if (c === 0x22) break
      len++
      if (!overflow) {
        preview += String.fromCharCode(c)
        if (preview.length > 48) overflow = true
      } else {
        while (cursor < buf.length) {
          const nb = buf[cursor]!
          if (nb === 0x5c || nb === 0x22) break
          cursor++
          len++
        }
      }
    }
    const nextByte = await skipWhitespace()
    if (nextByte === 0x3a) {
      lastKey = overflow ? null : preview
      cursor++
      continue
    }
    if ((!lastKey || !METADATA_ONLY_KEYS.has(lastKey)) && len > longestLen) {
      longestLen = len
      longestStart = contentStart
    }
    lastKey = null
  }
  return longestStart
}

async function locateInitialOversizedPayload(
  handle: Awaited<ReturnType<typeof open>>,
  byteStart: number,
  byteEnd: number,
  signal?: AbortSignal,
): Promise<{ rawPos: number; mode: 'payload' | 'fallback' } | null> {
  const payloadStart = await findNextPayloadStringStart(handle, byteStart, byteEnd, {
    stopAtToolUseResult: false,
    signal,
  })
  if (payloadStart !== null) {
    return { rawPos: payloadStart, mode: 'payload' }
  }
  const fallbackStart = await findLongestFallbackStringStart(handle, byteStart, byteEnd, signal)
  if (fallbackStart !== null) {
    return { rawPos: fallbackStart, mode: 'fallback' }
  }
  return null
}

/**
 * Stream-decode one or more JSON payload string values starting at `rawPos`
 * (inside the opening `"`) within `[byteStart, byteEnd)` in bounded memory.
 * In `'payload'` mode, hitting a closing `"` seamlessly advances to any
 * subsequent payload text block (e.g. multi-block `tool_result.content`),
 * emitting UTF-8 codepoint-aligned chunks in O(N) total time and O(chunk) memory.
 */
async function decodeJsonStringChunk(
  handle: Awaited<ReturnType<typeof open>>,
  options: {
    byteEnd: number
    startRawPos: number
    startDecodedOffset: number
    targetOffset: number
    maxLength: number
    mode: 'payload' | 'fallback'
    signal?: AbortSignal
  },
): Promise<{ chunk: string; chunkBytes: number; hasMore: boolean; nextOffset: number | null; nextRawPos: number | null }> {
  const { byteEnd, targetOffset, maxLength, mode, signal } = options
  const BUF_SIZE = 64 * 1024
  let buf = Buffer.alloc(0)
  let bufFileStart = options.startRawPos
  let cursor = 0 // index within buf
  let decodedOffset = options.startDecodedOffset
  const outParts: Buffer[] = []
  let outBytes = 0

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

  const findNextSegment = async (afterClosingQuotePos: number): Promise<number | null> => {
    if (mode !== 'payload' || afterClosingQuotePos >= byteEnd) return null
    return findNextPayloadStringStart(handle, afterClosingQuotePos, byteEnd, {
      stopAtToolUseResult: true,
      signal,
    })
  }

  const finishAtCapacity = async (): Promise<{ chunk: string; chunkBytes: number; hasMore: boolean; nextOffset: number | null; nextRawPos: number | null }> => {
    const hasNextByte = await ensureBytes(1)
    if (!hasNextByte) {
      return {
        chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
        chunkBytes: outBytes,
        hasMore: false,
        nextOffset: null,
        nextRawPos: null,
      }
    }
    if (buf[cursor] === 0x22) {
      const nextSeg = await findNextSegment(bufFileStart + cursor + 1)
      return {
        chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
        chunkBytes: outBytes,
        hasMore: nextSeg !== null,
        nextOffset: nextSeg !== null ? decodedOffset : null,
        nextRawPos: nextSeg,
      }
    }
    return {
      chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
      chunkBytes: outBytes,
      hasMore: true,
      nextOffset: decodedOffset,
      nextRawPos: bufFileStart + cursor,
    }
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
    if (!(await ensureBytes(1))) {
      break
    }
    const b = buf[cursor]!
    if (b === 0x22) { // closing '"'
      const nextSeg = await findNextSegment(bufFileStart + cursor + 1)
      if (nextSeg !== null) {
        seekTo(nextSeg)
        continue
      }
      return {
        chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
        chunkBytes: outBytes,
        hasMore: false,
        nextOffset: null,
        nextRawPos: null,
      }
    }

    // Fast path for contiguous plain ASCII runs inside the current buffer
    if (b < 0x80 && b !== 0x5c) {
      let runEnd = cursor + 1
      while (runEnd < buf.length) {
        const nb = buf[runEnd]!
        if (nb >= 0x80 || nb === 0x5c || nb === 0x22) break
        runEnd++
      }
      const runLen = runEnd - cursor
      if (decodedOffset + runLen <= targetOffset) {
        decodedOffset += runLen
        cursor = runEnd
      } else {
        let consume = runLen
        if (decodedOffset < targetOffset) {
          const skip = targetOffset - decodedOffset
          decodedOffset += skip
          cursor += skip
          consume -= skip
        }
        const room = maxLength - outBytes
        if (room <= 0) {
          return finishAtCapacity()
        }
        const take = Math.min(consume, room)
        outParts.push(Buffer.from(buf.subarray(cursor, cursor + take)))
        outBytes += take
        decodedOffset += take
        cursor += take
        if (outBytes >= maxLength) {
          return finishAtCapacity()
        }
      }
      if (++yieldCount % 128 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      continue
    }

    const atomRawStart = bufFileStart + cursor
    let atomUtf8: Buffer
    let atomRawLen: number

    if (b === 0x5c) { // JSON escape sequence
      if (!(await ensureBytes(2))) throw new ApiError(422, 'Truncated escape in oversized history record', 'INVALID_HISTORY_RECORD')
      const esc = buf[cursor + 1]!
      if (esc === 0x22) { atomUtf8 = Buffer.from('"'); atomRawLen = 2 }
      else if (esc === 0x5c) { atomUtf8 = Buffer.from('\\'); atomRawLen = 2 }
      else if (esc === 0x2f) { atomUtf8 = Buffer.from('/'); atomRawLen = 2 }
      else if (esc === 0x62) { atomUtf8 = Buffer.from('\b'); atomRawLen = 2 }
      else if (esc === 0x66) { atomUtf8 = Buffer.from('\f'); atomRawLen = 2 }
      else if (esc === 0x6e) { atomUtf8 = Buffer.from('\n'); atomRawLen = 2 }
      else if (esc === 0x72) { atomUtf8 = Buffer.from('\r'); atomRawLen = 2 }
      else if (esc === 0x74) { atomUtf8 = Buffer.from('\t'); atomRawLen = 2 }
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
    } else {
      // Raw multi-byte UTF-8 character
      let expected = 1
      if ((b & 0xe0) === 0xc0) expected = 2
      else if ((b & 0xf0) === 0xe0) expected = 3
      else if ((b & 0xf8) === 0xf0) expected = 4
      if (!(await ensureBytes(expected))) {
        atomRawLen = buf.length - cursor
        atomUtf8 = Buffer.from(buf.subarray(cursor, cursor + atomRawLen))
      } else {
        atomRawLen = expected
        atomUtf8 = Buffer.from(buf.subarray(cursor, cursor + expected))
      }
    }

    if (decodedOffset < targetOffset) {
      decodedOffset += atomUtf8.length
      cursor += atomRawLen
      continue
    }
    if (outBytes + atomUtf8.length > maxLength && outBytes > 0) {
      return {
        chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
        chunkBytes: outBytes,
        hasMore: true,
        nextOffset: decodedOffset,
        nextRawPos: atomRawStart,
      }
    }
    outParts.push(atomUtf8)
    outBytes += atomUtf8.length
    decodedOffset += atomUtf8.length
    cursor += atomRawLen
    if (outBytes >= maxLength) {
      return finishAtCapacity()
    }
  }

  return {
    chunk: outParts.length === 1 ? outParts[0]!.toString('utf8') : Buffer.concat(outParts, outBytes).toString('utf8'),
    chunkBytes: outBytes,
    hasMore: false,
    nextOffset: null,
    nextRawPos: null,
  }
}

function unescapeJsonPreviewTail(rawTail: string): string {
  // Trim any dangling leading half-escape (e.g. "n" after an omitted backslash, or stray trailing "\")
  let candidate = rawTail
  // Find the closing unescaped quote of the final string before trailing JSON brackets/braces.
  const closingMatch = /(?<!\\)"[\s}\],]*$/.exec(candidate)
  if (closingMatch) {
    candidate = candidate.slice(0, closingMatch.index)
  }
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

export async function summarizeOversizedHistoryRecord(
  filePath: string,
  record: OversizedHistoryRecord,
  signal?: AbortSignal,
): Promise<OversizedRecordSummary> {
  const handle = await open(filePath, 'r')
  try {
    aborted(signal)
    const stat = await handle.stat({ bigint: true })
    const fileSize = Number(stat.size)
    await validateLineBounds(handle, fileSize, record.byteStart, record.byteEnd, signal)
    const lineBytes = record.byteEnd - record.byteStart
    const metaBytes = await readExactRange(handle, record.byteStart, Math.min(8192, lineBytes), signal)
    const metadata = extractHeadMetadata(trimUtf8End(metaBytes).toString('utf8'))
    let headPreview = ''
    const initial = await locateInitialOversizedPayload(handle, record.byteStart, record.byteEnd, signal)
    if (initial !== null) {
      const headChunk = await decodeJsonStringChunk(handle, {
        byteEnd: record.byteEnd,
        startRawPos: initial.rawPos,
        startDecodedOffset: 0,
        targetOffset: 0,
        maxLength: 2048,
        mode: initial.mode,
        signal,
      })
      headPreview = headChunk.chunk
    }
    const tailReadLen = Math.min(2048, lineBytes)
    const tailBytes = await readExactRange(handle, record.byteEnd - tailReadLen, tailReadLen, signal)
    const tailPreview = unescapeJsonPreviewTail(trimUtf8Start(tailBytes).toString('utf8')).slice(-1024)
    return {
      byteStart: record.byteStart,
      byteEnd: record.byteEnd,
      lineBytes,
      ...metadata,
      headPreview,
      tailPreview,
    }
  } finally {
    await handle.close()
  }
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
      const metaBytes = await readExactRange(handle, byteStart, Math.min(8192, lineBytes), options.signal)
      const metadata = extractHeadMetadata(trimUtf8End(metaBytes).toString('utf8'))

      const located = parsedCursor
        ? { rawPos: parsedCursor.rawPos, mode: parsedCursor.mode ?? ('payload' as const) }
        : await locateInitialOversizedPayload(handle, byteStart, byteEnd, options.signal)
      if (located === null) {
        throw ApiError.notFound('Oversized record has no expandable text payload')
      }

      const decoded = await decodeJsonStringChunk(handle, {
        byteEnd,
        startRawPos: located.rawPos,
        startDecodedOffset: parsedCursor ? parsedCursor.offset : 0,
        targetOffset: offset,
        maxLength,
        mode: located.mode,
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
            mode: located.mode,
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
      }
    } finally {
      await handle.close()
    }
  }, 'page')
}
