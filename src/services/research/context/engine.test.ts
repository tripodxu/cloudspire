import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EvidenceRef, ResearchContextCommand } from '../../../shared/research.js'
import { ContextEngine, type Meter } from './engine.js'
import { ContextHistory, excerpt, type HistoryRow } from './history.js'
import { ContextLedger, migrateLedger } from './ledger.js'
import { projectHistory } from './projection.js'
import { contextState } from './protocol.js'
import { buildLargeToolResultMessage, generatePreview, PREVIEW_SIZE_BYTES } from '../../../utils/toolResultStorage.js'

const scopeId = 'scope'
const sessionId = 'session'
let root: string
let signal: AbortSignal
let allowed: boolean
let history: ContextHistory
let rows: HistoryRow[]
let engine: ContextEngine
let ref: EvidenceRef
let model: string
let budget: number

function generate(count: number) {
  return Array.from({ length: count }, (_, n) => [
    { type: 'user', uuid: 'question.' + n, message: { content: 'Check document ' + n } },
    { type: 'assistant', uuid: 'answer.' + n, message: { content: 'line '.repeat(200) + 'uniqueFact_' + n } },
  ]).flat()
}

function openEngine() {
  return ContextEngine.open({
    scopeId, sessionId, signal, history: () => history, valid: async () => allowed,
    budget: () => ({ model, window: budget, output: 4096 }),
    ledger: new ContextLedger(root, scopeId, sessionId),
    toolDirectory: join(root, 'tool-results'), taskDirectory: join(root, 'tasks'),
  })
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'research-context-')))
  signal = new AbortController().signal
  allowed = true
  model = 'model-a'
  budget = 128_000
  history = new ContextHistory(scopeId, sessionId)
  rows = generate(18)
  history.append(rows)
  engine = await openEngine()
  ref = excerpt(history.groups[1]!.units[1]!, 1000)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function command(action: ResearchContextCommand['action'], refs = [ref]) {
  return { action, expectedRevision: engine.revision, sessionId, refs, requestId: crypto.randomUUID() }
}

async function draft(refs = [ref]) {
  const input = command('preview-compact', refs)
  const result = await engine.command(input, signal)
  if (result.status !== 'preview') throw Error(result.status)
  return {
    input, result, id: result.previewId,
    apply: { action: 'apply-compact', previewId: result.previewId, sessionId, expectedRevision: result.revision, requestId: crypto.randomUUID() },
  }
}

