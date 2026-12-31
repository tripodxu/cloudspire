import { Database } from 'bun:sqlite'
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ApiError } from '../../../middleware/errorHandler.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { researchIdSchema } from '../../../../shared/research.js'
import { LOCAL_INDEX_BUSY_TIMEOUT_MS, prepareManagedDatabasePath } from '../../localIndex/managedDatabasePath.js'
import { resolveLocalIndexMode } from '../../localIndex/config.js'
import { type Citation, citationSchema } from './bibliography.js'
import { fullTextProjection, projectionFor, searchableText } from './textMatch.js'
import { catalogText, fingerprint, makePaper, MAX_ARCHIVE_PART_BYTES, paperSchema, titleKey, type Paper, type Attachment, type CatalogFilter, matchesFilter } from './model.js'
import type { PaperUnit } from './pdf.js'

export type PaperStorageOptions = {
  // The desktop host binds grants to a live profile and project. Keep the
  // on-disk lookup key independent of the profile directory for relocation.
  scopeId: string
  projectKey?: string
  home?: string
  create?: boolean
  index?: boolean
}
export type StoredSource = {
  id: string
  attachment: Attachment
  external: string | null
}
type Saved = { data: string }
type UnitRow = { unitId: string; ordinal: number; body: string; locator: string }
type RequestReceipt = { digest: string; result: string }
const currentVersion = 2
const catalogueSchema = `
  CREATE TABLE catalogue(
    id TEXT PRIMARY KEY REFERENCES papers ON DELETE CASCADE, work TEXT NOT NULL,
    doi TEXT, arxiv TEXT, url TEXT, title TEXT, body TEXT, updated TEXT NOT NULL
  );
  CREATE INDEX by_doi ON catalogue(doi);
  CREATE INDEX by_arxiv ON catalogue(arxiv);
  CREATE INDEX by_url ON catalogue(url);
  CREATE INDEX by_title ON catalogue(title);
  CREATE INDEX by_work ON catalogue(work);`

function workKeys({ doi, arxiv }: Citation): [string, string, string] {
  const root = arxiv?.replace(/v\d+$/, '') ?? ''
  return [doi ?? '', root, root ? root + 'v[0-9]*' : '']
}

function catalogueRow(paper: Paper) {
  const c = paper.citation
  return [
    paper.id, paper.workId, c.doi ?? null, c.arxiv ?? null, c.url ?? null,
    titleKey(c.title), catalogText(paper), paper.updatedAt,
  ] as const
}

// Disposable only. Updates to the normalized projection outside a rebuild
// invalidate the row so that a partial projection falls back to the original.
const projectionFormat = '3'
const projectionSchema = `
  INSERT OR REPLACE INTO meta(key,value) VALUES ('projectionFormat','${projectionFormat}');
  CREATE TABLE IF NOT EXISTS projection(
    source TEXT NOT NULL, ordinal INTEGER NOT NULL, normalized TEXT NOT NULL,
    PRIMARY KEY(source, ordinal), FOREIGN KEY(source,ordinal) REFERENCES units ON DELETE CASCADE
  );
  CREATE TRIGGER IF NOT EXISTS invalidate_projection AFTER UPDATE ON projection BEGIN
    DELETE FROM projection WHERE source=NEW.source AND ordinal=NEW.ordinal;
  END;`

