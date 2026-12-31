import { expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { receiptPayload, type ComputeReceipt, type ResourceAction } from '../../../../shared/researchResources.js'
import { treeCommand, type TreeView } from '../../../../shared/researchTree.js'
import { fingerprint } from './artifacts.js'
import { ResearchTrees } from './tree.js'
import type { RunInput } from './contracts.js'
import { createBrainstormHost } from './host.js'
import type { BoundModel } from './inference.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'

const project = { principal: 'u', projectKey: 'project', scopeId: 'p', current: () => true }
const settings = { requestId: 'enable', module: 'brainstorm', value: true, expectedRevision: 'off' } as const
const budget = { calls: 0, tokens: 0, seconds: 30, concurrency: 2 }
const question = 'Why is classification worse across regions?'
const sample: RunInput = {
  question, requestId: 'sources', language: 'en', strategy: 'batch', budget,
  chosen: { online: false }, materials: [{ title: 'survey', text: 'Classification is worse for wetlands.' }],
}

async function connect(home: string, model?: BoundModel, sessionId = 'session', scopeId = 'p') {
  const host = createBrainstormHost({ home, project: async () => ({ ...project, scopeId, model }) })
  const controller = new AbortController()
  const { revision } = await host.select(sessionId, settings, () => true, controller.signal)
  const key = { sessionId, revision }
  host.watch(key, controller.signal)
  const api = await host.open(key, controller.signal)
  const trees = api.trees()
  const close = async () => { controller.abort(); host.close(); await migrationMaintenance.drain() }
  return { api, trees, close }
}

function launch(tree: TreeView, requestId = 'go') {
  return {
    requestId, action: 'explore', language: 'en', nodeId: tree.nodes[0]!.id, expectedRevision: tree.revision,
    question, directions: ['Spectral changes', 'Annotation changes'], context: [], ...budget,
  } as const
}

test('a question without sources starts a real workflow, reopens in the same project and never invents evidence', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-roundtrip-'))
  let client = await connect(home)
  try {
    const { trees } = client
    const root = await trees.create({ requestId: 's', question })
    const command = treeCommand.parse(launch(root))
    const started = await trees.update(root.id, command)
    expect(started.runs).toHaveLength(1)
    await migrationMaintenance.drain()
    const result = await trees.get(root.id)
    expect(result.runs[0]).toMatchObject({ status: 'completed', evidence: [], modelCalls: 0 })
    expect(result.nodes.filter(n => n.kind === 'direction').map(n => n.text)).toEqual([...launch(root).directions])
    expect(result.nodes.every(n => n.status !== 'supported')).toBeTrue()
    expect((await trees.update(root.id, command)).runs).toHaveLength(1)
    await client.close()
    await expect(trees.get(root.id)).rejects.toThrow()
    client = await connect(home, undefined, 'other-session')
    expect((await client.trees.get(root.id)).nodes).toEqual(result.nodes)
    await client.close()
    client = await connect(home, undefined, 'other-session', 'different-project')
    expect(client.trees.list()).toHaveLength(0)
    await expect(client.trees.get(root.id)).rejects.toThrow()
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('a fresh request cannot spend on a superseded premise, and a separate revision preserves the first fix', async () => {
  let calls = 0
  const client = await connect(':memory:', {
    id: 'stub', label: 'local', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        calls++
        return { text: '{}', usage: { inputTokens: 4, outputTokens: 2 } }
      } }
    },
  })
  try {
    const { trees } = client
    let tree = await trees.create({ requestId: 'init', question })
    const add = async (nodeId: string, kind: string, text: string) => {
      tree = await trees.update(tree.id, treeCommand.parse({
        action: 'add', requestId: 'edit-' + tree.revision, expectedRevision: tree.revision, nodeId, kind, text,
      }))
      return tree.nodes.at(-1)!
    }
    const premise = await add(tree.nodes[0]!.id, 'direction', 'Pool all seasons')
    const first = await add(premise.id, 'correction', 'Separate by season')
    await expect(trees.update(tree.id, treeCommand.parse({
      ...launch(tree, 'obsolete'), modelId: 'stub', calls: 4, tokens: 65536, nodeId: premise.id,
    }))).rejects.toThrow()
    expect(calls).toBe(0)
    expect((await trees.get(tree.id)).runs).toEqual([])
    const archived = await add(premise.id, 'knowledge', 'Old observation')
    expect(archived.outdated).toBe(true)
    const alternative = await add(premise.id, 'correction', 'Hold out stations')
    expect(tree.nodes.find(n => n.id === first.id)?.outdated).not.toBe(true)
    expect(alternative.outdated).not.toBe(true)
    const fresh = await trees.update(tree.id, treeCommand.parse({ ...launch(tree, 'recheck'), nodeId: alternative.id }))
    expect(fresh.nodes.find(n => n.kind === 'run')?.parentId).toBe(alternative.id)
  } finally { await client.close() }
})

