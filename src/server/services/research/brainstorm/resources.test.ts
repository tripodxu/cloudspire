import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  emptyResources, receiptPayload, resourceLedger, type ComputeReceipt, type ResourceAction, type ResourceState,
} from '../../../../shared/researchResources.js'
import { changeResources } from './resources.js'
import { ResearchTrees } from './tree.js'
import { treeCommand } from '../../../../shared/researchTree.js'

const context = { treeId: 'coastal', nodeId: 'station', now: 100 }
const site = 'lab'
const resources = { cpu: 4, gpu: 1, seconds: 300, storageBytes: 3_000_000_000_000 }
const request = { type: 'request', site, mode: 'external', goal: 'Compare sites', resources } as const
const approve = { type: 'decide', site, status: 'approved', reference: 'Award 7', grant: resources, expiresAt: 800_000 } as const
const reserve = { type: 'reserve', site, ticketId: 'ticket1', method: 'regional-errors',
  resources: { cpu: 2, gpu: 1, seconds: 60, storageBytes: 1_000_000 } } as const
const track = { type: 'track', ticketId: 'ticket1', jobId: '21', status: 'submitted' } as const
const finish = { type: 'finish', ticketId: 'ticket1', jobId: '21', status: 'finished',
  exitCode: 0, actualSeconds: 24, reference: 'Accounting 21' } as const

function apply(state: ResourceState, ...actions: ResourceAction[]) {
  return actions.reduce((previous, action) => changeResources(previous, action, context).state, state)
}

function receipt(state: ResourceState, status: 'complete' | 'leakage' = 'complete') {
  const plan = state.tickets[0]!.plan
  const environment = { engine: 'cloudspire-compute-v1', python: '3.11', system: 'Linux', jobId: '21' } as const
  const overall = { count: 2, missing: 0, baselineMae: '0.007', baselineRmse: '0.007',
    candidateMae: '0.005', candidateRmse: '0.005', maeReduction: '0.002' }
  const result: ComputeReceipt['result'] = status === 'leakage' ?
    { status, train: 1, test: 2, leakedBlocks: 1, leakedSamples: 0 } :
    { status, unit: 'K', overall, groups: [{ ...overall, region: '海域', station: '混合', season: '夏季' }] }
  const body = {
    plan, sourceDigest: '1'.repeat(64), summary: '海域 A', environment, result,
  }
  // Python's json.dumps(sort_keys=True, ensure_ascii=False, separators=(',', ':')).
  const names = new Set<string>()
  JSON.stringify(body, (key, value) => { names.add(key); return value })
  const outputDigest = createHash('sha256').update(JSON.stringify(body, [...names].sort())).digest('hex')
  return { type: 'receipt', ticketId: 'ticket1', receipt: { ...body, outputDigest } } as const
}

test('external requests, approvals and renewals constrain every allocation without mutating earlier snapshots', () => {
  const pending = apply(emptyResources(), request)
  const rejected = apply(pending, { type: 'decide', status: 'rejected', site, reference: 'Denied' })
  const approved = apply(pending, approve)
  expect(pending.pools[0]?.grant).toBeUndefined()
  for (const state of [pending, rejected, apply(approved, { type: 'revoke', site })]) {
    expect(() => apply(state, reserve)).toThrow()
  }
  expect(() => apply(rejected, approve)).toThrow()
  expect(() => apply(pending, { ...approve, grant: { ...resources, cpu: 5 } })).toThrow()
  expect(() => apply(pending, { ...approve, expiresAt: context.now })).toThrow()
  expect(() => apply(pending, { ...request, mode: 'owned' })).toThrow()
  expect(() => changeResources(approved, reserve, { ...context, now: 799_999 })).toThrow()
  const allocated = apply(approved, reserve)
  for (const [key, value] of [['cpu', 3], ['gpu', 1], ['seconds', 241], ['storageBytes', resources.storageBytes]] as const) {
    expect(() => apply(allocated, { ...reserve, ticketId: 'ticket2',
      resources: { ...reserve.resources, gpu: 0, [key]: value } })).toThrow()
  }
  expect(() => apply(allocated, reserve)).toThrow()
  const changed = apply(allocated, { ...approve, grant: { ...resources, gpu: 0 } })
  const revision = changed.pools[0]?.history?.at(-1)
  expect(revision?.reference).toBe('Award 7')
  expect(revision?.grant?.gpu).toBe(1)
  expect(revision).not.toHaveProperty('history')
  expect(allocated.pools[0]?.history).toHaveLength(1)
  expect(() => apply(changed, { ...reserve, ticketId: 'ticket3', resources: { ...reserve.resources, gpu: 0 } })).toThrow()
  const released = apply(changed, { type: 'release', ticketId: reserve.ticketId })
  expect(resourceLedger(released, site, context.now).available.cpu).toBe(4)
})