function paperDatabasePath(home: string, scopeId: string, create: boolean) {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(scopeId) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(scopeId) || scopeId.endsWith('.')) {
    throw ApiError.badRequest('Invalid scope')
  }
  const folders = ['cloudspire', 'research', 'v1', scopeId, 'papers']
  const path = join(home, ...folders, 'library.sqlite')
  if (!create && !existsSync(path)) return ':memory:'
  if (create) mkdirSync(home, { recursive: true, mode: 0o700 })
  let parent = realpathSync(home)
  for (const folder of folders) {
    const next = join(parent, folder)
    if (create && !existsSync(next)) {
      try { mkdirSync(next, { mode: 0o700 }) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const stat = lstatSync(next)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw ApiError.forbidden('Invalid library directory')
    parent = next
  }
  const databasePath = join(parent, 'library.sqlite')
  prepareManagedDatabasePath({ databasePath, filename: 'library.sqlite' })
  return databasePath
}

function fromRow(row: Saved) {
  return paperSchema.parse(JSON.parse(row.data))
}

function fromUnit(row: UnitRow): PaperUnit {
  return { ...JSON.parse(row.locator), unitId: row.unitId, text: row.body }
}

// Protected records and reader edits live outside the disposable LocalIndex.
// SQLite commits the attachment, text, and its bounded search projection together.
export class PaperStore {
  readonly scopeId: string
  readonly ownerId: string
  readonly index: boolean
  readonly #db: Database

  constructor(options: PaperStorageOptions) {
    this.ownerId = researchIdSchema.parse(options.scopeId)
    const projectKey = researchIdSchema.optional().parse(options.projectKey)
    this.index = options.index ?? resolveLocalIndexMode().mode === 'on'
    const file = paperDatabasePath(options.home ?? getClaudeConfigHomeDir(), projectKey ?? this.ownerId, !!options.create)
    this.#db = new Database(file, { create: true, strict: true })
    try {
      const version = this.#db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
      if (version > currentVersion) throw new ApiError(503, 'Newer paper format', 'FUTURE_VERSION')
      this.#db.exec(`PRAGMA busy_timeout = ${LOCAL_INDEX_BUSY_TIMEOUT_MS}; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY`)
      if (version < currentVersion) this.migrate(version, projectKey)
      const meta = this.#db.query<{ value: string }, [string]>('SELECT value FROM meta WHERE key=?')
      const scope = meta.get('scope')?.value
      if (!scope || meta.get('project')?.value !== projectKey || (!projectKey && scope !== this.ownerId)) {
        throw ApiError.forbidden('Library scope mismatch')
      }
      this.scopeId = researchIdSchema.parse(scope)
    } catch (error) {
      this.close()
      throw error
    }
  }

  private migrate(version: number, projectKey?: string) {
    const db = this.#db
    this.atomic(() => {
      // Only an empty database can be initialized without a version. A table
      // named papers alone does not establish the legacy edition format.
      if (version === 0 && db.query('SELECT 1 FROM sqlite_master LIMIT 1').get()) {
        throw new ApiError(503, 'Unrecognized paper format', 'UNSUPPORTED_VERSION')
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS papers(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        ${catalogueSchema}
        CREATE TABLE blobs(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
        CREATE TABLE sources(
          source TEXT PRIMARY KEY, edition TEXT NOT NULL REFERENCES papers ON DELETE CASCADE,
          hash TEXT NOT NULL, revision TEXT NOT NULL, external TEXT, managed INTEGER NOT NULL
        );
        CREATE INDEX by_hash ON sources(hash);
        CREATE INDEX by_edition ON sources(edition);
        CREATE TABLE units(
          source TEXT NOT NULL REFERENCES sources ON DELETE CASCADE, ordinal INTEGER NOT NULL,
          unitId TEXT NOT NULL, body TEXT NOT NULL, locator TEXT NOT NULL,
          PRIMARY KEY(source, ordinal), UNIQUE(source, unitId)
        );
        ${projectionSchema}
        CREATE TABLE merges(id TEXT PRIMARY KEY, target TEXT NOT NULL, original TEXT NOT NULL, editions TEXT NOT NULL, at TEXT NOT NULL, undone INTEGER DEFAULT 0);
        CREATE TABLE receipts(id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);
      `)
      // Persist a random evidence namespace in the protected library. An
      // empty library in another profile cannot share the project's refs.
      const scope = projectKey ? randomUUID() : this.ownerId
      db.query("INSERT INTO meta VALUES ('scope',?),('generation',?)").run(scope, randomUUID())
      if (projectKey) db.query("INSERT INTO meta VALUES ('project',?)").run(projectKey)
      if (version === 1) {
        // V1 was a per-edition metadata-only fixture. Keep extensions and an
        // in-transaction copy of its exact bytes until that record is erased.
        db.exec('CREATE TABLE legacy AS SELECT id,data FROM papers')
        for (const row of db.query<{ id: string; data: string }, []>('SELECT id,data FROM papers').all()) {
          const old = JSON.parse(row.data)
          if (old.version !== 1 || old.id !== row.id || old.attachments?.length) throw ApiError.conflict('Unsupported legacy record')
          const citation = citationSchema.loose().parse(old.citation)
          const paper = paperSchema.parse({ ...makePaper(citation, 'legacy'), ...old, version: 2 })
          this.writeRecord(paper, scope)
        }
      }
      db.exec('PRAGMA user_version=2')
    })
  }

  close() {
    try {
      if (this.#db.inTransaction) this.#db.exec('ROLLBACK')
    } finally {
      this.#db.clearQueryCache()
      this.#db.close()
    }
  }

  // A read snapshot lasts only for the synchronous work passed here.
  // Callers release it before yielding or opening any external original.
  readBatch<T>(operation: () => T) {
    return this.#db.transaction(operation).deferred()
  }

  atomic<T>(operation: () => T) {
    return this.#db.transaction(operation).immediate()
  }

  generation() {
    return this.#db.query<{ value: string }, []>("SELECT value FROM meta WHERE key='generation'").get()!.value
  }

  // Only compare within this connection and this request. total_changes()
  // covers our own writes, data_version covers commits by other connections.
  readStamp() {
    const row = this.#db.query<{ local: number; other: number }, []>(
      'SELECT total_changes() AS local, data_version AS other FROM pragma_data_version',
    ).get()!
    return row.local + '.' + row.other
  }

  private invalidate() {
    this.#db.query("UPDATE meta SET value=? WHERE key='generation'").run(randomUUID())
  }

  replay<T>(actor: string, requestId: string, input: unknown): T | undefined {
    const key = fingerprint(JSON.stringify([actor, requestId]))
    const hit = this.#db.query<RequestReceipt, [string]>('SELECT digest,result FROM receipts WHERE id=?').get(key)
    if (!hit) return
    if (hit.digest !== fingerprint(JSON.stringify(input))) throw ApiError.conflict('Request ID reused')
    return JSON.parse(hit.result) as T
  }

  // Each request owns its connection. Replaying an earlier result must not
  // invalidate a newer selection or move a paired chat back to an old revision.
  #committed = false
  get committed() {
    return this.#committed
  }

  // Only identifiers/counters are receipted. No notes, paths, titles or source text.
  receipt<T>(actor: string, requestId: string, input: unknown, write: () => T): T {
    const key = fingerprint(JSON.stringify([actor, requestId]))
    const digest = fingerprint(JSON.stringify(input))
    let inserted = false
    const value = this.atomic(() => {
      const hit = this.replay<T>(actor, requestId, input)
      if (hit !== undefined) return hit
      const result = write()
      this.#db.query('INSERT INTO receipts VALUES(?,?,?)').run(key, digest, JSON.stringify(result))
      inserted = true
      return result
    })
    this.#committed = inserted
    return value
  }

  get(id: string) {
    const row = this.#db.query<Saved, [string]>('SELECT data FROM papers WHERE id=?').get(id)
    if (!row) return null
    const paper = fromRow(row)
    if (paper.id !== id) throw ApiError.conflict('Paper identity mismatch')
    return paper
  }

  require(id: string, expectedRevision?: string) {
    const paper = this.get(id)
    if (!paper) throw ApiError.notFound('Paper unavailable')
    if (expectedRevision && paper.revision !== expectedRevision) throw ApiError.conflict('Paper changed')
    return paper
  }

  // Re-evaluate the derived catalog after another connection commits. The
  // schema and row counts are checked once per snapshot, never per result.
  private catalogVersion?: number

  private hasCatalog() {
    const version = this.#db.query<{ data_version: number }, []>('PRAGMA data_version').get()!.data_version
    if (this.catalogVersion === version) return true
    const columns = this.#db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('catalogue') ORDER BY cid").all()
    if (columns.map(column => column.name).join() !== 'id,work,doi,arxiv,url,title,body,updated') return false
    if (this.#db.query<{ n: number }, []>('SELECT count(*) AS n FROM catalogue').get()!.n !== this.count()) return false
    this.catalogVersion = version
    return true
  }

  private requireCatalog() {
    if (!this.hasCatalog()) throw ApiError.conflict('Rebuild the paper catalog before editing')
  }

  save(paper: Paper) {
    this.requireCatalog()
    this.writeRecord(paper)
  }

  private writeRecord(paper: Paper, scope = this.scopeId) {
    const p = paperSchema.parse(paper)
    const data = JSON.stringify(p)
    // JSONL keeps each edition intact. Reserve room for its frame and for
    // the pending scope added to every linked file on a portable restore.
    const linked = p.attachments.filter(a => a.storage === 'external' && !a.revoked).length
    const envelope = '{"kind":"records","records":[]}'.length
    const pending = linked * (',"pendingScope":""'.length + scope.length - 1)
    if (Buffer.byteLength(data) + envelope + pending > MAX_ARCHIVE_PART_BYTES) {
      throw new ApiError(413, 'Record exceeds archive limit', 'TOO_LARGE')
    }
    this.#db.query('INSERT INTO papers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(p.id, data)
    this.#db.query('INSERT OR REPLACE INTO catalogue VALUES(?,?,?,?,?,?,?,?)')
      .run(...catalogueRow(p))
    this.invalidate()
  }

  update(paper: Paper) {
    paper.revision = randomUUID()
    paper.updatedAt = new Date().toISOString()
    this.save(paper)
    return { id: paper.id, revision: paper.revision }
  }

  candidates(c: Citation, hash?: string) {
    this.requireCatalog()
    // Conference proceedings can have thousands of papers at one URL.
    // Only an identical URL record can be a candidate without a stable ID.
    const rows = this.#db.query<{ id: string }, (string | null)[]>(`
      SELECT id FROM catalogue WHERE doi=? OR arxiv=?
      UNION SELECT edition AS id FROM sources WHERE hash=?
      UNION SELECT c.id FROM catalogue c JOIN papers p ON c.id=p.id
        WHERE c.url=? AND json_extract(p.data,'$.citation.raw')=? LIMIT 65`)
      .all(c.doi ?? null, c.arxiv ?? null, hash ?? null, c.doi || c.arxiv ? null : c.url ?? null, c.raw ?? null)
    return rows.map(row => this.require(row.id))
  }

  workFamily(citation: Citation, exclude = '') {
    if (!citation.arxiv && !citation.doi) return
    this.requireCatalog()
    const matches = this.#db.query<{ id: string; workId: string }, string[]>(`
      SELECT min(id) AS id, work AS workId FROM catalogue
      WHERE id<>? AND (doi=? OR arxiv=? OR arxiv GLOB ?)
      GROUP BY work LIMIT 2
    `).all(exclude, ...workKeys(citation))
    // Multiple plausible works stay separate until the user decides.
    return matches.length === 1 ? matches[0] : undefined
  }

  reconcileWork(paper: Paper, before: Citation) {
    const [oldDoi, oldFamily] = workKeys(before)
    const [doi, family] = workKeys(paper.citation)
    if (oldDoi === doi && oldFamily === family) return
    this.requireCatalog()
    // Never move a member out of a user-created group behind their back.
    // Related versions still expose the other possible work for review.
    if (this.#db.query('SELECT 1 FROM merges WHERE target=? AND undone=0 LIMIT 1').get(paper.workId)) return
    const parent = this.workFamily(paper.citation, paper.id)
    if (parent) {
      if (parent.workId === paper.workId) return
      paper.workId = parent.workId
      this.inheritMerges(parent.id, paper.id)
    } else if (!(doi && oldDoi === doi || family && oldFamily === family) &&
        this.#db.query('SELECT 1 FROM catalogue WHERE work=? AND id<>? LIMIT 1').get(paper.workId, paper.id)) {
      paper.workId = randomUUID()
    }
  }

  inheritMerges(member: string, edition: string) {
    // A revision added between merge and undo follows its predecessor
    // through the same chain of outstanding work links.
    this.#db.query(`
      UPDATE merges SET editions=json_insert(editions, '$[#]', ?)
      WHERE undone=0 AND EXISTS(SELECT 1 FROM json_each(merges.editions) WHERE value=?)
    `).run(edition, member)
  }

  relatedVersions(paper: Paper) {
    if (!this.hasCatalog()) return []
    const key = titleKey(paper.citation.title)
    const rows = this.#db.query<{ id: string; work: string }, string[]>(`
      SELECT id, work FROM catalogue
      WHERE id<>? AND (work=? OR (title=? AND title<>'') OR doi=? OR arxiv=? OR arxiv GLOB ?)
      ORDER BY work=? DESC, id LIMIT 64`).all(paper.id, paper.workId, key, ...workKeys(paper.citation), paper.workId)
    return rows.map(({ id, work }) => ({ id, sameWork: work === paper.workId }))
  }

  // Backups and rebuilds walk the protected keys in the same order. Neither
  // the completeness nor the ordering of the search catalog is authoritative.
  recordIds(total: number, offset = 0, limit = total) {
    const ids = this.#db.query<{ id: string }, [number, number]>(
      'SELECT id FROM papers ORDER BY id LIMIT ? OFFSET ?',
    ).all(limit, offset)
    if (ids.length !== Math.min(limit, total - offset)) throw ApiError.conflict('Incomplete library')
    return ids.map(row => row.id)
  }

  // The project navigator does not need PDFs, citations, notes, or file paths.
  // Read a bounded batch of display labels from the authoritative records.
  navigationLabels(after: string, limit: number) {
    return this.#db.query<{ id: string; fields: string }, [string, number]>(`
      SELECT id, json_extract(data, '$.id', '$.labels.status', '$.labels.favorite',
        '$.labels.folder', '$.labels.collections', '$.labels.categories', '$.labels.tags', '$.labels.topics') AS fields
      FROM papers WHERE id > ? ORDER BY id LIMIT ?`).all(after, limit)
  }

  ids(query = '', offset = 0, limit = 1001) {
    const body = projectionFor(query)
    if (!this.hasCatalog()) {
      // Keep the desktop and its explicit rebuild action reachable without
      // repairing any data on read or treating missing rows as an empty library.
      const ids: string[] = []
      // The fallback can break early. Finalize the iterator before the next request.
      using rows = this.#db.prepare<{ id: string }, []>(
        "SELECT id FROM papers ORDER BY json_extract(data,'$.updatedAt') DESC, id",
      )
      for (const { id } of rows.iterate()) {
        if (body && !catalogText(this.require(id)).includes(body)) continue
        if (offset > 0) { offset--; continue }
        if (ids.length === limit) break
        ids.push(id)
      }
      return ids
    }
    return this.#db.query<{ id: string }, [string, number, number]>(`
      SELECT id FROM catalogue WHERE instr(body,?)>0 ORDER BY updated DESC, id LIMIT ? OFFSET ?`)
      .all(body, limit, offset).map(row => row.id)
  }

  // For off-screen metadata results, the serialized record bounds the
  // card size (plus its counters). No notes, raw imports or alternatives
  // need to enter JS merely to count the preceding pages.
  catalogEstimate(id: string, filters?: CatalogFilter) {
    if (!filters) {
      const row = this.#db.query<{ bytes: number }, [string]>(
        'SELECT length(CAST(data AS BLOB)) AS bytes FROM papers WHERE id=?',
      ).get(id)
      if (!row) throw ApiError.notFound('Paper unavailable')
      return row.bytes + 256
    }
    const row = this.#db.query<{ bytes: number; fields: string }, [string]>(`
      SELECT length(CAST(data AS BLOB)) AS bytes,
        json_extract(data,'$.id','$.labels','$.citation.authors','$.citation.year',
          '$.citation.journal','$.citation.conference','$.citation.keywords') AS fields
      FROM papers WHERE id=?`).get(id)
    if (!row) throw ApiError.notFound('Paper unavailable')
    const [key, labels, authors, year, journal, conference, keywords] = JSON.parse(row.fields)
    if (key !== id) throw ApiError.conflict('Paper identity mismatch')
    const citation = { authors, year, journal, conference, keywords }
    return matchesFilter({ labels, citation }, filters) ? row.bytes + 256 : 0
  }

  notesCiting(sourceId: string) {
    return this.#db.query<{ id: string }, [string]>(`
      SELECT id FROM papers p WHERE EXISTS (
        SELECT 1 FROM json_each(p.data,'$.notes') n, json_each(n.value,'$.links') l
        WHERE json_extract(l.value,'$.ref.sourceId')=?
      )`).all(sourceId)
  }

  fullTextIds() {
    if (!this.hasCatalog()) {
      return this.#db.query<{ id: string }, []>(`
        SELECT id FROM papers p WHERE EXISTS (SELECT 1 FROM sources s WHERE s.edition=p.id)
        ORDER BY json_extract(data,'$.updatedAt') DESC, id LIMIT 10001`).all().map(row => row.id)
    }
    return this.#db.query<{ id: string }, []>(`
      SELECT id FROM catalogue c WHERE EXISTS (SELECT 1 FROM sources s WHERE s.edition=c.id)
      ORDER BY updated DESC,id LIMIT 10001`).all().map(row => row.id)
  }

  isCurrent(id: string, paperRevision: string, sourceId: string, sourceRevision: string) {
    return !!this.#db.query<{ valid: number }, string[]>(`
      SELECT 1 AS valid FROM sources s JOIN papers p ON s.edition=p.id
      WHERE s.source=? AND s.edition=? AND s.revision=? AND json_extract(p.data,'$.revision')=?
    `).get(sourceId, id, sourceRevision, paperRevision)
  }

  count() {
    return this.#db.query<{ n: number }, []>('SELECT count(*) AS n FROM papers').get()!.n
  }

  source(sourceId: string): StoredSource | null {
    const row = this.#db.query<{ edition: string; external: string | null; revision: string; hash: string }, [string]>(
      'SELECT edition,external,revision,hash FROM sources WHERE source=?',
    ).get(sourceId)
    if (!row) return null
    const attachment = this.get(row.edition)?.attachments.find(a => a.sourceId === sourceId)
    if (!attachment || attachment.revoked || attachment.revision !== row.revision ||
      attachment.fingerprint !== row.hash || (attachment.storage === 'external') !== !!row.external) return null
    return { id: row.edition, attachment, external: row.external }
  }

  // SQLite can inspect a BLOB's length without reading it into memory.
  // Avoid allocating the first 48 MiB again when a paged export is required.
  encodedOriginalBytes() {
    return this.#db.query<{ n: number }, []>(
      'SELECT coalesce(sum(((length(bytes)+2)/3)*4),0) AS n FROM blobs',
    ).get()!.n
  }

  nextManaged(after: string) {
    return this.#db.query<{ source: string; duplicate: number }, [string]>(`
      SELECT s.source, EXISTS(
        SELECT 1 FROM sources earlier WHERE earlier.hash=s.hash AND earlier.managed=1 AND earlier.source<s.source
      ) AS duplicate
      FROM sources s WHERE s.managed=1 AND s.source>? ORDER BY s.source LIMIT 1
    `).get(after)
  }

  // A restore has a dedicated connection. SQLite rolls back a partial
  // transaction on close, client loss or process exit. No staging copies
  // of private files, filenames or untrusted databases are opened.
  beginRestore() {
    this.#db.exec('BEGIN IMMEDIATE')
    if (this.count()) {
      this.#db.exec('ROLLBACK')
      throw ApiError.conflict('Restore only into an empty library')
    }
    this.clearOrphanMerges()
    return () => this.#db.exec('COMMIT')
  }

  // SQLite reads length(BLOB) from its record header, without fetching
  // overflow pages. A candidate still has to pass full byte verification.
  hasManaged(hash: string, size: number) {
    return !!this.#db.query<{ valid: number }, [string, number]>(
      'SELECT 1 AS valid FROM blobs WHERE hash=? AND length(bytes)=?',
    ).get(hash, size)
  }

  managed(hash: string) {
    return this.#db.query<{ bytes: Uint8Array }, [string]>('SELECT bytes FROM blobs WHERE hash=?').get(hash)?.bytes
  }

  publish(id: string, attachment: Attachment, units: PaperUnit[], original: Uint8Array, external?: string) {
    const { sourceId, fingerprint: hash, revision } = attachment
    if (fingerprint(original) !== hash || units.length !== attachment.count) throw ApiError.conflict('Original changed')
    if (!external) this.#db.query('INSERT OR IGNORE INTO blobs VALUES (?,?)').run(hash, original)
    this.#db.query('INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?,?)')
      .run(sourceId, id, hash, revision, external ?? null, !external)
    const insert = this.#db.query('INSERT INTO units VALUES (?,?,?,?,?)')
    const project = this.index && this.hasProjection() ? this.#db.query('INSERT INTO projection VALUES(?,?,?)') : null
    units.forEach(({ text, unitId, ...locator }, position) => {
      insert.run(sourceId, position, unitId, text, JSON.stringify(locator))
      project?.run(sourceId, position, searchableText(text))
    })
  }

  readablePages(sourceId: string) {
    return this.#db.query<{ page: number }, [string]>(
      "SELECT DISTINCT json_extract(locator,'$.page') AS page FROM units WHERE source=?",
    ).all(sourceId).map(row => row.page)
  }

  unit(sourceId: string, unitId: string) {
    const row = this.#db.query<UnitRow, [string, string]>(
      'SELECT * FROM units WHERE source=? AND unitId=?',
    ).get(sourceId, unitId)
    return row && fromUnit(row)
  }

  units(sourceId: string, offset: number, limit: number, section?: string, page?: number) {
    const rows = this.#db.query<UnitRow, (string | number | null)[]>(`
      SELECT * FROM units WHERE source=?
      AND (? IS NULL OR json_extract(locator,'$.section')=?)
      AND (? IS NULL OR json_extract(locator,'$.page')=?)
      ORDER BY ordinal LIMIT ? OFFSET ?`).all(sourceId, section ?? null, section ?? null, page ?? null, page ?? null, limit, offset)
    return rows.map(fromUnit)
  }

  private hasProjection() {
    return this.#db.query<{ valid: number }, []>(`
      SELECT count(*) AS valid FROM pragma_table_info('projection')
      WHERE name IN ('source', 'ordinal', 'normalized')
        AND EXISTS(SELECT 1 FROM meta WHERE key='projectionFormat' AND value='${projectionFormat}')`).get()?.valid === 3
  }

  // A missing, partial or disabled projection is not an empty search. Each
  // fallback reads a bounded number of canonical units, never another scope.
  matches(sourceId: string, query: string, offset: number, limit: number, count: number) {
    const needle = fullTextProjection(query)
    if (!needle) return { rows: [], scanned: count }
    if (this.index && this.hasProjection() && this.#db.query<{ n: number }, [string]>(
      'SELECT count(*) AS n FROM projection WHERE source=?',
    ).get(sourceId)?.n === count) {
      const rows = this.#db.query<UnitRow, [string, number, string, number]>(`
        SELECT u.ordinal,u.unitId,u.body FROM projection p JOIN units u USING(source,ordinal)
        WHERE p.source=? AND p.ordinal>=? AND instr(p.normalized,?)>0 ORDER BY p.ordinal LIMIT ?`)
        .all(sourceId, offset, needle, limit)
      return { rows, scanned: rows.length === limit ? rows.at(-1)!.ordinal + 1 : count }
    }
    // Bun 1.4 keeps a cached iterator active after an early break.
    // Dispose an uncached statement so the next scan can bind a new offset.
    using batch = this.#db.prepare<UnitRow, [string, number]>(
      'SELECT ordinal,unitId,body FROM units WHERE source=? AND ordinal>=? ORDER BY ordinal LIMIT 4096',
    )
    const rows: UnitRow[] = []
    let scanned = offset
    for (const row of batch.iterate(sourceId, offset)) {
      scanned = row.ordinal + 1
      if (!searchableText(row.body).includes(needle)) continue
      rows.push(row)
      if (rows.length >= limit) break
    }
    return { rows, scanned }
  }

  private async stageCatalog(verify: () => void) {
    const total = this.count()
    const insert = this.#db.query('INSERT INTO temp.staged_catalogue VALUES (?,?,?,?,?,?,?,?)')
    let bytes = 0
    for (let offset = 0; offset < total; offset += 32) {
      const ids = this.recordIds(total, offset, 32)
      this.#db.transaction(() => {
        for (const id of ids) {
          const row = catalogueRow(this.require(id))
          bytes += Buffer.byteLength(row[6]) + Buffer.byteLength(row[5]) + 256
          if (bytes > 128 * 1024 * 1024) throw new ApiError(413, 'Catalog too large', 'TOO_LARGE')
          insert.run(...row)
        }
      })()
      await new Promise<void>(resolve => setImmediate(resolve))
      verify()
    }
  }

  async rebuild(check: () => void, request?: { actor: string; requestId: string }) {
    check()
    type Result = { count: number; indexed: boolean }
    const input = ['rebuild']
    if (request) {
      const prior = this.replay<Result>(request.actor, request.requestId, input)
      if (prior) return prior
    }
    // Keep the previous index readable. A connection-local staging table
    // permits cancellation without a transaction or lock across an await.
    const snapshot = this.generation()
    const verify = () => {
      check()
      if (snapshot !== this.generation()) throw ApiError.conflict('Library changed')
    }
    this.#db.exec('CREATE TEMP TABLE staged_projection(source TEXT, ordinal INTEGER, normalized TEXT)')
    let count = 0
    let bytes = 0
    try {
      this.#db.exec('CREATE TEMP TABLE staged_catalogue(id PRIMARY KEY, work, doi, arxiv, url, title, body, updated)')
      await this.stageCatalog(verify)
      if (this.index) {
        const add = this.#db.query('INSERT INTO temp.staged_projection VALUES (?,?,?)')
        const rows = this.#db.query<{ source: string; ordinal: number; body: string }, [string, number]>(
          'SELECT source,ordinal,body FROM units WHERE (source,ordinal) > (?,?) ORDER BY source,ordinal LIMIT 128',
        )
        let source = ''
        let ordinal = -1
        for (;;) {
          const page = rows.all(source, ordinal)
          if (!page.length) break
          this.#db.transaction(() => {
            for (const row of page) {
              const text = searchableText(row.body)
              bytes += Buffer.byteLength(text) + row.source.length + 32
              if (bytes > 128 * 1024 * 1024) throw new ApiError(413, 'Index too large', 'TOO_LARGE')
              add.run(row.source, row.ordinal, text)
              count++
            }
          })()
          source = page.at(-1)!.source
          ordinal = page.at(-1)!.ordinal
          await new Promise<void>(resolve => setImmediate(resolve))
          verify()
        }
      }
      const publish = () => {
        verify()
        // Only the two derived tables are replaced on an explicit rebuild.
        // Preserve the exact protected records, file mappings and receipts.
        this.#db.exec('DROP TABLE IF EXISTS main.catalogue')
        this.#db.exec(catalogueSchema)
        this.#db.exec('INSERT INTO main.catalogue SELECT * FROM temp.staged_catalogue')
        this.catalogVersion = undefined
        this.#db.exec('DROP TABLE IF EXISTS main.projection')
        this.#db.exec(projectionSchema)
        this.#db.exec('INSERT INTO main.projection SELECT * FROM temp.staged_projection')
        verify()
        this.invalidate()
        return { count, indexed: this.index }
      }
      return request
        ? this.receipt(request.actor, request.requestId, input, publish)
        : this.atomic(publish)
    } finally {
      this.#db.exec('DROP TABLE IF EXISTS temp.staged_catalogue; DROP TABLE IF EXISTS temp.staged_projection')
    }
  }

  changeWork(id: string, targetId: string, expectedRevision: string, targetRevision: string) {
    this.requireCatalog()
    const paper = this.require(id, expectedRevision)
    const target = this.require(targetId, targetRevision)
    if (paper.workId === target.workId) throw ApiError.conflict('Already linked')
    const group = this.#db.query<{ id: string }, [string]>('SELECT id FROM catalogue WHERE work=?').all(paper.workId)
    const mergeId = randomUUID()
    this.#db.query('INSERT INTO merges(id,target,original,editions,at) VALUES(?,?,?,?,?)')
      .run(mergeId, target.workId, paper.workId, JSON.stringify(group.map(g => g.id)), new Date().toISOString())
    for (const member of group) this.update({ ...this.require(member.id), workId: target.workId })
    return { mergeId, id }
  }

  clearOrphanMerges() {
    // A portable backup brings its own ordered history, including undos.
    // Keep all dependencies for surviving works until the library is empty.
    this.#db.exec('DELETE FROM merges WHERE NOT EXISTS (SELECT 1 FROM papers)')
  }

  mergeRecords() {
    return this.#db.query<{ id: string; target: string; original: string; editions: string; at: string; undone: number }, []>(
      'SELECT * FROM merges ORDER BY rowid LIMIT 10001',
    ).all().map(row => ({ ...row, editions: JSON.parse(row.editions) as string[] }))
  }

  restoreMerge(record: ReturnType<PaperStore['mergeRecords']>[number]) {
    this.#db.query('INSERT INTO merges VALUES(?,?,?,?,?,?)')
      .run(record.id, record.target, record.original, JSON.stringify(record.editions), record.at, record.undone)
  }

  history(workId: string) {
    return this.#db.query<{ id: string; at: string; undone: number }, [string]>(
      'SELECT id,at,undone FROM merges WHERE target=? ORDER BY rowid DESC LIMIT 100',
    ).all(workId)
  }

  undo(mergeId: string) {
    this.requireCatalog()
    const merge = this.#db.query<{ target: string; original: string; editions: string }, [string]>(
      'SELECT target,original,editions FROM merges WHERE id=? AND undone=0',
    ).get(mergeId)
    if (!merge) throw ApiError.conflict('Merge unavailable')
    for (const id of JSON.parse(merge.editions)) {
      const paper = this.get(id)
      if (!paper) continue
      if (paper.workId !== merge.target) throw ApiError.conflict('Undo later merges first')
      this.update({ ...paper, workId: merge.original })
    }
    this.#db.query('UPDATE merges SET undone=1 WHERE id=?').run(mergeId)
    return { mergeId }
  }

  // Called after the protected record is updated or removed in the same
  // receipt transaction. Damaged projections may have lost their cascades.
  private forgetSources(id: string, attachments: Attachment[]) {
    if (!attachments.length) return
    const keys = JSON.stringify(attachments.map(file => file.sourceId))
    const affected = 'source IN (SELECT value FROM json_each(?))'
    if (this.#db.query(`SELECT 1 FROM sources WHERE ${affected} AND edition<>?`).get(keys, id)) {
      throw ApiError.conflict('Attachment owner changed')
    }
    if (this.#db.query("SELECT 1 FROM pragma_table_info('projection') WHERE name='source'").get()) {
      this.#db.query(`DELETE FROM projection WHERE ${affected}`).run(keys)
    }
    this.#db.query(`DELETE FROM units WHERE ${affected}`).run(keys)
    this.#db.query(`DELETE FROM sources WHERE ${affected}`).run(keys)

    // Deleting one edition must never collect unrelated files. A surviving
    // managed copy can be referenced even if its source mapping is missing.
    const hashes = attachments.filter(a => a.storage === 'managed').map(a => a.fingerprint)
    if (hashes.length) this.#db.query(`
      DELETE FROM blobs WHERE hash IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM sources WHERE sources.hash=blobs.hash AND managed=1)
        AND hash NOT IN (
          SELECT json_extract(a.value,'$.fingerprint') FROM papers p, json_each(p.data,'$.attachments') a
          WHERE json_extract(a.value,'$.storage')='managed' AND NOT coalesce(json_extract(a.value,'$.revoked'),0)
        )`).run(JSON.stringify(hashes))
  }

  revoke(id: string, sourceId: string, expectedRevision: string) {
    const paper = this.require(id, expectedRevision)
    const index = paper.attachments.findIndex(a => a.sourceId === sourceId && !a.revoked)
    if (index < 0) throw ApiError.notFound('Attachment unavailable')
    // Only this one-way transition may bypass the catalog edit guard.
    // Never accept a caller-supplied replacement record or relink grant.
    const path = '$.attachments[' + index + ']'
    const revision = randomUUID()
    const updated = new Date().toISOString()
    this.#db.query(`
      UPDATE papers SET data=json_set(json_remove(data, ?), ?, json('true'), '$.revision', ?, '$.updatedAt', ?)
      WHERE id=?`).run(path + '.pendingScope', path + '.revoked', revision, updated, id)
    if (this.hasCatalog()) this.#db.query('UPDATE catalogue SET updated=? WHERE id=?').run(updated, id)
    this.forgetSources(id, [paper.attachments[index]!])
    this.invalidate()
    return { id, revision }
  }

  remove(id: string, expectedRevision: string) {
    const paper = this.require(id, expectedRevision)
    this.#db.query('DELETE FROM papers WHERE id=?').run(id)
    if (this.#db.query("SELECT 1 FROM pragma_table_info('catalogue') WHERE name='id'").get()) {
      this.#db.query('DELETE FROM catalogue WHERE id=?').run(id)
    }
    this.forgetSources(id, paper.attachments)
    this.clearOrphanMerges()
    if (this.#db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy'").get()) {
      this.#db.query('DELETE FROM legacy WHERE id=?').run(id)
    }
    this.invalidate()
    return { id }
  }
}
