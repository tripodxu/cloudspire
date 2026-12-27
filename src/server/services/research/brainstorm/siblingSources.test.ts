import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'
import {
  evidenceLinkSchema, resolveResearchSelection, type EvidenceRef, type ResearchQuery, type ResearchSource,
} from '../../../../shared/research.js'
import { withSources, type SourceContext, type SourcePorts } from './sources.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { runInput } from './contracts.js'
import { createBrainstormHost } from './host.js'

// 07 can run this unchanged after integration. Only an explicit local test opt-in
// may load the uncommitted fixtures from the two assigned sibling worktrees.
const siblings = process.env.B06_SIBLING_SOURCES === '1'
const root = resolve(import.meta.dir, '../../../../..')
const paperFile = resolve(root, siblings ? '../research-04-library' : '.', 'src/server/services/research/library/paperSource.fixture.ts')
const githubFile = resolve(root, siblings ? '../research-05-github' : '.', 'src/server/services/research/github/githubSource.fixture.ts')
const integration = siblings || existsSync(paperFile) && existsSync(githubFile) ? test : test.skip

type Fixture<K extends 'paper' | 'github'> = {
  source(): Required<ResearchSource> & { kind: K }
  query: ResearchQuery
  revise(): void
  revoke(): void
}

async function setup(shared: boolean) {
  const library = await import(pathToFileURL(paperFile).href)
  const repository = await import(pathToFileURL(githubFile).href)
  const cancel = new AbortController()
  const owner = { principal: 'local', projectKey: 'project', sessionId: 'owner', signal: cancel.signal }
  const paperScope = 'library'
  const githubScope = shared ? paperScope : 'project'
  const paper: Fixture<'paper'> = library.paperSourceFixture(paperScope)
  const github: Fixture<'github'> & { refs: EvidenceRef[] } = repository.githubSourceFixture(githubScope)
  const sourceId = paper.query.sourceIds[0]!
  const pick = { id: 'edition', revision: 'paper1', sourceId, sourceRevision: 'parser1' }
  const selection = resolveResearchSelection({ version: 1, papers: true, github: true, brainstorm: true })
  const context: SourceContext = { ...owner, selection, current: () => true, chosen: {
    online: false,
    papers: { revision: 'papers1', expectedPicks: [pick] },
    github: { revision: 'github1', epoch: 'e1', sourceIds: github.query.sourceIds },
  } }
  const state = { generation: 1, afterRead: () => {} }
  // Use the fixture page size so this test must exercise both owners' cursors.
  function source<K extends 'paper' | 'github'>(fixture: Fixture<K>) {
    const original = fixture.source()
    return {
      kind: original.kind,
      search: (input: ResearchQuery, signal: AbortSignal) => original.search({ ...input, limit: fixture.query.limit }, signal),
      readUnit: async (...args: Parameters<ResearchSource['readUnit']>) => {
        const unit = await original.readUnit(...args)
        state.afterRead()
        return unit
      },
    }
  }
  const ports: SourcePorts = {
    grant: kind => kind === 'paper'
      ? { ...owner, kind, revision: 'papers1', expectedPicks: [pick], scopeId: paperScope }
      : { ...owner, kind, revision: 'github1', epoch: 'e1', account: 'anonymous', scopeId: githubScope,
          subscriptions: github.query.sourceIds.map(sourceId => ({ sourceId, generation: state.generation, visibility: 'public' })) },
    paperHost: {
      withSource: (_, use) => use({ scopeId: paperScope, sourceIds: [sourceId], source: source(paper) }),
    },
    githubHost: {
      async withSource(_, ids, signal, use) {
        const controller = new AbortController()
        try {
          return await use({
            scopeId: githubScope, sourceIds: ids, source: source(github),
          }, AbortSignal.any([controller.signal, signal]))
        } finally { controller.abort() }
      },
    },
  }
  return { ports, context, paper, github, pick, state, cancel }
}