test('automatically planned directions accept notes while the generated text is still being checked', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const client = await connect(':memory:', {
    id: 'stub', label: 'prepared', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        const data = JSON.parse(request.content)
        const reply = data.role === 'decompose' ? { directions: ['Private direction A', 'Private direction B'] }
          : data.role === 'investigate' ? { hypothesis: 'Inspect geography', reasoning: 'Check areas.',
            plan: 'Hold out sites.', counterexample: 'Common classes.', citations: [] }
          : { target: data.target, verdict: 'unverified', reason: 'No observations', citations: [],
            checks: { citation: 'missing', derivation: 'pass', calculation: 'na' } }
        if (data.role === 'investigate') { started.resolve(); await release.promise }
        return { text: JSON.stringify(reply), usage: { inputTokens: 10, outputTokens: 10 } }
      } }
    },
  })
  try {
    const tree = await client.trees.create({ question, requestId: 'root' })
    await client.trees.update(tree.id, treeCommand.parse({ ...launch(tree), directions: [],
      modelId: 'stub', calls: 6, tokens: 160000 }))
    await started.promise
    const live = await client.trees.get(tree.id)
    const rows = live.nodes.filter(n => n.kind === 'direction')
    expect(rows).toHaveLength(2)
    expect(JSON.stringify(live)).not.toContain('Private direction')
    await client.trees.update(tree.id, treeCommand.parse({ action: 'add', kind: 'knowledge', nodeId: rows[0]!.id,
      text: 'Do not mix years', requestId: 'note', expectedRevision: live.revision }))
    release.resolve()
    await migrationMaintenance.drain()
    const done = await client.trees.get(tree.id)
    expect(done.nodes.find(n => n.id === rows[0]!.id)?.text).toBe('Private direction A')
    expect(done.nodes.find(n => n.text === 'Do not mix years')?.parentId).toBe(rows[0]!.id)
    expect(done.nodes.filter(n => n.kind === 'direction')).toHaveLength(2)
  } finally { release.resolve(); await client.close() }
})

