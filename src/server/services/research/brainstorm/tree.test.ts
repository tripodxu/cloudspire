import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { treeCommand, type ResearchTree } from '../../../../shared/researchTree.js'
import { emptyUsage } from './budget.js'
import type { RunView } from './contracts.js'
import { migrateTrees, ResearchTrees } from './tree.js'

const original = 'Restricted passage never stored in the project'
const ref = createEvidenceRef({
  scopeId: 'scoped', kind: 'artifact', sourceId: 'a', unitId: 'u', revision: 'r', text: original,
}, 0, original.length)
const run: RunView = {
  version: 1, runId: 'job', workflowRunId: 'job', revision: 1, status: 'completed', stage: 'report',
  budget: { calls: 4, tokens: 12000, concurrency: 2, seconds: 30 }, usage: { ...emptyUsage(), modelCalls: 2 },
  reasons: [], coverage: [], restoreRequired: false,
  report: { question: 'Why?', subquestions: [], queries: [], works: [], gaps: [], conflicts: [],
    combinations: [], candidates: [], evidence: [{ ref, quote: original, title: 'private filename', upstream: 'a' }] },
  exploration: [
    { id: 'd1', kind: 'direction', text: 'Check labels', status: 'unverified', evidence: [] },
    { id: 'c1', parentId: 'd1', kind: 'conclusion', text: 'Labels conflict', status: 'disputed',
      agentId: 'critic-1', evidence: [ref.digest] },
  ],
}

function branch(tree: ResearchTree, text: string, requestId: string) {
  return treeCommand.parse({
    action: 'add', requestId, expectedRevision: tree.revision, nodeId: tree.nodes[0]!.id, kind: 'direction', text,
  })
}

test('version 1 notebooks gain empty resources atomically while retaining unknown metadata', () => {
  const raw = new Database(':memory:')
  try {
    raw.exec('CREATE TABLE trees (owner TEXT, id TEXT, document TEXT); PRAGMA user_version=1')
    const old = { version: 1, id: 'old', question: 'When?', revision: 3, updatedAt: 20, custom: { label: 'preserve' },
      nodes: [{ id: 'root', kind: 'question', text: 'When?', status: 'pending', createdAt: 1, evidence: [], extra: 7 }], runs: [] }
    const read = () => JSON.parse(raw.query<{ document: string }, []>("SELECT document FROM trees WHERE id='old'").get()!.document)
    raw.query("INSERT INTO trees VALUES ('owner','old',?)").run(JSON.stringify(old))
    raw.exec("INSERT INTO trees VALUES ('owner','newer','{}')")
    expect(() => migrateTrees(raw)).toThrow()
    expect(read()).toEqual(old)
    expect(raw.query('PRAGMA user_version').get()).toEqual({ user_version: 1 })
    raw.exec("DELETE FROM trees WHERE id='newer'")
    const upgraded = { ...old, version: 2, resources: { version: 1, assets: [], pools: [], tickets: [] } }
    migrateTrees(raw)
    expect(read()).toEqual(upgraded)
    expect(raw.query('PRAGMA user_version').get()).toEqual({ user_version: 2 })
    migrateTrees(raw)
    expect(read()).toEqual(upgraded)
    raw.exec('PRAGMA user_version=99')
    expect(() => migrateTrees(raw)).toThrow('Unsupported')
    expect(raw.query('PRAGMA user_version').get()).toEqual({ user_version: 99 })
  } finally { raw.close() }
})

test('an empty legacy project can start a tree without a run, reload, or duplicate write across retries', () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-restart-'))
  let db = new ResearchTrees(home)
  try {
    const start = { requestId: 'a', question: 'Why did transfer fail?' }
    const tree = db.create('owner', start)
    expect(db.create('owner', start)).toEqual(tree)
    expect(() => db.create('owner', { ...start, question: 'new' })).toThrow()
    expect(tree.nodes).toHaveLength(1)
    const first = branch(tree, 'Spectral shift', 'first')
    const next = db.change('owner', tree.id, first)
    expect(db.change('owner', tree.id, first)).toEqual(next)
    expect(() => db.change('owner', tree.id, branch(tree, 'stale', 'stale'))).toThrow()
    expect(db.list('other')).toHaveLength(0)
    expect(() => db.get('other', tree.id)).toThrow()
    db.close()
    db = new ResearchTrees(home)
    expect(db.get('owner', tree.id)).toEqual(next)
    expect(db.list('owner')).toEqual([expect.objectContaining({ id: tree.id, question: start.question })])
    expect(() => db.change('owner', tree.id, { ...first, requestId: 'b', expectedRevision: next.revision, nodeId: 'unknown' })).toThrow()
  } finally {
    db.close()
    rmSync(home, { force: true, recursive: true })
  }
})

