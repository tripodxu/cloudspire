import { expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../../../localAccessAuth.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { handleApiRequest } from '../../../router.js'
import { SavedProviderSchema } from '../../../types/provider.js'
import { researchLifecycle } from '../lifecycle.js'
import { example, fixtureRuntime, head, release } from '../github/github.fixture.js'
import { githubHost } from '../github/host.js'
import { hostRuntime } from '../github/transport.js'
import { paperHost } from '../library/host.js'
import { importPaper, importSchema } from '../library/ingest.js'
import { createSyntheticPdf } from '../library/pdfFixture.js'
import { resolveWithAnchor } from '../library/reading.js'
import { answer, questions } from './comparison.fixture.js'
import type { Original, RunInput, RunView, SelectionView, SourceLoss } from './contracts.js'
import { createBrainstormHost, desktopSources } from './host.js'
import type { BoundModel, ModelRequest } from './inference.js'
import { projectForSession } from './project.js'
import { bindModel } from './provider.js'

const paperText = 'Alpha encoding reduces transfer delay for archive chunks.'
const privateText = 'Alpha encoding does not reduce transfer delay for archive chunks. Private counterexample.'
const enabled = { expectedRevision: 'off', requestId: 'enable', value: true }
const selection = resolveResearchSelection({ version: 1, papers: true, github: true, brainstorm: true })

function loopback() {
  const { state, runtime } = fixtureRuntime()
  state.private = true
  state.releases = [Object.assign(release(1), { body: privateText, target_commitish: head })]
  const wires: string[] = []
  const hooks: { beforeReply?: () => Promise<void> } = {}
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/v1/messages') {
        wires.push(await request.text())
        await hooks.beforeReply?.()
        return Response.json({
          content: [{ type: 'text', text: '{"candidates":[]}' }],
          usage: { input_tokens: 123, output_tokens: 6 },
        })
      }
      return runtime.send('https://api.github.com' + url.pathname + url.search, {
        method: request.method, redirect: 'manual', headers: request.headers,
        body: request.method === 'POST' ? await request.text() : undefined,
      })
    },
  })
  const baseUrl = 'http://127.0.0.1:' + server.port
  const send = spyOn(hostRuntime, 'send').mockImplementation(async (url, init) => {
    const target = new URL(url)
    if (target.origin !== 'https://api.github.com') throw Error('Unexpected upstream')
    return fetch(baseUrl + target.pathname + target.search, { ...init, redirect: 'manual' })
  })
  const credential = spyOn(hostRuntime, 'credential').mockImplementation(runtime.credential)
  const model = bindModel(SavedProviderSchema.parse({
    id: 'test', presetId: 'custom', name: 'Loopback', apiKey: 'fictional', baseUrl, apiFormat: 'anthropic',
    models: { main: 'demo', opus: '', sonnet: '', haiku: '' },
  }), 'demo', () => true)!
  return {
    model, state, wires, hooks,
    close() { send.mockRestore(); credential.mockRestore(); server.stop(true) },
  }
}

async function importDocument(sessionId: string, signal: AbortSignal, pages = [['Introduction'], [paperText]]) {
  const { revision } = await paperHost.select(sessionId, { ...enabled, module: 'papers' })
  paperHost.watch(sessionId, revision, signal)
  const op = await paperHost.access(sessionId, revision, signal, true)
  try {
    const pdf = createSyntheticPdf(pages)
    const data = Buffer.from(pdf).toString('base64')
    const { items: [item] } = await importPaper(op, importSchema.parse({
      requestId: 'managed', pdf: { storage: 'managed', data, name: 'study.pdf' },
    }))
    const article = op.store.require(item!.id, item!.revision)
    const file = article.attachments[0]!
    const pick = { id: article.id, revision: article.revision, sourceId: file.sourceId, sourceRevision: file.revision }
    paperHost.choose(sessionId, op, [pick], 'choose')
    return { revision, pick }
  } finally { op.store.close() }
}

