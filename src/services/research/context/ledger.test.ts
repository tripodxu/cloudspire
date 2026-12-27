import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ContextEngine } from './engine.js'
import { ContextHistory, excerpt } from './history.js'
import { ContextLedger, migrateLedger, type Ledger } from './ledger.js'

let root: string
const scopeId = 'local'
const sessionId = 'conversation'
const signal = new AbortController().signal
const permitted = async () => true
const createLedger = () => new ContextLedger(root, scopeId, sessionId)
const receipt = (n: number) => ({ requestId: 'op' + n, digest: 'hash' + n, revision: 'version' + n })
const batch = (first: number, count: number) => Array.from({ length: count }, (_, i) => receipt(i + first))
const append = (ledger: Ledger, first: number, count = 1) =>
  ({ ...ledger, receipts: [...ledger.receipts, ...batch(first, count)] })
const read = async (file: string) => JSON.parse(await readFile(file, 'utf8'))

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cs-ledger-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function engineFor(history: ContextHistory) {
  return ContextEngine.open({
    scopeId, sessionId, history: () => history, signal, valid: permitted,
    ledger: createLedger(), toolDirectory: join(root, 'tools'), taskDirectory: join(root, 'tasks'),
    budget: () => ({ model: 'offline', window: 128_000, output: 4096 }),
  })
}

async function seed() {
  const ledger = createLedger()
  const value = append(migrateLedger(undefined), 0, 4096)
  await mkdir(dirname(ledger.path), { recursive: true })
  await writeFile(ledger.path, JSON.stringify(value))
  return { ledger, value: await ledger.load() }
}

test('4097th mutation applies once, old and hot retries stay idempotent after restart', async () => {
  const history = new ContextHistory(scopeId, sessionId)
  history.append([{ uuid: 'question', type: 'user', message: { content: 'source text' } }])
  const engine = await engineFor(history)
  const refs = [excerpt(history.groups[0]!.units[0]!)]
  const first = { action: 'pin', expectedRevision: engine.revision, sessionId, refs, requestId: 'op0' }
  const firstResult = await engine.command(first, signal)
  expect(firstResult.status).toBe('applied')
  const path = engine.options.ledger.path
  const legacy = await read(path)
  legacy.futureField = { keep: [0, 1] }
  legacy.receipts[0].futureNote = 'preserved'
  legacy.receipts.push(...batch(1, 4095))
  await writeFile(path, JSON.stringify(legacy))
  const full = await engineFor(history)
  expect(await read(path)).toEqual(legacy)
  const next = { ...first, expectedRevision: full.revision, action: 'unpin', requestId: 'op4096' }
  const result = await full.command(next, signal)
  expect(result.status).toBe('applied')
  expect(full.data.receipts).toHaveLength(1)
  expect(await full.command(first, signal)).toEqual(firstResult)
  const restarted = await engineFor(history)
  expect(restarted.data.futureField).toEqual(legacy.futureField)
  expect(await restarted.command(first, signal)).toEqual(firstResult)
  expect(await restarted.command({ ...first, action: 'archive' }, signal)).toEqual({ status: 'conflict' })
  expect(await restarted.command(next, signal)).toEqual(result)
  expect(restarted.data.events).toHaveLength(2)
  expect(restarted.data.marks).toEqual({})
  const manifest = await read(path)
  expect(manifest.version).toBe(2)
  expect(manifest.active.receipts).toHaveLength(1)
  expect(manifest.segments).toHaveLength(1)
  const file = path + '.' + manifest.segments[0] + '.receipts'
  expect((await read(file)).receipts[0]).toEqual(legacy.receipts[0])
  expect(await read(path)).toEqual(manifest)
})

test('an interrupted rollover keeps v1 authoritative and a retry reuses only a verified batch', async () => {
  const { ledger, value } = await seed()
  const next = append(value, 4096)
  let checks = 0
  await expect(ledger.save(next, async () => ++checks < 3)).rejects.toThrow('cancelled')
  expect(await read(ledger.path)).toEqual(value)
  expect(ledger.archivedReceipt('op0')).toBeUndefined()
  const names = await readdir(dirname(ledger.path))
  expect(names.filter(name => name.endsWith('.tmp'))).toBeEmpty()
  const files = names.filter(name => name.endsWith('.receipts'))
  expect(files).toHaveLength(1)
  const frozen = join(dirname(ledger.path), files[0]!)
  const saved = await readFile(frozen, 'utf8')
  await writeFile(frozen, saved.replace('hash10', 'forged'))
  await expect(ledger.save(next, permitted)).rejects.toThrow('unavailable')
  expect(await read(ledger.path)).toEqual(value)
  await writeFile(frozen, saved)
  const identity = await stat(frozen, { bigint: true })
  const reopened = createLedger()
  expect(await reopened.load()).toEqual(value)
  const active = await reopened.save(next, permitted)
  expect(active.receipts).toEqual([receipt(4096)])
  expect(reopened.archivedReceipt('op0')).toEqual(receipt(0))
  expect((await stat(frozen, { bigint: true })).ino).toBe(identity.ino)
  await expect(ledger.save(next, permitted)).rejects.toThrow('conflict')
  expect(await readFile(frozen, 'utf8')).toBe(saved)
})

