#!/usr/bin/env bun
// Manual only. One anonymous sync, one fixed repository, no model or saved account.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { planResearch } from '../../../desktop/src/pages/research/assistant/intent'
import { prepareStudy } from '../../../desktop/src/pages/research/assistant/study'

const repo = 'pydata/xarray'
const local = 'http://127.0.0.1:1'
const allowedQuery: Record<string, RegExp> = {
  page: /^[1-9]\d{0,2}$/, per_page: /^(?:1|100)$/, sort: /^updated$/, direction: /^desc$/, state: /^all$/,
  since: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/, sha: /^[a-f0-9]{40,64}$/,
}
const usage = 'Use --local for an offline follow, --self-test for a synthetic sync, or --allow-live for one anonymous GitHub API sync of pydata/xarray. No models or saved credentials. Exit 2 means verified partial coverage.'
class CheckFailed extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new CheckFailed(message)
}

export function publicRequest(url: URL, init: RequestInit) {
  const headers = new Headers(init.headers)
  const approved = ['accept', 'user-agent', 'x-github-api-version', 'if-none-match', 'if-modified-since']
  return url.origin === 'https://api.github.com' && !url.username && !url.password && !url.hash &&
    /^\/repos\/pydata\/xarray(?:\/(?:releases|issues|tags|commits(?:\/[a-f0-9]{40,64})?))?$/.test(url.pathname) &&
    [...url.searchParams].every(([key, value]) => Object.hasOwn(allowedQuery, key) && allowedQuery[key]!.test(value)) &&
    init.method === 'GET' && init.redirect === 'manual' && init.credentials === 'omit' && !init.body &&
    [...headers.keys()].every(key => approved.includes(key))
}

