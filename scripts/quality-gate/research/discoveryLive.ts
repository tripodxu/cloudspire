#!/usr/bin/env bun
// Manual public-index probe. No model, saved account, listener or user input.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { createStudySandbox } from './studySandbox'
import { researchTopics } from '../../../src/shared/researchTopics'
import { readResearchIndex, withResearchGuidance } from '../../../src/shared/researchRequest'
import type { ResearchIndex } from '../../../src/shared/researchIndex'

const question = '如何评估雷达降水临近预报的不确定性？'
const usage = 'bun --no-env-file scripts/quality-gate/research/discoveryLive.ts [--self-test | --allow-public-index]\n' +
  'Default: offline fixtures. Only --allow-public-index permits anonymous index reads for the fixed weather question. ' +
  'Exit 2 indicates partial coverage. Candidates are unverified leads.'
type Mode = 'self-test' | 'public-index'
type Target = { source: 'crossref' | 'arxiv' | 'github'; query: string }
type Attempt = Target & { http?: number; failure?: 'timeout' | 'network' }

export function parseDiscoveryMode(args: string[]): Mode | 'help' {
  if (!args.length || args.length === 1 && args[0] === '--self-test') return 'self-test'
  if (args.length === 1 && args[0] === '--allow-public-index') return 'public-index'
  if (args.length === 1 && args[0] === '--help') return 'help'
  throw Error(usage)
}

// Exact URLs constrain both the destination and the outbound data. Each may
// be used once. The index service still owns ranking, backoff and fallback.
const topics = researchTopics(question)
const targets = new Map<string, Target>()
if (topics.status === 'ready' && topics.paper && topics.followUp && topics.repository) {
  for (const query of [topics.paper, topics.followUp]) {
    const params = new URLSearchParams({ 'query.title': query, rows: '12', select: 'DOI,title,URL,type,author,issued,abstract' })
    targets.set('https://api.crossref.org/works?' + params, { source: 'crossref', query })
    const terms = query.split(' ').map(word => 'all:"' + word + '"').join(' AND ')
    const atom = new URLSearchParams({ search_query: terms, start: '0', max_results: '12' })
    targets.set('https://export.arxiv.org/api/query?' + atom, { source: 'arxiv', query })
  }
  const params = new URLSearchParams({ q: topics.repository + ' is:public', per_page: '5' })
  targets.set('https://api.github.com/search/repositories?' + params, { source: 'github', query: topics.repository })
}

export function publicTarget(input: unknown, init?: RequestInit) {
  const target = typeof input === 'string' && targets.get(input)
  if (!target || init?.method !== 'GET' || init.credentials !== 'omit' || init.body != null ||
      init.redirect !== (target.source === 'github' ? 'manual' : 'error')) return
  for (const [key, value] of new Headers(init.headers)) {
    if (key === 'accept' && ['application/json', 'application/atom+xml', 'application/vnd.github+json'].includes(value)) continue
    if (key === 'user-agent' && ['cloudspire-desktop', 'Cloudspire-GitHub-Intelligence'].includes(value)) continue
    if (key === 'x-github-api-version' && target.source === 'github' && /^\d{4}-\d{2}-\d{2}$/.test(value)) continue
    return
  }
  return target
}

function fixture({ source }: Target) {
  if (source === 'github') return Response.json({ total_count: 1, incomplete_results: false, items: [{
    full_name: 'OfflineFixture/nowcasting', html_url: 'https://github.com/OfflineFixture/nowcasting', private: false,
  }] })
  if (source === 'arxiv') return new Response('<feed/>')
  return Response.json({ status: 'ok', message: { items: [{
    title: ['Offline fixture for radar precipitation nowcasting uncertainty'], DOI: '10.1234/offline-nowcasting',
  }] } })
}

export function summarize(index: ResearchIndex, attempts: readonly Attempt[] = []) {
  const { searches, github } = index
  const complete = (row: ResearchIndex['github']) => row.status === 'ok' || row.status === 'empty'
  const rows = [...searches, github]
  const status = rows.every(complete) ? 'completed' : rows.some(complete) ? 'partial' : 'failed'
  // Query coverage and endpoint health are independent: a second catalogue
  // may supply the missing leads even after the first one timed out.
  const degradedIndexes = [...new Set(attempts.filter(row =>
    row.failure || !row.http || row.http < 200 || row.http >= 300).map(row => row.source))]
  return {
    status, degradedIndexes, searches, github,
    papers: index.papers.map(({ source, title, doi, arxiv, matches }) => ({ source, title, doi, arxiv, matches })),
    repositories: index.repositories.map(row => row.name),
  }
}

