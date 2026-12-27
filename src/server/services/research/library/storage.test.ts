import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { createSandboxedTestEnvironment } from '../../../../../scripts/pr/test-environment.js'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PaperStore } from './storage.js'
import { fingerprint, makePaper, type Attachment } from './model.js'
import { parsingRevision, type Operation } from './ingest.js'
import { archivePart } from './archive.js'
import { editPaper, revokeAttachment } from './edits.js'
import { createPaperSource, storageReader } from './source.js'
import { backupLibrary, restoreLibrary } from './backup.js'

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'library-sql-'))
  const scopeId = 'private-fixture'
  const path = join(home, 'cloudspire', 'research', 'v1', scopeId, 'papers', 'library.sqlite')
  const stores: PaperStore[] = []
  const databases: Database[] = []
  const close = () => {
    for (const store of stores.splice(0)) store.close()
    for (const db of databases.splice(0)) db.close()
  }
  return {
    home, scopeId, path, close,
    open(create = true, index = true) {
      const store = new PaperStore({ home, scopeId, create, index })
      stores.push(store)
      return store
    },
    fixture() {
      mkdirSync(dirname(path), { recursive: true })
      const db = new Database(path)
      databases.push(db)
      return db
    },
    [Symbol.dispose]() {
      close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('an unversioned database with existing records stays untouched on read and create', () => {
  using w = workspace()
  const db = w.fixture()
  db.exec("CREATE TABLE papers(id TEXT PRIMARY KEY, data TEXT NOT NULL); INSERT INTO papers VALUES('prior','preserve')")
  w.close()
  const before = readFileSync(w.path)
  for (const create of [false, true]) {
    expect(() => w.open(create)).toThrow('Unrecognized paper format')
    expect(readFileSync(w.path)).toEqual(before)
  }

  using empty = workspace()
  empty.fixture()
  empty.close()
  expect(empty.open().count()).toBe(0)
})

test('no write on first read, protect future or corrupt stores, migrate V1 once without dropping unknown extensions', () => {
  using w = workspace()
  expect(w.open(false).count()).toBe(0)
  expect(existsSync(w.path)).toBe(false)
  expect(() => new PaperStore({ scopeId: '..', home: w.home, create: true })).toThrow()
  expect(() => new PaperStore({ scopeId: 'aux', home: w.home, create: true })).toThrow()
  const old = {
    id: 'local', version: 1, extension: { untouched: 42 }, labels: { custom: 'v1', tags: ['local'] },
    citation: { title: 'Before migration', extra: { future: 1 } },
    notes: [{ id: 'note', kind: 'note', text: 'Original', author: 'user', createdAt: '2020-01-01',
      extension: { label: 'keep' } }],
  }
  const db = w.fixture()
  db.exec('CREATE TABLE papers(id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=123')
  db.query('INSERT INTO papers VALUES(?,?)').run(old.id, JSON.stringify(old))
  w.close()
  const future = readFileSync(w.path)
  expect(() => w.open()).toThrow('Newer paper format')
  expect(readFileSync(w.path)).toEqual(future)
  w.fixture().exec("PRAGMA user_version=1; INSERT INTO papers VALUES('malformed', '[]')")
  w.close()
  expect(() => w.open()).toThrow('Unsupported legacy')
  const retry = w.fixture()
  expect(retry.query('PRAGMA user_version').get()).toEqual({ user_version: 1 })
  retry.exec("DELETE FROM papers WHERE id='malformed'")
  w.close()
  const store = w.open()
  const migrated = store.require(old.id)
  expect(migrated).toMatchObject({ ...old, version: 2 })
  store.atomic(() => store.update({ ...migrated, labels: { ...migrated.labels, favorite: true } }))
  w.close()
  const reopened = w.open()
  const saved = reopened.require(old.id)
  expect(saved).toMatchObject({ ...old, version: 2, labels: { ...old.labels, favorite: true } })
  expect(saved.createdAt).toBe(migrated.createdAt)
  expect(saved.notes[0]).not.toHaveProperty('userEditedAt')
  reopened.atomic(() => reopened.remove(old.id, saved.revision))
  w.close()
  expect(w.fixture().query('SELECT * FROM legacy').all()).toEqual([])
})

test('a missing, partial, corrupt, or disabled projection reads the original and rebuilds atomically', async () => {
  using w = workspace()
  const store = w.open()
  const paper = makePaper({ title: 'Offline' }, 'test')
  const original = Buffer.from('fixture PDF')
  const hash = fingerprint(original)
  const units = [
    { unitId: 'page.1.part.1', text: '中文\n检索', page: 1, paragraph: 1, section: 'body', boxes: [] },
    { unitId: 'page.1.part.2', text: 'ＢＥＴＡ retriev-\nal', page: 1, paragraph: 2, section: 'body', boxes: [] },
  ]
  const options = { layout: false, ocr: false }
  const file: Attachment = {
    sourceId: 'source', storage: 'managed', name: 'sample.pdf', fingerprint: hash, parser: 'fixture',
    revision: parsingRevision(hash, 'fixture', options, units), size: original.length, revoked: false, options,
    quality: 'text', pageCount: 1, count: 2, sections: ['body'], warnings: [], failedPages: [], importedAt: paper.createdAt,
  }
  paper.attachments.push(file)
  store.atomic(() => {
    store.save(paper)
    store.publish(paper.id, file, units, original)
  })
  const check = (s: PaperStore) => {
    expect(s.matches('source', '中文检索', 0, 10, 2).rows[0]?.body).toBe('中文\n检索')
    expect(s.matches('source', 'beta', 0, 10, 2).rows[0]?.body).toBe('ＢＥＴＡ retriev-\nal')
    expect(s.matches('source', 'retrieval', 0, 10, 2).rows[0]?.body).toBe('ＢＥＴＡ retriev-\nal')
    expect(s.matches('source', 'error', 0, 10, 2).rows).toEqual([])
  }
  check(store)
  const fixture = w.fixture()
  fixture.exec("UPDATE projection SET normalized='error' WHERE ordinal=0")
  check(store)
  fixture.exec("UPDATE meta SET value='2' WHERE key='projectionFormat'; DELETE FROM projection; INSERT INTO projection SELECT source,ordinal,replace(lower(body),char(10),' ') FROM units")
  check(store)
  expect(fixture.query("SELECT value FROM meta WHERE key='projectionFormat'").get()).toEqual({ value: '2' })
  // A pre-folding index can have the right row count but miss line breaks.
  fixture.exec("DELETE FROM meta WHERE key='projectionFormat'; DELETE FROM projection; INSERT INTO projection SELECT source,ordinal,body FROM units")
  check(store)
  expect(fixture.query("SELECT value FROM meta WHERE key='projectionFormat'").get()).toBeNull()
  fixture.exec('DELETE FROM projection')
  check(store)
  fixture.exec('DROP TABLE projection')
  check(store)
  const generation = store.generation()
  const cancel = new AbortController()
  setImmediate(() => cancel.abort(Error('cancelled')))
  await expect(store.rebuild(() => cancel.signal.throwIfAborted())).rejects.toThrow('cancelled')
  expect(store.generation()).toBe(generation)
  // The event loop can deliver a concurrent edit. The old snapshot cannot
  // overwrite that edit or publish an index with the wrong generation.
  const other = w.open()
  const update = makePaper({ title: 'Concurrent' }, 'fixture')
  setImmediate(() => other.atomic(() => other.save(update)))
  await expect(store.rebuild(() => {})).rejects.toThrow('changed')
  store.atomic(() => store.remove(update.id, update.revision))
  fixture.exec('CREATE TABLE projection(unrelated TEXT)')
  check(store)
  const request = { actor: 'test', requestId: 'rebuild' }
  expect(await store.rebuild(() => {}, request)).toEqual({ count: 2, indexed: true })
  expect(fixture.query("SELECT value FROM meta WHERE key='projectionFormat'").get()).toEqual({ value: '3' })
  expect(fixture.query('SELECT normalized FROM projection WHERE ordinal=0').get()).toEqual({ normalized: '中文检索' })
  const rebuilt = store.generation()
  expect(await store.rebuild(() => {}, request)).toEqual({ count: 2, indexed: true })
  expect(store.generation()).toBe(rebuilt)
  expect(store.generation()).not.toBe(generation)
  check(store)
  w.close()
  const unindexed = w.open(false, false)
  expect(await unindexed.rebuild(() => {})).toEqual({ count: 0, indexed: false })
  check(unindexed)
  expect(() => unindexed.receipt('user', 'delete', [paper.id], () => {
    unindexed.remove(paper.id, paper.revision)
    throw Error('simulated interruption')
  })).toThrow('interruption')
  expect(unindexed.replay('user', 'delete', [paper.id])).toBeUndefined()
  w.close()
  const recovered = w.open()
  check(recovered)
  expect(recovered.managed(hash)).toBeDefined()
  recovered.receipt('user', 'delete', [paper.id], () => recovered.remove(paper.id, paper.revision))
  expect(recovered.source(file.sourceId)).toBeNull()
  expect(recovered.managed(hash)).toBeUndefined()
  expect((await recovered.rebuild(() => {})).count).toBe(0)
  expect(recovered.count()).toBe(0)
})

function backupOperation(store: PaperStore): Operation {
  return {
    store, actor: 'reader', signal: new AbortController().signal,
    check() { this.signal.throwIfAborted() },
    external: async () => { throw Error('Unexpected external read') },
  }
}

function archiveFrames(op: Operation) {
  const frames: ReturnType<typeof archivePart>['frame'][] = []
  let cursor: Parameters<typeof archivePart>[1]
  do {
    const result = archivePart(op, cursor)
    frames.push(result.frame)
    cursor = 'cursor' in result ? result.cursor : undefined
  } while (cursor && frames.length < 16)
  return frames
}

test('JSONL separates large records before advancing its cursor and rejects a write that could never be backed up', () => {
  using w = workspace()
  const store = w.open()
  const small = { ...makePaper({ title: 'First' }, 'manual'), id: 'a' }
  const large = { ...makePaper({ title: 'Second' }, 'manual'), id: 'b', extension: '文'.repeat(180000) }
  store.atomic(() => {
    store.save(small)
    store.save(large)
  })
  const frames = archiveFrames(backupOperation(store))
  expect(frames.map(frame => frame.kind)).toEqual(['start', 'records', 'records', 'finish'])
  expect(frames.flatMap(frame => frame.kind === 'records' ? frame.records : [])).toEqual([small, large])
  const generation = store.generation()
  // JSON escaping expands each character into six bytes on the wire.
  const tooLarge = { ...large, extension: '\0'.repeat(8 * 1024 * 1024) }
  expect(() => store.atomic(() => store.update(tooLarge))).toThrow('archive')
  expect(store.generation()).toBe(generation)
  expect(store.require('b')).toEqual(large)
})

test('both backup formats preserve every canonical record in stable order despite missing catalog rows', () => {
  using source = workspace()
  using destination = workspace()
  const store = source.open()
  const papers = Array.from({ length: 35 }, (_, i) => ({
    ...makePaper({ title: 'Reader ' + i }, 'reader'),
    id: 'edition-' + String(i).padStart(2, '0'),
    updatedAt: new Date(i * 1000).toISOString(),
    extension: { keep: i },
  }))
  const first = papers[0]!
  const last = papers.at(-1)!
  store.atomic(() => {
    for (const paper of papers.toReversed()) store.save(paper)
    store.changeWork(first.id, last.id, first.revision, last.revision)
  })
  const db = source.fixture()
  db.query('DELETE FROM catalogue WHERE id=?').run(first.id)
  const generation = store.generation()
  const op = backupOperation(store)
  const snapshot = backupLibrary(op)
  expect(snapshot.archive.records.map(record => record.id)).toEqual(papers.map(paper => paper.id))
  expect(snapshot.archive.records[0]!.extension).toEqual({ keep: 0 })
  expect(snapshot.archive.merges).toHaveLength(1)
  const target = backupOperation(destination.open())
  const replay = { ...snapshot, requestId: 'restore' }
  expect(restoreLibrary(target, replay)).toEqual({ count: papers.length, rebind: [] })
  expect(restoreLibrary(target, replay)).toEqual({ count: papers.length, rebind: [] })
  expect(target.store.require(first.id)).toEqual(store.require(first.id))
  expect(target.store.mergeRecords()).toEqual(store.mergeRecords())

  db.exec('DROP TABLE catalogue')
  expect(backupLibrary(op)).toEqual(snapshot)
  const frames = archiveFrames(op)
  expect(frames.map(frame => frame.kind)).toEqual(['start', 'records', 'records', 'finish'])
  expect(frames[0]).toMatchObject({ count: papers.length, merges: snapshot.archive.merges })
  expect(frames.flatMap(frame => frame.kind === 'records' ? frame.records : [])).toEqual(snapshot.archive.records)
  expect(store.generation()).toBe(generation)
  expect(db.query("SELECT name FROM sqlite_master WHERE name='catalogue'").get()).toBeNull()
})

test('a streamed backup cannot finish when a managed attachment has lost its source mapping', () => {
  using w = workspace()
  const store = w.open()
  const paper = makePaper({ title: 'Missing mapping' }, 'reader')
  const bytes = Buffer.from('synthetic managed bytes')
  const options = { layout: false, ocr: false }
  const hash = fingerprint(bytes)
  const file: Attachment = {
    sourceId: 'original', storage: 'managed', name: 'original.pdf', parser: 'fixture', fingerprint: hash,
    revision: parsingRevision(hash, 'fixture', options, []), size: bytes.length, options, revoked: false,
    quality: 'scan', pageCount: 1, count: 0, sections: [], failedPages: [1], warnings: [], importedAt: paper.createdAt,
  }
  paper.attachments.push(file)
  store.atomic(() => {
    store.save(paper)
    store.publish(paper.id, file, [], bytes)
  })
  const op = backupOperation(store)
  expect(archiveFrames(op).at(-1)?.kind).toBe('finish')
  w.fixture().exec('DELETE FROM sources')
  expect(() => archiveFrames(op)).toThrow('Original unavailable')
  expect(store.managed(hash)).toEqual(new Uint8Array(bytes))
})

test('catalog damage permits reads and explicit rebuild, blocks ambiguous writes and never rewrites papers or receipts', async () => {
  using w = workspace()
  const store = w.open(true, false)
  const first = makePaper({ title: 'First', doi: '10.1234/a' }, 'reader')
  const last = makePaper({ title: '中文检索' }, 'reader')
  const source = { ...first, extension: { important: true }, labels: { ...first.labels, review: 'manual' } }
  const receipt = store.receipt('reader', 'original', ['create'], () => {
    store.save(source)
    store.save(last)
    return store.changeWork(source.id, last.id, source.revision, last.revision)
  })
  const db = w.fixture()
  const canonical = () => db.query('SELECT id, data FROM papers ORDER BY id').all()
  const saved = canonical()
  const history = store.mergeRecords()
  expect(store.candidates(first.citation)).toHaveLength(1)

  for (const damage of [
    'DELETE FROM catalogue',
    'DROP TABLE catalogue',
    'DROP TABLE catalogue; CREATE TABLE catalogue(unrelated TEXT)',
  ]) {
    db.exec(damage)
    const generation = store.generation()
    expect(store.ids()).toHaveLength(2)
    expect(store.ids('中文')).toEqual([last.id])
    expect(store.fullTextIds()).toEqual([])
    expect(() => store.candidates(first.citation)).toThrow('catalog')
    expect(() => store.atomic(() => store.undo(receipt.mergeId))).toThrow('catalog')
    expect(store.generation()).toBe(generation)
    expect(canonical()).toEqual(saved)
    expect(store.mergeRecords()).toEqual(history)
    const cancel = new AbortController()
    setImmediate(() => cancel.abort(Error('cancelled')))
    await expect(store.rebuild(() => cancel.signal.throwIfAborted())).rejects.toThrow('cancelled')
    expect(store.generation()).toBe(generation)
    expect(() => store.candidates(first.citation)).toThrow('catalog')
    expect(await store.rebuild(() => {})).toEqual({ count: 0, indexed: false })
    expect(store.candidates(first.citation).map(p => p.id)).toEqual([first.id])
    expect(store.ids('manual')).toEqual([first.id])
    expect(canonical()).toEqual(saved)
    expect(store.mergeRecords()).toEqual(history)
    expect(store.replay('reader', 'original', ['create'])).toEqual(receipt)
  }
})

function addSources(store: PaperStore, id: string, ...specs: [sourceId: string, bytes: Buffer, external?: string][]) {
  const paper = { ...makePaper({ title: id }, 'reader'), id, extension: { local: true } }
  paper.labels.review = 'Manual review'
  const options = { layout: false, ocr: false }
  const units = [{ unitId: 'page.1.part.1', text: 'Evidence', page: 1, paragraph: 1, section: 'body', boxes: [] }]
  paper.attachments = specs.map<Attachment>(([sourceId, bytes, external]) => ({
    sourceId, name: sourceId + '.pdf', storage: external ? 'external' : 'managed', fingerprint: fingerprint(bytes),
    parser: 'fixture', revision: parsingRevision(fingerprint(bytes), 'fixture', options, units),
    options, size: bytes.length, quality: 'text', count: 1, pageCount: 1, sections: ['body'],
    warnings: [], failedPages: [], revoked: false, importedAt: paper.createdAt,
  }))
  store.atomic(() => {
    store.save(paper)
    specs.forEach(([, bytes, external], i) => store.publish(id, paper.attachments[i]!, units, bytes, external))
  })
  return paper
}

test('nonmatching managed papers stay on disk, but candidates, quotes and external sources require current originals', async () => {
  for (const index of [false, true]) {
    using w = workspace()
    const store = w.open(true, index)
    const bytes = Buffer.from('original')
    const paper = addSources(store, 'edition', ['owned', bytes], ['linked', bytes, 'linked.pdf'])
    const ref = {
      scopeId: store.scopeId, kind: 'paper' as const, sourceId: 'owned',
      revision: paper.attachments[0]!.revision, unitId: 'page.1.part.1',
    }
    const reads: string[] = []
    const read = store.managed.bind(store)
    store.managed = hash => { reads.push(hash); return read(hash) }
    let linked = bytes
    const external: string[] = []
    const signal = new AbortController().signal
    const source = createPaperSource({
      scopeId: store.scopeId, grantId: 'scan', selected: paper.attachments, canRead: () => true,
      reader: storageReader(store, async name => { external.push(name); return linked }),
    })
    const query = { sourceIds: ['owned', 'linked'], query: 'no match', limit: 4 }
    expect(await source.search(query, signal)).toMatchObject({ refs: [], incomplete: false })
    expect(external).toEqual(['linked.pdf'])
    expect(reads).toEqual([])
    const match = { ...query, query: 'Evidence', sourceIds: ['owned'] }
    expect((await source.search(match, signal)).refs).toHaveLength(1)
    expect(reads).toEqual([fingerprint(bytes)])
    expect(await source.readUnit(ref, signal)).toMatchObject({ text: 'Evidence' })
    expect(reads).toHaveLength(2)
    linked = Buffer.from('replaced')
    await expect(source.search(query, signal)).rejects.toThrow()
    const db = w.fixture()
    // Same size, different content. Neither search nor read may emit a quote.
    db.query('UPDATE blobs SET bytes=?').run(linked)
    await expect(source.search(match, signal)).rejects.toThrow()
    expect(await source.readUnit(ref, signal)).toBeNull()
    for (const corruption of ['UPDATE blobs SET bytes=zeroblob(1)', 'DELETE FROM blobs']) {
      db.exec(corruption)
      await expect(source.search({ ...query, sourceIds: ['owned'] }, signal)).rejects.toThrow()
      expect(await source.readUnit(ref, signal)).toBeNull()
    }
  }
})

// Exercise the SQLite rollback journal in a separate process. Only the synthetic
// database gets a page limit. The same user receipt is retried after reopening.
test('disk exhaustion and abrupt exit on both sides of a delete commit preserve exactly the committed state', async () => {
  using w = workspace()
  const bytes = Buffer.alloc(256 * 1024, 42)
  const store = w.open()
  const paper = addSources(store, 'saved', ['sample', bytes])
  const generation = store.generation()
  const hash = fingerprint(bytes)
  w.close()

  function child(script: string, status: number) {
    const run = spawnSync(process.execPath, ['--no-env-file', '--no-install', '-e', `
      import { PaperStore } from './storage.ts'
      import { Database } from 'bun:sqlite'
      const open = () => new PaperStore({ home: process.env.HOME, scopeId: ${JSON.stringify(w.scopeId)}, index: true })
      ${script}
    `], {
      cwd: import.meta.dir, env: createSandboxedTestEnvironment(w.home),
      timeout: 8000, encoding: 'utf8', windowsHide: true,
    })
    if (run.error) throw run.error
    expect({ status: run.status, stderr: run.stderr }).toEqual({ status, stderr: '' })
  }

  child(`
    // SQLite's max_page_count is per connection. Install it on this child's
    // isolated writer without exposing the library's private handle to callers.
    const exec = Database.prototype.exec
    Database.prototype.exec = function (...args) {
      const result = exec.apply(this, args)
      const pages = this.query('PRAGMA page_count').get().page_count
      this.query('PRAGMA max_page_count=' + pages).get()
      return result
    }
    const store = open()
    const paper = store.require('saved')
    try {
      store.receipt('user', 'delete', ['saved'], () => {
        store.remove('saved', paper.revision)
        store.save({ ...paper, extension: { filler: 'A'.repeat(1024 * 1024) } })
        return { id: 'saved' }
      })
      throw Error('Expected SQLite to reject the write')
    } catch (error) {
      if (error.code !== 'SQLITE_FULL') throw error
    }
    store.close()
  `, 0)

  function intact() {
    const recovered = w.open()
    expect(recovered.require(paper.id)).toEqual(paper)
    expect(recovered.generation()).toBe(generation)
    expect(recovered.unit('sample', 'page.1.part.1')?.text).toBe('Evidence')
    expect(fingerprint(recovered.managed(hash)!)).toBe(hash)
    expect(recovered.replay('user', 'delete', ['saved'])).toBeUndefined()
    w.close()
  }
  intact()
  for (const point of ['before', 'after']) {
    child(`
      const store = open()
      store.receipt('user', 'delete', ['saved'], () => {
        const result = store.remove('saved', store.require('saved').revision)
        if (${point === 'before'}) process.exit(77)
        return result
      })
      process.exit(78)
    `, point === 'before' ? 77 : 78)
    if (point === 'before') intact()
  }
  const reopened = w.open()
  expect(reopened.receipt<{ id: string }>('user', 'delete', ['saved'], () => {
    throw Error('delete replayed')
  })).toEqual({ id: 'saved' })
  expect(await reopened.rebuild(() => {})).toEqual({ count: 0, indexed: true })
  expect(reopened.count()).toBe(0)
  expect(reopened.unit('sample', 'page.1.part.1')).toBeNull()
  expect(reopened.managed(hash)).toBeUndefined()
  expect(w.fixture().query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
}, 30_000)

for (const [name, damage] of [
  ['missing rows', "DELETE FROM catalogue WHERE id='first'; DELETE FROM projection WHERE source='other'"],
  ['missing tables', 'DROP TABLE catalogue; DROP TABLE projection'],
  ['missing columns', `
    CREATE TABLE partial AS SELECT id, body FROM catalogue;
    DROP TABLE catalogue; ALTER TABLE partial RENAME TO catalogue;
    CREATE TABLE stale AS SELECT source, normalized FROM projection;
    DROP TABLE projection; ALTER TABLE stale RENAME TO projection;`],
] as const) {
  test('revoke and delete remain atomic and final with ' + name + ' in derived tables', async () => {
    using w = workspace()
    using destination = workspace()
    const store = w.open()
    const op = backupOperation(store)
    const bytes = Buffer.from('synthetic shared PDF')
    const hash = fingerprint(bytes)
    const path = join(w.home, 'original.pdf')
    writeFileSync(path, bytes)
    const a = addSources(store, 'first', ['one', bytes], ['outside', bytes, 'original.pdf'])
    const b = addSources(store, 'second', ['two', bytes])
    const other = addSources(store, 'keep', ['other', Buffer.from('unrelated')])
    const db = w.fixture()
    db.exec(damage)
    const key = {
      kind: 'paper' as const, scopeId: store.scopeId, sourceId: 'one', revision: a.attachments[0]!.revision, unitId: 'page.1.part.1',
    }
    const read = (s: PaperStore) => createPaperSource({
      scopeId: s.scopeId, grantId: 'test', selected: [key], canRead: () => true, reader: storageReader(s, op.external),
    }).readUnit(key, op.signal)
    expect(await read(store)).toMatchObject({ text: 'Evidence' })
    const input = { requestId: 'revoke', expectedRevision: a.revision }
    const revoke = () => revokeAttachment(op, a.id, 'one', input)
    expect(() => revokeAttachment(op, a.id, 'two', input)).toThrow('unavailable')
    expect(() => revokeAttachment(op, a.id, 'one', { ...input, expectedRevision: 'stale' })).toThrow('changed')
    expect(() => editPaper(op, a.id, { ...input, labels: { favorite: true } })).toThrow('catalog')
    const generation = store.generation()
    db.exec("CREATE TRIGGER full_disk BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk full fixture'); END")
    expect(revoke).toThrow('disk full fixture')
    expect(store.generation()).toBe(generation)
    expect(await read(store)).toMatchObject({ text: 'Evidence' })
    db.exec('DROP TRIGGER full_disk')
    const receipt = revoke()
    expect(revoke()).toEqual(receipt)
    expect(store.generation()).not.toBe(generation)
    expect(await read(store)).toBeNull()
    expect(store.managed(hash)).toEqual(new Uint8Array(bytes))
    expect(store.require(a.id)).toEqual({
      ...a, revision: receipt.revision, updatedAt: expect.any(String),
      attachments: [{ ...a.attachments[0]!, revoked: true }, a.attachments[1]!],
    })
    expect(() => store.candidates(a.citation, hash)).toThrow('catalog')
    const remove = () => store.receipt(op.actor, 'delete', ['delete', b.id], () => store.remove(b.id, b.revision))
    db.exec("CREATE TRIGGER full_disk BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk full fixture'); END")
    expect(remove).toThrow('disk full fixture')
    expect(store.source('two')?.id).toBe(b.id)
    expect(store.unit('two', 'page.1.part.1')?.text).toBe('Evidence')
    expect(store.managed(hash)).toEqual(new Uint8Array(bytes))
    db.exec('DROP TRIGGER full_disk')
    expect(remove()).toEqual({ id: b.id })
    expect(remove()).toEqual({ id: b.id })
    expect(store.managed(hash)).toBeUndefined()
    expect(store.source('outside')?.external).toBe('original.pdf')
    revokeAttachment(op, a.id, 'outside', { requestId: 'unlink', expectedRevision: receipt.revision })
    expect(readFileSync(path)).toEqual(bytes)
    for (const table of ['sources', 'units', ...(name === 'missing tables' ? [] : ['projection'])]) {
      expect(db.query('SELECT source FROM ' + table + " WHERE source<>'other'").all()).toEqual([])
    }
    if (name !== 'missing tables') expect(db.query("SELECT id FROM catalogue WHERE id='second'").get()).toBeNull()
    expect(store.require(other.id)).toEqual(other)
    expect(archiveFrames(op).flatMap(frame => frame.kind === 'parsed' ? [frame.sourceId] : [])).toEqual(['other'])
    w.close()
    const reopened = w.open()
    expect(await reopened.rebuild(() => {})).toEqual({ count: 1, indexed: true })
    expect(await read(reopened)).toBeNull()
    const restored = backupOperation(destination.open())
    const snapshot = backupLibrary(backupOperation(reopened))
    expect(restoreLibrary(restored, { ...snapshot, requestId: 'restore' })).toEqual({ count: 2, rebind: [] })
    expect(await read(restored.store)).toBeNull()
    expect(restored.store.require(a.id).attachments.every(file => file.revoked && !file.pendingScope)).toBe(true)
    expect(restored.store.get(b.id)).toBeNull()
    expect(restored.store.unit('other', 'page.1.part.1')?.text).toBe('Evidence')
    expect(restored.store.managed(hash)).toBeUndefined()
  })
}

test('deletion never collects a different managed file or a surviving alias with a lost source mapping', () => {
  using w = workspace()
  const store = w.open()
  const bytes = Buffer.from('shared')
  const separate = Buffer.from('separate')
  const first = addSources(store, 'first', ['one', bytes])
  const alias = addSources(store, 'alias', ['two', bytes])
  addSources(store, 'unrelated', ['other', separate])
  w.fixture().exec("DELETE FROM catalogue; DELETE FROM sources WHERE source<>'one'")
  store.atomic(() => store.remove(first.id, first.revision))
  expect(store.managed(fingerprint(separate))).toEqual(new Uint8Array(separate))
  expect(store.managed(fingerprint(bytes))).toEqual(new Uint8Array(bytes))
  store.atomic(() => store.remove(alias.id, alias.revision))
  expect(store.managed(fingerprint(bytes))).toBeUndefined()
  expect(store.managed(fingerprint(separate))).toEqual(new Uint8Array(separate))
})

test('a mismatch between the protected key and its payload stops backup and rebuild without re-keying data', async () => {
  using w = workspace()
  const store = w.open()
  const paper = makePaper({ title: 'Original' }, 'reader')
  store.atomic(() => store.save(paper))
  const db = w.fixture()
  db.exec("UPDATE papers SET data=json_set(data,'$.id','different')")
  const op = backupOperation(store)
  expect(() => backupLibrary(op)).toThrow('identity')
  expect(() => archiveFrames(op)).toThrow('identity')
  const before = store.generation()
  await expect(store.rebuild(() => {})).rejects.toThrow('identity')
  expect(store.generation()).toBe(before)
  expect(db.query("SELECT id,json_extract(data,'$.id') AS payload FROM papers").get())
    .toEqual({ id: paper.id, payload: 'different' })
})

test('a database write failure cannot leave a paper, partial receipt or broken generation', () => {
  using w = workspace()
  const store = w.open()
  const db = w.fixture()
  const generation = store.generation()
  db.exec("CREATE TRIGGER no_space BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk full fixture'); END")
  const insert = () => store.receipt('reader', 'new', ['input'], () => {
    const p = makePaper({ title: '保存' }, 'test')
    store.save(p)
    return { id: p.id }
  })
  expect(insert).toThrow('disk full fixture')
  expect(store.count()).toBe(0)
  expect(store.generation()).toBe(generation)
  db.exec('DROP TRIGGER no_space')
  expect(insert().id).toBe(insert().id)
  expect(store.count()).toBe(1)
})

test('relocating the config directory preserves the evidence scope, a new profile and a different project do not inherit it', () => {
  using src = workspace()
  using dst = workspace()
  using isolated = workspace()
  const projectKey = src.scopeId
  const first = new PaperStore({ home: src.home, scopeId: 'old-home', projectKey, create: true })
  const scope = first.scopeId
  const paper = makePaper({ title: 'Moved with the configuration' }, 'test')
  try {
    expect(scope).not.toBe('old-home')
    expect(scope).not.toBe(projectKey)
    first.atomic(() => first.save(paper))
  } finally { first.close() }
  expect(existsSync(src.path)).toBe(true)
  mkdirSync(dirname(dst.path), { recursive: true })
  copyFileSync(src.path, dst.path)
  const migrated = new PaperStore({ home: dst.home, scopeId: 'new-home', projectKey })
  const other = new PaperStore({ home: isolated.home, scopeId: 'separate-home', projectKey, create: true })
  try {
    expect(migrated.scopeId).toBe(scope)
    expect(migrated.ownerId).toBe('new-home')
    expect(migrated.require(paper.id)).toEqual(paper)
    expect(other.scopeId).not.toBe(scope)
    expect(other.count()).toBe(0)
  } finally {
    other.close()
    migrated.close()
  }
  const misplaced = join(dst.home, 'cloudspire', 'research', 'v1', 'wrong', 'papers', 'library.sqlite')
  mkdirSync(dirname(misplaced), { recursive: true })
  copyFileSync(src.path, misplaced)
  expect(() => new PaperStore({ home: dst.home, scopeId: 'new-home', projectKey: 'wrong' })).toThrow('scope mismatch')
  expect(() => dst.open()).toThrow('scope mismatch')
})