for (const shared of [true, false]) {
  integration('04/05 original fixtures, ' + (shared ? 'same scope' : 'two scopes in one authenticated project'), async () => {
    const f = await setup(shared)
    const [paperRef, githubRef] = await withSources(f.ports, f.context, async readers => {
      const paper = await readers.search('paper', [f.paper.query.query])
      expect(paper.coverage).toEqual({ kind: 'paper', pages: 3, verified: 3, gaps: ['incomplete'] })
      expect(paper.hits.map(hit => hit.ref.unitId)).toEqual(['page.1.part.1', 'page.1.part.2', 'page.3.part.1'])
      expect(paper.hits[0]!.quote).toBe(paper.hits[1]!.quote)
      expect(paper.hits[0]!.ref.digest).not.toBe(paper.hits[1]!.ref.digest)
      const github = await readers.search('github', [f.github.query.query])
      expect(github.coverage).toEqual({ kind: 'github', pages: 3, verified: 2, gaps: ['incomplete', 'unavailable'] })
      expect(github.hits.map(hit => hit.ref)).toEqual(f.github.refs.slice(0, 2))
      expect(await readers.resolve(f.github.refs[2]!)).toEqual({ status: 'unavailable' })
      expect(await readers.original(f.github.refs[2]!)).toBeNull()
      expect(readers.networkRequests()).toBe(0)
      for (const hit of [...paper.hits, ...github.hits]) {
        const original = await readers.original(hit.ref)
        expect(original?.slice(hit.ref.start, hit.ref.end)).toBe(hit.quote)
      }
      const a = paper.hits[0]!.ref
      const b = github.hits[0]!.ref
      expect(a.scopeId === b.scopeId).toBe(shared)
      // Synthetic relation labels exercise the join, not semantic validation.
      const links = [
        evidenceLinkSchema.parse({ claimId: 'joint', relation: 'supports', ref: a }),
        evidenceLinkSchema.parse({ claimId: 'joint', relation: 'contradicts', ref: b }),
      ]
      for (const link of links) expect((await readers.resolve(link.ref)).status).toBe('verified')
      f.paper.revise()
      f.github.revise()
      for (const link of links) {
        expect(await readers.resolve(link.ref)).toEqual({ status: 'unavailable' })
        expect(await readers.original(link.ref)).toBeNull()
      }
      return [a, b] as const
    })
    f.pick.sourceRevision = 'parser2'
    f.state.generation++
    await withSources(f.ports, f.context, async readers => {
      for (const ref of [paperRef, githubRef]) {
        expect(await readers.resolve(ref)).toEqual({ status: 'stale' })
        expect(await readers.original(ref)).toBeNull()
      }
      f.paper.revoke()
      f.github.revoke()
      for (const ref of [paperRef, githubRef]) {
        expect(await readers.resolve(ref)).toEqual({ status: 'unavailable' })
        expect(await readers.original(ref)).toBeNull()
      }
    })
  })
}

for (const kind of ['paper', 'github'] as const) {
  integration('04/05 drops a late ' + kind + ' fixture response after cancellation', async () => {
    const f = await setup(false)
    let escaped = false
    f.state.afterRead = () => f.cancel.abort()
    const late = withSources(f.ports, f.context, async readers => {
      const result = await readers.search(kind, [f[kind].query.query])
      escaped = !!result.hits.length
    })
    await expect(late).rejects.toThrow()
    expect(f.cancel.signal.aborted).toBeTrue()
    expect(escaped).toBeFalse()
  })
}