describe('review, authorization and atomic state', () => {
  test('pin, unpin, archive and restore change only the request plan and survive restart', async () => {
    const original = structuredClone(rows)
    const pin = command('pin')
    const results = await Promise.all([engine.command(pin, signal), engine.command(pin, signal)])
    expect(results[0]).toEqual({ status: 'applied', revision: engine.revision })
    expect(results[1]).toEqual(results[0]!)
    expect(engine.data.events).toHaveLength(1)
    expect(await engine.command({ ...pin, action: 'unpin' }, signal)).toEqual({ status: 'conflict' })
    expect(await engine.command(command('archive'), signal)).toEqual({ status: 'conflict' })
    const saved = engine.state(0, 1).plan[0]!
    expect(saved.kind).toBe('pinned')
    expect(await engine.run(signal).resolve('memory', saved.memory)).toMatchObject({ status: 'verified' })
    expect((await engine.command(command('unpin'), signal)).status).toBe('applied')
    expect((await engine.run(signal).resolve('memory', saved.memory)).status).toBe('unavailable')
    const archive = command('archive')
    expect((await engine.command({ ...archive, expectedRevision: pin.expectedRevision }, signal)).status).toBe('conflict')
    const receipt = await engine.command(archive, signal)
    expect(receipt.status).toBe('applied')
    expect(JSON.stringify(projectHistory(rows, history, engine.data, 0).messages)).not.toContain('uniqueFact_1"')
    const reopened = await openEngine()
    expect(await reopened.command(archive, signal)).toEqual(receipt)
    expect(reopened.revision).not.toBe(engine.revision)
    engine = reopened
    expect(engine.state(0, 2).events.map(e => e.action)).toEqual(['pin', 'unpin'])
    expect(engine.state(0, 2).nextAfter).toBe(2)
    expect(engine.state(2, 2)).toMatchObject({ nextAfter: null, events: [{ action: 'archive', sequence: 3 }] })
    const archived = engine.state(2, 1).events[0]!.deltaTokens!
    expect(archived).toBeLessThan(0)
    expect((await engine.command(command('restore'), signal)).status).toBe('applied')
    expect(engine.state(3, 1).events[0]).toMatchObject({ action: 'restore', deltaTokens: -archived, measurement: 'estimated' })
    expect(projectHistory(rows, history, engine.data, 0).messages).toBe(rows)
    expect(rows).toEqual(original)
    const raw = await readFile(engine.options.ledger.path, 'utf8')
    expect(raw).not.toContain('uniqueFact_')
    expect(raw).not.toContain('Check document')
    expect(raw).not.toContain('billion-context')
  })

  test('after native compact only readable history remains, with old archives still reversible', async () => {
    const second = excerpt(history.groups[2]!.units[0]!)
    expect((await engine.command(command('archive', [second]), signal)).status).toBe('applied')
    const { id, apply } = await draft()
    expect(await engine.preview(id, signal)).toBeDefined()
    history.append([
      { type: 'system', uuid: 'cut', subtype: 'compact_boundary' },
      { type: 'user', uuid: 'summary', isCompactSummary: true, message: { content: 'new view' } },
      { type: 'user', uuid: 'continue', message: { content: 'continue' } },
    ])
    expect(await engine.preview(id, signal)).toBeUndefined()
    expect((await engine.command(apply, signal)).status).toBe('conflict')
    const old = engine.state(0, 20).recent.find(item => item.ref.revision === ref.revision)
    expect(old).toMatchObject({ foldable: false, canPreview: false })
    expect((await engine.command(command('archive'), signal)).status).toBe('conflict')
    expect((await engine.command(command('preview-compact'), signal)).status).toBe('conflict')
    expect((await engine.command(command('restore', [second]), signal)).status).toBe('applied')
    expect(engine.state(1, 1).events[0]?.deltaTokens).toBe(0)
    expect((await engine.command(command('pin'), signal)).status).toBe('applied')
    engine = await openEngine()
    expect((await engine.run(signal).resolve('memory', ref)).status).toBe('verified')
    expect(history.page(ref)?.ref.revision).toBe(ref.revision)
    expect((await engine.command(command('unpin'), signal)).status).toBe('applied')
  })

  test('only the exact, viewed preview can apply once, with no write during preview', async () => {
    const { id, apply, result, input } = await draft([ref, ref])
    expect(await engine.command(input, signal)).toEqual(result)
    expect((await engine.command({ ...input, action: 'pin' }, signal)).status).toBe('conflict')
    expect((await engine.command(apply, signal)).status).toBe('conflict')
    expect(await engine.preview('absent', signal)).toBeUndefined()
    const preview = await engine.preview(id, signal)
    expect(preview!.groups).toHaveLength(1)
    expect(preview!.groups[0]!.refs.some(item => item.digest === ref.digest)).toBe(true)
    expect(preview!.estimatedDeltaTokens).toBeLessThan(0)
    expect(existsSync(engine.options.ledger.path)).toBe(false)
    preview!.groups[0]!.proposedText = 'mutation of the returned DTO'
    expect((await engine.preview(id, signal))!.groups[0]!.proposedText).toStartWith('[Excerpt ')
    const applied = await engine.command(apply, signal)
    expect(applied.status).toBe('applied')
    expect(await engine.command(apply, signal)).toEqual(applied)
    expect((await engine.command({ ...apply, expectedRevision: engine.revision, requestId: 'retry' }, signal)).status).toBe('conflict')
    expect(await engine.preview(id, signal)).toBeUndefined()
    expect(engine.state(0, 100).events).toHaveLength(1)
  })

  test('restoring or pinning multiple summaries reverses the applied plan once per group', async () => {
    const second = excerpt(history.groups[2]!.units[0]!)
    const { id, apply, result } = await draft([ref, second])
    expect(await engine.preview(id, signal)).toBeDefined()
    expect((await engine.command(apply, signal)).status).toBe('applied')
    const restore = command('pin', [ref, second, second])
    const receipt = await engine.command(restore, signal)
    expect(receipt.status).toBe('applied')
    expect(await engine.command(restore, signal)).toEqual(receipt)
    expect(engine.state(0, 10).events.map(e => e.deltaTokens))
      .toEqual([result.estimatedDeltaTokens, -result.estimatedDeltaTokens])
    expect(projectHistory(rows, history, engine.data, 0).messages).toBe(rows)
  })

  test('eviction invalidates a preview without allowing its request ID to become a new command', async () => {
    const first = await draft()
    expect(await engine.preview(first.id, signal)).toBeDefined()
    for (let i = 0; i < 16; i++) await draft()
    expect(await engine.preview(first.id, signal)).toBeUndefined()
    expect((await engine.command(first.apply, signal)).status).toBe('conflict')
    expect((await engine.command(first.input, signal)).status).toBe('conflict')
    expect((await engine.command({ ...first.input, action: 'archive' }, signal)).status).toBe('conflict')
    expect(existsSync(engine.options.ledger.path)).toBe(false)
    expect(engine.state(0, 10).events).toBeEmpty()
  })

  test('an unrepresentable gap in one exchange prevents automatic and manual folding of that exchange', async () => {
    const content = 'X'.repeat(65536) + ' '.repeat(65536) + 'original tail'
    rows[3]!.message = { content }
    history = new ContextHistory(scopeId, sessionId)
    history.append(rows)
    const group = history.groups[1]!
    expect(group.incomplete).toBe(true)
    const selected = [excerpt(group.units[0]!)]
    expect((await engine.command(command('preview-compact', selected), signal)).status).toBe('conflict')
    expect((await engine.command(command('archive', selected), signal)).status).toBe('conflict')
    expect(projectHistory(rows, history, engine.data, 1_000_000).messages).toContain(rows[3])
    expect(existsSync(engine.options.ledger.path)).toBe(false)
  })

  test.each(['model', 'window', 'leaf', 'edit', 'rewind', 'ledger', 'restart', 'expiry'])('stale preview after %s', async reason => {
    const { id, apply } = await draft()
    expect(await engine.preview(id, signal)).toBeDefined()
    const now = Date.now()
    const clock = spyOn(Date, 'now').mockImplementation(() => now + (reason === 'expiry' ? 300_001 : 0))
    try {
      if (reason === 'model') model = 'different'
      if (reason === 'window') budget = 32_000
      if (reason === 'leaf') history.append([{ type: 'user', uuid: 'new', message: { content: 'hello' } }])
      if (reason === 'ledger') await engine.command(command('pin'), signal)
      if (reason === 'restart') engine = await openEngine()
      if (reason === 'edit' || reason === 'rewind') {
        history = new ContextHistory(scopeId, sessionId)
        rows[3]!.message = { content: 'replaced' }
        history.append(reason === 'edit' ? rows : rows.slice(0, 2))
      }
      expect(await engine.preview(id, signal)).toBeUndefined()
      expect(await engine.command(apply, signal)).toEqual({ status: 'conflict' })
      expect(engine.data.events.filter(event => event.action === 'apply-compact')).toBeEmpty()
    } finally {
      clock.mockRestore()
    }
  })

  test('rejects cancelled, revoked, cross-session, modified, partial and mismatched references without writes', async () => {
    const pin = command('pin')
    for (const input of [
      { ...pin, sessionId: 'other' }, { ...pin, expectedRevision: 'wrong' }, { ...pin, file: '../other' },
      command('archive', [ref, excerpt(history.groups.at(-1)!.units[0]!)]),
      command('pin', [{ ...ref, scopeId: 'other' }]), command('pin', [{ ...ref, end: ref.end - 1 }]),
      command('pin', [{ ...ref, sourceId: 'other' }]), command('pin', [{ ...ref, digest: '0'.repeat(64) }]),
    ]) expect((await engine.command(input, signal)).status).not.toBe('applied')
    expect(await engine.command(pin, AbortSignal.abort())).toEqual({ status: 'cancelled' })
    allowed = false
    expect(await engine.command(pin, signal)).toEqual({ status: 'unavailable' })
    expect(engine.data.events).toBeEmpty()
    expect(existsSync(engine.options.ledger.path)).toBe(false)
  })

  test('two writers use a disk revision, failed publish leaves neither partial state nor a stale receipt', async () => {
    const second = await openEngine()
    const path = engine.options.ledger.path
    const before = await engine.options.ledger.load()
    let checks = 0
    await expect(engine.options.ledger.save(before, async () => ++checks === 1)).rejects.toThrow('cancelled')
    expect(existsSync(path)).toBe(false)
    expect(await readdir(dirname(path))).toBeEmpty()
    expect((await engine.command(command('pin'), signal)).status).toBe('applied')
    const original = await readFile(path, 'utf8')
    expect((await second.command({ ...command('pin'), expectedRevision: second.revision }, signal)).status).toBe('conflict')
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(second.data.events).toBeEmpty()
  })

  test('old fixtures migrate once, preserve unknown fields, future and damaged ledgers stay untouched', async () => {
    const path = engine.options.ledger.path
    await mkdir(dirname(path), { recursive: true })
    const legacy = { version: 0, custom: { untouched: ['v0'] } }
    await writeFile(path, JSON.stringify(legacy))
    engine = await openEngine()
    expect(engine.data.custom).toEqual(legacy.custom)
    expect(migrateLedger(engine.data)).toEqual(engine.data)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(legacy)
    expect((await engine.command(command('pin'), signal, 'decision')).status).toBe('applied')
    expect((await openEngine()).data.custom).toEqual(legacy.custom)
    for (const text of ['{', '{"version":42}', '{"version":1,"marks":[]}', ' '.repeat(4 * 1024 * 1024 + 1)]) {
      await writeFile(path, text)
      await expect(openEngine()).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(text)
    }
  })

  test('does not leak saved decisions after rewind, even on old event pages', async () => {
    expect((await engine.command(command('pin'), signal, 'decision')).status).toBe('applied')
    const memory = engine.state(0, 1).plan[0]!.memory
    history = new ContextHistory(scopeId, sessionId)
    history.append(rows.slice(0, 2))
    expect((await engine.run(signal).resolve('memory', ref)).status).toBe('unavailable')
    expect((await engine.run(signal).resolve('memory', memory)).status).toBe('unavailable')
    expect(engine.state(0, 1).plan).toBeEmpty()
    expect(engine.state(0, 1).events[0]!.refs).toBeEmpty()
  })

  test('new ledger stays recoverable and records gap and metering only after a send', async () => {
    const meter: Meter = { requestId: 'model_req', model, window: budget, reservedOutput: 4096,
      input: 5010, output: 100, tools: 0, recall: 20, summary: 10, deltaTokens: -50, cacheRead: 5000, cacheWrite: 0 }
    engine.data.events = Array.from({ length: 128 }, (_, i) => ({
      sequence: i + 1, requestId: 'req' + i, action: 'recall' as const, sessionId, revision: 'base', refs: [],
      deltaTokens: 1, measurement: 'estimated' as const,
    }))
    expect(engine.state(0, 1).lastRequest).toBeNull()
    await engine.record(meter, [ref], 'offload', AbortSignal.abort())
    expect(engine.state(0, 1).lastRequest).toBeNull()
    await engine.record(meter, [ref], 'offload', signal)
    expect(engine.state(0, 100)).toMatchObject({ gap: true, nextAfter: 101, lastRequest: meter })
    expect(engine.state(101, 100).events).toHaveLength(28)
    expect(engine.state(128, 1).events[0]).toMatchObject({ action: 'offload', deltaTokens: -50, measurement: 'estimated' })
    expect(engine.state(130, 100).gap).toBe(true)
  })
})