test('a disconnected job holds its resources until the matching terminal record, including after revocation', () => {
  const lost = apply(emptyResources(), request, approve, reserve,
    { type: 'track', status: 'unknown', ticketId: reserve.ticketId })
  expect(resourceLedger(lost, site, context.now).reserved).toEqual(reserve.resources)
  expect(() => apply(lost, { ...track, jobId: 'local' })).toThrow()
  expect(() => apply(lost, { ...track, jobId: undefined })).toThrow()
  expect(() => apply(lost, { type: 'release', ticketId: reserve.ticketId })).toThrow()
  const running = apply(lost, track)
  const unknown = apply(running, { ...track, status: 'unknown' }, { type: 'revoke', site })
  expect(resourceLedger(unknown, site, context.now).reserved).toEqual(reserve.resources)
  expect(() => apply(unknown, { ...track, jobId: '22' })).toThrow()
  expect(() => apply(unknown, { type: 'release', ticketId: 'ticket1' })).toThrow()
  expect(() => apply(unknown, finish)).toThrow()
  expect(() => changeResources(unknown, track, { ...context, nodeId: 'parallel' })).toThrow()
  expect(() => changeResources(unknown, track, { ...context, treeId: 'other' })).toThrow()
  const failed = changeResources(unknown, { ...finish, status: 'failed', exitCode: 1 }, context)
  expect(failed.record?.status).toBe('blocked')
  expect(() => apply(failed.state, track)).toThrow()
  const restored = apply(failed.state, request, approve)
  expect(resourceLedger(restored, site, context.now).available.seconds).toBe(276)
})

test('Slurm completion binds accounting to the verified receipt and settles the matching ticket once', () => {
  const running = apply(emptyResources(), request, approve, reserve, track)
  const raw = receipt(running)
  const record = { actualSeconds: 29, exitCode: 0, jobId: '21', outputDigest: raw.receipt.outputDigest,
    signal: 0, state: 'COMPLETED' } as const
  const checksum = createHash('sha256').update(JSON.stringify(record)).digest('hex')
  const handoff = { ...raw, accounting: { ...record, checksum } }
  const imported = changeResources(running, handoff, context)
  expect(imported.state.tickets[0]).toMatchObject({
    status: 'finished', jobId: '21', usage: { actualSeconds: 29, exitCode: 0 }, receipt: { outcome: 'complete' },
  })
  expect(imported.record?.status).toBe('unverified')
  expect(running.tickets[0]?.status).toBe('submitted')
  expect(() => apply(imported.state, handoff)).toThrow()
  expect(apply(running, raw, handoff).tickets[0]?.status).toBe('finished')
  for (const changes of [{ jobId: '22' }, { actualSeconds: 30 }, { outputDigest: '2'.repeat(64) },
    { exitCode: 1 }, { signal: 9 }, { state: 'RUNNING' }]) {
    expect(() => apply(running, { ...handoff, accounting: { ...handoff.accounting, ...changes } } as ResourceAction)).toThrow()
  }
  const changed = { ...record, jobId: '22' }
  expect(() => apply(running, { ...raw, accounting: { ...changed,
    checksum: createHash('sha256').update(JSON.stringify(changed)).digest('hex') } })).toThrow()
})

