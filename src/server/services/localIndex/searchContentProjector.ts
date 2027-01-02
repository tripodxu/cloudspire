import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises'
import { Database } from 'bun:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  commitSearchContentBatch,
  commitSearchContentSpool,
  withSearchProjectionBudget,
  type SearchContentBatchCommitItem,
} from './searchContentCommitWorker.js'
import { yieldToHistoryReaders } from '../boundedSessionHistory.js'
import {
  getCommandMetadataDisplayText,
  shouldHideCommandMetadataContent,
} from '../../../utils/commandMetadata.js'
import type { SearchContentDatabase } from './searchContentDatabase.js'
import {
  normalizeSearchContent,
  type SearchContentDocumentWrite,
  type SearchContentIndex,
  type SearchContentRole,
  type SearchContentSourceState,
  type SearchContentSourceWrite,
} from './searchContentIndex.js'
import {
  captureSourceFingerprint,
  deserializeSourceFingerprint,
  detectSourceChange,
  serializeSourceFingerprint,
  verifySourceFingerprint,
  type SourceChange,
  type SourceFingerprint,
} from './sourceFingerprint.js'

export const SEARCH_CONTENT_PARSER_VERSION = 1
export const SEARCH_CONTENT_MAX_JSONL_LINE_BYTES = 16 * 1024 * 1024
export const SEARCH_CONTENT_LINE_TOO_LARGE =
  'SEARCH_CONTENT_JSONL_LINE_TOO_LARGE' as const

export type SearchableTranscriptEntry = {
  type?: string
  uuid?: string
  timestamp?: string
  message?: { role?: string; content?: unknown }
  [key: string]: unknown
}

export type SearchableSegment = {
  role: SearchContentRole
  text: string
}

export type SearchContentSourceCandidate = {
  path: string
  projectPath: string
  ownerSessionId: string
  ownerTranscriptPath: string
  modifiedAtMs: number
}

export type SearchContentProjectResult =
  | {
    kind: 'indexed'
    action: 'full' | 'append' | 'rebuild' | 'unchanged'
    state: SearchContentSourceState
    indexedBytes: number
    indexedLines: number
    documentCount: number
  }
  | { kind: 'deleted' }
  | Extract<SourceChange, { kind: 'retry' }>

export interface SearchContentProjector {
  projectSource(
    candidate: SearchContentSourceCandidate,
  ): Promise<SearchContentProjectResult>
  projectSourcesBatch?(
    candidates: readonly SearchContentSourceCandidate[],
  ): Promise<SearchContentProjectResult[]>
  deleteSource(path: string): { kind: 'deleted' } | Promise<{ kind: 'deleted' }>
}

export type SearchContentProjectorOptions = {
  database: SearchContentDatabase
  index: SearchContentIndex
  parserVersion?: number
  now?: () => number
  signal?: AbortSignal
  verifyFingerprint?: typeof verifySourceFingerprint
  maxJsonlLineBytes?: number
  onBatch?: (batch: { bytes: number; documents: number }) => void
  onCommitStarted?: () => void
}

const READ_BUFFER_BYTES = 256 * 1024
export const SEARCH_CONTENT_BATCH_BYTES = 4 * 1024 * 1024
const SEARCH_CONTENT_BATCH_DOCUMENTS = 256
export const SEARCH_CONTENT_INLINE_MAX_DOCUMENTS = 64
export const SEARCH_CONTENT_INLINE_MAX_BYTES = 128 * 1024
export const SEARCH_CONTENT_BATCH_COMMIT_MAX_SOURCES = 25
export const SEARCH_CONTENT_BATCH_COMMIT_MAX_BYTES = 2 * 1024 * 1024
export const SEARCH_CONTENT_BATCH_COMMIT_MAX_DOCUMENTS = 1024

function extractPlainTextBlocks(content: unknown): string[] {
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed ? [trimmed] : []
  }
  if (!Array.isArray(content)) return []

  const result: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const record = block as Record<string, unknown>
    if (record.type !== 'text' || typeof record.text !== 'string') continue
    const trimmed = record.text.trim()
    if (trimmed) result.push(trimmed)
  }
  return result
}