test('a second rollover retains both segments and unknown manifest and payload fields', async () => {
  const { ledger, value } = await seed()
  await ledger.save(append(value, 4096), permitted)
  const index = await read(ledger.path)
  index.unknown = { magic: 101 }
  index.active.custom = 'v1 extra'
  await writeFile(ledger.path, JSON.stringify(index))
  const first = ledger.path + '.' + index.segments[0] + '.receipts'
  const firstStat = await stat(first, { bigint: true })
  const reopened = createLedger()
  const full = await reopened.save(append(await reopened.load(), 4097, 4095), permitted)
  expect(full.receipts).toHaveLength(4096)
  const latest = await reopened.save(append(full, 8192), permitted)
  expect(latest.receipts).toEqual([receipt(8192)])
  const saved = await read(ledger.path)
  expect(saved.segments).toHaveLength(2)
  expect(saved.segments[0]).toBe(index.segments[0])
  expect(saved.unknown).toEqual(index.unknown)
  expect((await stat(first, { bigint: true })).mtimeNs).toBe(firstStat.mtimeNs)
  const restarted = createLedger()
  expect((await restarted.load()).custom).toBe('v1 extra')
  for (const n of [0, 4095, 4096, 8191]) {
    expect(restarted.archivedReceipt('op' + n)).toEqual(receipt(n))
  }
  await expect(restarted.save(append(latest, 0), permitted)).rejects.toThrow('conflict')
  expect(await read(ledger.path)).toEqual(saved)
})

test('missing, linked, changed, duplicate or incompatible persisted receipts cannot become an empty history', async () => {
  const { ledger, value } = await seed()
  await ledger.save(append(value, 4096), permitted)
  const index = await read(ledger.path)
  const frozen = ledger.path + '.' + index.segments[0] + '.receipts'
  const original = await readFile(frozen, 'utf8')
  const alias = join(root, 'other')
  await link(frozen, alias)
  await expect(createLedger().load()).rejects.toThrow()
  await unlink(alias)
  await unlink(frozen)
  await expect(createLedger().load()).rejects.toThrow()
  await writeFile(frozen, original.replace('hash0', 'edited'))
  await expect(createLedger().load()).rejects.toThrow()
  await writeFile(frozen, original)
  for (const invalid of [
    { ...index, version: 3 },
    { ...index, segments: [] },
    { ...index, segments: ['../elsewhere'] },
    { ...index, segments: [index.segments[0], index.segments[0]] },
    { ...index, active: { ...index.active, receipts: [receipt(0)] } },
    { ...index, active: { ...index.active, version: 7 } },
  ]) {
    await writeFile(ledger.path, JSON.stringify(invalid))
    await expect(createLedger().load()).rejects.toThrow()
    expect(await read(ledger.path)).toEqual(invalid)
  }
  expect(await readFile(frozen, 'utf8')).toBe(original)
  await expect(createLedger().load(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})

test('a full volume at the final rename leaves the previous plan, cleans up, then accepts one retry', async () => {
  const history = new ContextHistory(scopeId, sessionId)
  history.append([{ uuid: 'u', type: 'user', message: { content: 'Keep the units' } }])
  const engine = await engineFor(history)
  const refs = [excerpt(history.groups[0]!.units[0]!)]
  const pin = { action: 'pin', expectedRevision: engine.revision, sessionId, refs, requestId: 'keep' }
  expect((await engine.command(pin, signal)).status).toBe('applied')
  const path = engine.options.ledger.path
  const raw = await readFile(path, 'utf8')
  const undo = { ...pin, action: 'unpin', expectedRevision: engine.revision, requestId: 'remove' }
  const rename = fs.rename
  const full = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === path) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    return rename(from, to)
  })
  try {
    expect((await engine.command(undo, signal)).status).toBe('unavailable')
  } finally {
    full.mockRestore()
  }
  expect(await readFile(path, 'utf8')).toBe(raw)
  expect((await readdir(dirname(path))).filter(name => name.endsWith('.tmp'))).toBeEmpty()
  expect(engine.state(0, 10).plan).toHaveLength(1)
  const applied = await engine.command(undo, signal)
  expect(applied.status).toBe('applied')
  expect(await engine.command(undo, signal)).toEqual(applied)
  const recovered = (await engineFor(history)).state(0, 10)
  expect(recovered.plan).toBeEmpty()
  expect(recovered.events.map(event => event.action)).toEqual(['pin', 'unpin'])
})

test.each(['replace', 'corrupt', 'delete'])('a running engine rejects cached saved evidence after ledger %s', async action => {
  const history = new ContextHistory(scopeId, sessionId)
  history.append([{ uuid: 'q', type: 'user', message: { content: 'do not repeat after deletion' } }])
  const engine = await engineFor(history)
  const refs = [excerpt(history.groups[0]!.units[0]!)]
  const pin = { action: 'pin', expectedRevision: engine.revision, sessionId, refs, requestId: 'p' }
  expect((await engine.command(pin, signal)).status).toBe('applied')
  const stored = engine.state(0, 10).plan[0]!.memory!
  const run = engine.run(signal)
  expect((await run.resolve('memory', stored)).status).toBe('verified')
  const path = engine.options.ledger.path
  if (action === 'delete') await unlink(path)
  else if (action === 'corrupt') await writeFile(path, '{')
  else {
    await writeFile(path + '.replacement', await readFile(path))
    await fs.rename(path + '.replacement', path)
  }
  expect(await engine.valid(signal)).toBe(false)
  expect((await run.resolve('memory', stored)).status).not.toBe('verified')
  expect((await engine.command(pin, signal)).status).toBe('conflict')
  if (action === 'corrupt') expect(await readFile(path, 'utf8')).toBe('{')
  if (action === 'delete') expect(await readdir(dirname(path))).toBeEmpty()
})
