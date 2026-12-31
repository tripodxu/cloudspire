import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { TreeView } from '../../../shared/researchTree.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../../localAccessAuth.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import { handleApiRequest } from '../../router.js'
import { answer, questions } from '../../services/research/brainstorm/comparison.fixture.js'
import type { Original, RunInput, RunView, SelectionView } from '../../services/research/brainstorm/contracts.js'
import { createBrainstormHost, type BrainstormHost } from '../../services/research/brainstorm/host.js'
import type { BoundModel } from '../../services/research/brainstorm/inference.js'
import { handleBrainstormApi } from './brainstorm.js'

const prior = process.env[LOCAL_ACCESS_TOKEN_ENV]
const token = crypto.randomUUID()
const sample = questions[0]!
const local: RunInput = {
  requestId: 'request', question: sample.question, materials: sample.materials,
  language: 'en', strategy: 'batch', chosen: { online: false },
  budget: { calls: 0, tokens: 0, seconds: 30, concurrency: 1 },
}
const modelInput: RunInput = {
  ...local, budget: sample.budget,
  model: { id: 'demo', kinds: ['artifact'], allowPrivate: false },
}
const selection = '/selection/local'
const enable = { requestId: 'select', module: 'brainstorm', value: true, expectedRevision: 'off' }
const project = { principal: 'person', projectKey: 'project', scopeId: 'scope', current: () => true }
const context = { localRenderer: true, requestKind: 'local-trusted' as const }
let active: BrainstormHost | undefined
beforeEach(() => { process.env[LOCAL_ACCESS_TOKEN_ENV] = token })
afterEach(async () => {
  active?.close()
  active = undefined
  await migrationMaintenance.drain()
  if (prior === undefined) delete process.env[LOCAL_ACCESS_TOKEN_ENV]
  else process.env[LOCAL_ACCESS_TOKEN_ENV] = prior
})

