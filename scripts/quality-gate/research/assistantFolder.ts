// Fixed, offline desktop workflow. No CLI paths, model target, or HTTP listener.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { createStudySandbox } from './studySandbox'
import { createResearchFiles } from '../../../desktop/electron/services/researchFiles'
import { ELECTRON_IPC_CHANNELS as ipc } from '../../../desktop/electron/ipc/channels'
import { createElectronHost } from '../../../desktop/src/lib/desktopHost/electronHost'
import { zh } from '../../../desktop/src/i18n/locales/zh'
import { folderReadingScope, planResearch } from '../../../desktop/src/pages/research/assistant/intent'
import type { Progress } from '../../../desktop/src/pages/research/assistant/run'

type Documents = readonly (readonly [string, string])[]
const root = resolve(import.meta.dir, '../../..')
const local = 'http://127.0.0.1:1'
const task = '查找并阅读 Xiao 和 Li 发表在 HESS 的论文，比较降水观测方法'
const digest = (data: string) => createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')

export function folderApi(url: URL, method: string, sessionId: string) {
  if (url.origin !== local || url.username || url.password || url.hash) return false
  const path = url.pathname
  const selection = '/api/research/selection/' + sessionId
  if (path === selection) return method === 'GET' || method === 'PATCH'
  if (path === selection + '/watch') return method === 'GET' && ['papers', 'brainstorm'].includes(url.searchParams.get('module') ?? '')
  if (url.searchParams.get('sessionId') !== sessionId || url.searchParams.getAll('sessionId').length !== 1) return false
  if (method === 'GET') return /^\/api\/research\/(?:papers\/(?:jobs\/)?[\w-]+|brainstorm\/(?:runs|trees)\/[\w-]+)$/.test(path)
  return method === 'POST' &&
    /^\/api\/research\/(?:papers\/(?:import|choose|review|search|locate)|brainstorm\/(?:runs(?:\/[\w-]+\/verify)?|trees(?:\/[\w-]+)?))$/.test(path)
}