async function followRepository(sessionId: string, signal: AbortSignal, mode: 'private' | 'public' = 'private') {
  const { revision, access } = await githubHost.select(sessionId, { ...enabled, module: 'github' }, () => true, signal)
  const reader = githubHost.watch(sessionId, revision, signal).getReader()
  await reader.read()
  const session = githubHost.session({ sessionId, revision, epoch: access!.epoch })
  const { epoch } = await session.connect('github.com', mode, signal)
  const target = mode === 'public' ? { kind: 'repository' as const, value: example.value } : example
  const { id } = await session.change(signal, 'follow', { action: 'follow', target })
  const job = await session.wait(session.start(id, 'sync', signal).id)
  expect(job.status).toBe('done')
  expect(job.reports[0]?.complete).toBeTrue()
  await session.view(signal, undefined, view => expect(view.selected.map(s => s.id)).toEqual([id]), true)
  expect(session.agent).toBeUndefined()
  return { session, id, revision, epoch, reader }
}

async function bindOwners(sessionId: string, signal: AbortSignal, upstream: ReturnType<typeof loopback>) {
  const paper = await importDocument(sessionId, signal)
  const github = await followRepository(sessionId, signal)
  const project = await projectForSession(sessionId)
  const { model, state } = upstream
  const before = [state.credentials, state.requests.length]
  const study = createBrainstormHost({
    home: ':memory:',
    project: async () => ({ ...project, model, selection }),
    sources: p => desktopSources(p.selection),
  })
  const view = await study.select(sessionId, { ...enabled, module: 'brainstorm' }, () => true, signal)
  const reader = study.watch({ sessionId, revision: view.revision }, signal).getReader()
  await reader.read()
  const api = await study.open({ sessionId, revision: view.revision }, signal)
  expect(view.papers).toEqual({ revision: paper.revision, expectedPicks: [paper.pick] })
  expect(view.github).toMatchObject({ revision: github.revision, epoch: github.epoch, subscriptions: [
    { id: github.id, private: true, label: github.id },
  ] })
  expect([state.credentials, state.requests.length]).toEqual(before)
  expect(paperHost.sourceGrant(sessionId)!.scopeId).not.toBe(githubHost.sourceGrant(sessionId)!.scopeId)
  const chosen = {
    papers: view.papers, online: false,
    github: { revision: github.revision, epoch: github.epoch, sourceIds: [github.id] },
  }
  const input: RunInput = {
    question: 'Alpha', requestId: 'local', materials: [], language: 'en', strategy: 'batch',
    budget: { calls: 0, tokens: 0, seconds: 30, concurrency: 2 }, chosen,
  }
  const run = async (input: RunInput) => {
    const { runId } = await api.create(input)
    await migrationMaintenance.drain()
    return api.get(runId)
  }
  const notice = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value)) as SourceLoss
  return { study, run, notice, api, paper, github, input, before }
}

type Environment = ReturnType<typeof loopback> & { sessionId: string; signal: AbortSignal }
async function fixture(execute: (f: Awaited<ReturnType<typeof bindOwners>> & Environment) => Promise<void>) {
  await projectFixture(async env => {
    const binding = await bindOwners(env.sessionId, env.signal, env)
    try { await execute({ ...env, ...binding }) } finally { binding.study.closeAll() }
  })
}

async function projectFixture(execute: (env: Environment) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'bound-study-'))
  const saved = { ...process.env }
  const env = createSandboxedTestEnvironment(home, { [LOCAL_ACCESS_TOKEN_ENV]: crypto.randomUUID() }, saved)
  for (const name of Object.keys(process.env)) delete process.env[name]
  Object.assign(process.env, env)
  const sessionId = crypto.randomUUID()
  const cancel = new AbortController()
  const { signal } = cancel
  const workDir = join(home, 'project')
  mkdirSync(workDir)
  const directory = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'study')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, sessionId + '.jsonl'), JSON.stringify({
    type: 'user', sessionId, uuid: crypto.randomUUID(), cwd: workDir, timestamp: '2026-01-01T00:00:00Z',
    parentUuid: null, message: { role: 'user', content: 'An ordinary message' },
  }) + '\n')
  const upstream = loopback()
  try {
    await execute({ ...upstream, sessionId, signal })
  } finally {
    cancel.abort()
    researchLifecycle.close?.()
    paperHost.revoke(sessionId)
    githubHost.revoke(sessionId)
    await migrationMaintenance.drain()
    upstream.close()
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, saved)
    removeTestSandbox(home, 'bound-study')
  }
}