async function worker(mode: Mode, home: string) {
  const attempts: Attempt[] = []
  const live = mode === 'public-index'
  const seen = new Set<string>()
  let active = false
  let blocked = false
  let released = false
  let phase = 'isolation'
  let report: ReturnType<typeof summarize> | undefined
  const deny = (): never => { blocked = true; throw Error('Unexpected network or account access') }
  globalThis.fetch = new Proxy(globalThis.fetch, {
    async apply(send, caller, [input, init]: Parameters<typeof fetch>) {
      const target = publicTarget(input, init)
      if (!active || !target || !init || typeof input !== 'string' || seen.has(input)) return deny()
      seen.add(input)
      const attempt: Attempt = { ...target }
      attempts.push(attempt)
      try {
        const response: Response = live ? await Reflect.apply(send, caller, [input, {
          method: 'GET', credentials: 'omit', redirect: init.redirect, referrerPolicy: 'no-referrer',
          headers: init.headers, signal: init.signal, proxy: false,
        }]) : fixture(target)
        attempt.http = response.status
        return response
      } catch (error) {
        attempt.failure = init.signal?.aborted ? 'timeout' : 'network'
        throw error
      }
    },
  })
  try {
    assert.equal(resolve(homedir()), home)
    assert.equal(process.env.CLAUDE_CONFIG_DIR, join(home, '.claude'))
    assert.ok(!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN && !process.env.ANTHROPIC_API_KEY)
    assert.equal(targets.size, 5)
    // Used only for the in-process local selection API. Never copy a token
    // from the launcher, or pass this value to either public catalogue.
    const local = crypto.randomUUID()
    process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN = local
    const { getClaudeConfigHomeDir } = await import('../../../src/utils/envUtils')
    assert.equal(getClaudeConfigHomeDir(), join(home, '.claude'))
    const { sessionService } = await import('../../../src/server/services/sessionService')
    const { migrationMaintenance } = await import('../../../src/server/migrationMaintenance')
    const { researchLifecycle } = await import('../../../src/server/services/research/lifecycle')
    const { hostRuntime } = await import('../../../src/server/services/research/github/transport')
    hostRuntime.credential = async () => deny()
    const { selectResearch, requireResearchModule } = await import('../../../src/server/services/research/selection')
    const { prepareDiscovery } = await import('../../../src/server/services/research/researchDiscovery')
    phase = 'session'
    const project = join(home, 'project')
    mkdirSync(project)
    const { sessionId } = await sessionService.createSession(project)
    const grants: AbortSignal[] = []
    try {
      phase = 'selection'
      const request = new Request('http://127.0.0.1/api/research/selection/' + sessionId, {
        headers: { Authorization: 'Bearer ' + local },
      })
      let view = await selectResearch(request, sessionId)
      for (const module of ['papers', 'github'] as const) {
        assert.ok(!view.selection[module])
        view = await selectResearch(request, sessionId, {
          module, requestId: crypto.randomUUID(), expectedRevision: view.revision, value: true,
        })
        grants.push(await requireResearchModule(sessionId, module))
      }
      assert.ok(view.selection.papers && view.selection.github && !view.selection.brainstorm)
      phase = 'discovery'
      active = true
      const result = await prepareDiscovery(sessionId, withResearchGuidance(question), AbortSignal.timeout(10_000))
      active = false
      const index = readResearchIndex(result)
      assert.ok(index && !grants.some(grant => grant.aborted))
      report = summarize(index, attempts)
      if (!live) {
        assert.equal(report.status, 'completed')
        assert.deepEqual(report.papers.map(row => row.matches), [[0, 1]])
        assert.deepEqual(report.repositories, ['OfflineFixture/nowcasting'])
      }
      phase = 'release'
    } finally {
      active = false
      try {
        await sessionService.deleteSession(sessionId, { prunePins: false })
        released = grants.length === 2 && grants.every(grant => grant.aborted)
      } finally {
        researchLifecycle.close?.()
        await migrationMaintenance.drain()
      }
    }
    assert.ok(!blocked && released)
    phase = 'finished'
  } catch {
    // Only the phase and public request statuses leave the isolated process.
  }
  return {
    mode, question, classification: 'leads-only', topics, attempts, released, blocked,
    publicRequests: live ? attempts.length : 0, modelCalls: 0, ...report,
    ...(phase === 'finished' ? {} : { status: 'failed', failedAt: phase }),
  }
}

// A fresh Bun process isolates cached homedir(), runtime singletons and all
// temporary session records. Do not load the server in the caller's profile.
async function run(mode: Mode) {
  const { home, cleanup } = createStudySandbox()
  const started = Date.now()
  let result: Record<string, unknown>
  try {
    const env = createSandboxedTestEnvironment(home, {
      CLOUDSPIRE_DISCOVERY_CHILD: home,
      CLOUDSPIRE_SKIP_DOTENV: '1', BUN_CONFIG_AUTO_INSTALL: 'disable',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
    })
    const child = Bun.spawn([process.execPath, '--no-env-file', import.meta.path,
      mode === 'public-index' ? '--allow-public-index' : '--self-test'], {
      cwd: home, env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    const timer = setTimeout(() => child.kill(), 22_000)
    try {
      assert.equal(await child.exited, 0)
      result = JSON.parse(readFileSync(join(home, 'discovery.json'), 'utf8'))
    } finally { clearTimeout(timer) }
  } catch {
    result = { mode, status: 'failed', failedAt: 'worker' }
  } finally { await cleanup(() => {}) }
  result.cleaned = !existsSync(home)
  if (!result.cleaned) Object.assign(result, { status: 'failed', failedAt: 'cleanup' })
  result.elapsedMs = Date.now() - started
  const json = JSON.stringify(result, null, 2)
  console.log(json)
  if (mode === 'public-index') {
    const dir = resolve(import.meta.dir, '../../../artifacts/research-live')
    mkdirSync(dir, { recursive: true })
    const name = 'discovery-' + started + '.json'
    writeFileSync(join(dir, name), json + '\n', { flag: 'wx' })
    console.error('Evidence: artifacts/research-live/' + name)
  }
  process.exitCode = result.status === 'completed' ? 0 : result.status === 'partial' ? 2 : 1
}

if (import.meta.main) {
  let mode: ReturnType<typeof parseDiscoveryMode>
  try { mode = parseDiscoveryMode(process.argv.slice(2)) }
  catch { console.error(usage); process.exit(1) }
  if (mode === 'help') console.log(usage)
  else if (process.env.CLOUDSPIRE_DISCOVERY_CHILD === process.cwd()) {
    const home = process.cwd()
    assert.ok(home === process.env.CLOUDSPIRE_TEST_HOME && home === process.env.HOME)
    writeFileSync(join(home, 'discovery.json'), JSON.stringify(await worker(mode, home)), { flag: 'wx' })
    process.exit(0)
  } else await run(mode)
}