test('a crash between the billing receipt and saving results leaves an interrupted project, never a completed finding', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-crash-'))
  let client = await connect(home)
  try {
    const made = await client.api.create(sample)
    await migrationMaintenance.drain()
    expect((await client.api.get(made.runId)).status).toBe('completed')
    const root = await client.trees.create({ question, requestId: 's' })
    await client.close()
    const store = new ResearchTrees(home)
    try {
      const projectOwner = fingerprint('research-notebook', 'u', 'project', 'p')
      store.change(projectOwner, root.id, treeCommand.parse(launch(root)), made,
        { receiptOwner: fingerprint('u', 'project', 'p', 'session') })
    } finally { store.close() }
    client = await connect(home, undefined, 'reopen')
    const again = await client.trees.get(root.id)
    expect(again.active).toHaveLength(0)
    expect(again.runs[0]).toMatchObject({ runId: made.runId, status: 'stopped', reasons: ['interrupted'] })
    expect(again.runs[0]).not.toHaveProperty('receiptOwner')
    expect(again.nodes.some(n => n.kind === 'conclusion')).toBe(false)
    expect((await client.trees.get(root.id)).revision).toBe(again.revision)
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('a checked original can be reattached after restart only from exactly matching material', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-source-'))
  let client = await connect(home)
  try {
    const first = await client.api.create(sample)
    await migrationMaintenance.drain()
    const run = await client.api.get(first.runId)
    const root = await client.trees.create({ question, requestId: 's' })
    const input = treeCommand.parse({ requestId: 'save', nodeId: root.nodes[0]!.id, expectedRevision: 1,
      action: 'attach', runId: run.runId, runRevision: run.revision })
    const saved = await client.trees.update(root.id, input)
    const ref = run.report!.evidence[0]!.ref
    expect(saved.sources[ref.digest]).toBe(run.runId)
    expect(JSON.stringify(saved)).not.toContain(sample.materials[0]!.text)
    await expect(client.trees.update(root.id, treeCommand.parse({
      ...launch(saved), sourceRunId: run.runId, modelId: 'other', calls: 1, tokens: 30000,
    }))).rejects.toThrow()
    await client.close()
    client = await connect(home)
    const hidden = await client.trees.get(root.id)
    expect(hidden.unavailable).toEqual([run.runId])
    expect(hidden.nodes.filter(n => n.runId).every(n => !n.text)).toBeTrue()
    await client.api.create({ ...sample, requestId: 'changed', materials: [{ title: 'survey', text: 'Classification changed.' }] })
    await migrationMaintenance.drain()
    expect((await client.trees.get(root.id)).unavailable).toEqual([run.runId])
    const restored = await client.api.create({ ...sample, requestId: 'restore' })
    await migrationMaintenance.drain()
    const current = await client.trees.get(root.id)
    expect(current.unavailable).toEqual([])
    expect(current.sources[ref.digest]).toBe(restored.runId)
    expect((await client.api.verify(current.sources[ref.digest]!, ref.digest))?.quote).toBe(sample.materials[0]!.text)
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('paused or stale branches cannot spend, and a concurrent correction takes precedence over a late agent', async () => {
  const sent: string[] = []
  const release = Promise.withResolvers<void>()
  const began = Promise.withResolvers<void>()
  const client = await connect(':memory:', {
    id: 'stub', label: 'local', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        const data = JSON.parse(request.content)
        sent.push(data.role)
        began.resolve()
        await release.promise
        const reply = data.role === 'investigate' ? { hypothesis: 'Test labels', reasoning: 'Inspect class mappings.',
          plan: 'Remap labels.', counterexample: 'Other districts.', citations: [] } : {
          target: data.target, verdict: 'unverified', reason: 'No data', citations: [],
          checks: { citation: 'missing', derivation: 'pass', calculation: 'na' },
        }
        return { text: JSON.stringify(reply), usage: { inputTokens: 10, outputTokens: 10 } }
      } }
    },
  })
  try {
    const { trees } = client
    const tree = await trees.create({ question, requestId: 's' })
    const root = tree.nodes[0]!.id
    const flag = { requestId: 'pause', nodeId: root, action: 'flag', name: 'paused', value: true, expectedRevision: 1 }
    const paused = await trees.update(tree.id, treeCommand.parse(flag))
    const start = { ...launch(paused), modelId: 'stub', calls: 4, tokens: 65536 }
    await expect(trees.update(tree.id, treeCommand.parse(start))).rejects.toThrow()
    const open = await trees.update(tree.id, treeCommand.parse({ ...flag, value: false, expectedRevision: 2, requestId: 'unpause' }))
    await expect(trees.update(tree.id, treeCommand.parse(start))).rejects.toThrow()
    expect(sent).toEqual([])
    const running = await trees.update(tree.id, treeCommand.parse({ ...start, expectedRevision: open.revision }))
    await began.promise
    const job = running.nodes.find(n => n.runId)!
    expect((await trees.get(tree.id)).active).toHaveLength(1)
    await trees.update(tree.id, treeCommand.parse({
      requestId: 'update', nodeId: job.id, expectedRevision: running.revision, action: 'add',
      kind: 'correction', text: 'Use a spatial split',
    }))
    release.resolve()
    await migrationMaintenance.drain()
    const done = await trees.get(tree.id)
    expect(done.nodes.find(n => n.kind === 'correction')?.text).toBe('Use a spatial split')
    expect(done.nodes.filter(n => n.runId === job.runId).every(n => n.outdated)).toBeTrue()
    expect(done.runs[0]?.modelCalls).toBe(4)
    expect(sent).toEqual(['investigate', 'investigate', 'review', 'review'])
  } finally { release.resolve(); await client.close() }
})

test('closing the session with active model work persists an interruption before the transport returns', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-close-'))
  const begun = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const client = await connect(home, { id: 'stub', label: 'local', async prepare(request) {
    return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
      begun.resolve()
      await finish.promise
      return { text: '{}', usage: { inputTokens: 10, outputTokens: 10 } }
    } }
  } })
  try {
    const tree = await client.trees.create({ question, requestId: 's' })
    await client.trees.update(tree.id, treeCommand.parse({ ...launch(tree), modelId: 'stub', calls: 4, tokens: 65536 }))
    await begun.promise
    const closing = client.close()
    finish.resolve()
    await closing
    const reopened = await connect(home, undefined, 'new-chat')
    try {
      const after = await reopened.trees.get(tree.id)
      expect(after.runs[0]).toMatchObject({ status: 'stopped', reasons: ['interrupted'], reservedTokens: 0 })
      expect(after.runs[0]!.modelCalls).toBeGreaterThan(0)
      expect(after.nodes.find(n => n.kind === 'run')?.status).toBe('stopped')
      expect(after.active).toEqual([])
    } finally { await reopened.close() }
  } finally {
    finish.resolve()
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('in-flight directions keep stable identities, accept corrections and resume with the original grant and ledger', async () => {
  const started = Promise.withResolvers<void>()
  let calls = 0
  const client = await connect(':memory:', {
    id: 'stub', label: 'local', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send(signal) {
        calls++
        if (calls === 1) {
          started.resolve()
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
          throw Error('cancelled')
        }
        const data = JSON.parse(request.content)
        const reply = data.role === 'investigate' ? { hypothesis: 'A controlled test', reasoning: 'Review the records.',
          plan: 'Collect new labels', counterexample: 'An untouched region.', citations: [] } : {
          target: data.target, verdict: 'unverified', reason: 'No data', citations: [],
          checks: { citation: 'missing', derivation: 'pass', calculation: 'na' },
        }
        return { text: JSON.stringify(reply), usage: { inputTokens: 10, outputTokens: 10 } }
      } }
    },
  })
  try {
    const { trees, api } = client
    const root = await trees.create({ question, requestId: 'root' })
    const start = treeCommand.parse({ ...launch(root), modelId: 'stub', calls: 8, tokens: 180000, concurrency: 1 })
    const active = await trees.update(root.id, start)
    await started.promise
    const job = active.nodes.find(n => n.kind === 'run')!
    const direction = active.nodes.find(n => n.kind === 'direction')!
    expect(direction?.text).toBe('Spectral changes')
    const view = await trees.get(root.id)
    expect(view.nodes.find(n => n.id === direction.id)?.status).toBe('running')
    await trees.update(root.id, treeCommand.parse({ requestId: 'revise', expectedRevision: view.revision,
      nodeId: direction.id, action: 'add', kind: 'correction', text: 'Only use snow-free months.' }))
    await api.stop(job.runId!, 'stop')
    await migrationMaintenance.drain()
    const stopped = await trees.get(root.id)
    expect(stopped.resumable).toMatchObject([{ runId: job.runId, modelId: 'stub' }])
    // A settled branch should not require a second full document read or a
    // write transaction on each poll while another user annotates the project.
    const reads = spyOn(ResearchTrees.prototype, 'get')
    try {
      expect((await trees.get(root.id)).revision).toBe(stopped.revision)
      expect(reads).toHaveBeenCalledTimes(1)
    } finally { reads.mockRestore() }
    const resume = { requestId: 'restore', action: 'resume', runId: job.runId, nodeId: job.id, expectedRevision: stopped.revision }
    await expect(trees.update(root.id, treeCommand.parse(resume))).rejects.toThrow()
    const authorized = treeCommand.parse({ ...resume, modelId: 'stub' })
    await trees.update(root.id, authorized)
    await migrationMaintenance.drain()
    const result = await trees.update(root.id, authorized)
    expect(result.runs).toHaveLength(1)
    expect(result.runs[0]!.status).toBe('completed')
    expect(result.runs[0]!.modelCalls).toBe(calls)
    expect(result.resumable).toHaveLength(0)
    expect(result.nodes.filter(n => n.kind === 'direction')).toHaveLength(2)
    expect(result.nodes.find(n => n.id === direction.id)?.outdated).toBe(true)
    expect(result.nodes.find(n => n.kind === 'correction')?.outdated).toBeUndefined()
    expect(result.nodes.find(n => n.kind === 'hypothesis' && n.parentId === direction.id)?.outdated).toBe(true)
    expect(result.nodes.some(n => n.kind === 'conclusion' && !n.outdated)).toBe(true)
  } finally { await client.close() }
})