function recordReview(requests: ModelRequest[]): BoundModel {
  return {
    id: 'mock', label: 'Synthetic', async prepare(request) {
      return {
        body: JSON.stringify(request), outputLimit: request.maxOutputTokens,
        async send() {
          requests.push(request)
          return { text: answer(questions[0]!, request), usage: { inputTokens: 300, outputTokens: 300 } }
        },
      }
    },
  }
}

test('paper overview grounds cross-language proposals and reviews in checked passages without sending paths', () =>
  projectFixture(async ({ sessionId, signal, wires }) => {
    const pages = [
      ['Abstract', 'Sampling density affects the reconstruction of wind profiles.'],
      ['Methods', 'We compared two density levels in paired soundings.'],
      ['Results', 'The median drift fell by 12 percent across paired flights.'],
      ['Limitations', 'All flights took place under clear skies.'],
      ['References', 'A bibliography entry that cannot support a claim.'],
    ]
    const paper = await importDocument(sessionId, signal, pages)
    const requests: ModelRequest[] = []
    const model = recordReview(requests)
    const study = createBrainstormHost({
      home: ':memory:',
      project: async () => ({ ...await projectForSession(sessionId), model,
        selection: resolveResearchSelection({ version: 1, papers: true, brainstorm: true }) }),
      sources: project => desktopSources(project.selection),
    })
    try {
      const { revision, papers } = await study.select(sessionId, { ...enabled, module: 'brainstorm' }, () => true, signal)
      await study.watch({ sessionId, revision }, signal).getReader().read()
      const api = await study.open({ sessionId, revision }, signal)
      const input: RunInput = {
        question: '这篇文章的方法和局限能带来哪些可检验的假设？', language: 'zh', strategy: 'batch',
        requestId: 'literal', chosen: { papers, online: false }, materials: [],
        budget: { calls: 2, tokens: 32000, seconds: 30, concurrency: 1 },
        model: { id: model.id, kinds: ['paper'], allowPrivate: false },
      }
      const run = async (next: RunInput) => {
        const { runId } = await api.create(next)
        await migrationMaintenance.drain()
        return api.get(runId)
      }
      const strict = await run(input)
      expect(strict.report?.evidence).toEqual([])
      expect(strict.reasons).toContain('no-evidence')
      expect(requests).toHaveLength(0)
      const studyInput = { ...input, paperOverview: true, requestId: 'overview' }
      const result = await run(studyInput)
      expect(result.status).toBe('completed')
      const rows = result.report!.evidence
      expect(rows.map(row => row.quote).sort()).toEqual(pages.slice(0, 4).map(page => page[1]!).sort())
      expect(rows.every(row => row.overview && row.title.startsWith('论文概览 · '))).toBeTrue()
      expect(requests.map(request => request.stage)).toEqual(['propose', 'challenge'])
      expect(result.usage).toMatchObject({ modelCalls: 2, networkRequests: 0 })
      expect(result.report!.candidates[0]!.critiques.length).toBeGreaterThan(0)
      for (const request of requests) {
        // Review can reorder excerpts to put the proposed claims' citations first.
        const evidence = JSON.parse(request.content).evidence
        expect(evidence).toHaveLength(rows.length)
        expect(evidence).toEqual(expect.arrayContaining(rows.map(row => ({
          id: expect.stringMatching(/^E\d+$/), text: row.quote, kind: 'paper', overview: true, origins: 1,
        }))))
        expect(request.content).not.toContain(paper.pick.sourceId)
        expect(request.content).not.toContain('study.pdf')
      }
      const op = await paperHost.access(sessionId, paper.revision, signal)
      try {
        for (const { ref, quote } of rows) {
          const page = pages.findIndex(lines => lines.includes(quote)) + 1
          expect(await resolveWithAnchor(op, ref)).toMatchObject({ status: 'verified', quote, anchor: { page } })
          expect(await api.verify(result.runId, ref.digest)).toMatchObject({ quote, ref })
        }
      } finally { op.store.close() }
      const local = await run({
        ...studyInput, question: 'drift', requestId: 'local', model: undefined,
        budget: { ...input.budget, calls: 0, tokens: 0 },
      })
      expect(local.report!.evidence[0]!.quote).toBe(pages[2]![1]!)
      expect(local.report!.evidence[0]!.overview).toBeUndefined()
      expect(local.report!.evidence.filter(row => row.quote === pages[2]![1])).toHaveLength(1)
      expect(requests).toHaveLength(2)
      expect(wires).toEqual([])
      paperHost.revoke(sessionId)
      await expect(api.verify(result.runId, rows[0]!.ref.digest)).rejects.toThrow()
    } finally { study.closeAll() }
  }))