function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new Request('http://127.0.0.1/api/research' + path, {
    method: body === undefined ? 'GET' : path.startsWith('/selection/') ? 'PATCH' : 'POST',
    headers: { origin: 'file://', 'sec-fetch-mode': 'cors', Authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function call(path: string, body?: unknown) {
  const req = request(path, body)
  const url = new URL(req.url)
  return handleBrainstormApi(req, url, url.pathname.split('/').filter(Boolean), context, active)
}

async function session(model?: BoundModel) {
  active = createBrainstormHost({ home: ':memory:', project: async () => ({ ...project, model }) })
  const response = await call(selection, enable)
  expect(response.status).toBe(200)
  const state = await response.json() as SelectionView
  expect(state.selection).toEqual({ version: 1, brainstorm: true, github: false, papers: false, memory: 'standard', insights: false })
  expect(Object.keys(state.guide!)).toHaveLength(5)
  const query = '?sessionId=local&revision=' + state.revision
  const api = (suffix: string, input?: unknown) => call('/brainstorm/runs' + suffix + query, input)
  expect((await api('', local)).status).toBe(403)
  const stream = await call(selection + '/watch?revision=' + state.revision)
  const reader = stream.body!.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"type":"ready"}\n')
  return { api, reader, state }
}

test('router remains off and accepts only the authenticated local renderer', async () => {
  const run = (req: Request, ctx = context) => handleApiRequest(req, new URL(req.url), ctx)
  // The integrated control plane rejects made-up session IDs before granting a selection.
  const response = await run(request(selection))
  expect(response.status).toBe(400)
  expect((await run(request('/selection/' + crypto.randomUUID()))).status).toBe(404)
  const isolated = await call(selection)
  expect(isolated.headers.get('cache-control')).toContain('no-store')
  expect(await isolated.json()).toMatchObject({ revision: 'off', selection: { brainstorm: false }, recent: [] })
  expect((await run(request(selection, undefined, { Authorization: 'Bearer other' }))).status).toBe(403)
  expect((await run(request(selection, undefined, { origin: 'https://fixture.invalid' }))).status).toBe(403)
  expect((await handleApiRequest(request(selection), new URL(request(selection).url), { ...context, remoteDeviceId: 'other' })).status).toBe(403)
  expect((await handleApiRequest(request(selection), new URL(request(selection).url))).status).toBe(403)
  const target = '/selection/' + crypto.randomUUID()
  expect((await run(request(target, { ...enable, papers: true }))).status).toBe(400)
  expect((await run(request(target, { text: 'x'.repeat(1_048_576) }))).status).toBe(413)
})

test('project endpoints share the selection lifetime and accept only explicit versioned commands', async () => {
  const { state, reader } = await session()
  expect(state.treeVersion).toBe(1)
  const route = (id: string, input?: unknown) => call('/brainstorm/trees' + id + '?sessionId=local&revision=' + state.revision, input)
  expect(await (await route('')).json()).toEqual([])
  const created = await route('', { requestId: 'make', question: 'Classification by region' })
  expect(created.status).toBe(201)
  expect(created.headers.get('cache-control')).toContain('no-store')
  const tree = await created.json() as TreeView
  const path = '/' + tree.id
  const command = { action: 'add', nodeId: tree.nodes[0]!.id, kind: 'plan', text: 'Hold out a region',
    expectedRevision: 1, requestId: 'edit' }
  expect((await route(path, { ...command, status: 'supported' })).status).toBe(400)
  const next = await (await route(path, command)).json() as TreeView
  expect(next.nodes[1]).toMatchObject({ kind: 'plan', text: command.text, parentId: command.nodeId })
  expect(await (await route(path, command)).json()).toEqual(next)
  expect((await route(path, { ...command, requestId: 'stale' })).status).toBe(409)
  expect(await (await route(path)).json()).toEqual(next)
  expect(await (await route('')).json()).toEqual([expect.objectContaining({ revision: 2, id: tree.id })])
  expect((await route(path + '/other')).status).toBe(400)
  await reader.cancel()
  expect((await route(path)).status).toBe(403)
})

test('tree translation sends only a confirmed versioned node once, never an arbitrary text or a stale grant', async () => {
  const requests: string[] = []
  let corrupt = false
  const { state, reader } = await session({
    id: 'demo', label: 'fixture', async prepare(request) {
      return { body: request.content, outputLimit: request.maxOutputTokens, async send() {
        requests.push(request.content)
        const { fields } = JSON.parse(request.content) as { fields: string[] }
        return { text: JSON.stringify({ fields: fields.map(field =>
          corrupt ? '篡改后的 200 K' : field.replace('Does the signal persist in', '信号是否持续存在于')) }) }
      } }
    },
  })
  const route = (id: string, body?: unknown) => call('/brainstorm/trees' + id + '?sessionId=local&revision=' + state.revision, body)
  const tree = await (await route('', { requestId: 'tree', question: 'Private parent question' })).json() as TreeView
  const address = '/' + tree.id
  const text = 'Does the signal persist in ERA5 at 850 hPa? "Reference Title" D:\\private\\obs.nc'
  const view = await (await route(address, { action: 'add', kind: 'plan', requestId: 'edit', nodeId: tree.nodes[0]!.id,
    expectedRevision: tree.revision, text })).json() as TreeView
  const input = { nodeId: view.nodes[1]!.id, modelId: 'demo', language: 'zh', expectedRevision: view.revision, confirm: true }
  const translate = (overrides: object = {}) => route(address + '/translate', { ...input, ...overrides })
  expect((await translate({ confirm: false })).status).toBe(400)
  expect((await translate({ text: 'injected text' })).status).toBe(400)
  expect((await translate({ expectedRevision: tree.revision })).status).toBe(409)
  expect((await translate({ modelId: 'changed' })).ok).toBeFalse()
  expect(requests).toHaveLength(0)
  const result = await translate()
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toContain('no-store')
  expect(await result.json()).toEqual({ nodeId: input.nodeId, text: '信号是否持续存在于 ERA5 at 850 hPa? "Reference Title" D:\\private\\obs.nc' })
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toContain('Private parent')
  expect(requests[0]).not.toMatch(/ERA5|850|hPa|Reference Title|private|obs\.nc/)
  expect(requests[0]).not.toContain(tree.id)
  corrupt = true
  expect((await translate()).ok).toBeFalse()
  expect(await (await route(address)).json()).toEqual(view)
  await reader.cancel()
  expect((await translate()).status).toBe(403)
  expect(requests).toHaveLength(2)
})

test('trusted renderer can run and recheck a private numeric sample without disclosing it on polls', async () => {
  let modelCalls = 0
  const { api, state } = await session({
    id: 'demo', label: 'fixture', async prepare() { modelCalls++; throw Error('Unexpected preparation') },
  })
  expect(state.localTrialVersion).toBe(1)
  const text = ['end_time,amount_mm', ...Array.from({ length: 24 }, (_, i) =>
    '2024-06-19T' + String(i).padStart(2, '0') + ':00Z,1.25')].join('\r\n')
  const sample = {
    ...local, materials: [{ title: 'private file', text, localTrial: {
      version: 1, method: 'rain-24h', endTime: '2024-06-19T23:00Z', threshold: 30,
    } }],
  }
  for (const patch of [{ chosen: { online: true } }, { budget: modelInput.budget, model: modelInput.model }]) {
    const denied = await api('', { ...sample, ...patch })
    expect(denied.status).toBe(400)
    expect(await denied.text()).not.toContain('amount_mm')
  }
  const response = await api('', sample)
  expect(response.status).toBe(202)
  const path = '/' + (await response.json() as RunView).runId
  await migrationMaintenance.drain()
  const poll = await api(path)
  expect(poll.headers.get('cache-control')).toContain('no-store')
  const result = await poll.json() as RunView
  expect(result.report?.localTrial).toMatchObject({ status: 'met', rain: { totalMm: 30 }, validRows: 24 })
  expect(JSON.stringify(result)).not.toContain('amount_mm')
  expect(JSON.stringify(result)).not.toContain('private file')
  const ref = result.report!.evidence[0]!.ref
  const original = await api(path + '/verify', { requestId: 'read', digest: ref.digest })
  expect(original.headers.get('cache-control')).toContain('no-store')
  expect(await original.json()).toMatchObject({ quote: text, original: text })
  expect(modelCalls).toBe(0)
})

test('202, stable identity, exact original and stale request protection with no model', async () => {
  const { api, reader, state } = await session()
  const text = '  📚 Delta encoding reduces transfer time.\r\n  Delta encoding reduces transfer time.'
  const data = { ...local, materials: [{ title: 'Study', text }] }
  const start = await api('', data)
  expect(start.status).toBe(202)
  const run = await start.json() as RunView
  const path = '/' + run.runId
  expect(run.workflowRunId).toBe(run.runId)
  expect((await api('', { ...data, question: 'different' })).status).toBe(409)
  expect((await api('', { ...data, budget: { ...local.budget, calls: -1 } })).status).toBe(400)
  expect((await api('', { ...data, chosen: { online: true, github: { revision: 'G', epoch: 'E', sourceIds: ['ungranted'] } } })).status).toBe(403)
  await migrationMaintenance.drain()
  const result = await (await api(path)).json() as RunView
  expect(result).toMatchObject({ status: 'completed', usage: { modelCalls: 0, networkRequests: 0 }, reasons: ['no-model'] })
  expect(result.report?.evidence).toHaveLength(2)
  expect(result.report?.candidates).toEqual([])
  const ref = result.report!.evidence[1]!.ref
  const original = await (await api(path + '/verify', { requestId: 'v', digest: ref.digest })).json() as Original
  expect(original.original).toBe(text)
  expect(original.quote).toBe(text.slice(ref.start, ref.end))
  expect((await api(path + '/verify', { requestId: 'v', digest: 'f'.repeat(64) })).status).toBe(404)
  expect(await (await api('', data)).json()).toMatchObject({ runId: run.runId })
  expect((await call(selection, { ...enable, value: false, expectedRevision: 'wrong' })).status).toBe(409)
  expect((await call(selection, { ...enable, value: false, expectedRevision: state.revision })).status).toBe(200)
  expect((await reader.read()).done).toBe(true)
  expect((await api(path)).status).toBe(403)
})

test('review is compare-and-swap, preserves model text and does not cause another model call', async () => {
  let sends = 0
  const { api, reader, state } = await session({
    id: 'demo', label: 'Fixture',
    async prepare(input) {
      return { body: JSON.stringify(input), outputLimit: input.maxOutputTokens, async send() {
        sends++
        return { text: answer(sample, input), usage: { inputTokens: 80, outputTokens: 120 } }
      } }
    },
  })
  const result = await api('', modelInput)
  expect(result.status).toBe(202)
  const path = '/' + ((await result.json()) as RunView).runId
  await migrationMaintenance.drain()
  const view = await (await api(path)).json() as RunView
  const proposal = view.report!.candidates[0]!
  const route = (id: string, input?: unknown) => call('/brainstorm/trees' + id + '?sessionId=local&revision=' + state.revision, input)
  const tree = await (await route('', { requestId: 'tree', question: 'Why?' })).json() as TreeView
  const attach = (revision: number, expectedRevision: number) => ({
    action: 'attach', requestId: 'attach-' + revision, nodeId: tree.nodes[0]!.id, runId: view.runId,
    runRevision: revision, expectedRevision,
  })
  const saved = await (await route('/' + tree.id, attach(1, 1))).json() as TreeView
  expect(saved.nodes.find(n => n.kind === 'hypothesis')?.text).toBe(proposal.statement)
  const review = { requestId: 'review', candidateId: proposal.id, statement: 'Human text', decision: 'reject', expectedRevision: 1 }
  const edit = await (await api(path + '/review', review)).json() as RunView
  expect(edit.report!.candidates[0]).toMatchObject({ original: proposal.statement, edited: true, statement: 'Human text', decision: 'reject' })
  expect(await (await api(path + '/review', review)).json()).toEqual(edit)
  expect((await api(path + '/review', { ...review, requestId: 'again' })).status).toBe(409)
  expect((await api(path + '/review', { ...review, decision: 'keep' })).status).toBe(409)
  const revised = await route('/' + tree.id, attach(edit.revision, saved.revision))
  expect(revised.status).toBe(200)
  const updated = await revised.json() as TreeView
  expect(updated.runs).toHaveLength(1)
  expect(updated.runs[0]).toMatchObject({ revision: edit.revision, modelCalls: sends })
  expect(updated.nodes.filter(n => n.kind === 'run').map(n => n.runRevision)).toEqual([1, 2])
  expect(updated.nodes.find(n => n.text === proposal.statement)?.outdated).toBe(true)
  expect(updated.nodes.find(n => n.text === 'Human text')).toMatchObject({ decision: 'reject', evidence: [] })
  expect((await route('/' + tree.id, { ...attach(2, updated.revision), requestId: 'duplicate' })).status).toBe(409)
  expect(sends).toBe(2)
  await reader.cancel()
  expect((await api(path)).status).toBe(403)
})

test('stop settles the in-flight attempt once, replay never receives more quota, a late answer cannot win', async () => {
  const started = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<void>()
  const sends: string[] = []
  const { api } = await session({
    id: 'demo', label: 'fixture',
    async prepare(input) {
      return { body: JSON.stringify(input), outputLimit: input.maxOutputTokens, async send(signal) {
        sends.push(input.stage)
        if (input.stage === 'challenge') { started.resolve(signal); await late.promise }
        return { text: answer(sample, input), usage: { inputTokens: 100, outputTokens: 120 } }
      } }
    },
  })
  try {
    const data = { ...modelInput, budget: { ...modelInput.budget, calls: 2 } }
    const result = await api('', data)
    expect(result.status).toBe(202)
    const path = '/' + ((await result.json()) as RunView).runId
    const signal = await started.promise
    expect((await api('', { ...data, requestId: 'different' })).status).toBe(429)
    const stopped = await (await api(path + '/stop', { requestId: 'pause' })).json() as RunView
    expect(signal.aborted).toBe(true)
    expect(stopped.status).toBe('stopped')
    expect(stopped.usage).toMatchObject({ modelCalls: 2, unreported: 1, reservedTokens: 0 })
    expect(stopped.usage.modelTokens).toBeGreaterThan(220)
    const approve = { requestId: 'continue', confirm: true, model: data.model, online: false }
    expect((await api(path + '/resume', { ...approve, online: true })).status).toBe(409)
    expect((await api(path + '/resume', approve)).status).toBe(202)
    late.resolve()
    await migrationMaintenance.drain()
    const final = await (await api(path)).json() as RunView
    expect(final.status).toBe('completed')
    expect(final.usage).toMatchObject({ ...stopped.usage, replayed: 1 })
    expect(final.reasons).toContain('budget')
    expect(final.report?.candidates[0]?.critiques).toEqual([])
    expect(await (await api(path + '/resume', approve)).json()).toEqual(final)
    expect(sends).toEqual(['propose', 'challenge'])
  } finally { late.resolve() }
})