test('notes cannot consume the last slots for a running review and the settlement of a reserved experiment', () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-capacity-'))
  const db = new ResearchTrees(home)
  try {
    let tree = db.create('owner', { requestId: 'new', question: 'How do labels change?' })
    const nodeId = tree.nodes[0]!.id
    const resources = { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1_000_000 }
    function resource(input: object) {
      tree = db.change('owner', tree.id, treeCommand.parse({ action: 'resources', input, nodeId,
        requestId: 'ticket-' + tree.revision, expectedRevision: tree.revision }))
    }
    resource({ type: 'request', site: 'lab', mode: 'owned', goal: tree.question, resources })
    resource({ type: 'reserve', site: 'lab', method: 'classification', ticketId: 'batch', resources })
    const active = { ...run, status: 'running' as const, report: undefined, exploration: undefined }
    tree = db.change('owner', tree.id, treeCommand.parse({ action: 'explore', requestId: 'work', nodeId,
      expectedRevision: tree.revision, language: 'en', question: tree.question, directions: [], context: [],
      calls: 12, tokens: 100000, concurrency: 2, seconds: 60 }), active)
    // Populate the long history in one fixture write instead of replaying thousands of edits.
    function fill(remaining: number) {
      while (tree.nodes.length < 8192 - remaining) {
        tree.nodes.push({ ...tree.nodes[0]!, kind: 'knowledge', id: 'n' + tree.nodes.length, parentId: nodeId })
      }
      const handle = new Database(join(home, 'cloudspire', 'db', 'research-trees.sqlite'))
      try { handle.query('UPDATE trees SET document=? WHERE id=?').run(JSON.stringify(tree), tree.id) }
      finally { handle.close() }
    }
    fill(48 + 3)
    expect(() => db.change('owner', tree.id, branch(tree, 'Crowding out the review', 'extra'))).toThrow('Project full')
    expect(db.get('owner', tree.id).revision).toBe(tree.revision)
    tree = db.finish('owner', tree.id, { ...active, exploration: run.exploration!.slice(0, 1) })
    expect(tree.nodes.at(-1)?.route).toBe('d1')
    tree = db.finish('owner', tree.id, run)
    expect(tree.nodes.at(-1)?.agentId).toBe('critic-1')
    tree = db.change('owner', tree.id, branch(tree, 'Room after the review', 'available'))
    fill(3)
    let prepared = false
    const start = treeCommand.parse({ action: 'explore', requestId: 'new-run', nodeId,
      expectedRevision: tree.revision, language: 'en', question: tree.question, directions: [], context: [],
      calls: 12, tokens: 100000, concurrency: 2, seconds: 60 })
    expect(() => db.change('owner', tree.id, start, () => { prepared = true; return active })).toThrow('Project full')
    expect(prepared).toBe(false)
    expect(() => resource({ type: 'track', ticketId: 'batch', jobId: '42', status: 'submitted' })).toThrow('Project full')
    resource({ type: 'finish', ticketId: 'batch', jobId: '42', status: 'failed', actualSeconds: 3,
      exitCode: 2, reference: 'Run 42' })
    expect(tree.resources.tickets[0]?.status).toBe('failed')
    expect(tree.nodes.at(-1)?.kind).toBe('correction')
    const last = db.change('owner', tree.id, branch(tree, 'Last decision', 'last'))
    expect(last.nodes).toHaveLength(8192)
    expect(() => db.change('owner', tree.id, branch(last, 'Overflow', 'overflow'))).toThrow('Project full')
    expect(db.get('owner', tree.id).nodes.at(-1)?.text).toBe('Last decision')
  } finally {
    db.close()
    rmSync(home, { force: true, recursive: true })
  }
})