test('ten consecutive compactions retain exact source text and all six task stages across windows and restart', async () => {
  const stages = ['goal', 'constraint', 'done', 'failed', 'decision', 'next'] as const
  for (const [index, stage] of stages.entries()) {
    const item = excerpt(history.groups[index + 11]!.units[1]!, 1000)
    expect((await engine.command(command('pin', [item]), signal, stage)).status).toBe('applied')
  }
  for (let i = 1; i <= 10; i++) {
    const item = excerpt(history.groups[i]!.units[1]!, 1000)
    const { id, apply } = await draft([item])
    expect(await engine.preview(id, signal)).toBeDefined()
    expect((await engine.command(apply, signal)).status).toBe('applied')
    model = 'model-' + i
    budget = [32_000, 128_000, 200_000][i % 3]!
    if (i === 5) engine = await openEngine()
    const view = projectHistory(rows, history, engine.data, 0)
    expect(view.folded).toHaveLength(i)
    expect(view.messages.filter(m => m.type === 'user')).toEqual(rows.filter(m => m.type === 'user'))
    const run = engine.run(signal)
    expect((await run.resolve('memory', item)).status).toBe('verified')
    for (const stage of stages) {
      const mark = engine.state(0, 100).plan.find(m => m.kind === stage)!
      const resolved = await run.resolve('memory', mark.memory)
      expect(resolved.status).toBe('verified')
      if (resolved.status === 'verified') expect(resolved.quote).toContain('uniqueFact_' + (stages.indexOf(stage) + 11))
    }
    expect(run.usage().modelCalls).toBe(0)
  }
})