/** The canonical visible-text boundary shared by indexing and verification. */
export function extractSearchableSegments(
  entry: SearchableTranscriptEntry,
): SearchableSegment[] {
  if (entry.type !== 'user' && entry.type !== 'assistant') return []

  const content = entry.message?.content
  const commandDisplayText = getCommandMetadataDisplayText(content)
  if (commandDisplayText) {
    return [{ role: 'user', text: commandDisplayText }]
  }
  if (shouldHideCommandMetadataContent(content)) return []

  const role: SearchContentRole =
    entry.type === 'assistant' || entry.message?.role === 'assistant'
      ? 'assistant'
      : 'user'
  return extractPlainTextBlocks(content).map(text => ({ role, text }))
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return
  const error = new Error('Search content projection was aborted')
  error.name = 'AbortError'
  throw error
}

function fileIdentity(snapshot: {
  dev: number | bigint
  ino: number | bigint
}): string | null {
  if (process.platform === 'win32' || snapshot.ino === 0) return null
  return `${snapshot.dev}:${snapshot.ino}`
}

function snapshotMatchesFingerprint(
  snapshot: {
    size: number
    mtimeMs: number
    ctimeMs: number
    dev: number | bigint
    ino: number | bigint
  },
  fingerprint: SourceFingerprint,
): boolean {
  const identity = fileIdentity(snapshot)
  return snapshot.size === fingerprint.size &&
    snapshot.mtimeMs === fingerprint.mtimeMs &&
    snapshot.ctimeMs === fingerprint.ctimeMs &&
    (
      fingerprint.fileIdentity === null ||
      identity === null ||
      fingerprint.fileIdentity === identity
    )
}