test('a public repository overview grounds a Chinese question in verified English activity and preserves paper evidence', () =>
  projectFixture(async ({ sessionId, signal, state, wires }) => {
    state.private = false
    const body = 'Resampling now uses the observation timezone when grouping daily totals.'
    state.releases = [Object.assign(release(1), { body, target_commitish: head })]
    await importDocument(sessionId, signal)
    const github = await followRepository(sessionId, signal, 'public')
    const before = [state.credentials, state.requests.length]
    const requests: ModelRequest[] = []
    const model = recordReview(requests)
    const study = createBrainstormHost({
      home: ':memory:', project: async () => ({ ...await projectForSession(sessionId), model, selection }),
      sources: project => desktopSources(project.selection),
    })
    try {
      const { revision, papers } = await study.select(sessionId, { ...enabled, module: 'brainstorm' }, () => true, signal)
      await study.watch({ sessionId, revision }, signal).getReader().read()
      const api = await study.open({ sessionId, revision }, signal)
      const input: RunInput = {
        question: '这些变更会如何影响科研复现？请提出可证伪的假设和对照实验。', language: 'zh', strategy: 'batch',
        requestId: 'literal', materials: [], chosen: { online: false, github: {
          revision: github.revision, epoch: github.epoch, sourceIds: [github.id],
        } },
        budget: { calls: 2, tokens: 65536, seconds: 30, concurrency: 1 },
        model: { id: model.id, kinds: ['github'], allowPrivate: false },
      }
      const run = async (next: RunInput) => {
        const { runId } = await api.create(next)
        await migrationMaintenance.drain()
        return api.get(runId)
      }
      const strict = await run(input)
      expect(strict.reasons).toContain('no-evidence')
      expect(requests).toHaveLength(0)
      await expect(api.create({ ...input, githubOverview: true })).rejects.toThrow()
      const overview = { ...input, githubOverview: true, requestId: 'public-overview' }
      const result = await run(overview)
      expect(result.status).toBe('completed')
      const rows = result.report!.evidence
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every(row => row.ref.sourceId === github.id && row.overview && row.title.startsWith('仓库活动概览 · '))).toBeTrue()
      expect(result.usage).toMatchObject({ modelCalls: 2, networkRequests: 0 })
      expect(result.report!.candidates[0]!.critiques.length).toBeGreaterThan(0)
      expect(requests.map(request => request.stage)).toEqual(['propose', 'challenge'])
      for (const request of requests) {
        expect(request.system).toContain('public repository')
        expect(request.content).not.toContain(github.id)
        expect(request.content).not.toContain('https://github.com/')
        expect(JSON.parse(request.content).evidence).toContainEqual(expect.objectContaining({
          kind: 'github', overview: true, text: body, version: expect.stringMatching(/^V\d+$/),
        }))
      }
      const event = rows.find(row => row.quote === body)!
      expect(await api.verify(result.runId, event.ref.digest)).toMatchObject({
        original: body, github: { url: 'https://github.com/Lab/Example/releases/tag/v1.1.0', sha: head },
      })
      const joint = await run({
        ...overview, requestId: 'joint', chosen: { ...input.chosen, papers }, paperOverview: true,
        model: { ...input.model!, kinds: ['paper', 'github'] },
      })
      expect(joint.usage.modelCalls).toBe(2)
      expect(requests).toHaveLength(4)
      for (const request of requests.slice(2)) {
        expect(request.content).toContain(body)
        expect(request.content).toContain(paperText)
      }
      const literal = await run({ ...overview, requestId: 'topic', question: 'timezone',
        model: undefined, budget: { ...input.budget, calls: 0, tokens: 0 } })
      expect(literal.report!.evidence[0]!.quote).toBe(body)
      expect(literal.report!.evidence[0]!.overview).toBeUndefined()
      expect(literal.report!.evidence.filter(row => row.ref.unitId === event.ref.unitId)).toHaveLength(1)
      expect([state.credentials, state.requests.length]).toEqual(before)
      expect(wires).toEqual([])
      await github.session.change(signal, 'pause', { action: 'pause', subscriptionId: github.id })
      await expect(api.verify(result.runId, event.ref.digest)).rejects.toThrow()
    } finally { study.closeAll() }
  }), 15_000)