async function worker(home: string, documents: Documents) {
  const service = createResearchFiles(() => true)
  const project = join(home, 'project')
  const directory = join(project, '资料 归档')
  const expected = new Map<string, string>()
  const versions = new Map<string, string>()
  const opened = new Set<string>()
  const stages: string[] = []
  const sources: { name: string; sha256: string; page: number; paragraph: number; digest: string }[] = []
  const audit: Record<string, unknown> = { mode: 'local-folder', task, stages, sources }
  let phase = 'isolation'
  let blocked = 0
  let scans = 0
  let studies = 0
  let released = false
  let partial = false
  const deny = (): never => { blocked++; throw Error('Unexpected request') }
  globalThis.fetch = Object.assign(async () => deny(), globalThis.fetch) as typeof fetch
  try {
    assert.ok(homedir() === home && process.env.CLAUDE_CONFIG_DIR === join(home, '.claude'))
    phase = 'public copies'
    for (const [index, [name, hash]] of documents.entries()) {
      const original = await service.readResearchFile(join(root, 'artifacts', 'Zhengzhou-720', name))
      assert.ok(original && original.name === name && digest(original.data) === hash)
      const parent = 'batch/' + (index + 1)
      mkdirSync(join(directory, parent), { recursive: true })
      writeFileSync(join(directory, parent, name), Buffer.from(original.data, 'base64'), { flag: 'wx' })
      expected.set(parent + '/' + name, hash)
    }
    const text = '在 "' + directory + '" 中' + task
    const request = planResearch({ text, enabled: true, attachments: [], workDir: project, reuse: false })
    phase = 'directory intent'
    assert.ok(request?.type === 'local' && request.localOnly && request.innovate && request.folderScope === 'auto' &&
      request.folders.length === 1 && request.folders[0] === directory && !request.papers.length &&
      !request.repositories.length && !request.samples.length && !request.materials.length &&
      !request.sync && !request.reuse && !request.question.includes(home) && folderReadingScope(request.question)?.papers)
    audit.localOnly = true

    // Run the actual renderer validators and main process readers. Only
    // the Electron message transport is replaced by an in-process bridge.
    const desktopHost = createElectronHost({
      async invoke<T>(channel: string, payload?: unknown): Promise<T> {
        if (channel === ipc.filesListResearchResources && payload === directory && ++scans === 1) {
          phase = 'folder inventory'
          const listing = await service.listResearchResources(payload)
          assert.ok(listing && !listing.coverage.truncated && listing.resources.length === expected.size)
          for (const row of listing.resources) {
            assert.ok(row.kind === 'paper' && expected.has(row.name) && row.version && /^[a-f0-9]{64}$/.test(row.version))
            versions.set(row.name, row.version)
          }
          audit.coverage = listing.coverage
          return listing as T
        }
        if (channel !== ipc.filesReadResearchPaper) return deny()
        phase = 'version-bound original'
        const { directory: selected, name, version } = payload as { directory: string; name: string; version: string }
        if (selected !== directory || !versions.has(name) || versions.get(name) !== version) return deny()
        const file = await service.readResearchPaper(payload)
        assert.ok(file && file.name === name.split('/').at(-1) && digest(file.data) === expected.get(name))
        opened.add(name)
        return file as T
      },
      subscribe: async () => deny(),
    })
    phase = 'session'
    const { sessionService } = await import('../../../src/server/services/sessionService')
    const { migrationMaintenance } = await import('../../../src/server/migrationMaintenance')
    const { researchLifecycle } = await import('../../../src/server/services/research/lifecycle')
    const { handleResearchApi } = await import('../../../src/server/api/research/selection')
    const { paperHost } = await import('../../../src/server/services/research/library/host')
    const { resolveWithAnchor } = await import('../../../src/server/services/research/library/reading')
    const { runInput } = await import('../../../src/server/services/research/brainstorm/contracts')
    const { sessionId } = await sessionService.createSession(project)
    let close: (() => Promise<void>) | undefined
    try {
      // Only dispatch the local API in memory. Intercept the study before
      // dispatch so a changed default can never enable a model or a sync.
      globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const req = new Request(...args)
        const url = new URL(req.url)
        if (!folderApi(url, req.method, sessionId)) return deny()
        if (req.method === 'PATCH') {
          const { module } = await req.clone().json() as { module: string }
          if (module !== 'papers' && module !== 'brainstorm') return deny()
        }
        if (url.pathname === '/api/research/brainstorm/runs' && req.method === 'POST') {
          phase = 'offline study'
          const input = runInput.parse(await req.clone().json())
          if (++studies !== 1 || input.model || input.chosen.online || input.chosen.github || input.materials.length ||
            input.budget.calls || input.budget.tokens || !input.paperOverview ||
            input.chosen.papers?.expectedPicks.length !== documents.length || input.question !== request.question) return deny()
        }
        req.headers.set('Origin', 'file://')
        req.headers.set('Sec-Fetch-Mode', 'cors')
        return handleResearchApi(req, url, url.pathname.slice(1).split('/'), { requestKind: 'local-trusted', localRenderer: true })
      }, globalThis.fetch) as typeof fetch
      phase = 'desktop client'
      const { mock } = await import('bun:test')
      mock.module(import.meta.resolve('../../../desktop/src/stores/serverConnectionStore.ts'), () => ({
        useServerConnectionStore: {
          getState: () => ({ activeMode: 'local', activeProfileId: 'isolated', switching: false }),
          subscribe: () => () => {},
        },
      }))
      mock.module(import.meta.resolve('../../../desktop/src/lib/desktopNotifications.ts'), () => ({ notifyDesktop: deny }))
      mock.module(import.meta.resolve('../../../desktop/src/i18n/index.ts'), () => ({ t: (key: keyof typeof zh) => zh[key] }))
      const { setBaseUrl, setAuthToken } = await import('../../../desktop/src/api/client')
      const { ResearchSession } = await import('../../../desktop/src/pages/research/assistant/run')
      setBaseUrl(local)
      setAuthToken(process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN!)
      Object.assign(globalThis, { window: Object.assign(new EventTarget(), { desktopHost, setTimeout, clearTimeout }) })
      const session = new ResearchSession(sessionId, deny)
      close = () => session.close()
      const updates: Progress[] = []
      phase = 'research request'
      await session.run(request, 'zh', undefined, update => {
        stages.push(update.stage)
        if (update.stage === 'ready') updates.push(update)
      })
      phase = 'research receipt'
      const ready = updates[0]
      const reading = ready?.paperReading
      const items = ready?.folder?.resources
      audit.matched = items?.map(({ name, matched }) => ({ name: name.split('/').at(-1), matched }))
      assert.ok(session.restricted && session.hasFolderSelection && scans === 1 && opened.size === expected.size &&
        items?.length === expected.size && items.every(row => row.matched.length) &&
        ready?.folder?.reading?.unavailable === 0 && !ready.folder.reading.unmatched &&
        ready.loaded?.readable === expected.size && reading?.papers.length === expected.size &&
        reading.queries?.length && !ready.error && !ready.model && !ready.recordError)
      // A verified overview can include both editions while a top-k text
      // search has silently covered only one. Report these independently.
      const matched = reading.papers.filter(row => row.items.length).length
      partial = matched !== expected.size
      audit.reading = { queries: reading.queries, incomplete: reading.incomplete,
        coverage: { status: partial ? 'partial' : 'covered', matched, expected: expected.size },
        papers: reading.papers.map(({ title, items: hits }, index) => {
          assert.ok(title === ready.loaded!.titles[index] && hits.every(hit => hit.page > 0 && hit.paragraph > 0))
          return { name: items[index]!.name.split('/').at(-1), passages: hits.length,
            locations: hits.map(({ page, paragraph, section, ocr }) => ({ page, paragraph, section, ocr })) }
        }) }
      assert.ok(matched)
      const result = ready.runs[0]?.view
      assert.ok(studies === 1 && ready.runs.length === 1 && session.client && !session.selection?.model &&
        result?.status === 'completed' && result.report?.evidence.length && result.usage.modelCalls === 0 &&
        result.usage.modelTokens === 0 && result.usage.networkRequests === 0)
      const { modelCalls, modelTokens, networkRequests } = result.usage
      audit.usage = { modelCalls, modelTokens, networkRequests }
      audit.brainstorm = { status: result.status, hypotheses: result.report.candidates.length, treeRecorded: !!session.treeIndex }
      phase = 'source verification'
      const grant = paperHost.sourceGrant(sessionId)
      assert.ok(grant && grant.expectedPicks.length === documents.length)
      const reader = await paperHost.access(sessionId, grant.revision, grant.signal)
      try {
        for (const row of result.report.evidence) {
          const { ref } = row
          const pick = grant.expectedPicks.find(item => item.sourceId === ref.sourceId && item.sourceRevision === ref.revision)
          assert.ok(pick && ref.kind === 'paper')
          const attachment = reader.store.require(pick.id, pick.revision).attachments.find(file =>
            file.sourceId === ref.sourceId && file.revision === ref.revision)
          const document = documents.find(([name, hash]) => name === attachment?.name && hash === attachment.fingerprint)
          const original = await session.client.verify(result.runId, row)
          const location = await resolveWithAnchor(reader, ref)
          assert.ok(document && original.quote === row.quote && location.status === 'verified' &&
            location.quote === row.quote && location.anchor.page > 0 && location.anchor.paragraph > 0)
          sources.push({ name: document[0], sha256: document[1], page: location.anchor.page,
            paragraph: location.anchor.paragraph, digest: ref.digest })
        }
      } finally { reader.store.close() }
      assert.equal(new Set(sources.map(row => row.name)).size, expected.size)
      phase = 'release'
      await session.close()
      released = grant.signal.aborted && !paperHost.sourceGrant(sessionId)
      assert.ok(released && !blocked)
    } finally {
      await close?.()
      await sessionService.deleteSession(sessionId, { prunePins: false })
      researchLifecycle.close?.()
      await migrationMaintenance.drain()
    }
    phase = 'finished'
  } catch {
    // No absolute paths, account state, source passages or raw errors.
  }
  return { ...audit, scans, opened: opened.size, studies, blocked, released,
    ...(phase === 'finished' && !blocked ? { status: partial ? 'partial' : 'passed' } : { status: 'failed', failedAt: phase }) }
}