test('a compute receipt and its derived context stay local without blocking an unrelated investigation', async () => {
  let calls = 0
  const client = await connect(':memory:', { id: 'stub', label: 'test', async prepare() { calls++; return null } })
  try {
    const { trees } = client
    let tree = await trees.create({ requestId: 'new', question })
    const root = tree.nodes[0]!.id
    async function update(change: object) {
      tree = await trees.update(tree.id, treeCommand.parse({
        requestId: 'edit-' + tree.revision, expectedRevision: tree.revision, nodeId: root, ...change,
      }))
    }
    const record = (input: ResourceAction) => update({ action: 'resources', input })
    const site = 'lab'
    const ticketId = 'experiment-1'
    const resources = { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1_000_000 }
    await record({ type: 'request', mode: 'owned', site, goal: question, resources })
    await record({ type: 'reserve', site, ticketId, method: 'counterexample', resources })
    const ticket = tree.resources.tickets[0]!
    const summary = 'Private station bound 27'
    const receipt: ComputeReceipt = {
      plan: ticket.plan, sourceDigest: '1'.repeat(64), outputDigest: '0'.repeat(64), summary,
      environment: { engine: 'cloudspire-compute-v1', python: '3.11', system: 'Linux', jobId: 'local' },
      result: { status: 'bounded', checked: 2, lower: 0, upper: 1 },
    }
    receipt.outputDigest = createHash('sha256').update(receiptPayload(ticket, receipt)!).digest('hex')
    await record({ type: 'receipt', ticketId, receipt })
    const experiment = tree.nodes.at(-1)!
    expect(experiment).toMatchObject({ text: summary, ticketId, status: 'unverified' })
    await update({ action: 'add', nodeId: experiment.id, kind: 'knowledge', text: 'Derived station boundary' })
    const derived = tree.nodes.at(-1)!
    await update({ action: 'flag', nodeId: derived.id, name: 'shared', value: true })
    for (const nodeId of [experiment.id, derived.id]) {
      await expect(trees.translate(tree.id, {
        nodeId, modelId: 'stub', language: 'zh', expectedRevision: tree.revision, confirm: true,
      })).rejects.toThrow()
    }
    expect(calls).toBe(0)
    const paid = (overrides: object) => trees.update(tree.id, treeCommand.parse({
      ...launch(tree), modelId: 'stub', calls: 2, tokens: 30000, ...overrides,
    }))
    for (const input of [
      { nodeId: experiment.id }, { nodeId: derived.id }, { context: [derived.id] },
      { question: 'Check ' + summary.replace(' ', '\n') }, { directions: ['Check ' + summary] },
      { question: derived.text },
    ]) await expect(paid(input)).rejects.toThrow()
    expect((await trees.get(tree.id)).runs).toHaveLength(0)
    await update({ ...launch(tree, 'offline'), context: [derived.id] })
    await migrationMaintenance.drain()
    tree = await trees.get(tree.id)
    const run = tree.nodes.find(n => n.kind === 'run')!
    expect(tree.localOnly).toContain(run.runId)
    await expect(paid({ nodeId: run.id })).rejects.toThrow()
    expect(calls).toBe(0)
    await paid({ directions: ['Independent public question'] })
    await migrationMaintenance.drain()
    expect(calls).toBeGreaterThan(0)
  } finally { await client.close() }
})

