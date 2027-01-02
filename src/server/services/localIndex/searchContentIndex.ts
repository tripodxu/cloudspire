import type {
  SearchContentBinding,
  SearchContentDatabase,
  SearchContentWriteOperation,
} from './searchContentDatabase.js'
import { SEARCH_DOCUMENT_TAIL } from './searchContentMigrations.js'

export type SearchContentRole = 'user' | 'assistant'
export type SearchContentSourceState = 'ready' | 'pending' | 'degraded'
export type SearchContentReadinessState = 'building' | 'ready' | 'degraded'

export type SearchContentSourceWrite = {
  path: string
  projectPath: string
  ownerSessionId: string
  ownerTranscriptPath: string
  modifiedAtMs: number
  sizeBytes: number
  mtimeMs: number
  fileIdentity: string | null
  fingerprint: string
  indexedBytes: number
  indexedLines: number
  parserVersion: number
  state: SearchContentSourceState
  lastErrorCode: string | null
  updatedAtMs: number
}

export type SearchContentSource = SearchContentSourceWrite

export type SearchContentDocumentWrite = {
  jsonlLine: number
  byteStart: number
  byteLength: number
  segmentIndex: number
  role: SearchContentRole
  messageId: string | null
  timestamp: string | null
  body: string
  normalizedBody: string
}

export type SearchContentReadinessWrite = {
  state: SearchContentReadinessState
  generation?: number
  discovered: number
  indexed: number
  degraded?: number
  lastErrorCode?: string | null
  updatedAtMs?: number
}

export type SearchContentReadiness = {
  scope: string
  state: SearchContentReadinessState
  generation: number
  discovered: number
  indexed: number
  degraded: number
  lastErrorCode: string | null
  updatedAtMs: number
}

export type SearchContentMatch = {
  sourcePath: string
  ownerSessionId: string
  ownerTranscriptPath: string
  projectPath: string
  modifiedAtMs: number
  byteStart: number
  byteLength: number
  sourceSizeBytes: number
  sourceMtimeMs: number
  sourceFileIdentity: string | null
  sourceFingerprint: string
  sourceIndexedBytes: number
  sourceParserVersion: number
  lineNumber: number
  segmentIndex: number
  role: SearchContentRole
  messageId: string | null
  timestamp: string | null
  body: string
}

export type SearchContentSessionMatches = {
  ownerSessionId: string
  ownerTranscriptPath: string
  projectPath: string
  modifiedAtMs: number
  matchCount: number
  matches: SearchContentMatch[]
}

export type SearchContentQueryResult = {
  sessions: SearchContentSessionMatches[]
  truncated: boolean
}

export type SearchContentQueryOptions = {
  project?: string
  modifiedAfterMs?: number
  modifiedBeforeMs?: number
  limit?: number
  matchesPerSession?: number
  caseSensitive?: boolean
}

export type SearchContentSuggestions = {
  sessions: Array<{ ownerSessionId: string; ownerTranscriptPath: string; projectPath: string; modifiedAtMs: number }>
  truncated: boolean
}

export interface SearchContentIndex {
  querySessionSuggestions(query: string, limit?: number): SearchContentSuggestions | null
  getSource(path: string): SearchContentSource | null
  listSources(): SearchContentSource[]
  listSourcePaths(): string[]
  listDegradedSources(): Array<{ path: string; lastErrorCode: string | null }>
  listDependentPaths(ownerTranscriptPath: string): string[]
  getSourceStatus(): { count: number; hasPending: boolean }
  countSources(): number
  replaceSource(
    source: SearchContentSourceWrite,
    documents: Iterable<SearchContentDocumentWrite>,
  ): void
  appendSource(
    source: SearchContentSourceWrite,
    documents: Iterable<SearchContentDocumentWrite>,
  ): void
  deleteSource(path: string): void
  getReadiness(): SearchContentReadiness | null
  setReadiness(readiness: SearchContentReadinessWrite): void
  query(
    query: string,
    options?: SearchContentQueryOptions,
  ): SearchContentQueryResult | null
}

type SourceRow = {
  path: string
  project_path: string
  owner_session_id: string
  owner_transcript_path: string
  modified_at_ms: number
  size_bytes: number
  mtime_ms: number
  file_identity: string | null
  fingerprint: string
  indexed_bytes: number
  indexed_lines: number
  parser_version: number
  state: SearchContentSourceState
  last_error_code: string | null
  updated_at_ms: number
}