export async function runAssistantFolder(documents: Documents) {
  assert.deepEqual(process.argv.slice(2), ['--local-folder'])
  const entry = join(import.meta.dir, 'assistantLive.ts')
  if (process.env.CLOUDSPIRE_FOLDER_CHILD === process.cwd()) {
    const home = process.cwd()
    assert.ok(home === process.env.CLOUDSPIRE_TEST_HOME && home === process.env.HOME)
    writeFileSync(join(home, 'result.json'), JSON.stringify(await worker(home, documents)), { flag: 'wx' })
    process.exit(0)
  }
  const { home, cleanup } = createStudySandbox()
  const started = Date.now()
  let result: Record<string, unknown>
  try {
    const env = createSandboxedTestEnvironment(home, {
      CLOUDSPIRE_FOLDER_CHILD: home, CLOUDSPIRE_LOCAL_ACCESS_TOKEN: randomUUID(),
      CLOUDSPIRE_SKIP_DOTENV: '1', BUN_CONFIG_AUTO_INSTALL: 'disable',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
    })
    const child = Bun.spawn([process.execPath, '--no-install', '--no-env-file', entry, '--local-folder'], {
      cwd: home, env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    const timer = setTimeout(() => child.kill(), 35_000)
    try {
      assert.equal(await child.exited, 0)
      result = JSON.parse(readFileSync(join(home, 'result.json'), 'utf8'))
    } finally { clearTimeout(timer) }
  } catch {
    result = { mode: 'local-folder', status: 'failed', failedAt: 'worker' }
  } finally { await cleanup(() => {}) }
  result.cleaned = !existsSync(home)
  if (!result.cleaned) Object.assign(result, { status: 'failed', failedAt: 'cleanup' })
  result.elapsedMs = Date.now() - started
  const dir = join(root, 'artifacts', 'research-live')
  mkdirSync(dir, { recursive: true })
  const name = 'paper-folder-' + started + '.json'
  writeFileSync(join(dir, name), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ ...result, evidence: 'artifacts/research-live/' + name }))
  process.exitCode = result.status === 'passed' ? 0 : result.status === 'partial' ? 2 : 1
}