async function run(mode: '--local' | '--self-test' | '--allow-live') {
  const live = mode === '--allow-live'
  const shouldSync = mode !== '--local'
  const source = live ? 'github' : shouldSync ? 'fixture' : 'offline'
  const started = Date.now()
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-assistant-github-'))
  const workDir = join(home, 'project')
  const env = createSandboxedTestEnvironment(home, {
    CLOUDSPIRE_SKIP_DOTENV: '1', CLOUDSPIRE_LOCAL_ACCESS_TOKEN: crypto.randomUUID(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
  })
  const control = new AbortController()
  const signal = AbortSignal.any([control.signal, AbortSignal.timeout(45_000)])
  const transport = globalThis.fetch
  const statuses: number[] = []
  let networkError: string | undefined
  let phase = 'isolation'
  let blocked = false
  const audit: { sync?: { requestId: string; subscriptionId: string } } = {}
  let close: (() => Promise<void>) | undefined
  let cleanup: (() => Promise<void>) | undefined
  try {
    // A standalone process only. Discard ambient variables before loading any services.
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    const deny = (): never => { blocked = true; throw new CheckFailed('Unexpected transport or account access') }
    globalThis.fetch = Object.assign(async () => deny(), transport) as typeof fetch
    mkdirSync(workDir)
    const { getClaudeConfigHomeDir } = await import('../../../src/utils/envUtils')
    check(getClaudeConfigHomeDir() === join(home, '.claude'), 'Expected an isolated config directory')
    const prompt = { text: (shouldSync ? '跟踪并同步 GitHub ' : '跟踪 GitHub ') + repo, workDir, attachments: [], reuse: false }
    const request = planResearch({ ...prompt, enabled: false })
    check(request?.type === 'local' && !request.innovate && !request.confirmFollow && request.sync === shouldSync &&
      request.repositories.length === 1 && request.repositories[0] === repo, 'Incorrect composer routing')

    // The real desktop API and host run in this process. Only the renderer
    // environment is simulated. No listener, desktop data or account is used.
    phase = 'local session'
    const { sessionService } = await import('../../../src/server/services/sessionService')
    const { migrationMaintenance } = await import('../../../src/server/migrationMaintenance')
    const { handleResearchApi } = await import('../../../src/server/api/research/selection')
    const { githubHost } = await import('../../../src/server/services/research/github/host')
    const { hostRuntime } = await import('../../../src/server/services/research/github/transport')
    const { feed, resolve } = await import('../../../src/server/services/research/github/operations')
    const { unsafe } = await import('../../../src/server/services/research/github/domain')
    const { researchLifecycle } = await import('../../../src/server/services/research/lifecycle')
    const { sessionId } = await sessionService.createSession(workDir)
    cleanup = async () => {
      researchLifecycle.close?.()
      await migrationMaintenance.drain()
    }
    const fixture = mode === '--self-test'
      ? (await import('../../../src/server/services/research/github/github.fixture')).fixtureRuntime() : undefined
    if (fixture) {
      fixture.state.repository.full_name = repo
      // Exercise the production "since" query with non-zero milliseconds.
      hostRuntime.now = () => fixture.state.time + 123
    }
    hostRuntime.credential = async () => deny()
    hostRuntime.send = async (address, init) => {
      const url = new URL(address)
      if (!shouldSync || !audit.sync || !publicRequest(url, init) || statuses.length >= 16) deny()
      const index = statuses.push(0) - 1
      if (fixture) {
        const response = await fixture.runtime.send(address, init)
        statuses[index] = response.status
        return response
      }
      if (!live) deny()
      const lifetime = init.signal ? AbortSignal.any([init.signal, signal]) : signal
      const response = await transport(url, {
        method: 'GET', credentials: 'omit', headers: init.headers, redirect: 'manual', signal: lifetime, proxy: false,
      } as RequestInit).catch(error => {
        const code = String(error?.code ?? error?.name)
        networkError = /^[a-z_]{1,48}$/i.test(code) ? code : 'unavailable'
        throw error
      })
      statuses[index] = response.status
      return response
    }
    const dispatch = async (...args: Parameters<typeof fetch>) => {
      const req = new Request(...args)
      const url = new URL(req.url)
      if (url.origin !== local || !/^\/api\/research\/(?:selection|github|brainstorm)\//.test(url.pathname)) deny()
      if (url.pathname === '/api/research/github/sync') {
        if (!shouldSync || audit.sync || req.method !== 'POST') deny()
        const input = await req.clone().json() as NonNullable<typeof audit.sync>
        if (!input.subscriptionId || !input.requestId) deny()
        audit.sync = input
      }
      req.headers.set('Origin', 'file://')
      req.headers.set('Sec-Fetch-Mode', 'cors')
      return handleResearchApi(req, url, url.pathname.slice(1).split('/'), { requestKind: 'local-trusted', localRenderer: true })
    }
    globalThis.fetch = Object.assign(dispatch, transport) as typeof fetch
    phase = 'desktop client'
    const { mock } = await import('bun:test')
    mock.module(import.meta.resolve('../../../desktop/src/lib/desktopHost/index.ts'), () => ({
      getDesktopHost: () => ({ isDesktop: true }),
    }))
    mock.module(import.meta.resolve('../../../desktop/src/stores/serverConnectionStore.ts'), () => ({
      useServerConnectionStore: {
        getState: () => ({ activeMode: 'local', activeProfileId: 'isolated', switching: false }),
        subscribe: () => () => {},
      },
    }))
    mock.module(import.meta.resolve('../../../desktop/src/lib/desktopNotifications.ts'), () => ({ notifyDesktop: deny }))
    mock.module(import.meta.resolve('../../../desktop/src/i18n/index.ts'), () => ({ t: deny }))
    const { setBaseUrl, setAuthToken } = await import('../../../desktop/src/api/client')
    const { openAssistantGitHub } = await import('../../../desktop/src/pages/research/assistant/sources')
    setBaseUrl(local)
    setAuthToken(env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN!)
    Object.assign(globalThis, { window: Object.assign(new EventTarget(), { setTimeout, clearTimeout }) })
    phase = 'follow and sync'
    const selected = await openAssistantGitHub(sessionId, request.repositories, request.sync, signal, () => control.abort())
    close = selected.close
    // Even the live run must use only this completed sync for the report.
    hostRuntime.send = async () => deny()
    signal.throwIfAborted()
    const state = githubHost.state(sessionId)
    const access = state.access
    check(state.selection.github && access?.mode === (shouldSync ? 'public' : 'offline') && access.host === 'github.com' &&
      !access.login && !access.agent && access.preferences.auto === 'off' && access.preferences.notify === 'off',
    'Incorrect GitHub access')
    const scope = { sessionId, revision: state.revision, epoch: access.epoch }
    const session = githubHost.session(scope)
    const { sync } = audit
    const job = sync && session.job(sync.requestId)
    const report = job?.reports[0]
    console.log(JSON.stringify({
      repo, source, mode: access.mode, elapsedMs: Date.now() - started, statuses, incomplete: selected.incomplete,
      sync: report && { complete: report.complete, gaps: report.gaps, received: report.received, inserted: report.inserted },
    }))
    check(!blocked, 'The local outbound guard rejected a request')
    const grant = githubHost.sourceGrant(sessionId)
    const sub = grant?.subscriptions[0]
    check(selected.publicOnly && selected.ids.length === 1 && grant?.subscriptions.length === 1 &&
      grant.epoch === access.epoch && sub?.sourceId === selected.ids[0] && sub?.label === repo &&
      sub.visibility === 'public' && !sub.signal.aborted, 'Missing or unexpected source')
    if (shouldSync) {
      check(sync && sync.subscriptionId === sub.sourceId && job?.status === 'done' && job.total === 1 &&
        job.reports.length === 1 && report?.subscriptionId === sub.sourceId && report.requests === statuses.length &&
        statuses.length && report.inserted > 0, 'No verified GitHub sync data')
    } else check(!sync && !statuses.length && selected.incomplete, 'Offline follow must not claim a sync')

    phase = 'source verification'
    const { verified, history } = await session.view(signal, selected.ids, async view => {
      const item = view.selected[0]
      check(item?.target.kind === 'repository' && item.target.value === repo && item.active && !item.frozen &&
        (!shouldSync || item.repo === repo && !!item.repoId), 'Unexpected repository')
      // New tags often share a timestamp. Sample across kinds instead of
      // checking a dozen near-identical tag previews at the top of the feed.
      const kinds = ['repository', 'release', 'tag', 'issue', 'pr', 'commit', 'file']
      const sample = kinds.flatMap(kind => {
        const page = feed(view, { kind, limit: 1 })
        check(page.incomplete === selected.incomplete, 'The displayed gaps differ from the sync receipt')
        return page.events
      })
      check(!!sample.length === shouldSync, 'Inconsistent event feed')
      for (const event of sample) {
        const original = await resolve(view, event.ref)
        const url = new URL(event.url)
        check(original.status === 'verified' && original.quote === event.quote && original.url === event.url &&
          event.subscriptionId === sub.sourceId && event.repo === repo && event.repoId === item.repoId &&
          url.origin === 'https://github.com' && !url.username && !url.password && !url.search &&
          (url.pathname === '/' + repo || url.pathname.startsWith('/' + repo + '/')) &&
          !unsafe(event.title) && !unsafe(event.quote) && !unsafe(event.url) && !('author' in event) && !('text' in event),
        'Unverified or unsafe display data')
      }
      // Inspect the graph produced from the same subscription snapshot. This
      // must stay local even after a live sync, with no second GitHub request.
      const { commitHistory } = await import('../../../src/server/services/research/github/history')
      const { commitGraph } = await import('../../../desktop/src/pages/research/github/commitGraph')
      const page = await commitHistory(view, {
        subscriptionId: item.id, generation: item.generation, page: 1, online: false,
      })
      const graph = commitGraph(page.commits)
      check(graph && graph.rows.length === page.commits.length &&
        !!page.commits.length === sample.some(event => event.kind === 'commit'), 'Missing or inconsistent commit history')
      const positions = new Map(graph.rows.map(({ commit }, i) => [commit.sha, i]))
      for (const [index, row] of graph.rows.entries()) {
        const parents = row.commit.parents ?? []
        const visible = parents.filter(sha => positions.has(sha))
        check(row.commit.repo === repo && row.parents.length === visible.length &&
          row.outside === parents.length - visible.length && visible.every(sha => positions.get(sha)! > index),
        'The history graph changed the original commit relationships')
      }
      const history = {
        count: graph.rows.length, lanes: graph.rows.length ? graph.width : 0, more: page.more, incomplete: page.incomplete,
        merges: graph.rows.filter(row => (row.commit.parents?.length ?? 0) > 1).length,
        unknownAncestry: graph.rows.filter(row => !row.commit.parents).length,
        links: graph.rows.reduce((sum, row) => sum + row.parents.length, 0),
      }
      return { verified: sample.map(event => event.kind), history }
    })
    let overview
    if (shouldSync) {
      phase = 'local Brainstorm overview'
      const { BrainstormClient } = await import('../../../desktop/src/pages/research/brainstorm/client')
      const { zh } = await import('../../../desktop/src/i18n/locales/zh')
      const study = planResearch({ ...prompt, enabled: true })
      check(study?.type === 'local' && study.innovate && !study.question && !study.confirmFollow &&
        study.repositories.length === 1 && study.repositories[0] === repo, 'Repository command obscured the default question')
      const client = new BrainstormClient(sessionId, () => control.abort())
      try {
        const selection = await client.enable()
        check(selection.github?.epoch === access.epoch && selection.github.revision === state.revision &&
          selection.github.subscriptions.length === 1 && !selection.model, 'Unexpected Brainstorm selection')
        const question = zh['research.assistant.repoQuestion']
        const input = prepareStudy(study, 'zh', selection, undefined, selected, undefined, question)
        check(input.githubOverview && input.question === question && /[\u3400-\u9fff]/.test(input.question) &&
          input.chosen.github?.sourceIds.length === 1 && input.chosen.github.sourceIds[0] === sub.sourceId &&
          !input.chosen.online && !input.model && input.budget.calls === 0 && input.budget.tokens === 0,
        'Expected an offline Chinese repository overview')
        const { runId } = await client.create(input)
        await migrationMaintenance.drain()
        const result = await client.get(runId)
        const rows = result.report?.evidence
        const { modelCalls, modelTokens, networkRequests } = result.usage
        check(result.status === 'completed' && result.report?.question === question && rows?.length &&
          modelCalls === 0 && modelTokens === 0 && networkRequests === 0, 'Missing local GitHub report or unexpected usage')
        const excerpts = rows.filter(row => row.overview)
        check(excerpts.some(row => /[A-Za-z]{3,}/.test(row.quote)) &&
          excerpts.every(row => row.title.startsWith('仓库活动概览 · ')), 'Missing English activity for the Chinese question')
        for (const row of rows) {
          check(row.ref.kind === 'github' && row.ref.sourceId === sub.sourceId, 'Unexpected evidence source')
          const original = await client.verify(runId, row)
          const cached = await session.view(signal, selected.ids, view => resolve(view, row.ref))
          check(cached.status === 'verified' && cached.quote === row.quote && original.github?.host === 'github.com' &&
            original.github.repo === repo && original.github.url === cached.url && !unsafe(original.github.url),
          'The report quotation or original link does not match the synced activity')
        }
        overview = { excerpts: excerpts.length, verifiedLinks: rows.length, modelCalls, networkRequests,
          gaps: result.coverage.find(entry => entry.kind === 'github')?.gaps }
      } finally { await client.close() }
      signal.throwIfAborted()
    }
    await close()
    check(!blocked && !githubHost.state(sessionId).selection.github && !githubHost.sourceGrant(sessionId),
      'GitHub access was not released')
    const partial = shouldSync && (!report?.complete || selected.incomplete)
    console.log(JSON.stringify({ source, status: partial ? 'partial' : 'passed', verified, history, overview, released: true }))
    if (partial) process.exitCode = 2
  } catch (error) {
    console.error(error instanceof CheckFailed ? error.message : 'Check failed during ' + phase,
      JSON.stringify({ source, status: blocked ? 'blocked' : 'failed', statuses, networkError, timedOut: signal.reason?.name === 'TimeoutError' }))
    process.exitCode = 1
  } finally {
    control.abort()
    try {
      await close?.()
      await cleanup?.()
    } finally {
      globalThis.fetch = transport
      Reflect.deleteProperty(globalThis, 'window')
      removeTestSandbox(home, 'assistant-github')
    }
  }
}

if (import.meta.main) {
  const [mode] = process.argv.slice(2)
  if (process.argv.length === 3 && (mode === '--local' || mode === '--self-test' || mode === '--allow-live')) await run(mode)
  else {
    console.log(usage)
    if (mode && (mode !== '--help' || process.argv.length !== 3)) process.exitCode = 1
  }
}