// Test setup uses the owner's normal import and choose path. The 06 consumer
// below receives only the issued selection and the withSource interface.
async function prepareLibrary(home: string, sessionId: string, projectKey: string, scopeId: string, signal: AbortSignal) {
  const load = (file: string) => import(pathToFileURL(join(dirname(paperFile), file)).href)
  const { PaperHost } = await load('host.ts')
  const { createSyntheticPdf } = await load('pdfFixture.ts')
  const { importPaper, importSchema } = await load('ingest.ts')
  const paperHost = new PaperHost({
    workspace: async () => ({
      projectKey, scopeId, home, cwd: home, canStartChat: false,
      async external() { throw Error('External paths are not selected') },
    }),
    stop() { throw Error('No chat was started') },
  })
  const { revision } = await paperHost.select(sessionId, {
    module: 'papers', value: true, expectedRevision: 'off', requestId: 'enable',
  })
  paperHost.watch(sessionId, revision, signal)
  const op = await paperHost.access(sessionId, revision, signal, true)
  try {
    const data = Buffer.from(createSyntheticPdf([['Methods', 'Alpha retrieval']])).toString('base64')
    const { items: [item] } = await importPaper(op, importSchema.parse({
      requestId: 'seed', pdf: { storage: 'managed', data, name: 'fixture.pdf' },
    }))
    expect(item.quality).toBe('text')
    const stored = op.store.require(item.id, item.revision)
    const attachment = stored.attachments[0]
    const pick = { id: item.id, revision: item.revision, sourceId: item.sourceId, sourceRevision: attachment.revision }
    const { picks } = paperHost.choose(sessionId, op, [pick], 'choose')
    const edition = { id: stored.id, workId: stored.workId, revision: stored.revision, title: stored.citation.title }
    return { paperHost, scopeId: op.store.scopeId, signal: op.signal, edition, chosen: { revision, expectedPicks: picks } }
  } finally {
    op.store.close()
  }
}