function sameReadSnapshot(
  before: SourceFingerprint,
  after: SourceFingerprint,
): boolean {
  return before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs &&
    (
      before.fileIdentity === null ||
      after.fileIdentity === null ||
      before.fileIdentity === after.fileIdentity
    ) &&
    before.firstWindowHash === after.firstWindowHash &&
    before.lastWindowHash === after.lastWindowHash
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

function retry(): Extract<SourceChange, { kind: 'retry' }> {
  return { kind: 'retry', reason: 'transient-io' }
}

function parseCompleteLine(options: {
  bytes: Buffer
  byteStart: number
  jsonlLine: number
}): SearchContentDocumentWrite[] {
  let end = options.bytes.length - 1
  if (end > 0 && options.bytes[end - 1] === 13) end -= 1
  let parsed: unknown
  try {
    parsed = JSON.parse(options.bytes.subarray(0, end).toString('utf8'))
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const entry = parsed as SearchableTranscriptEntry
  const messageId = typeof entry.uuid === 'string' ? entry.uuid : null
  const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : null
  return extractSearchableSegments(entry).map((segment, segmentIndex) => ({
    jsonlLine: options.jsonlLine,
    byteStart: options.byteStart,
    byteLength: options.bytes.length,
    segmentIndex,
    role: segment.role,
    messageId,
    timestamp,
    body: segment.text,
    normalizedBody: normalizeSearchContent(segment.text),
  }))
}

async function readCompleteLines(options: {
  handle: FileHandle
  start: number
  end: number
  startingLine: number
  signal?: AbortSignal
  maxJsonlLineBytes: number
  writeBatch: (documents: SearchContentDocumentWrite[], bytes: number) => void | Promise<void>
}): Promise<{
  documentCount: number
  indexedBytes: number
  indexedLines: number
  lineTooLarge: boolean
}> {
  let documents: SearchContentDocumentWrite[] = []
  let batchBytes = 0
  let documentCount = 0
  const flush = async () => {
    if (!documents.length) return
    throwIfAborted(options.signal)
    await options.writeBatch(documents, batchBytes)
    documentCount += documents.length
    documents = []
    batchBytes = 0
    await yieldToHistoryReaders()
    throwIfAborted(options.signal)
  }
  const pendingParts: Buffer[] = []
  let pendingBytes = 0
  let position = options.start
  let lineStart = options.start
  let jsonlLine = options.startingLine

  while (position < options.end) {
    throwIfAborted(options.signal)
    const requested = Math.min(READ_BUFFER_BYTES, options.end - position)
    const buffer = Buffer.allocUnsafe(requested)
    const { bytesRead } = await options.handle.read(buffer, 0, requested, position)
    if (bytesRead < 1) throw new Error('Search source changed during read')
    const chunk = buffer.subarray(0, bytesRead)
    let cursor = 0

    while (cursor < chunk.length) {
      const newline = chunk.indexOf(10, cursor)
      if (newline < 0) {
        const remainder = chunk.subarray(cursor)
        if (pendingBytes + remainder.length > options.maxJsonlLineBytes) {
          await flush()
          return {
            documentCount,
            indexedBytes: lineStart,
            indexedLines: jsonlLine,
            lineTooLarge: true,
          }
        }
        pendingParts.push(remainder)
        pendingBytes += remainder.length
        break
      }

      const tail = chunk.subarray(cursor, newline + 1)
      if (pendingBytes + tail.length > options.maxJsonlLineBytes) {
        await flush()
        return {
          documentCount,
          indexedBytes: lineStart,
          indexedLines: jsonlLine,
          lineTooLarge: true,
        }
      }
      const lineBytes = pendingParts.length > 0
        ? Buffer.concat([...pendingParts, tail], pendingBytes + tail.length)
        : tail
      jsonlLine += 1
      for (const document of parseCompleteLine({ bytes: lineBytes, byteStart: lineStart, jsonlLine })) {
        const bytes = Buffer.byteLength(document.body) + Buffer.byteLength(document.normalizedBody)
        if (documents.length && (batchBytes + bytes > SEARCH_CONTENT_BATCH_BYTES || documents.length >= SEARCH_CONTENT_BATCH_DOCUMENTS)) await flush()
        documents.push(document)
        batchBytes += bytes
        // A single document may exceed the batch target, but its source line
        // remains bounded by maxJsonlLineBytes; never truncate searchable text.
        if (batchBytes >= SEARCH_CONTENT_BATCH_BYTES) await flush()
      }
      lineStart += lineBytes.length
      pendingParts.length = 0
      pendingBytes = 0
      cursor = newline + 1
    }
    position += bytesRead
  }

  await flush()
  return {
    documentCount,
    indexedBytes: lineStart,
    indexedLines: jsonlLine,
    lineTooLarge: false,
  }
}

export function createSearchContentProjector(
  options: SearchContentProjectorOptions,
): SearchContentProjector {
  const parserVersion = options.parserVersion ?? SEARCH_CONTENT_PARSER_VERSION
  const now = options.now ?? Date.now
  const verifyFingerprint = options.verifyFingerprint ?? verifySourceFingerprint
  const configuredLineLimit = options.maxJsonlLineBytes ??
    SEARCH_CONTENT_MAX_JSONL_LINE_BYTES
  const maxJsonlLineBytes = Number.isFinite(configuredLineLimit)
    ? Math.max(1, Math.trunc(configuredLineLimit))
    : SEARCH_CONTENT_MAX_JSONL_LINE_BYTES

  const remove = (path: string): { kind: 'deleted' } => {
    options.index.deleteSource(path)
    return { kind: 'deleted' }
  }

  type StagedSource =
    | { kind: 'done'; result: SearchContentProjectResult }
    | {
      kind: 'inline'
      source: SearchContentSourceWrite
      append: boolean
      documents: SearchContentDocumentWrite[]
      documentBytes: number
      result: Extract<SearchContentProjectResult, { kind: 'indexed' }>
    }
    | {
      kind: 'spool'
      source: SearchContentSourceWrite
      append: boolean
      spool: Database
      spoolPath: string
      spoolDirectory: string
      result: Extract<SearchContentProjectResult, { kind: 'indexed' }>
    }

  const stageSource = async (
    candidate: SearchContentSourceCandidate,
    allowBatchedUnchangedMetadata: boolean,
  ): Promise<StagedSource> => {
    throwIfAborted(options.signal)
    const existing = options.index.getSource(candidate.path)
    let action: 'full' | 'append' | 'rebuild' = existing ? 'rebuild' : 'full'
    let start = 0
    let startingLine = 0

    if (existing) {
      const previous = deserializeSourceFingerprint(existing.fingerprint)
      const change = previous
        ? await detectSourceChange({
          path: candidate.path,
          previous,
          parserVersion,
        })
        : { kind: 'rebuild', reason: 'rewrite' } as const
      if (change.kind === 'retry') return { kind: 'done', result: change }
      if (change.kind === 'deleted') return { kind: 'done', result: remove(candidate.path) }
      if (change.kind === 'unchanged') {
        const unchangedResult: Extract<SearchContentProjectResult, { kind: 'indexed' }> = {
          kind: 'indexed',
          action: 'unchanged',
          state: existing.state,
          indexedBytes: existing.indexedBytes,
          indexedLines: existing.indexedLines,
          documentCount: 0,
        }
        if (
          existing.projectPath !== candidate.projectPath ||
          existing.ownerSessionId !== candidate.ownerSessionId ||
          existing.ownerTranscriptPath !== candidate.ownerTranscriptPath ||
          existing.modifiedAtMs !== candidate.modifiedAtMs
        ) {
          const updatedSource: SearchContentSourceWrite = {
            ...existing,
            projectPath: candidate.projectPath,
            ownerSessionId: candidate.ownerSessionId,
            ownerTranscriptPath: candidate.ownerTranscriptPath,
            modifiedAtMs: candidate.modifiedAtMs,
            updatedAtMs: now(),
          }
          if (allowBatchedUnchangedMetadata) {
            return {
              kind: 'inline',
              source: updatedSource,
              append: true,
              documents: [],
              documentBytes: 0,
              result: unchangedResult,
            }
          }
          options.index.appendSource(updatedSource, [])
        }
        return { kind: 'done', result: unchangedResult }
      }
      if (change.kind === 'append') {
        action = 'append'
        start = change.readFrom
        startingLine = existing.indexedLines
      }
    }

    let handle: FileHandle | undefined
    let spool: Database | undefined
    let spoolDirectory: string | undefined
    let spoolPath: string | undefined
    let insertStmt: ReturnType<Database['query']> | undefined
    let transferredSpool = false
    const inlineDocuments: SearchContentDocumentWrite[] = []
    let inlineBytes = 0
    let spilled = false

    const ensureSpool = async (): Promise<void> => {
      if (spool) return
      spoolDirectory = await mkdtemp(join(tmpdir(), 'claude-search-spool-'))
      spoolPath = join(spoolDirectory, 'documents.sqlite')
      spool = new Database(spoolPath)
      spool.exec('PRAGMA journal_mode=OFF; PRAGMA cache_size=-512; PRAGMA temp_store=FILE; CREATE TABLE documents (seq INTEGER PRIMARY KEY, jsonlLine INTEGER, byteStart INTEGER, byteLength INTEGER, segmentIndex INTEGER, role TEXT, messageId TEXT, timestamp TEXT, body TEXT, normalizedBody TEXT)')
      insertStmt = spool.query('INSERT INTO documents (jsonlLine, byteStart, byteLength, segmentIndex, role, messageId, timestamp, body, normalizedBody) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      if (inlineDocuments.length > 0) {
        const activeSpool = spool
        const activeInsert = insertStmt
        activeSpool.transaction(() => {
          for (const document of inlineDocuments) {
            activeInsert.run(document.jsonlLine, document.byteStart, document.byteLength, document.segmentIndex, document.role, document.messageId, document.timestamp, document.body, document.normalizedBody)
          }
        })()
        inlineDocuments.length = 0
        inlineBytes = 0
      }
      spilled = true
    }

    try {
      const readSnapshot = await captureSourceFingerprint({
        path: candidate.path,
        indexedBytes: start,
        parserVersion,
      })
      throwIfAborted(options.signal)
      handle = await open(candidate.path, 'r')
      const before = await handle.stat()
      if (!snapshotMatchesFingerprint(before, readSnapshot)) {
        return { kind: 'done', result: { kind: 'retry', reason: 'changed-during-read' } }
      }
      const reduced = await readCompleteLines({
        handle,
        start,
        end: readSnapshot.size,
        startingLine,
        signal: options.signal,
        maxJsonlLineBytes,
        async writeBatch(documents, bytes) {
          options.onBatch?.({ documents: documents.length, bytes })
          throwIfAborted(options.signal)
          if (
            !spilled &&
            inlineDocuments.length + documents.length <= SEARCH_CONTENT_INLINE_MAX_DOCUMENTS &&
            inlineBytes + bytes <= SEARCH_CONTENT_INLINE_MAX_BYTES
          ) {
            inlineDocuments.push(...documents)
            inlineBytes += bytes
            return
          }
          await ensureSpool()
          throwIfAborted(options.signal)
          const activeSpool = spool!
          const activeInsert = insertStmt!
          activeSpool.transaction(() => {
            for (const document of documents) {
              activeInsert.run(document.jsonlLine, document.byteStart, document.byteLength, document.segmentIndex, document.role, document.messageId, document.timestamp, document.body, document.normalizedBody)
            }
          })()
        },
      })
      if (insertStmt) {
        insertStmt.finalize()
        insertStmt = undefined
      }
      const after = await handle.stat()
      if (!snapshotMatchesFingerprint(after, readSnapshot)) {
        return { kind: 'done', result: { kind: 'retry', reason: 'changed-during-read' } }
      }
      await handle.close()
      handle = undefined

      const commitSnapshot = await captureSourceFingerprint({
        path: candidate.path,
        indexedBytes: reduced.indexedBytes,
        parserVersion,
      })
      if (!sameReadSnapshot(readSnapshot, commitSnapshot)) {
        return { kind: 'done', result: { kind: 'retry', reason: 'changed-during-read' } }
      }
      const verified = await verifyFingerprint({
        path: candidate.path,
        expected: commitSnapshot,
      })
      if (verified.kind !== 'unchanged') {
        return {
          kind: 'done',
          result: verified.kind === 'retry'
            ? verified
            : { kind: 'retry', reason: 'changed-during-read' },
        }
      }
      throwIfAborted(options.signal)

      const state: SearchContentSourceState = reduced.lineTooLarge
        ? 'degraded'
        : reduced.indexedBytes < commitSnapshot.size ? 'pending' : 'ready'
      const source: SearchContentSourceWrite = {
        path: candidate.path,
        projectPath: candidate.projectPath,
        ownerSessionId: candidate.ownerSessionId,
        ownerTranscriptPath: candidate.ownerTranscriptPath,
        modifiedAtMs: candidate.modifiedAtMs,
        sizeBytes: commitSnapshot.size,
        mtimeMs: commitSnapshot.mtimeMs,
        fileIdentity: commitSnapshot.fileIdentity,
        fingerprint: serializeSourceFingerprint(commitSnapshot),
        indexedBytes: reduced.indexedBytes,
        indexedLines: reduced.indexedLines,
        parserVersion,
        state,
        lastErrorCode: reduced.lineTooLarge
          ? SEARCH_CONTENT_LINE_TOO_LARGE
          : null,
        updatedAtMs: now(),
      }
      const result: Extract<SearchContentProjectResult, { kind: 'indexed' }> = {
        kind: 'indexed',
        action,
        state,
        indexedBytes: reduced.indexedBytes,
        indexedLines: reduced.indexedLines,
        documentCount: reduced.documentCount,
      }
      if (!spilled) {
        return {
          kind: 'inline',
          source,
          append: action === 'append',
          documents: inlineDocuments,
          documentBytes: inlineBytes,
          result,
        }
      }
      transferredSpool = true
      return {
        kind: 'spool',
        source,
        append: action === 'append',
        spool: spool!,
        spoolPath: spoolPath!,
        spoolDirectory: spoolDirectory!,
        result,
      }
    } catch (error) {
      if (isMissing(error)) return { kind: 'done', result: remove(candidate.path) }
      return { kind: 'done', result: retry() }
    } finally {
      await handle?.close().catch(() => {})
      if (insertStmt) {
        try { insertStmt.finalize() } catch { /* ignore */ }
      }
      if (!transferredSpool) {
        if (spool) {
          try { spool.clearQueryCache() } catch { /* ignore */ }
          spool.close()
        }
        if (spoolDirectory) await rm(spoolDirectory, { recursive: true, force: true })
      }
    }
  }

  const commitInlineSingle = async (
    staged: Extract<StagedSource, { kind: 'inline' }>,
  ): Promise<SearchContentProjectResult> => {
    try {
      if (options.database.path) {
        await commitSearchContentSpool({
          databasePath: options.database.path,
          inlineDocuments: staged.documents,
          source: staged.source,
          append: staged.append,
          signal: options.signal,
          onStarted: options.onCommitStarted,
        })
      } else if (staged.append) {
        options.index.appendSource(staged.source, staged.documents)
      } else {
        options.index.replaceSource(staged.source, staged.documents)
      }
      return staged.result
    } catch (error) {
      if (isMissing(error)) return remove(staged.source.path)
      return retry()
    }
  }

  const commitSpooled = async (
    staged: Extract<StagedSource, { kind: 'spool' }>,
  ): Promise<SearchContentProjectResult> => {
    let spool: Database | undefined = staged.spool
    try {
      if (options.database.path) {
        spool.clearQueryCache()
        spool.close()
        spool = undefined
        await commitSearchContentSpool({
          databasePath: options.database.path,
          spoolPath: staged.spoolPath,
          source: staged.source,
          append: staged.append,
          signal: options.signal,
          onStarted: options.onCommitStarted,
        })
      } else {
        // Custom/in-memory databases cannot be reopened in another thread.
        // They retain the same bounded iterator and atomic transaction API.
        const selectStmt = spool.query('SELECT jsonlLine, byteStart, byteLength, segmentIndex, role, messageId, timestamp, body, normalizedBody FROM documents ORDER BY seq')
        try {
          const documents = selectStmt.iterate() as Iterable<SearchContentDocumentWrite>
          if (staged.append) options.index.appendSource(staged.source, documents)
          else options.index.replaceSource(staged.source, documents)
        } finally {
          selectStmt.finalize()
        }
      }
      return staged.result
    } catch (error) {
      if (isMissing(error)) return remove(staged.source.path)
      return retry()
    } finally {
      if (spool) {
        try { spool.clearQueryCache() } catch { /* ignore */ }
        spool.close()
      }
      await rm(staged.spoolDirectory, { recursive: true, force: true })
    }
  }

  return {
    async projectSource(candidate) {
      return withSearchProjectionBudget(options.signal, async () => {
        const staged = await stageSource(candidate, false)
        if (staged.kind === 'done') return staged.result
        if (staged.kind === 'inline') return commitInlineSingle(staged)
        return commitSpooled(staged)
      })
    },
    async projectSourcesBatch(candidates) {
      if (candidates.length === 0) return []
      return withSearchProjectionBudget(options.signal, async () => {
        const results = new Array<SearchContentProjectResult>(candidates.length)
        type PendingEntry = {
          index: number
          staged: Extract<StagedSource, { kind: 'inline' }>
        }
        let pending: PendingEntry[] = []
        let pendingPaths = new Set<string>()
        let pendingBytes = 0
        let pendingDocuments = 0

        const flushPending = async (): Promise<void> => {
          if (pending.length === 0) return
          const batch = pending
          pending = []
          pendingPaths = new Set()
          pendingBytes = 0
          pendingDocuments = 0

          if (options.signal?.aborted) {
            for (const entry of batch) results[entry.index] = retry()
            return
          }
          if (batch.length === 1) {
            const entry = batch[0]!
            results[entry.index] = await commitInlineSingle(entry.staged)
            return
          }
          try {
            if (options.database.path) {
              const items: SearchContentBatchCommitItem[] = batch.map(entry => ({
                source: entry.staged.source,
                append: entry.staged.append,
                inlineDocuments: entry.staged.documents,
              }))
              await commitSearchContentBatch({
                databasePath: options.database.path,
                items,
                signal: options.signal,
                onStarted: options.onCommitStarted,
              })
            } else {
              for (const entry of batch) {
                if (entry.staged.append) {
                  options.index.appendSource(entry.staged.source, entry.staged.documents)
                } else {
                  options.index.replaceSource(entry.staged.source, entry.staged.documents)
                }
              }
            }
            for (const entry of batch) results[entry.index] = entry.staged.result
          } catch {
            if (options.signal?.aborted) {
              for (const entry of batch) results[entry.index] = retry()
              return
            }
            // Isolate a single failing source so the remaining valid sources in
            // this batch still land identically to per-file projection.
            for (const entry of batch) {
              if (options.signal?.aborted) {
                results[entry.index] = retry()
                continue
              }
              results[entry.index] = await commitInlineSingle(entry.staged)
            }
          }
        }

        for (let i = 0; i < candidates.length; i += 1) {
          if (options.signal?.aborted) {
            for (const entry of pending) results[entry.index] = retry()
            pending = []
            pendingPaths = new Set()
            for (let j = i; j < candidates.length; j += 1) results[j] = retry()
            return results
          }
          const candidate = candidates[i]!
          if (pendingPaths.has(candidate.path)) await flushPending()
          const staged = await stageSource(candidate, true)
          if (staged.kind === 'done') {
            results[i] = staged.result
            continue
          }
          if (staged.kind === 'spool') {
            await flushPending()
            results[i] = await commitSpooled(staged)
            continue
          }
          if (
            pending.length > 0 && (
              pending.length >= SEARCH_CONTENT_BATCH_COMMIT_MAX_SOURCES ||
              pendingBytes + staged.documentBytes > SEARCH_CONTENT_BATCH_COMMIT_MAX_BYTES ||
              pendingDocuments + staged.documents.length > SEARCH_CONTENT_BATCH_COMMIT_MAX_DOCUMENTS
            )
          ) {
            await flushPending()
          }
          pending.push({ index: i, staged })
          pendingPaths.add(staged.source.path)
          pendingBytes += staged.documentBytes
          pendingDocuments += staged.documents.length
        }

        await flushPending()
        return results
      })
    },
    deleteSource: path => withSearchProjectionBudget(options.signal, async () => remove(path)),
  }
}