test('receipt bytes bind the plan and job, never grant a verified scientific finding or disclose full results', () => {
  const running = apply(emptyResources(), request, approve, reserve, track)
  const action = receipt(running)
  const data = action.receipt
  for (const patch of [
    { summary: 'rewritten' }, { sourceDigest: 'a'.repeat(64) },
    { environment: { ...data.environment, jobId: '22' } }, { plan: { ...data.plan, method: 'classification' as const } },
  ]) expect(() => apply(running, { ...action, receipt: { ...data, ...patch } })).toThrow()
  const other = apply(emptyResources(), request, approve, { ...reserve, method: 'classification' })
  expect(() => apply(other, action)).toThrow()
  const wrong = apply(emptyResources(), request, approve, reserve, { ...track, jobId: '22' })
  expect(() => apply(wrong, action)).toThrow()
  const imported = changeResources(running, action, context)
  const saved = imported.state.tickets[0]!
  const bytes = receiptPayload(saved, data)
  expect(createHash('sha256').update(bytes!).digest('hex')).toBe(data.outputDigest)
  expect(receiptPayload(saved, { ...data, sourceDigest: '7'.repeat(64) })).toBeUndefined()
  expect(receiptPayload(saved, { ...data, outputDigest: '8'.repeat(64) })).toBeUndefined()
  expect(receiptPayload(saved, { ...data, plan: { ...data.plan, nodeId: 'other' } })).toBeUndefined()
  if (!('overall' in data.result)) throw Error('Expected regional result')
  const modified = { ...data, result: { ...data.result, groups: [{ ...data.result.groups[0]!, candidateMae: '0' }] } }
  expect(() => apply(running, { ...action, receipt: modified })).toThrow()
  expect(imported.record).toMatchObject({ status: 'unverified', text: '海域 A' })
  expect(JSON.stringify(imported.state)).not.toContain('混合')
  expect(resourceLedger(imported.state, site, context.now).reserved.cpu).toBe(2)
  expect(() => apply(imported.state, { ...finish, exitCode: 1 })).toThrow()
  expect(() => apply(imported.state, receipt(running, 'leakage'))).toThrow()
  const completed = changeResources(imported.state, finish, context)
  expect(completed.record?.status).toBe('unverified')
  expect(resourceLedger(completed.state, site, context.now).used.seconds).toBe(24)
  const overlap = receipt(other, 'leakage')
  const leaking = changeResources(other, overlap, context)
  const notice = 'Train/test overlap (samples 0, blocks 1). Scores withheld.'
  expect(leaking.record).toMatchObject({ status: 'blocked', text: notice })
  const stored = leaking.state.tickets[0]!
  expect(stored.receipt?.summary).toBe(notice)
  // The original summary is covered by the file hash, but is not trusted
  // to describe a split that cannot be scored.
  expect(JSON.stringify(leaking.state)).not.toContain(overlap.receipt.summary)
  const original = receiptPayload(stored, overlap.receipt)
  expect(createHash('sha256').update(original!).digest('hex')).toBe(overlap.receipt.outputDigest)
  expect(changeResources(leaking.state, finish, context).record?.status).toBe('blocked')
})

test('explicit cancellation and late receipts can never turn a cancelled ticket into a finding', () => {
  const running = apply(emptyResources(), request, approve, reserve, track)
  const cancelled = changeResources(running, { ...finish, status: 'cancelled' }, context)
  expect(cancelled.record?.status).toBe('blocked')
  expect(resourceLedger(cancelled.state, site, context.now).used.seconds).toBe(24)
  expect(() => apply(cancelled.state, receipt(running))).toThrow()
  expect(() => apply(cancelled.state, finish)).toThrow()
  expect(() => apply(running, { ...track, jobId: 'local' })).toThrow()
})