integration('04 PaperHost and 05 GitHubHost share a project, recheck private views, and abort on viewer change', async () => {
  const saved = { ...process.env }
  const home = mkdtempSync(join(tmpdir(), 'brainstorm-github-'))
  const cancel = new AbortController()
  try {
    const env = createSandboxedTestEnvironment(home)
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, env)
    const load = (file: string) => import(pathToFileURL(join(dirname(githubFile), file)).href)
    const { fixtureRuntime, example, identity } = await load('github.fixture.ts')
    const { GitHubHost } = await load('host.ts')
    const { hash } = await load('domain.ts')
    const { state, runtime } = fixtureRuntime()
    const { signal } = cancel
    const sessionId = 'fixture'
    const projectKey = identity.scopeId
    const scopeId = hash(env.CLAUDE_CONFIG_DIR, projectKey)
    const paper = await prepareLibrary(env.CLAUDE_CONFIG_DIR, sessionId, projectKey, scopeId, signal)
    expect(paper.scopeId).not.toBe(scopeId)
    const host = new GitHubHost({ runtime, project: async () => ({ scopeId, projectKey, current: () => true }) })
    const { revision, access } = await host.select(sessionId, {
      module: 'github', value: true, requestId: 'enable', expectedRevision: 'off',
    }, () => true, signal)
    host.watch(sessionId, revision, signal)
    const session = host.session({ sessionId, revision, epoch: access.epoch })
    state.private = true
    const { epoch } = await session.connect('github.com', 'private', signal)
    const { id } = await session.change(signal, 'follow', { action: 'follow', target: example })
    const job = await session.wait(session.start(id, 'sync', signal).id)
    expect(job.status).toBe('done')
    // The owner obtains and displays subscriptions before the user's 06 selection.
    const generation = await session.view(signal, [id], (view: { selected: { generation: number }[] }) => view.selected[0]!.generation)
    const initial = state.requests.length
    const before = state.credentials
    const owner = { principal: 'fixture', projectKey, sessionId }
    const ports: SourcePorts = {
      githubHost: host, paperHost: paper.paperHost,
      grant: kind => kind === 'paper' ? {
        ...owner, kind, signal: paper.signal, scopeId: paper.scopeId,
        editions: [paper.edition],
        revision: paper.chosen.revision, expectedPicks: paper.paperHost.state(sessionId).picks,
      } : ({
        ...owner, kind: 'github', scopeId, revision, epoch, signal: session.accessSignal, account: 'U1',
        subscriptions: [{ sourceId: id, generation, visibility: 'private' }],
      }),
    }
    let attempts = 0
    const context: SourceContext = {
      ...owner, signal, current: () => !signal.aborted, onRevalidation: () => { attempts++ },
      selection: resolveResearchSelection({ version: 1, papers: true, github: true, brainstorm: true }),
      chosen: { online: false, papers: paper.chosen, github: { revision, epoch, sourceIds: [id] } },
    }
    const [local, skipped] = await withSources(ports, context, readers =>
      Promise.all([readers.search('paper', ['Alpha']), readers.search('github', ['Alpha'])]))
    expect(local.hits).toHaveLength(1)
    expect(local.hits[0]!.ref.scopeId).toBe(paper.scopeId)
    expect(local.hits[0]!.ref.unitId).toStartWith('page.1.part.')
    expect(skipped.coverage.gaps).toEqual(['offline'])
    expect([state.requests.length - initial, state.credentials - before, attempts]).toEqual([0, 0, 0])
    context.chosen.online = true
    // Exercise 06 production selection, VM, model egress and GET using both real owner hosts.
    // The viewer permits online reads but authorizes only the synthetic paper for the model.
    const bodies: string[] = []
    const study = createBrainstormHost({
      home: ':memory:', sources: ports,
      project: async () => ({
        ...owner, scopeId, selection: context.selection, signal, current: context.current,
        model: {
          id: 'offline', label: 'Fixture',
          async prepare(request) {
            const body = JSON.stringify(request)
            return { body, outputLimit: request.maxOutputTokens, async send() {
              bodies.push(body)
              return { text: '{"candidates":[]}', usage: { inputTokens: 100, outputTokens: 8 } }
            } }
          },
        },
      }),
    })
    try {
      const view = await study.select(sessionId, {
        requestId: 'enable06', module: 'brainstorm', value: true, expectedRevision: 'off',
      }, () => true, signal)
      expect(view.papers?.revision).toBe(paper.chosen.revision)
      expect(view.github?.revision).toBe(revision)
      expect(view.github?.subscriptions[0]?.private).toBeTrue()
      const key = { sessionId, revision: view.revision }
      study.watch(key, signal)
      const api = await study.open(key, signal)
      const run = await api.create(runInput.parse({
        requestId: 'joint', question: 'Alpha', language: 'en', strategy: 'batch', materials: [],
        chosen: context.chosen, budget: { calls: 1, tokens: 24000, seconds: 30, concurrency: 2 },
        model: { id: 'offline', kinds: ['paper'], allowPrivate: false },
      }))
      await migrationMaintenance.drain()
      const report = await api.get(run.runId)
      expect(report.status).toBe('completed')
      expect(report.report?.evidence.map(q => q.ref.scopeId)).toEqual([paper.scopeId, scopeId])
      expect(report.report?.evidence[0]?.upstream).toBe('paper.' + paper.edition.workId)
      expect(report.report?.evidence[0]?.title).toContain(paper.edition.revision)
      expect(report.usage.modelCalls).toBe(1)
      expect(bodies.length).toBe(1)
      expect(bodies[0]).toContain('Alpha retrieval')
      expect(bodies[0]).not.toContain('Alpha 1')
      expect(report.usage.networkRequests).toBe(state.requests.length - initial)
      expect(report.usage.networkRequests).toBeGreaterThan(0)
    } finally { study.close() }
    const priorViewerCheck = state.requests.length
    let sent = false
    await expect(withSources(ports, context, async readers => {
      const { hits } = await readers.search('github', ['Alpha'])
      expect(hits).toHaveLength(1)
      const ref = hits[0]!.ref
      expect(ref.scopeId).toBe(scopeId)
      expect(await readers.original(local.hits[0]!.ref)).toInclude('Alpha retrieval')
      expect(await readers.original(ref)).toInclude('Alpha 1')
      expect(readers.networkRequests()).toBe(4)
      state.viewer = 'other'
      if ((await readers.resolve(ref)).status === 'verified') sent = true
    })).rejects.toThrow()
    expect(sent).toBeFalse()
    expect(host.state(sessionId).selection.github).toBeFalse()
    expect(paper.paperHost.state(sessionId).selection.papers).toBeTrue()
    expect(attempts).toBe(5)
    expect(state.requests.slice(priorViewerCheck).map((row: { path: string }) => row.path)).toEqual(Array(5).fill('/graphql'))
  } finally {
    cancel.abort()
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, saved)
    removeTestSandbox(home, 'brainstorm-github')
  }
})