test('only a host-checked run contributes results, with stable parents, exact evidence and independent revisions', () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-results-'))
  const db = new ResearchTrees(home)
  try {
    const tree = db.create('owner', { requestId: 'start', question: 'Why?' })
    const attach = treeCommand.parse({ action: 'attach', requestId: 'attach', nodeId: tree.nodes[0]!.id,
      expectedRevision: tree.revision, runId: run.runId, runRevision: 1 })
    expect(() => db.change('owner', tree.id, attach)).toThrow()
    expect(() => db.change('owner', tree.id, attach, { ...run, revision: 2 })).toThrow()
    const saved = db.change('owner', tree.id, attach, run)
    const label = saved.nodes.find(n => n.text === 'Check labels')!
    const conclusion = saved.nodes.find(n => n.kind === 'conclusion')!
    expect(conclusion).toMatchObject({ parentId: label.id, agentId: 'critic-1', evidence: [ref.digest], status: 'disputed' })
    expect(saved.runs[0]?.evidence).toEqual([ref])
    const fork = db.change('owner', tree.id, treeCommand.parse({
      action: 'add', kind: 'correction', nodeId: label.id, text: 'Remap wetlands', expectedRevision: saved.revision, requestId: 'new',
    }))
    expect(fork.nodes.find(n => n.id === conclusion.id)?.outdated).toBe(true)
    expect(fork.nodes.at(-1)).toMatchObject({ parentId: label.id, kind: 'correction', text: 'Remap wetlands' })
    expect(fork.nodes[0]?.outdated).toBeUndefined()
    const dir = join(home, 'cloudspire', 'db')
    for (const file of readdirSync(dir)) {
      const bytes = readFileSync(join(dir, file)).toString()
      expect(bytes).not.toContain(original)
      expect(bytes).not.toContain('private filename')
    }
  } finally {
    db.close()
    rmSync(home, { force: true, recursive: true })
  }
})

test('a user cannot forge a finding, reparent existing nodes or patch another run through a tree action', () => {
  const note = { action: 'add', kind: 'knowledge', requestId: 'j', nodeId: 'r', expectedRevision: 1, text: 'new data' }
  expect(treeCommand.safeParse(note).success).toBe(true)
  for (const delta of [{ status: 'supported' }, { kind: 'conclusion' }, { runId: 'fake' }, { parentId: 'other' },
    { text: '  ' }, { evidence: [ref] }, { agentId: 'critic' }]) {
    expect(treeCommand.safeParse({ ...note, ...delta }).success).toBe(false)
  }
})

test('a blocked or unreviewed correction never erases the observed disagreement', () => {
  for (const state of ['blocked', 'unverified'] as const) {
    const db = new ResearchTrees(':memory:')
    try {
      const tree = db.create('owner', { requestId: 'start', question: 'Why?' })
      const attach = treeCommand.parse({ action: 'attach', requestId: 'attach', nodeId: tree.nodes[0]!.id,
        expectedRevision: tree.revision, runId: run.runId, runRevision: 1 })
      const view = db.change('owner', tree.id, attach, {
        ...run, exploration: [
          ...run.exploration!,
          { id: 'fix', parentId: 'c1', kind: 'correction', text: 'Recompute on shared days.', status: state, evidence: [] },
          ...(state === 'unverified' ? [{ id: 'next', parentId: 'fix', kind: 'hypothesis' as const,
            text: 'Unreviewed revision.', status: state, evidence: [] }] : []),
        ],
      })
      const result = view.nodes.find(row => row.kind === 'conclusion')!
      expect(result.outdated).not.toBe(true)
      expect(result.status).toBe('disputed')
      expect(result.evidence).toEqual([ref.digest])
      expect(view.nodes.find(row => row.kind === 'correction')?.parentId).toBe(result.id)
    } finally { db.close() }
  }
})

test('a batch plan keeps the falsifier, cost and stop rule even at the maximum accepted field size', () => {
  for (const width of [12, 640]) {
    const db = new ResearchTrees(':memory:')
    try {
      const tree = db.create('owner', { requestId: 'start', question: 'How can we test it?' })
      const attach = treeCommand.parse({ action: 'attach', requestId: 'attach', nodeId: tree.nodes[0]!.id,
        expectedRevision: tree.revision, runId: run.runId, runRevision: 1 })
      const plan = { measurement: 'Compare'.padEnd(width, 'm'), success: 'Gain'.padEnd(width, 'g'),
        resources: 'Time'.padEnd(width, 'r'), stop: 'Stop'.padEnd(width, 's'), falsification: 'Fail'.padEnd(width, 'f'),
        baseline: 'Control', variable: 'Rate', data: 'Archive' }
      const view = db.change('owner', tree.id, attach, { ...run, exploration: undefined, report: {
        ...run.report!, candidates: [{ id: 'candidate', statement: 'The rate is lower.', original: 'The rate is lower.',
          difference: 'Test lower rates.', prediction: 'A lower rate.', assumption: 'No measurement drift.',
          counterexample: 'A higher rate.', plan, uncertainty: 'Independent data missing.', links: [],
          critiques: [], disputed: false, decision: 'open', edited: false,
          reasons: { quality: '', testability: '', value: '', cost: '', risk: '' } }],
      } })
      const plans = view.nodes.filter(row => row.kind === 'plan').map(row => row.text).join('\n')
      for (const part of [plan.resources, plan.stop, plan.measurement, plan.success]) expect(plans).toContain(part)
      expect(view.nodes.find(row => row.kind === 'counterexample')?.text).toContain(plan.falsification)
    } finally { db.close() }
  }
})