test('a real library and loopback GitHub share scope proofs, preserve conflict anchors and separate read/model consent', () =>
  fixture(async ({ state, before, wires, run, input, api, notice, sessionId, paper, github, model, signal }) => {
    const local = await run(input)
    expect(local.report?.evidence.map(row => row.ref.kind)).toEqual(['paper'])
    expect(local.coverage.find(row => row.kind === 'github')?.gaps).toContain('offline')
    expect([state.credentials, state.requests.length]).toEqual(before)
    expect(wires).toEqual([])
    const joint = await run({
      ...input, requestId: 'online', chosen: { ...input.chosen, online: true },
      budget: { ...input.budget, calls: 1, tokens: 24000 },
      model: { id: model.id, kinds: ['paper', 'github'], allowPrivate: false },
    })
    expect(joint.status).toBe('completed')
    expect(joint.usage).toMatchObject({ modelCalls: 1, modelTokens: 129, reservedTokens: 0 })
    expect(wires).toHaveLength(1)
    expect(wires[0]).toContain(paperText)
    expect(wires[0]).not.toContain('counterexample.')
    expect(wires[0]).not.toContain('does not reduce transfer')
    expect(joint.report?.conflicts[0]?.links.map(row => [row.relation, row.ref.kind]))
      .toEqual([['supports', 'paper'], ['contradicts', 'github']])
    const [paperQuote, event] = joint.report!.evidence
    const original = await api.verify(joint.runId, paperQuote!.ref.digest)
    expect(original?.original).toContain(paperText)
    const op = await paperHost.access(sessionId, paper.revision, signal)
    try {
      const anchor = await resolveWithAnchor(op, paperQuote!.ref)
      expect(anchor).toMatchObject({ status: 'verified', anchor: { page: 2 }, quote: paperText })
    } finally { op.store.close() }
    const source = await api.verify(joint.runId, event!.ref.digest)
    expect(source).toMatchObject({
      original: privateText, github: { url: 'https://github.com/Lab/Example/releases/tag/v1.1.0', sha: head },
    })
    expect(github.session.agent).toBeUndefined()
    const paperOnly = await run({ ...input, requestId: 'paper-only', chosen: { papers: input.chosen.papers, online: false } })
    await github.session.change(signal, 'pause', { action: 'pause', subscriptionId: github.id })
    expect(await notice()).toMatchObject({ kind: 'github', sourceId: github.id, runs: [local.runId, joint.runId] })
    await expect(api.get(joint.runId)).rejects.toThrow()
    expect(await api.get(paperOnly.runId)).toEqual(paperOnly)
    const prior = paperHost.sourceGrant(sessionId)!
    const active = await paperHost.access(sessionId, paper.revision, signal)
    try { paperHost.choose(sessionId, active, [], 'clear-picks') } finally { active.store.close() }
    expect(prior.signal.aborted).toBeTrue()
    expect(await notice()).toMatchObject({ kind: 'paper', runs: [paperOnly.runId] })
    await expect(api.get(paperOnly.runId)).rejects.toThrow()
    expect(paperHost.state(sessionId).selection.papers).toBeTrue()
  }))