test('versioned site references handle TB-sized data without file reads or lost storage on renewal', () => {
  const owned = { ...request, mode: 'owned' } as const
  const input = { type: 'index', site, kind: 'data', locator: 'data/site-14', revision: 'v1',
    bytes: 1_200_000_000_000, chunkBytes: 8_388_608 } as const
  const first = apply(emptyResources(), owned, input)
  expect(() => apply(first, { ...input, bytes: 100_000_000 })).toThrow()
  const second = apply(first, { ...input, revision: 'v2' }, owned)
  expect(resourceLedger(second, site, context.now).available.storageBytes).toBe(600_000_000_000)
  expect(() => apply(second, { ...input, revision: 'v3' })).toThrow()
  expect(() => apply(second, { ...input, revision: 'v3', bytes: 1 })).toThrow()
  expect(JSON.stringify(second).length).toBeLessThan(2000)
})

test('a leaking split creates one independent repair path, even across retries and job settlement', () => {
  const db = new ResearchTrees(':memory:')
  try {
    let tree = db.create('owner', { requestId: 'new', question: 'Can labels transfer?' })
    const nodeId = tree.nodes[0]!.id
    const update = (input: ResourceAction, target = nodeId) => {
      const command = treeCommand.parse({
        action: 'resources', nodeId: target, language: 'zh', input, expectedRevision: tree.revision,
        requestId: 'op-' + tree.revision,
      })
      tree = db.change('owner', tree.id, command)
      expect(db.change('owner', tree.id, command)).toEqual(tree)
    }
    update({ ...request, mode: 'owned' })
    update({ ...reserve, method: 'classification' })
    update(track)
    update(receipt(tree.resources, 'leakage'))
    const experiment = tree.nodes.at(-2)!
    const repair = tree.nodes.at(-1)!
    expect(experiment).toMatchObject({ kind: 'experiment', ticketId: reserve.ticketId, status: 'blocked' })
    expect(repair).toMatchObject({ kind: 'correction', parentId: experiment.id, status: 'pending' })
    expect(repair.text).toContain('空间块')
    expect(repair.ticketId).toBeUndefined()
    expect(tree.resources.tickets).toHaveLength(1)
    expect(tree.runs).toHaveLength(0)
    update(finish)
    expect(tree.nodes.filter(n => n.kind === 'correction')).toEqual([repair])
    expect(tree.resources.tickets[0]?.receipt?.outcome).toBe('leakage')
    update({ ...reserve, ticketId: 'second', method: 'classification' }, repair.id)
    expect(tree.resources.tickets[1]?.plan.nodeId).toBe(repair.id)
  } finally { db.close() }
})

test('only a known failed job needs a repair, never an unknown, released, or superseded attempt', () => {
  for (const late of [false, true]) {
    const db = new ResearchTrees(':memory:')
    try {
      let tree = db.create('owner', { requestId: 'new', question: 'Where was the drift?' })
      const submit = (action: object) => {
        tree = db.change('owner', tree.id, treeCommand.parse({
          nodeId: tree.nodes[0]!.id, expectedRevision: tree.revision, requestId: 'op-' + tree.revision, ...action,
        }))
      }
      const update = (input: ResourceAction) => submit({ action: 'resources', input })
      update({ ...request, mode: 'owned' })
      update({ ...reserve, ticketId: 'released' })
      update({ type: 'release', ticketId: 'released' })
      update(reserve)
      update({ ...track, status: 'unknown' })
      expect(tree.nodes.some(n => n.kind === 'correction')).toBe(false)
      if (late) submit({ action: 'add', kind: 'correction', text: 'Use another input version' })
      update({ ...finish, status: 'failed', exitCode: 7 })
      const fixes = tree.nodes.filter(n => n.kind === 'correction')
      expect(fixes).toHaveLength(1)
      expect(tree.resources.tickets[1]?.usage?.exitCode).toBe(7)
      if (late) {
        expect(fixes[0]?.text).toBe('Use another input version')
        expect(tree.nodes.at(-1)?.outdated).toBe(true)
      } else {
        expect(fixes[0]?.parentId).toBe(tree.nodes.at(-2)?.id)
        expect(fixes[0]?.text).toContain('exit code')
      }
    } finally { db.close() }
  }
})