test('a quoted hypothesis and its review are stored by locator only, including in a correction loop', () => {
  const db = new ResearchTrees(':memory:')
  try {
    const tree = db.create('owner', { requestId: 'start', question: 'Why?' })
    const attach = treeCommand.parse({ action: 'attach', requestId: 'attach', nodeId: tree.nodes[0]!.id,
      expectedRevision: tree.revision, runId: run.runId, runRevision: 1 })
    const saved = db.change('owner', tree.id, attach, {
      ...run, exploration: [
        { ...run.exploration![0]!, kind: 'hypothesis', text: original + '\nA first explanation.' },
        { ...run.exploration![1]!, text: original },
        { id: 'fix', parentId: 'c1', kind: 'correction', text: 'Try a new split.', status: 'pending', evidence: [] },
        { id: 'c2', parentId: 'fix', kind: 'conclusion', text: 'Recheck.', status: 'unverified', evidence: [] },
      ],
    })
    expect(JSON.stringify(db.get('owner', tree.id))).not.toContain(original)
    expect(saved.nodes.find(row => row.kind === 'hypothesis')?.text).toContain('A first explanation.')
    expect(saved.nodes.find(row => row.kind === 'conclusion')?.outdated).toBe(true)
    expect(saved.nodes.at(-1)?.outdated).not.toBe(true)
  } finally { db.close() }
})

test('a branch pause blocks new reservations but the original ticket can be reconciled after restart', () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-ticket-'))
  let db = new ResearchTrees(home)
  try {
    const root = db.create('owner', { requestId: 'start', question: 'Where do forecasts drift?' })
    const branchTree = db.change('owner', root.id, branch(root, 'Compare bays', 'branch'))
    const nodeId = branchTree.nodes.at(-1)!.id
    const resources = { cpu: 2, gpu: 0, seconds: 120, storageBytes: 2_000_000 }
    const site = 'lab'
    const action = { action: 'resources', nodeId, expectedRevision: branchTree.revision }
    const registered = db.change('owner', root.id, treeCommand.parse({ ...action, requestId: 'pool',
      input: { type: 'request', mode: 'owned', site, goal: root.question, resources } }))
    const reserve = { type: 'reserve', site, ticketId: 'first', method: 'regional-errors',
      resources: { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1_000_000 } }
    const request = treeCommand.parse({ ...action, requestId: 'reserve', expectedRevision: registered.revision, input: reserve })
    const allocated = db.change('owner', root.id, request)
    expect(allocated.nodes.at(-1)).toMatchObject({ parentId: nodeId, kind: 'experiment', ticketId: 'first' })
    const paused = db.change('owner', root.id, treeCommand.parse({ requestId: 'pause', nodeId: root.nodes[0]!.id,
      action: 'flag', name: 'paused', value: true, expectedRevision: allocated.revision }))
    db.close()
    db = new ResearchTrees(home)
    expect(db.change('owner', root.id, request)).toEqual(paused)
    expect(() => db.change('owner', root.id, treeCommand.parse({ ...action, expectedRevision: paused.revision,
      requestId: 'next', input: { ...reserve, ticketId: 'second' } }))).toThrow()
    const release = treeCommand.parse({ ...action, expectedRevision: paused.revision,
      requestId: 'cancel', input: { type: 'release', ticketId: 'first' } })
    expect(() => db.change('owner', root.id, { ...release, nodeId: root.nodes[0]!.id })).toThrow()
    const done = db.change('owner', root.id, release)
    expect(done.resources.tickets).toMatchObject([{ status: 'cancelled', plan: { nodeId, ticketId: 'first' } }])
    expect(done.nodes.at(-1)).toMatchObject({ parentId: nodeId, ticketId: 'first', status: 'blocked' })
  } finally {
    db.close()
    rmSync(home, { force: true, recursive: true })
  }
})