type ReadinessRow = {
  scope: string
  state: SearchContentReadinessState
  generation: number
  discovered: number
  indexed: number
  degraded: number
  last_error_code: string | null
  updated_at_ms: number
}

type MatchRow = {
  owner_rank: number
  owner_match_count: number
  source_path: string
  owner_session_id: string
  owner_transcript_path: string
  project_path: string
  modified_at_ms: number
  byte_start: number
  byte_length: number
  source_size_bytes: number
  source_mtime_ms: number
  source_file_identity: string | null
  source_fingerprint: string
  source_indexed_bytes: number
  source_parser_version: number
  jsonl_line: number
  segment_index: number
  role: SearchContentRole
  message_id: string | null
  timestamp: string | null
  body: string
}

const DEFAULT_SESSION_LIMIT = 50
const MAX_SESSION_LIMIT = 100
const DEFAULT_MATCHES_PER_SESSION = 5
const MAX_MATCHES_PER_SESSION = 20

export function normalizeSearchContent(value: string): string {
  return value.toLowerCase()
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(maximum, Math.trunc(value!)))
}

function sourceFromRow(row: SourceRow): SearchContentSource {
  return {
    path: row.path,
    projectPath: row.project_path,
    ownerSessionId: row.owner_session_id,
    ownerTranscriptPath: row.owner_transcript_path,
    modifiedAtMs: row.modified_at_ms,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
    fileIdentity: row.file_identity,
    fingerprint: row.fingerprint,
    indexedBytes: row.indexed_bytes,
    indexedLines: row.indexed_lines,
    parserVersion: row.parser_version,
    state: row.state,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

function readinessFromRow(row: ReadinessRow): SearchContentReadiness {
  return {
    scope: row.scope,
    state: row.state,
    generation: row.generation,
    discovered: row.discovered,
    indexed: row.indexed,
    degraded: row.degraded,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

function upsertSource(
  writer: SearchContentWriteOperation,
  source: SearchContentSourceWrite,
): void {
  writer.run(`
    INSERT INTO search_sources (
      path, project_path, owner_session_id, owner_transcript_path,
      modified_at_ms, size_bytes, mtime_ms, file_identity, fingerprint,
      indexed_bytes, indexed_lines, parser_version, state,
      last_error_code, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      project_path = excluded.project_path,
      owner_session_id = excluded.owner_session_id,
      owner_transcript_path = excluded.owner_transcript_path,
      modified_at_ms = excluded.modified_at_ms,
      size_bytes = excluded.size_bytes,
      mtime_ms = excluded.mtime_ms,
      file_identity = excluded.file_identity,
      fingerprint = excluded.fingerprint,
      indexed_bytes = excluded.indexed_bytes,
      indexed_lines = excluded.indexed_lines,
      parser_version = excluded.parser_version,
      state = excluded.state,
      last_error_code = excluded.last_error_code,
      updated_at_ms = excluded.updated_at_ms
  `,
  source.path,
  source.projectPath,
  source.ownerSessionId,
  source.ownerTranscriptPath,
  source.modifiedAtMs,
  source.sizeBytes,
  source.mtimeMs,
  source.fileIdentity,
  source.fingerprint,
  source.indexedBytes,
  source.indexedLines,
  source.parserVersion,
  source.state,
  source.lastErrorCode,
  source.updatedAtMs)
}

function insertDocuments(
  writer: SearchContentWriteOperation,
  sourcePath: string,
  documents: Iterable<SearchContentDocumentWrite>,
): void {
  for (const document of documents) {
    writer.run(`
      INSERT INTO search_documents (
        source_path, jsonl_line, byte_start, byte_length, segment_index,
        role, message_id, timestamp, body, normalized_body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    sourcePath,
    document.jsonlLine,
    document.byteStart,
    document.byteLength,
    document.segmentIndex,
    document.role,
    document.messageId,
    document.timestamp,
    document.body,
    document.normalizedBody)
  }
}

// Keep these functions closed over their explicit arguments so the exact same
// SQL implementation can run in the inline compiled-safe commit worker.
function applySearchSource(
  writer: SearchContentWriteOperation,
  source: SearchContentSourceWrite,
  documents: Iterable<SearchContentDocumentWrite>,
  append: boolean,
  upsert: typeof upsertSource,
  insert: typeof insertDocuments,
): void {
  if (append && !writer.get('SELECT path FROM search_sources WHERE path = ?', source.path)) throw new Error('Cannot append an unindexed search source')
  upsert(writer, source)
  if (!append) writer.run('DELETE FROM search_documents WHERE source_path = ?', source.path)
  insert(writer, source.path, documents)
}

export function searchContentCommitFunctions(): string {
  return `const upsert = (${upsertSource.toString()}); const insert = (${insertDocuments.toString()}); const applySource = (${applySearchSource.toString()});`
}

function ftsPhrase(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

// Keep the number of postings bounded before serialization, including
// repeated terms within a document. JSON preserves SQLite's 64-bit rowids.
const SHORT_POSTINGS = `
  SELECT count(*) AS total, json_group_array(doc) AS ids FROM (
    SELECT doc FROM search_document_terms WHERE term >= ? AND term <= ?
    UNION ALL
    SELECT id FROM search_documents WHERE ${SEARCH_DOCUMENT_TAIL} = ?
    UNION ALL
    SELECT id FROM search_documents WHERE ${SEARCH_DOCUMENT_TAIL} = ''
    LIMIT ?
  )
`

type QuerySelection = {
  indexed: { from: string; filter: string; bindings: SearchContentBinding[] } | null
  normalized: string
  literal: string
  denseSourceCount: number
}

type OwnerRow = {
  owner_session_id: string
  owner_transcript_path: string
  project_path: string
  modified_at_ms: number
}

type OrderedSourceRow = OwnerRow & {
  path: string
}

type DenseMatchLocatorRow = {
  id: number
  source_path: string
  owner_transcript_path: string
  modified_at_ms: number
  jsonl_line: number
  segment_index: number
}

type DensePayloadRow = Omit<MatchRow, 'owner_rank' | 'owner_match_count'> & {
  id: number
}

function compareUtf8(a: string, b: string): number {
  if (a === b) return 0
  for (let i = 0, n = Math.min(a.length, b.length); i < n; i++) {
    const ca = a.charCodeAt(i)
    const cb = b.charCodeAt(i)
    if (ca !== cb) {
      if (ca >= 0xd800 || cb >= 0xd800) {
        return Buffer.compare(Buffer.from(a), Buffer.from(b))
      }
      return ca < cb ? -1 : 1
    }
  }
  return a.length < b.length ? -1 : 1
}

function compareDenseLocators(a: DenseMatchLocatorRow, b: DenseMatchLocatorRow): number {
  if (a.modified_at_ms !== b.modified_at_ms) return b.modified_at_ms - a.modified_at_ms
  const pathOrder = compareUtf8(a.source_path, b.source_path)
  if (pathOrder !== 0) return pathOrder
  if (a.jsonl_line !== b.jsonl_line) return a.jsonl_line - b.jsonl_line
  return a.segment_index - b.segment_index
}

function matchConditions(selection: QuerySelection, options: SearchContentQueryOptions) {
  const filters = ["source.state = 'ready'"]
  const sourceBindings: SearchContentBinding[] = []
  if (options.project !== undefined) {
    filters.push('source.project_path = ?')
    sourceBindings.push(options.project)
  }
  if (options.modifiedAfterMs !== undefined) {
    filters.push('source.modified_at_ms >= ?')
    sourceBindings.push(options.modifiedAfterMs)
  }
  if (options.modifiedBeforeMs !== undefined) {
    filters.push('source.modified_at_ms <= ?')
    sourceBindings.push(options.modifiedBeforeMs)
  }
  const documentBinding: SearchContentBinding = options.caseSensitive ? selection.literal : selection.normalized
  return {
    source: filters.join(' AND '),
    document: options.caseSensitive ? 'instr(document.body, ?) > 0' : 'instr(document.normalized_body, ?) > 0',
    sourceBindings,
    documentBinding,
    bindings: [...sourceBindings, documentBinding],
  }
}

export function createSearchContentIndex(
  database: SearchContentDatabase,
  options: { scope: string; now?: () => number },
): SearchContentIndex {
  const now = options.now ?? Date.now

  // Remember only a dense-query plan hint for this projection. Even if a
  // concurrent writer changes the data, a scan still checks the live rows.
  let denseHint: { term: string; generation: number; updatedAt: number } | undefined
  let hasVocabulary: boolean | undefined

  function planQuery<Options, Result>(
    execute: (selection: QuerySelection, queryOptions?: Options) => Result,
  ) {
    return (input: string, queryOptions?: Options) => {
      const literal = input.trim()
      const normalized = normalizeSearchContent(literal)
      if (!normalized) return { sessions: [], truncated: false }
      // Only use pair ranges whose lowercase forms are stable in SQLite's tokenizer.
      const pair = /^[a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]{2}$/.test(normalized)
      const run = () => {
        const ready = database.read(reader => reader.get<ReadinessRow>(
          'SELECT * FROM search_backfill_state WHERE scope = ?', options.scope,
        ))
        if (ready?.state !== 'ready') return null
        const select = (indexed: QuerySelection['indexed'], denseSourceCount = 0) =>
          execute({ indexed, normalized, literal, denseSourceCount }, queryOptions)
        if (!pair) {
          if (Array.from(normalized).length < 3) return select(null, ready.indexed)
          return select({
            from: 'search_documents_fts JOIN search_documents AS document ON document.id = search_documents_fts.rowid',
            filter: 'search_documents_fts MATCH ?',
            bindings: [ftsPhrase(normalized)],
          })
        }
        if (!database.readSnapshot) return select(null, ready.indexed)
        hasVocabulary ??= database.read(reader => !!reader.get(
          "SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = 'search_document_terms'",
        ))
        if (!hasVocabulary) return select(null, ready.indexed)
        if (denseHint?.term === normalized && denseHint.generation === ready.generation &&
            denseHint.updatedAt === ready.updated_at_ms) return select(null, ready.indexed)

        // A common pair can have millions of occurrences. Read postings once
        // and reuse their IDs for ranking in the same deferred WAL snapshot.
        const cap = Math.min(2048, Math.max(64, ready.indexed * 2))
        const hits = database.read(reader => reader.get<{ total: number; ids: string }>(
          SHORT_POSTINGS, normalized, normalized + '\u{10ffff}', normalized, cap + 1,
        ))
        if (!hits) return select(null, ready.indexed)
        if (!hits.total) return { sessions: [], truncated: false }
        if (hits.total > cap) {
          denseHint = { term: normalized, generation: ready.generation, updatedAt: ready.updated_at_ms }
          return select(null, ready.indexed)
        }
        return select({
          from: 'search_documents AS document',
          filter: 'document.id IN (SELECT value FROM json_each(?))',
          bindings: [hits.ids],
        })
      }
      return database.readSnapshot ? database.readSnapshot(run) : run()
    }
  }

  function findOwners(
    { indexed }: QuerySelection,
    conditions: ReturnType<typeof matchConditions>,
    limit: number,
  ): OwnerRow[] {
    if (indexed) {
      return database.read(reader => reader.all<OwnerRow>(`
        SELECT source.owner_session_id, source.owner_transcript_path,
          source.project_path, MAX(source.modified_at_ms) AS modified_at_ms
        FROM ${indexed.from}
        JOIN search_sources AS source ON source.path = document.source_path
        WHERE ${indexed.filter} AND ${conditions.source} AND ${conditions.document}
        GROUP BY source.owner_transcript_path
        ORDER BY modified_at_ms DESC, source.owner_transcript_path
        LIMIT ?
      `, ...indexed.bindings, ...conditions.bindings, limit + 1))
    }

    // Walk search_sources in exact (modified_at_ms DESC, owner_transcript_path ASC,
    // path ASC) order via index and stop as soon as we have collected limit + 1
    // distinct matching owners. The first matching source seen for an owner
    // necessarily attains that owner's maximum matching modified_at_ms, making
    // dense and 1-char queries O(limit) instead of scanning every session.
    const targetCount = limit + 1
    const owners: OwnerRow[] = []
    const seen = new Set<string>()
    let cursor: { modifiedAtMs: number; ownerTranscriptPath: string; path: string } | null = null
    let batchSize = targetCount
    const firstPageSql = `
      SELECT source.path, source.owner_session_id, source.owner_transcript_path,
        source.project_path, source.modified_at_ms
      FROM search_sources AS source
      WHERE ${conditions.source}
      ORDER BY source.modified_at_ms DESC, source.owner_transcript_path ASC, source.path ASC
      LIMIT ?
    `
    const nextPageSql = `
      SELECT source.path, source.owner_session_id, source.owner_transcript_path,
        source.project_path, source.modified_at_ms
      FROM search_sources AS source
      WHERE ${conditions.source}
        AND source.modified_at_ms <= ?
        AND (
          source.modified_at_ms < ?
          OR (source.modified_at_ms = ? AND source.owner_transcript_path > ?)
          OR (source.modified_at_ms = ? AND source.owner_transcript_path = ? AND source.path > ?)
        )
      ORDER BY source.modified_at_ms DESC, source.owner_transcript_path ASC, source.path ASC
      LIMIT ?
    `
    const probeSql = `
      SELECT candidate.value AS path
      FROM json_each(?) AS candidate
      WHERE EXISTS (
        SELECT 1 FROM search_documents AS document
        WHERE document.source_path = candidate.value AND ${conditions.document}
      )
    `
    while (owners.length < targetCount) {
      const rows = cursor
        ? database.read(reader => reader.all<OrderedSourceRow>(
            nextPageSql,
            ...conditions.sourceBindings,
            cursor!.modifiedAtMs,
            cursor!.modifiedAtMs,
            cursor!.modifiedAtMs,
            cursor!.ownerTranscriptPath,
            cursor!.modifiedAtMs,
            cursor!.ownerTranscriptPath,
            cursor!.path,
            batchSize,
          ))
        : database.read(reader => reader.all<OrderedSourceRow>(
            firstPageSql,
            ...conditions.sourceBindings,
            batchSize,
          ))
      if (rows.length === 0) break
      const last = rows[rows.length - 1]!
      cursor = {
        modifiedAtMs: last.modified_at_ms,
        ownerTranscriptPath: last.owner_transcript_path,
        path: last.path,
      }
      const candidatePaths: string[] = []
      for (const row of rows) {
        if (!seen.has(row.owner_transcript_path)) candidatePaths.push(row.path)
      }
      if (candidatePaths.length > 0) {
        const hits = database.read(reader => reader.all<{ path: string }>(
          probeSql,
          JSON.stringify(candidatePaths),
          conditions.documentBinding,
        ))
        if (hits.length > 0) {
          const hitSet = new Set(hits.map(hit => hit.path))
          for (const row of rows) {
            if (seen.has(row.owner_transcript_path)) continue
            if (!hitSet.has(row.path)) continue
            seen.add(row.owner_transcript_path)
            owners.push({
              owner_session_id: row.owner_session_id,
              owner_transcript_path: row.owner_transcript_path,
              project_path: row.project_path,
              modified_at_ms: row.modified_at_ms,
            })
            if (owners.length >= targetCount) break
          }
        }
      }
      if (rows.length < batchSize) break
      batchSize = Math.min(512, batchSize * 2)
    }
    return owners
  }

  return {
    getSource(path) {
      const row = database.read(reader => reader.get<SourceRow>(
        'SELECT * FROM search_sources WHERE path = ?',
        path,
      ))
      return row ? sourceFromRow(row) : null
    },
    listSources() {
      return database.read(reader => reader.all<SourceRow>(
        'SELECT * FROM search_sources ORDER BY path',
      )).map(sourceFromRow)
    },
    listSourcePaths() {
      return database.read(reader => reader.all<{ path: string }>(
        'SELECT path FROM search_sources ORDER BY path',
      )).map(row => row.path)
    },
    listDegradedSources() {
      return database.read(reader => reader.all<{ path: string; lastErrorCode: string | null }>(
        `SELECT path, last_error_code AS lastErrorCode FROM search_sources
         WHERE state = 'degraded' ORDER BY path`,
      ))
    },
    listDependentPaths(ownerTranscriptPath) {
      // Candidate discovery canonicalizes both paths before indexing. The
      // owner index covers this lookup, including the deterministic path order.
      return database.read(reader => reader.all<{ path: string }>(
        `SELECT path FROM search_sources
         WHERE owner_transcript_path = ? AND path <> ?
         ORDER BY path`,
        ownerTranscriptPath, ownerTranscriptPath,
      )).map(row => row.path)
    },
    getSourceStatus() {
      // Observe both values in one snapshot; never marshal every fingerprint
      // and source record to JS after a single watcher update.
      const row = database.read(reader => reader.get<{ total: number; pending: number }>(
        `SELECT (SELECT COUNT(*) FROM search_sources) AS total,
           EXISTS(SELECT 1 FROM search_sources WHERE state <> 'ready') AS pending`,
      ))!
      return { count: row.total, hasPending: row.pending !== 0 }
    },
    countSources() {
      return database.read(reader => reader.get<{ total: number }>(
        'SELECT COUNT(*) AS total FROM search_sources',
      ))?.total ?? 0
    },
    replaceSource(source, documents) {
      database.transaction(writer => applySearchSource(writer, source, documents, false, upsertSource, insertDocuments))
    },
    appendSource(source, documents) {
      database.transaction(writer => applySearchSource(writer, source, documents, true, upsertSource, insertDocuments))
    },
    deleteSource(path) {
      database.transaction(writer => {
        writer.run('DELETE FROM search_sources WHERE path = ?', path)
      })
    },
    getReadiness() {
      const row = database.read(reader => reader.get<ReadinessRow>(
        'SELECT * FROM search_backfill_state WHERE scope = ?',
        options.scope,
      ))
      return row ? readinessFromRow(row) : null
    },
    setReadiness(readiness) {
      database.transaction(writer => {
        const current = writer.get<{ generation: number }>(
          'SELECT generation FROM search_backfill_state WHERE scope = ?',
          options.scope,
        )
        writer.run(`
          INSERT INTO search_backfill_state (
            scope, state, generation, discovered, indexed, degraded,
            last_error_code, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(scope) DO UPDATE SET
            state = excluded.state,
            generation = excluded.generation,
            discovered = excluded.discovered,
            indexed = excluded.indexed,
            degraded = excluded.degraded,
            last_error_code = excluded.last_error_code,
            updated_at_ms = excluded.updated_at_ms
        `,
        options.scope,
        readiness.state,
        readiness.generation ?? current?.generation ?? 0,
        readiness.discovered,
        readiness.indexed,
        readiness.degraded ?? 0,
        readiness.lastErrorCode ?? null,
        readiness.updatedAtMs ?? now())
      })
    },
    querySessionSuggestions: planQuery((selection, requestedLimit?: number) => {
      const limit = clampInteger(requestedLimit, DEFAULT_SESSION_LIMIT, MAX_SESSION_LIMIT)
      const rows = findOwners(selection, matchConditions(selection, {}), limit)
      return {
        sessions: rows.slice(0, limit).map(row => ({ ownerSessionId: row.owner_session_id,
          ownerTranscriptPath: row.owner_transcript_path, projectPath: row.project_path, modifiedAtMs: row.modified_at_ms })),
        truncated: rows.length > limit,
      }
    }),
    query: planQuery((selection, queryOptions: SearchContentQueryOptions = {}) => {
      const { indexed, denseSourceCount } = selection

      const limit = clampInteger(
        queryOptions.limit,
        DEFAULT_SESSION_LIMIT,
        MAX_SESSION_LIMIT,
      )
      const matchesPerSession = clampInteger(
        queryOptions.matchesPerSession,
        DEFAULT_MATCHES_PER_SESSION,
        MAX_MATCHES_PER_SESSION,
      )
      const conditions = matchConditions(selection, queryOptions)
      // For dense terms the first hit in a source is sufficient to establish
      // owner ordering. Count and rank all matching documents only for the
      // visible owners and the extra owner used to determine truncation.
      const owners = denseSourceCount > limit + 1 ? findOwners(selection, conditions, limit) : null
      if (owners?.length === 0) return { sessions: [], truncated: false }
      if (owners) {
        // Drive directly from the <= limit + 1 owner paths via search_sources_owner_idx
        // and search_documents_source_line_idx. Collect narrow locators, retain top-K
        // per owner without SQLite temp B-tree materialization, then fetch bodies by PK.
        const locators = database.read(reader => reader.all<DenseMatchLocatorRow>(`
          SELECT
            document.id,
            document.source_path,
            source.owner_transcript_path,
            source.modified_at_ms,
            document.jsonl_line,
            document.segment_index
          FROM json_each(?) AS target
          CROSS JOIN search_sources AS source INDEXED BY search_sources_owner_idx
            ON source.owner_transcript_path = target.value
          CROSS JOIN search_documents AS document
            ON document.source_path = source.path
          WHERE ${conditions.source} AND ${conditions.document}
        `, JSON.stringify(owners.map(row => row.owner_transcript_path)), ...conditions.bindings))

        const perOwner = new Map<string, { count: number; top: DenseMatchLocatorRow[] }>()
        for (const row of locators) {
          let bucket = perOwner.get(row.owner_transcript_path)
          if (!bucket) {
            bucket = { count: 0, top: [] }
            perOwner.set(row.owner_transcript_path, bucket)
          }
          bucket.count += 1
          const top = bucket.top
          if (top.length < matchesPerSession || compareDenseLocators(row, top[top.length - 1]!) < 0) {
            let insertAt = top.length
            while (insertAt > 0 && compareDenseLocators(row, top[insertAt - 1]!) < 0) insertAt -= 1
            if (insertAt < matchesPerSession) {
              top.splice(insertAt, 0, row)
              if (top.length > matchesPerSession) top.pop()
            }
          }
        }

        const pickedIds: number[] = []
        for (const owner of owners) {
          const bucket = perOwner.get(owner.owner_transcript_path)
          if (!bucket) continue
          for (const item of bucket.top) pickedIds.push(item.id)
        }
        if (pickedIds.length === 0) return { sessions: [], truncated: false }

        const payloads = database.read(reader => reader.all<DensePayloadRow>(`
          SELECT
            document.id,
            document.source_path,
            source.owner_session_id,
            source.owner_transcript_path,
            source.project_path,
            source.modified_at_ms,
            source.size_bytes AS source_size_bytes,
            source.mtime_ms AS source_mtime_ms,
            source.file_identity AS source_file_identity,
            source.fingerprint AS source_fingerprint,
            source.indexed_bytes AS source_indexed_bytes,
            source.parser_version AS source_parser_version,
            document.jsonl_line,
            document.byte_start,
            document.byte_length,
            document.segment_index,
            document.role,
            document.message_id,
            document.timestamp,
            document.body
          FROM (SELECT value AS id FROM json_each(?)) AS picked
          JOIN search_documents AS document ON document.id = picked.id
          JOIN search_sources AS source ON source.path = document.source_path
        `, JSON.stringify(pickedIds)))

        const payloadById = new Map<number, DensePayloadRow>()
        for (const row of payloads) payloadById.set(row.id, row)

        const sessions: SearchContentSessionMatches[] = []
        for (const owner of owners) {
          const bucket = perOwner.get(owner.owner_transcript_path)
          if (!bucket || bucket.top.length === 0) continue
          const matches: SearchContentMatch[] = []
          let header: DensePayloadRow | undefined
          for (const item of bucket.top) {
            const row = payloadById.get(item.id)
            if (!row) continue
            header ??= row
            matches.push({
              sourcePath: row.source_path,
              ownerSessionId: row.owner_session_id,
              ownerTranscriptPath: row.owner_transcript_path,
              projectPath: row.project_path,
              modifiedAtMs: row.modified_at_ms,
              byteStart: row.byte_start,
              byteLength: row.byte_length,
              sourceSizeBytes: row.source_size_bytes,
              sourceMtimeMs: row.source_mtime_ms,
              sourceFileIdentity: row.source_file_identity,
              sourceFingerprint: row.source_fingerprint,
              sourceIndexedBytes: row.source_indexed_bytes,
              sourceParserVersion: row.source_parser_version,
              lineNumber: row.jsonl_line,
              segmentIndex: row.segment_index,
              role: row.role,
              messageId: row.message_id,
              timestamp: row.timestamp,
              body: row.body,
            })
          }
          if (!header) continue
          sessions.push({
            ownerSessionId: header.owner_session_id,
            ownerTranscriptPath: header.owner_transcript_path,
            projectPath: header.project_path,
            modifiedAtMs: header.modified_at_ms,
            matchCount: bucket.count,
            matches,
          })
        }
        return {
          sessions: sessions.slice(0, limit),
          truncated: sessions.length > limit,
        }
      }

      const bindings: SearchContentBinding[] = indexed?.bindings ? [...indexed.bindings] : []
      bindings.push(...conditions.bindings, limit + 1, matchesPerSession)
      const fromClause = `${indexed?.from ?? 'search_documents AS document'}
           JOIN search_sources AS source ON source.path = document.source_path`
      const predicate = indexed ? indexed.filter + ' AND ' : ''
      // Rank narrow locators before looking up payloads. A broad match can
      // otherwise spill every body and source fingerprint to temporary storage
      // multiple times, even for a page showing only a handful of segments.
      const sql = `
        WITH matched AS MATERIALIZED (
          SELECT
            document.id,
            document.source_path,
            source.owner_transcript_path,
            source.modified_at_ms,
            document.jsonl_line,
            document.segment_index
          FROM ${fromClause}
          WHERE ${predicate}${conditions.source} AND ${conditions.document}
        ),
        owner_counts AS (
          SELECT
            owner_transcript_path,
            MAX(modified_at_ms) AS owner_modified_at_ms,
            COUNT(*) AS owner_match_count
          FROM matched
          GROUP BY owner_transcript_path
        ),
        limited_owners AS (
          SELECT
            owner_transcript_path,
            owner_match_count,
            ROW_NUMBER() OVER (
              ORDER BY owner_modified_at_ms DESC, owner_transcript_path
            ) AS owner_rank
          FROM owner_counts
          ORDER BY owner_modified_at_ms DESC, owner_transcript_path
          LIMIT ?
        ),
        ranked_matches AS (
          SELECT
            matched.id,
            limited_owners.owner_rank,
            limited_owners.owner_match_count,
            ROW_NUMBER() OVER (
              PARTITION BY matched.owner_transcript_path
              ORDER BY matched.modified_at_ms DESC,
                matched.source_path, matched.jsonl_line, matched.segment_index
            ) AS match_rank
          FROM matched
          JOIN limited_owners USING (owner_transcript_path)
        )
        SELECT
          ranked_matches.owner_rank,
          ranked_matches.owner_match_count,
          document.source_path,
          source.owner_session_id,
          source.owner_transcript_path,
          source.project_path,
          source.modified_at_ms,
          source.size_bytes AS source_size_bytes,
          source.mtime_ms AS source_mtime_ms,
          source.file_identity AS source_file_identity,
          source.fingerprint AS source_fingerprint,
          source.indexed_bytes AS source_indexed_bytes,
          source.parser_version AS source_parser_version,
          document.jsonl_line,
          document.byte_start,
          document.byte_length,
          document.segment_index,
          document.role,
          document.message_id,
          document.timestamp,
          document.body
        FROM ranked_matches
        JOIN search_documents AS document ON document.id = ranked_matches.id
        JOIN search_sources AS source ON source.path = document.source_path
        WHERE ranked_matches.match_rank <= ?
        ORDER BY ranked_matches.owner_rank, ranked_matches.match_rank
      `

      const rows = database.read(reader => reader.all<MatchRow>(sql, ...bindings))

      const grouped = new Map<number, SearchContentSessionMatches>()
      for (const row of rows) {
        let session = grouped.get(row.owner_rank)
        if (!session) {
          session = {
            ownerSessionId: row.owner_session_id,
            ownerTranscriptPath: row.owner_transcript_path,
            projectPath: row.project_path,
            modifiedAtMs: row.modified_at_ms,
            matchCount: row.owner_match_count,
            matches: [],
          }
          grouped.set(row.owner_rank, session)
        }
        session.matches.push({
          sourcePath: row.source_path,
          ownerSessionId: row.owner_session_id,
          ownerTranscriptPath: row.owner_transcript_path,
          projectPath: row.project_path,
          modifiedAtMs: row.modified_at_ms,
          byteStart: row.byte_start,
          byteLength: row.byte_length,
          sourceSizeBytes: row.source_size_bytes,
          sourceMtimeMs: row.source_mtime_ms,
          sourceFileIdentity: row.source_file_identity,
          sourceFingerprint: row.source_fingerprint,
          sourceIndexedBytes: row.source_indexed_bytes,
          sourceParserVersion: row.source_parser_version,
          lineNumber: row.jsonl_line,
          segmentIndex: row.segment_index,
          role: row.role,
          messageId: row.message_id,
          timestamp: row.timestamp,
          body: row.body,
        })
      }

      const sessions = [...grouped.values()]
      return {
        sessions: sessions.slice(0, limit),
        truncated: sessions.length > limit,
      }
    }),
  }
}
