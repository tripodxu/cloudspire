import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import type { RunInput } from './contracts.js'
import { createBrainstormHost } from './host.js'
import { migrateReceipts, receiptPath, Receipts, receiptView } from './receipts.js'
import { initialView } from './workflow.js'

const data: RunInput = {
  requestId: 'requestIdentifier', language: 'en', strategy: 'batch',
  question: 'What makes retrieval slower?', chosen: { online: false },
  materials: [{ title: 'Private title', text: 'Retrieval is slower on the negative control.' }],
  model: { id: 'model', kinds: ['artifact'], allowPrivate: false },
  budget: { calls: 1, tokens: 24_000, seconds: 60, concurrency: 1 },
}
const home = () => mkdtempSync(join(tmpdir(), 'research-receipts-'))
// An independent v1 receipt, including an in-flight upper bound and an extension unknown to 06.
const old = `
  CREATE TABLE runs(
    runId TEXT PRIMARY KEY, owner TEXT, requestKey TEXT UNIQUE, intent TEXT, binding TEXT, lease TEXT,
    deadline INTEGER, status TEXT, stage TEXT, revision INTEGER DEFAULT 1, calls INTEGER, tokens INTEGER,
    concurrency INTEGER, seconds INTEGER, modelCalls INTEGER DEFAULT 0, modelTokens INTEGER DEFAULT 0,
    reservedTokens INTEGER DEFAULT 0, contextTokens INTEGER DEFAULT 0, inputTokens INTEGER DEFAULT 0,
    outputTokens INTEGER DEFAULT 0, unreported INTEGER DEFAULT 0, networkRequests INTEGER DEFAULT 0,
    replayed INTEGER DEFAULT 0, future TEXT
  );
  INSERT INTO runs VALUES('old','owner','old-key','intent','selection','old-lease',2000000000000,
    'running','propose',1,1,24000,1,60,1,0,4096,2048,0,0,0,0,0,'keep');
  PRAGMA user_version=1;`

test('legacy files are backed up before upgrade, unknown columns survive and unfinished V1 runs fail closed', () => {
  const dir = home()
  const path = receiptPath(dir)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const db = new Database(path)
    try {
      db.exec(old)
      migrateReceipts(db, path)
      migrateReceipts(db, path)
      expect(db.query('SELECT runId,status,future,evidence FROM runs').get()).toEqual({
        runId: 'old', status: 'revoked', future: 'keep', evidence: null,
      })
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 2 })
      const backup = new Database(path + '.v1.backup', { readonly: true })
      try {
        expect(backup.query('PRAGMA user_version').get()).toEqual({ user_version: 1 })
        expect(backup.query('SELECT status,future FROM runs').get()).toEqual({ status: 'running', future: 'keep' })
      } finally { backup.close() }
    } finally { db.close() }
    const upgraded = new Receipts(dir)
    try {
      const prior = receiptView(upgraded.get('owner', 'old'))
      expect(prior.status).toBe('revoked')
      expect(prior.usage).toMatchObject({ modelCalls: 1, modelTokens: 4096, unreported: 1 })
      expect(() => upgraded.resume('owner', 'old', 'selection', 'new', 'intent')).toThrow()
      const { row } = upgraded.create('owner', 'principal', data, 'fresh-material')
      expect(upgraded.recent('owner').map(record => record.runId)).toEqual([row.runId])
    } finally { upgraded.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('failed DDL rolls back both state and shape, future and unversioned nonempty stores are untouched', () => {
  const db = new Database(':memory:')
  try {
    db.exec(old + 'CREATE TABLE commands(future TEXT)')
    expect(() => migrateReceipts(db, ':memory:')).toThrow()
    expect(db.query('SELECT runId,status,future FROM runs').get()).toEqual({ runId: 'old', status: 'running', future: 'keep' })
    expect(() => db.query('SELECT evidence FROM runs').get()).toThrow()
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 1 })
    for (const version of [0, 3]) {
      db.exec('PRAGMA user_version=' + version)
      expect(() => migrateReceipts(db, ':memory:')).toThrow('Unsupported')
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: version })
    }
  } finally { db.close() }
})