test('a local-only source remains local through shared notes and a follow-up cannot reveal it after revocation', async () => {
  const home = mkdtempSync(join(tmpdir(), 'tree-grant-'))
  let calls = 0
  let client = await connect(home, { id: 'stub', label: 'test', async prepare() { calls++; return null } })
  try {
    const record = await client.api.create(sample)
    await migrationMaintenance.drain()
    const tree = await client.trees.create({ question, requestId: 's' })
    const initial = await client.trees.update(tree.id, treeCommand.parse({ requestId: 'attach',
      action: 'attach', runId: record.runId, runRevision: 1, expectedRevision: 1, nodeId: tree.nodes[0]!.id }))
    const job = initial.nodes.find(n => n.runId === record.runId)!
    const shared = await client.trees.update(tree.id, treeCommand.parse({ requestId: 'share', action: 'flag',
      nodeId: job.id, name: 'shared', value: true, expectedRevision: initial.revision }))
    await expect(client.trees.translate(tree.id, {
      nodeId: job.id, modelId: 'stub', language: 'zh', expectedRevision: shared.revision, confirm: true,
    })).rejects.toThrow()
    expect(calls).toBe(0)
    const text = sample.materials[0]!.text
    const annotated = await client.trees.update(tree.id, treeCommand.parse({ requestId: 'note', action: 'add',
      nodeId: job.id, kind: 'knowledge', text: 'Observation: ' + text, expectedRevision: shared.revision }))
    const note = annotated.nodes.at(-1)!
    expect(note.text).toBe('Observation: ' + text)
    const ready = await client.trees.update(tree.id, treeCommand.parse({ requestId: 'share-note', action: 'flag',
      nodeId: note.id, name: 'shared', value: true, expectedRevision: annotated.revision }))
    const paid = { ...launch(ready), modelId: 'stub', calls: 2, tokens: 30000 }
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...paid, context: [note.id] }))).rejects.toThrow()
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...paid, nodeId: job.id }))).rejects.toThrow()
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...paid, context: [job.id] }))).rejects.toThrow()
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...paid, question: 'Review: ' + text }))).rejects.toThrow()
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...paid, directions: ['Check ' + text] }))).rejects.toThrow()
    expect(calls).toBe(0)
    const continued = await client.trees.update(tree.id, treeCommand.parse({
      ...launch(ready, 'local'), question: text, nodeId: job.id, directions: ['Analyze ' + text],
    }))
    await migrationMaintenance.drain()
    const after = await client.trees.get(tree.id)
    expect(after.nodes.some(n => n.text === 'Analyze ' + text)).toBe(true)
    expect(after.runs.length).toBe(2)
    expect(continued.active.length > 0 || continued.runs[1]?.status !== 'running').toBe(true)
    await client.close()
    const bytes = await Bun.file(join(home, 'cloudspire', 'db', 'research-trees.sqlite')).text()
    expect(bytes).not.toContain(text)
    client = await connect(home)
    const hidden = await client.trees.get(tree.id)
    expect(JSON.stringify(hidden)).not.toContain(text)
    expect(hidden.unavailable).toHaveLength(2)
    await expect(client.trees.update(tree.id, treeCommand.parse({ ...launch(hidden, 'hidden'), nodeId: job.id }))).rejects.toThrow()
    await client.api.create({ ...sample, requestId: 'again' })
    await migrationMaintenance.drain()
    const rebound = await client.trees.get(tree.id)
    expect(rebound.nodes.some(n => n.text === 'Analyze ' + text)).toBe(true)
    expect(rebound.nodes.find(n => n.id === note.id)?.text).toBe('Observation: ' + text)
  } finally {
    await client.close()
    rmSync(home, { recursive: true, force: true })
  }
})