test('earlier explicit archives still apply and are reachable beyond the first management page', async () => {
  rows = generate(40)
  history = new ContextHistory(scopeId, sessionId)
  history.append(rows)
  const all = history.groups.slice(1, 34).map(g => excerpt(g.units[0]!))
  for (const refs of [all.slice(0, 32), all.slice(32)]) {
    expect((await engine.command(command('archive', refs), signal)).status).toBe('applied')
  }
  const first = engine.state(0, 1)
  expect(first).toMatchObject({ groupOffset: 0, nextGroupOffset: 32, nextAfter: 1 })
  const second = engine.state(0, 1, 32)
  expect(second).toMatchObject({ groupOffset: 32, nextGroupOffset: null, nextAfter: 1 })
  expect(second.recent).toHaveLength(8)
  expect(second.plan.map(item => item.ref)).toEqual(all.slice(0, 1))
  expect(projectHistory(rows, history, engine.data, 0).folded).toHaveLength(33)
  expect((await engine.command(command('restore', [second.plan[0]!.ref]), signal)).status).toBe('applied')
  expect(projectHistory(rows, history, engine.data, 0).folded).toHaveLength(32)
})

test('one batched pin preserves all distinct citations in a single exchange', async () => {
  const other = excerpt(history.groups[1]!.units[0]!)
  const result = await engine.command(command('pin', [other, ref, other]), signal)
  expect(result.status).toBe('applied')
  const restored = await openEngine()
  const { plan } = restored.state(0, 1)
  expect(plan.map(entry => entry.ref.digest).sort()).toEqual([ref.digest, other.digest].sort())
  for (const entry of plan) expect((await restored.run(signal).resolve('memory', entry.memory)).status).toBe('verified')
})