test('a crash with an outstanding precharge does not refund or extend it, stale writers and owners cannot replace it', () => {
  const dir = home()
  try {
    const first = new Receipts(dir)
    const { row } = first.create('owner', 'principal', data, 'snapshot')
    const view = initialView(row.runId, data)
    Object.assign(view.usage, { modelCalls: 1, reservedTokens: 4500, contextTokens: 2452 })
    first.save(view, row.lease, 'matched')
    first.close()
    const next = new Receipts(dir)
    try {
      expect(next.recent('owner')[0]).toMatchObject({
        status: 'stopped', restoreRequired: true, usage: { modelCalls: 1, modelTokens: 4500, reservedTokens: 0, unreported: 1 },
      })
      expect(next.recent('other')).toEqual([])
      expect(() => next.get('other', row.runId)).toThrow()
      expect(() => next.create('other', 'principal', data, 'snapshot')).toThrow()
      expect(() => next.resume('owner', row.runId, 'mismatch', 'resume', 'intent')).toThrow()
      const active = next.resume('owner', row.runId, 'snapshot', 'resume', 'intent')!
      expect(active).toMatchObject({ deadline: row.deadline, evidence: 'matched' })
      expect(active.lease).not.toBe(row.lease)
      expect(next.resume('owner', row.runId, 'snapshot', 'resume', 'intent')).toBeNull()
      expect(() => next.save(view, row.lease)).toThrow()
      expect(receiptView({ ...active, deadline: Date.now() - 1 })).toMatchObject({ reasons: ['deadline'], restoreRequired: false })
      expect(receiptView({ ...active, status: 'completed' })).toMatchObject({ reasons: [], restoreRequired: false })
    } finally { next.close() }
    const raw = readFileSync(receiptPath(dir)).toString('utf8')
    for (const secret of [data.question, data.materials[0]!.title, data.materials[0]!.text, data.requestId]) {
      expect(raw).not.toContain(secret)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('restart requires fresh explicit selection and identical inputs before local recovery, no second model call', async () => {
  const dir = home()
  const sent = Promise.withResolvers<void>()
  let calls = 0
  const options = {
    home: dir, project: async () => ({
      principal: 'local', projectKey: 'same', scopeId: 'local', current: () => true,
      model: {
        id: 'model', label: 'Test',
        async prepare() {
          return { body: 'bounded', outputLimit: 512, send(signal: AbortSignal): Promise<never> {
            calls++
            sent.resolve()
            return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
          } }
        },
      },
    }),
  }
  let host = createBrainstormHost(options)
  async function activate() {
    const signal = new AbortController().signal
    const state = await host.select('session', {
      module: 'brainstorm', value: true, requestId: crypto.randomUUID(), expectedRevision: 'off',
    }, () => true, signal)
    const binding = { sessionId: 'session', revision: state.revision }
    host.watch(binding, signal)
    return { binding, state, api: await host.open(binding, signal) }
  }
  try {
    expect(existsSync(receiptPath(dir))).toBe(false)
    expect(host.state('session').selection.brainstorm).toBe(false)
    expect(existsSync(receiptPath(dir))).toBe(false)
    const first = await activate()
    const { runId } = await first.api.create(data)
    await sent.promise
    host.close()
    await migrationMaintenance.drain()
    host = createBrainstormHost(options)
    const second = await activate()
    expect(second.binding.revision).not.toBe(first.binding.revision)
    expect(second.state.recent).toEqual([{ runId, stage: 'propose', status: 'stopped', restoreRequired: true }])
    await expect(host.open(first.binding, new AbortController().signal)).rejects.toThrow()
    const receipt = await second.api.get(runId)
    expect(receipt.report).toBeUndefined()
    expect(receipt.usage.modelCalls).toBe(1)
    const confirmation = { requestId: 'resume', confirm: true as const, online: false, model: data.model }
    await expect(second.api.resume(runId, confirmation)).rejects.toThrow()
    await expect(second.api.resume(runId, { ...confirmation, restore: { ...data, question: 'Another question' } })).rejects.toThrow()
    await expect(second.api.resume(runId, { ...confirmation, restore: { ...data, budget: { ...data.budget, calls: 2 } } })).rejects.toThrow()
    await second.api.resume(runId, { ...confirmation, restore: { ...data, requestId: 'fresh' } })
    await migrationMaintenance.drain()
    const done = await second.api.get(runId)
    expect(done.status).toBe('completed')
    expect(done.report?.works).toHaveLength(1)
    expect(done.reasons).toContain('budget')
    expect(done.usage).toEqual(receipt.usage)
    expect(calls).toBe(1)
  } finally {
    host.close()
    await migrationMaintenance.drain()
    rmSync(dir, { recursive: true, force: true })
  }
})