test('changing the loopback private viewer after reading but before dispatch suppresses the wire, reports and notification preview', () =>
  fixture(async ({ model, state, api, wires, input, notice, sessionId, github }) => {
    const prepare = model.prepare
    let prepared = false
    model.prepare = async request => {
      const result = await prepare(request)
      prepared = request.content.includes(privateText)
      state.viewer = 'different-account'
      return result
    }
    const job = await api.create({
      ...input, requestId: 'revoked', chosen: { ...input.chosen, online: true },
      budget: { ...input.budget, calls: 2, tokens: 24000 },
      model: { id: model.id, kinds: ['github'], allowPrivate: true },
    })
    await migrationMaintenance.drain()
    expect(prepared).toBeTrue()
    expect(wires).toEqual([])
    expect(await notice()).toMatchObject({ kind: 'github', runs: [job.runId] })
    await expect(api.get(job.runId)).rejects.toThrow()
    expect(githubHost.state(sessionId).selection.github).toBeFalse()
    expect(paperHost.state(sessionId).selection.papers).toBeTrue()
    let watch = ''
    for (;;) {
      const next = await github.reader.read()
      if (next.done) break
      watch += new TextDecoder().decode(next.value)
    }
    expect(watch).not.toContain('notify')
    expect(watch).not.toContain('counterexample')
    expect(watch).not.toContain('Alpha')
  }))

type Snapshot = SelectionView & {
  moduleRevisions: Record<'papers' | 'github' | 'brainstorm', string>
  access?: { epoch: string }
}