test('two facts from one exchange remain individually resolvable across restart, until unpinned as a unit', async () => {
  const earlier = excerpt(history.groups[1]!.units[0]!)
  const first = await engine.command(command('pin', [earlier]), signal, 'constraint')
  expect(first.status).toBe('applied')
  const oldMemory = engine.state(0, 1).plan[0]!.memory!
  expect((await engine.command(command('pin'), signal, 'decision')).status).toBe('applied')
  engine = await openEngine()
  const plan = engine.state(0, 1).plan
  expect(plan.map(mark => mark.kind)).toEqual(['constraint', 'decision'])
  expect(plan.map(mark => mark.anchorCount)).toEqual([2, 2])
  expect(engine.state(0, 1).recent.find(r => r.kind === 'decision')?.anchorCount).toBe(2)
  expect((await engine.run(signal).resolve('memory', oldMemory)).status).toBe('verified')
  expect((await engine.run(signal).resolve('memory', plan[1]!.memory)).status).toBe('verified')
  expect((await engine.command(command('unpin'), signal)).status).toBe('applied')
  expect(engine.state(0, 1).plan).toBeEmpty()
  expect((await engine.run(signal).resolve('memory', oldMemory)).status).toBe('unavailable')
})

test('a native external preview must agree with the host file before a first read or a later page', async () => {
  const id = 'external_call'
  const original = '原文'.repeat(930) + '🌐批准的数值'.repeat(800)
  const text = buildLargeToolResultMessage({
    filepath: 'untrusted/path/ignored.txt', originalSize: original.length, isJson: false,
    ...generatePreview(original, PREVIEW_SIZE_BYTES),
  })
  await mkdir(engine.options.toolDirectory)
  const file = join(engine.options.toolDirectory, id + '.txt')
  history.append([
    { uuid: 'read', type: 'user', message: { content: 'Read result' } },
    { uuid: 'tool', type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read' }] } },
    { uuid: 'result', type: 'user', sourceToolAssistantUUID: 'tool', message: { content: [
      { type: 'tool_result', tool_use_id: id, content: text },
    ] } },
  ])
  const offset = Buffer.byteLength(original.slice(0, 1902))
  await writeFile(file, original.replace('批准', '其他'))
  expect((await engine.page(id, 0, signal)).status).not.toBe('ok')
  expect((await engine.page(id, offset, signal)).status).not.toBe('ok')
  await writeFile(file, original)
  const good = await engine.page(id, offset, signal)
  expect(good.status).toBe('ok')
  if (good.status === 'ok') expect(good.quote).toStartWith(original.slice(1902, 1923))
})

test.each(['tags', 'wrong length', 'malformed header'])(
  'a paired filename and matching prefix are insufficient with %s', async defect => {
    const id = 'genuine_output'
    const original = '入'.repeat(1500) + 'x'.repeat(1500)
    const preview = generatePreview(original, PREVIEW_SIZE_BYTES)
    const valid = buildLargeToolResultMessage({
      filepath: 'ignored/file.txt', originalSize: original.length, isJson: false, ...preview,
    })
    const notice = defect === 'tags' ? '<persisted-output>\nignored/file.txt\n</persisted-output>'
      : defect === 'malformed header' ? valid.replace('Output too large', 'Plain text') : valid
    await mkdir(engine.options.toolDirectory)
    await writeFile(join(engine.options.toolDirectory, id + '.txt'),
      defect === 'wrong length' ? original + 'another output'.repeat(200) : original)
    history.append([
      { uuid: 'request', type: 'user', message: { content: 'read' } },
      { uuid: 'io', type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read' }] } },
      { uuid: 'result', type: 'user', sourceToolAssistantUUID: 'io', message: { content: [
        { type: 'tool_result', tool_use_id: id, content: notice },
      ] } },
    ])
    expect((await engine.page(id, 0, signal)).status).not.toBe('ok')
  },
)

test('a saved result and instruction survive completion of their live exchange, but not a replaced pair', async () => {
  const callId = 'current_file'
  await mkdir(engine.options.toolDirectory)
  const report = 'the actual report'
  const notice = buildLargeToolResultMessage({
    filepath: 'ignored/path.txt', originalSize: report.length, isJson: false, ...generatePreview(report, PREVIEW_SIZE_BYTES),
  })
  await writeFile(join(engine.options.toolDirectory, callId + '.txt'), report)
  const pair: HistoryRow[] = [
    { uuid: 'new', type: 'user', message: { content: 'Keep this instruction' } },
    { uuid: 'call', type: 'assistant', message: { content: [{ type: 'tool_use', id: callId, name: 'Read' }] } },
    { uuid: 'return', type: 'user', sourceToolAssistantUUID: 'call', message: { content: [{
      type: 'tool_result', tool_use_id: callId, content: notice,
    }] } },
  ]
  history.append(pair)
  const log = await engine.page(callId, 0, signal)
  if (log.status !== 'ok') throw Error(log.status)
  const instruction = excerpt(history.groups.at(-1)!.units[0]!)
  expect((await engine.command(command('pin', [log.ref]), signal, 'fact')).status).toBe('applied')
  expect((await engine.command(command('pin', [instruction]), signal, 'constraint')).status).toBe('applied')
  const answer = { uuid: 'end', type: 'assistant', message: { content: 'finished' } }
  history.append([answer])
  engine = await openEngine()
  const plan = engine.state(0, 1).plan
  expect(plan.map(item => item.kind)).toEqual(['fact', 'constraint'])
  const groupRef = plan[0]!.groupRef!
  expect(groupRef).toEqual(excerpt(history.groups.at(-1)!.units[0]!))
  expect(plan[0]!.ref).toEqual(log.ref)
  expect(plan[1]!.groupRef).toBeUndefined()
  const dto = contextState.parse(engine.state(0, 1))
  expect(dto.events[0]!.refs).toEqual([log.ref])
  expect(engine.state(0, 1).events[0]).not.toHaveProperty('pairBindings')
  expect(dto.plan[0]!.groupRef).toEqual(groupRef)
  const savedHistory = history
  for (const item of plan) expect((await engine.run(signal).resolve('memory', item.ref)).status).toBe('verified')
  const readback = await engine.run(signal).resolve('memory', log.ref)
  expect(readback).toMatchObject({ status: 'verified', quote: 'the actual report' })
  history = new ContextHistory(scopeId, sessionId)
  history.append([...rows, pair[0]!, { ...pair[1]!, message: { content: [{ type: 'tool_use', name: 'Other', id: callId }] } },
    pair[2]!, answer])
  const switched = await openEngine()
  expect(switched.state(0, 1).plan).toBeEmpty()
  expect(switched.state(0, 1).events[0]?.refs).toBeEmpty()
  expect((await switched.run(signal).resolve('memory', log.ref)).status).not.toBe('verified')
  history = savedHistory
  history.blockExternal(callId)
  const blocked = contextState.parse(engine.state(0, 2))
  expect(blocked.events[0]?.refs).toBeEmpty()
  expect(blocked.recent.at(-1)?.tools).toBeEmpty()
  expect(blocked.plan[0]?.ref).toEqual(groupRef)
  expect(blocked.plan[0]?.memory).toBeUndefined()
  expect(engine.saved().map(item => item.kind)).toEqual(['constraint'])
  // A missing page also allows an exchange-wide unpin without a tool read.
  history = new ContextHistory(scopeId, sessionId)
  history.append([...rows, ...pair, answer])
  await rm(join(engine.options.toolDirectory, callId + '.txt'))
  expect((await engine.command(command('unpin', [log.ref]), signal)).status).toBe('unavailable')
  expect((await engine.command(command('unpin', [groupRef]), signal)).status).toBe('applied')
  expect(engine.state(0, 1).plan).toBeEmpty()

  // A v1 event written before pair attribution must survive without letting
  // a current call of the same name re-authorize an old external reference.
  const path = engine.options.ledger.path
  const legacy = JSON.parse(await readFile(path, 'utf8'))
  delete legacy.events[0].pairBindings
  legacy.events[0].future = { keep: 77 }
  await writeFile(path, JSON.stringify(legacy))
  engine = await openEngine()
  expect(engine.state(0, 1).events[0]?.refs).toBeEmpty()
  expect(engine.state(0, 1).events[0]).not.toHaveProperty('future')
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(legacy)
  expect((await engine.command(command('pin', [groupRef]), signal)).status).toBe('applied')
  const migrated = JSON.parse(await readFile(path, 'utf8'))
  expect(migrated.events[0]).toMatchObject({ pairBindings: [null], future: { keep: 77 } })
})

test('saved lookups stop after the requested visible matches and keep the original pin order', () => {
  const all = history.groups.map(group => excerpt(group.units[1]!, 1000))
  for (const [i, source] of all.entries()) {
    engine.data.marks[source.revision] = { kind: i % 2 ? 'goal' : 'project', ref: source }
  }
  const owner = spyOn(history, 'owner')
  try {
    const recent = engine.saved('project', 3)
    expect(recent.map(item => item.ref)).toEqual([all[16], all[14], all[12]])
    expect(owner).toHaveBeenCalledTimes(3)
    expect(engine.saved(['project', 'goal'], 2).map(item => item.ref)).toEqual([all[17], all[16]])
    expect(owner).toHaveBeenCalledTimes(5)
    const known = new Set(recent.map(item => item.ref.digest))
    delete engine.data.marks[all[14]!.revision]
    expect(engine.saved(undefined, 3, known).map(item => item.ref)).toEqual([all[16], all[12]])
  } finally {
    owner.mockRestore()
  }
})

test('four pages of saved references verify the exact original, then respect a shorter visible chain', async () => {
  rows = generate(100)
  history = new ContextHistory(scopeId, sessionId)
  history.append(rows)
  const all = history.groups.map(group => excerpt(group.units[1]!, 1000))
  for (let start = 0; start < all.length; start += 32) {
    const result = await engine.command(command('pin', all.slice(start, start + 32)), signal, 'project')
    expect(result.status).toBe('applied')
  }
  engine = await openEngine()
  const memory = new Map<string, EvidenceRef>()
  let offset: number | null = 0
  do {
    const page = contextState.parse(engine.state(0, 1, offset))
    for (const item of page.plan) {
      expect(item.memory?.kind).toBe('memory')
      memory.set(item.ref.digest, item.memory!)
    }
    offset = page.nextGroupOffset ?? null
  } while (offset !== null)
  expect(memory.size).toBe(100)
  const reader = engine.run(signal)
  for (const [index, source] of all.entries()) {
    const quote = history.groups[index]!.units[1]!.text.slice(source.start, source.end)
    const expected = { status: 'verified', quote }
    expect(quote).toContain('uniqueFact_' + index)
    expect(await reader.resolve('memory', source)).toMatchObject(expected)
    expect(await reader.resolve('memory', memory.get(source.digest))).toMatchObject(expected)
  }
  history = new ContextHistory(scopeId, sessionId)
  history.append(rows.slice(0, 110))
  expect(engine.saved('project')).toHaveLength(55)
  for (const [index, source] of all.entries()) {
    const result = await reader.resolve('memory', memory.get(source.digest))
    expect(result.status).toBe(index < 55 ? 'verified' : 'unavailable')
  }
})