test('the unified desktop route reaches both originals and keeps an unrelated local run usable', () =>
  projectFixture(async ({ sessionId, signal, state, wires }) => {
    const endpoint = 'selection/' + sessionId
    const call = (path: string, body?: unknown) => {
      const url = new URL('http://127.0.0.1/api/research/' + path)
      return handleApiRequest(new Request(url, {
        method: body === undefined ? 'GET' : path === endpoint ? 'PATCH' : 'POST', signal,
        headers: {
          Authorization: 'Bearer ' + process.env[LOCAL_ACCESS_TOKEN_ENV],
          Origin: 'file://', 'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), url, { localRenderer: true, requestKind: 'local-trusted' })
    }
    async function json<T>(path: string, body?: unknown, status = 200) {
      const response = await call(path, body)
      expect(response.status, path).toBe(status)
      return await response.json() as T
    }
    async function activate(module: keyof Snapshot['moduleRevisions']) {
      const before = await json<Snapshot>(endpoint)
      const intent = { module, requestId: crypto.randomUUID(), value: true, expectedRevision: before.revision }
      const view = await json<Snapshot>(endpoint, intent)
      const revision = view.moduleRevisions[module]
      expect(revision).not.toBe(view.revision)
      const watch = await call(endpoint + '/watch?module=' + module + '&revision=' + revision)
      expect(watch.status).toBe(200)
      const reader = watch.body!.getReader()
      expect((await reader.read()).done).toBeFalse()
      return { view, reader, query: '?sessionId=' + sessionId + '&revision=' + revision }
    }
    const paper = await activate('papers')
    const pdf = createSyntheticPdf([['Introduction'], [paperText]])
    const batch = await json<{ id: string }>('papers/import' + paper.query, {
      requestId: 'import', pdf: { storage: 'managed', name: 'page.pdf', data: Buffer.from(pdf).toString('base64') },
    }, 202)
    await migrationMaintenance.drain()
    const job = await json<{ results: { items: { id: string; sourceId: string }[] }[] }>(
      'papers/jobs/' + batch.id + paper.query)
    const { id, sourceId } = job.results[0]!.items[0]!
    const edition = await json<{ revision: string; attachments: { revision: string }[] }>('papers/' + id + paper.query)
    const picks = [{ id, sourceId, revision: edition.revision, sourceRevision: edition.attachments[0]!.revision }]
    await json('papers/choose' + paper.query, { requestId: 'choose', picks })

    const tracker = await activate('github')
    const { epoch } = await json<{ epoch: string }>('github/access' + tracker.query + '&epoch=' + tracker.view.access!.epoch,
      { requestId: 'private', host: 'github.com', mode: 'private' })
    const scope = tracker.query + '&epoch=' + epoch
    const { id: subscriptionId } = await json<{ id: string }>('github/subscriptions' + scope,
      { requestId: 'follow', change: { action: 'follow', target: example } })
    const sync = await json<{ id: string }>('github/sync' + scope, { requestId: 'sync', subscriptionId }, 202)
    const owner = githubHost.session({ sessionId, revision: tracker.view.moduleRevisions.github, epoch })
    expect((await owner.wait(sync.id)).status).toBe('done')
    await json('github/subscriptions' + scope)
    const before = state.requests.length
    const study = await activate('brainstorm')
    expect(study.view.papers?.expectedPicks).toEqual(picks)
    expect(study.view.github?.subscriptions).toEqual([{ id: subscriptionId, label: subscriptionId, private: true }])
    expect(state.requests.length).toBe(before)
    const request: RunInput = {
      question: 'Alpha', requestId: 'compare', materials: [], language: 'en', strategy: 'batch',
      budget: { calls: 0, tokens: 0, seconds: 30, concurrency: 2 },
      chosen: { online: true, papers: study.view.papers, github: {
        revision: study.view.github!.revision, epoch, sourceIds: [subscriptionId],
      } },
    }
    const path = (suffix = '') => 'brainstorm/runs' + suffix + study.query
    const { runId } = await json<RunView>(path(), request, 202)
    await migrationMaintenance.drain()
    const result = await json<RunView>(path('/' + runId))
    expect(result.status).toBe('completed')
    expect(result.report?.conflicts[0]?.links.map(row => row.relation)).toEqual(['supports', 'contradicts'])
    expect(result.report?.evidence).toHaveLength(2)
    expect(wires).toEqual([])
    for (const { ref, quote } of result.report!.evidence) {
      const original = await json<Original>(path('/' + runId + '/verify'), { requestId: ref.kind, digest: ref.digest })
      expect(original).toMatchObject({ ref, quote })
      if (ref.kind === 'paper') {
        expect(await json('papers/locate' + paper.query, { ref })).toMatchObject({ status: 'verified', anchor: { page: 2 } })
        const file = await call('papers/file/' + ref.sourceId + paper.query)
        expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from(pdf))
      } else {
        expect(original.github).toMatchObject({ url: 'https://github.com/Lab/Example/releases/tag/v1.1.0', sha: head })
      }
    }
    const local = await json<RunView>(path(), {
      ...request, requestId: 'local', chosen: { online: false }, materials: [{ title: 'Local', text: paperText }],
    }, 202)
    await migrationMaintenance.drain()
    await tracker.reader.cancel()
    const notice = new TextDecoder().decode((await study.reader.read()).value)
    expect(JSON.parse(notice)).toMatchObject({ type: 'source-revoked', kind: 'github', runs: [runId] })
    expect(notice).not.toContain('Alpha')
    expect((await call(path('/' + runId))).status).toBe(409)
    expect((await json<RunView>(path('/' + local.runId))).status).toBe('completed')
    expect((await json<Snapshot>(endpoint)).selection).toMatchObject({ papers: true, github: false, brainstorm: true })
  }))

test('the real GitHub host lends 1 through 64 subscriptions only and revokes the selected generation', () =>
  projectFixture(async ({ sessionId, signal, state }) => {
    const { revision, access } = await githubHost.select(sessionId, { ...enabled, module: 'github' }, () => true, signal)
    const reader = githubHost.watch(sessionId, revision, signal).getReader()
    await reader.read()
    const scope = { sessionId, revision, epoch: access!.epoch }
    const session = githubHost.session(scope)
    const ids: string[] = []
    for (let i = 0; i < 64; i++) {
      const { id } = await session.change(signal, 'follow-' + i, {
        action: 'follow', target: { kind: 'repository', value: 'org/repository-' + i },
      })
      ids.push(id)
    }
    let called = 0
    for (const set of [[], [...ids, 'overflow']]) {
      await expect(githubHost.withSource(scope, set, signal, async () => { called++ })).rejects.toThrow()
    }
    expect(called).toBe(0)
    for (const set of [[ids[0]!], ids]) {
      const borrowed = await githubHost.withSource(scope, set, signal, async (grant, lifetime) => {
        expect(grant.sourceIds).toEqual(set)
        expect(lifetime.aborted).toBeFalse()
        return { source: grant.source, lifetime }
      })
      expect(borrowed.lifetime.aborted).toBeTrue()
      await expect(borrowed.source.search({ sourceIds: set, query: 'Alpha', limit: 1 }, signal)).rejects.toThrow()
    }
    const sources = githubHost.sourceGrant(sessionId)!
    expect(sources.subscriptions).toHaveLength(64)
    const held = githubHost.withSource(scope, [ids[0]!], signal, async (_, lifetime) => {
      await session.change(signal, 'pause-other', { action: 'pause', subscriptionId: ids[1]! })
      expect(lifetime.aborted).toBeFalse()
      await session.change(signal, 'pause', { action: 'pause', subscriptionId: ids[0]! })
      expect(lifetime.aborted).toBeTrue()
      return 'late'
    })
    await expect(held).rejects.toThrow()
    expect(sources.subscriptions.filter(sub => sub.signal.aborted).map(sub => sub.sourceId)).toEqual(ids.slice(0, 2))
    expect(sources.signal.aborted).toBeFalse()
    await session.connect('github.com', 'public', signal)
    expect(sources.signal.aborted).toBeTrue()
    await expect(githubHost.withSource(scope, [ids[2]!], signal, async () => {})).rejects.toThrow()
    expect([state.credentials, state.requests.length]).toEqual([0, 0])
  }))

test('pausing a different subscription or cancelling an intent does not interrupt an already authorized sync', () =>
  projectFixture(async ({ sessionId, signal, state }) => {
    state.private = false
    const { revision, access } = await githubHost.select(sessionId, { ...enabled, module: 'github' }, () => true, signal)
    const reader = githubHost.watch(sessionId, revision, signal).getReader()
    await reader.read()
    const session = githubHost.session({ sessionId, revision, epoch: access!.epoch })
    await session.connect('github.com', 'public', signal)
    const current = await session.change(signal, 'first', { action: 'follow', target: example })
    const other = await session.change(signal, 'second', { action: 'follow', target: { ...example, kind: 'repository' } })
    await session.view(signal, undefined, () => {})
    const grant = githubHost.sourceGrant(sessionId)!
    const lease = grant.subscriptions.find(row => row.sourceId === current.id)!.signal
    const paused = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    state.override = async () => {
      paused.resolve()
      await release.promise
      return undefined
    }
    const job = session.start(current.id, 'refresh', signal)
    try {
      await paused.promise
      await session.change(signal, 'pause-other', { action: 'pause', subscriptionId: other.id })
      await expect(session.change(AbortSignal.abort(), 'cancelled',
        { action: 'pause', subscriptionId: current.id })).rejects.toThrow()
      expect(lease.aborted).toBeFalse()
    } finally { release.resolve() }
    const result = await session.wait(job.id)
    expect(result.status).toBe('done')
    expect(result.reports[0]?.complete).toBeTrue()
  }))

test('stopping a pending loopback model reply settles the reservation once across replay and resume', () =>
  fixture(async ({ model, input, api, hooks, wires }) => {
    const sent = Promise.withResolvers<void>()
    const late = Promise.withResolvers<void>()
    hooks.beforeReply = () => {
      sent.resolve()
      return late.promise
    }
    const request: RunInput = {
      ...input, requestId: 'hold', chosen: { online: false, papers: input.chosen.papers },
      budget: { ...input.budget, calls: 1, tokens: 24000 },
      model: { id: model.id, kinds: ['paper'], allowPrivate: false },
    }
    try {
      const { runId } = await api.create(request)
      await sent.promise
      const pending = await api.get(runId)
      expect(pending.usage.reservedTokens).toBeGreaterThan(0)
      const stopped = await api.stop(runId, 'cancel')
      expect(stopped.status).toBe('stopped')
      expect(stopped.usage).toMatchObject({
        modelCalls: 1, unreported: 1, modelTokens: pending.usage.reservedTokens, reservedTokens: 0,
      })
      expect(await api.stop(runId, 'cancel')).toEqual(stopped)
      expect(await api.create(request)).toEqual(stopped)
      const resume = { requestId: 'resume', confirm: true as const, online: false, model: request.model }
      await api.resume(runId, resume)
      late.resolve()
      await migrationMaintenance.drain()
      const final = await api.get(runId)
      expect(final.status).toBe('completed')
      expect(final.reasons).toContain('budget')
      expect(final.usage).toEqual(stopped.usage)
      expect(await api.resume(runId, resume)).toEqual(final)
      expect(wires).toHaveLength(1)
    } finally { late.resolve() }
  }))
