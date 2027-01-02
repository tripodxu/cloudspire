#!/usr/bin/env bun

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assistantFileName, verifyAssistantHistory } from './desktopAssistant'

const help = `Research desktop verification (from the integration root)
  bun --no-env-file scripts/quality-gate/research/desktop.ts --help
  bun --no-env-file scripts/quality-gate/research/desktop.ts --self-test
  bun --no-env-file scripts/quality-gate/research/desktop.ts --preview
  bun --no-env-file scripts/quality-gate/research/desktop.ts --trial
  bun --no-env-file scripts/quality-gate/research/desktop.ts --trial-paired
  bun --no-env-file scripts/quality-gate/research/desktop.ts --trial-draft
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-question
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-blocked
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-calculation
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-selection
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-folder
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-memory
  bun --no-env-file scripts/quality-gate/research/desktop.ts --assistant-compute
  bun --no-env-file scripts/quality-gate/research/desktop.ts --tree
  bun --no-env-file scripts/quality-gate/research/desktop.ts --full [--only permission|sources]
  bun --no-env-file scripts/quality-gate/research/desktop.ts --full --only appearance
No arguments only shows this text. --self-test parses fixture code without starting a server.
--preview opens no browser. Use the printed localhost URL and Ctrl+C to clean up.
--trial checks one synthetic 24-hour rainfall, missing-row correction, verification and in-memory export.
--trial-paired checks one synthetic UTF-8 TSV in a narrow Chinese dark-mode window.
--trial-draft uses a loopback proposal and critique, then starts a separate offline calculation.
--assistant checks local NetCDF, table headers, mixed data folder follow-ups, a header-only hypothesis and
  explicit testing against table rows and selected PDFs, a single-time difference, filtered changes, a common-sample
  forecast comparison with an inline report and in-memory Markdown export, PDF critique,
  tree exploration, resource reservation, joint paper and table follow-ups with the switch off, ordinary chat
  isolation and a narrow dark-mode reload of the saved tree without renewing paper access.
--assistant-question checks a single natural-language weather question, its automatic source candidates,
  a real CLI study plan and the matching receipt. The model and both public catalogues are offline fixtures.
--assistant-blocked checks a calculation request in an isolated project without CSV files. The real CLI
  must search the project, inspect the result and return a partial review with a blocked objective.
--assistant-calculation checks one real CLI computation on a synthetic CSV and an inconclusive review.
  The premature answer must stay hidden. No public search is allowed.
--assistant-selection checks a real CLI station and level filter on a synthetic CSV. Only reviewed
  row counts may appear on the plan. No public search is allowed.
--assistant-folder checks a local directory, a version-bound script excerpt and mixed sources via the main composer.
  It opens a printed cell on the original PDF page and cancels a selection review. Uses temporary fixtures,
  with no provider traffic or public services. Captures planning, inventory and reading.
--assistant-memory checks session memory in the sidebar before and after a visit to Scheduled, then disables it and reloads.
  Uses the local CLI with an unsent draft. No model requests, history grants or other research modules.
--assistant-compute uses the assistant path with an exported plan, Python 3.9+ offline replay and receipt import.
--tree checks a question-only project with parallel loopback investigators, reviews, a correction and a recheck.
--full uses installed agent-browser and a local Chromium browser, no downloads.
The integrated run clicks the ordinary Write permission and traces two local sources.
Only --full --only appearance starts the separate locale/theme/viewport and keyboard matrix.
No Windows build, real provider, GitHub credential, desktop notification or external link.
Original focused commands (separate isolated runs, never started by this launcher):
  bun --no-env-file run scripts/quality-gate/desktop-smoke/deterministic-cli.ts --research-context-only
  bun --no-env-file run scripts/quality-gate/desktop-smoke/deterministic-cli.ts --research-question-only
  bun --no-env-file run scripts/quality-gate/desktop-smoke/paper-library.ts
  bun --no-env-file run scripts/quality-gate/mock-llm/index.ts --only mock-github-review
  bun --no-env-file run check:desktop-ui-smoke`

type Mode = 'help' | 'self-test' | 'preview' | 'trial' | 'trial-paired' | 'trial-draft' | 'assistant' | 'assistant-question' | 'assistant-blocked' | 'assistant-calculation' | 'assistant-selection' | 'assistant-folder' | 'assistant-memory' | 'assistant-compute' | 'tree' | 'both' | 'permission' | 'sources' | 'appearance'
export function parse(args: string[]): Mode {
  if (!args.length || args.length === 1 && args[0] === '--help') return 'help'
  if (args.length === 1 && args[0] === '--self-test') return 'self-test'
  if (args.length === 1 && args[0] === '--preview') return 'preview'
  if (args.length === 1 && args[0] === '--trial') return 'trial'
  if (args.length === 1 && args[0] === '--trial-paired') return 'trial-paired'
  if (args.length === 1 && args[0] === '--trial-draft') return 'trial-draft'
  if (args.length === 1 && args[0] === '--assistant') return 'assistant'
  if (args.length === 1 && args[0] === '--assistant-question') return 'assistant-question'
  if (args.length === 1 && args[0] === '--assistant-blocked') return 'assistant-blocked'
  if (args.length === 1 && args[0] === '--assistant-calculation') return 'assistant-calculation'
  if (args.length === 1 && args[0] === '--assistant-selection') return 'assistant-selection'
  if (args.length === 1 && args[0] === '--assistant-folder') return 'assistant-folder'
  if (args.length === 1 && args[0] === '--assistant-memory') return 'assistant-memory'
  if (args.length === 1 && args[0] === '--assistant-compute') return 'assistant-compute'
  if (args.length === 1 && args[0] === '--tree') return 'tree'
  if (args.length === 1 && args[0] === '--full') return 'both'
  const scenario = args[2]
  if (args.length === 3 && args[0] === '--full' && args[1] === '--only' &&
      (scenario === 'permission' || scenario === 'sources' || scenario === 'appearance')) return scenario
  throw Error('Unknown arguments. Use --help. Specify one scenario or --full.')
}

const root = resolve(import.meta.dir, '../../..')
const desktop = join(root, 'desktop')

async function selfTest() {
  assert.equal(parse([]), 'help')
  assert.equal(parse(['--preview']), 'preview')
  assert.equal(parse(['--trial']), 'trial')
  assert.equal(parse(['--trial-paired']), 'trial-paired')
  assert.equal(parse(['--trial-draft']), 'trial-draft')
  assert.equal(parse(['--assistant']), 'assistant')
  assert.equal(parse(['--assistant-question']), 'assistant-question')
  assert.equal(parse(['--assistant-blocked']), 'assistant-blocked')
  assert.equal(parse(['--assistant-calculation']), 'assistant-calculation')
  assert.equal(parse(['--assistant-selection']), 'assistant-selection')
  assert.throws(() => parse(['--assistant-question', '--assistant-blocked']))
  assert.equal(parse(['--assistant-folder']), 'assistant-folder')
  assert.equal(parse(['--assistant-memory']), 'assistant-memory')
  assert.throws(() => parse(['--assistant-memory', '--assistant-question']))
  assert.throws(() => parse(['--assistant-folder', '--assistant-question']))
  assert.equal(parse(['--assistant-compute']), 'assistant-compute')
  assert.equal(parse(['--tree']), 'tree')
  assert.throws(() => parse(['--tree', '--assistant']))
  assert.throws(() => parse(['--assistant', '--full']))
  assert.throws(() => parse(['--full', '--only', 'trial']))
  assert.equal(parse(['--full']), 'both')
  for (const mode of ['permission', 'sources', 'appearance']) {
    assert.equal(parse(['--full', '--only', mode]), mode)
    assert.throws(() => parse(['--only', mode]))
  }
  assert.throws(() => parse(['--full', 'appearance']))
  assert.throws(() => parse(['--full', '--only', 'unknown']))
  assert.throws(() => parse(['--preview', '--full']))
  const { shell, viteSource, appearanceCases, viewports, appearanceSetup } = await import('./desktopShell')
  const page = shell(readFileSync(join(desktop, 'index.html'), 'utf8'), 'fixture-session', 'http://127.0.0.1:1', 'fixture-only')
  const script = page.split('<script type="module">').at(-1)?.split('</script>')[0]
  assert.ok(script && script.includes('fixture-session') && script.includes('fixture-only') && script.includes('await import'))
  const { formatDesktopVersion } = await import('../../../desktop/src/lib/formatDesktopVersion')
  const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { version: string }
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+].+)?$/)
  assert.ok(script.includes(`async getVersion() { return ${JSON.stringify(version)} }`),
    'The preview host must report the raw desktop/package.json version')
  assert.equal(formatDesktopVersion('1.0.1'), '1.01')
  assert.equal(formatDesktopVersion('1.0.2'), '1.0.2')
  assert.equal(formatDesktopVersion('1.0.3'), '1.021')
  assert.equal(formatDesktopVersion('1.0.10'), '1.0.10')
  const js = new Bun.Transpiler({ loader: 'js' })
  js.transformSync(script)
  const assistant = shell(readFileSync(join(desktop, 'index.html'), 'utf8'), 'fixture-session',
    'http://127.0.0.1:1', 'fixture-only', undefined, { path: join(root, assistantFileName), data: 'Zml4dHVyZQ==' })
  const withReader = assistant.split('<script type="module">').at(-1)?.split('</script>')[0]
  for (const reader of ['readResearchFile:', 'inspectResearchDataset:', 'readResearchTableHeader:', 'listResearchData:', 'listResearchPapers:']) {
    assert.ok(withReader?.includes(reader) && !script.includes(reader))
  }
  js.transformSync(withReader!)
  const { folderFiles } = await import('./desktopFolder')
  js.transformSync(folderFiles('/research-folder-' + crypto.randomUUID()))
  const { captureReport } = await import('./desktopTableReport')
  js.transformSync(captureReport('button'))
  js.transformSync(viteSource)
  const cases = await appearanceCases()
  assert.equal(cases.length, 10)
  assert.equal(new Set(cases.flatMap(c => viewports.map(({ width }) => [c.locale, c.theme, width].join('/')))).size, 20)
  for (const test of cases) {
    js.transformSync(appearanceSetup(test))
    assert.equal(new Set([test.labels.papers, test.labels.tracking, test.labels.brainstorm]).size, 3)
    for (const label of Object.values(test.labels)) assert.ok(label && !label.startsWith('research.'))
  }
  const ts = new Bun.Transpiler({ loader: 'ts' })
  for (const name of ['desktopTransport.ts', 'desktopScenario.ts', 'desktopTrial.ts', 'desktopAssistant.ts', 'desktopDraft.ts',
    'desktopTree.ts', 'desktopCompute.ts', 'desktopTableReport.ts', 'desktopQuestion.ts', 'desktopQuestionCli.ts',
    'desktopCalculation.ts', 'desktopSelection.ts', 'desktopMemory.ts']) {
    ts.transformSync(readFileSync(join(import.meta.dir, name), 'utf8'))
  }
  console.log(`PASS desktop ${version} (display ${formatDesktopVersion(version)}), argument gating, 20 appearance combinations, desktop entry and fixture syntax. No UI or server started.`)
}

export function installedBrowser() {
  const preferred = process.env.AGENT_BROWSER_EXECUTABLE_PATH
  return [
    preferred,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    Bun.which('chromium'), Bun.which('google-chrome'), Bun.which('chromium-browser'),
  ].find((file): file is string => !!file && existsSync(file))
}

async function run(scenario: Exclude<Mode, 'help' | 'self-test'>) {
  const mode = scenario === 'assistant-compute' ? 'assistant' : scenario
  const blocked = mode === 'assistant-blocked'
  const question = mode === 'assistant-question' || blocked ? await import('./desktopQuestion') : undefined
  const selection = mode === 'assistant-selection'
  const calculation = selection || mode === 'assistant-calculation'
  const folderMode = mode === 'assistant-folder' ? await import('./desktopFolder') : undefined
  const memory = mode === 'assistant-memory'
  const realCli = !!question || calculation || memory
  assert.equal(resolve(process.cwd()), root, 'Launch from the integration root')
  const { createOfflineTestEnvironment } = await import('../../pr/test-environment')
  const { applyUserStateGuard, createQualityGateSandbox, realUserConfigDir } = await import('../sandbox')
  const { getPort, pipeToFile, resolveAgentBrowserExecutable, stopDesktopSmokeProcess, waitForHttp } =
    await import('../desktop-smoke/execute')
  const { buildDesktopUiSmokePrompt, seedDesktopUiSmokeProvider } = await import('../desktop-smoke/deterministic')
  const { fixtureRuntime, head, release, installCommitGraphFixture } = await import('../../../src/server/services/research/github/github.fixture')
  const { createSyntheticPdf } = await import('../../../src/server/services/research/library/pdfFixture')
  const { paper, releaseBody, shell, viteSource } = await import('./desktopShell')
  assert.ok(existsSync(join(desktop, 'node_modules/vite/package.json')), 'Local desktop dependencies are missing')
  const executable = mode === 'preview' ? undefined : installedBrowser()
  if (mode !== 'preview' && (!executable || !resolveAgentBrowserExecutable())) {
    throw Error('Missing local browser or agent-browser. --preview needs neither.')
  }

  const id = crypto.randomUUID()
  const out = join(root, 'artifacts/desktop-ui-smoke/research-07', id)
  mkdirSync(out, { recursive: true })
  const sandbox = createQualityGateSandbox({
    label: 'research-ui', seedProviders: false, source: createOfflineTestEnvironment({}),
    sourceConfigDir: process.env.CLOUDSPIRE_TEST_HOME ? realUserConfigDir() : join(out, 'guard'),
    envOverrides: {
      CLAUDE_CLI_PATH: realCli ? join(import.meta.dir, 'desktopQuestionCli.ts') : join(root, 'src/server/__tests__/fixtures/mock-sdk-cli.ts'),
      ...(realCli && { CI: '', CLOUDSPIRE_SMOKE_QUESTION: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000' }),
      ...(folderMode && { CLOUDSPIRE_SMOKE_FOLDER: '1' }),
      ...((mode === 'assistant' || mode === 'tree' || folderMode) && { MOCK_SDK_PERSIST_TRANSCRIPT: '1' }),
      CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1', CLOUDSPIRE_SKIP_DOTENV: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
      BUN_CONFIG_AUTO_INSTALL: 'disable', NO_PROXY: 'localhost,127.0.0.1,::1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    },
  })
  const children: { child: Bun.Subprocess; log: string; name: string }[] = []
  const { state, runtime } = fixtureRuntime()
  if (mode === 'assistant') installCommitGraphFixture(state)
  if (question) state.override = question.repositoryResponse
  const model = mode === 'tree'
    ? (await import('./desktopTree')).treeProvider(phase => existsSync(join(out, 'tree-' + phase + '.png')))
    : mode === 'trial-draft' || mode === 'assistant'
      ? (await import('./desktopDraft')).draftProvider(mode === 'assistant' ? 'paper' : 'artifact') : undefined
  state.releases = [Object.assign(release(1), { body: releaseBody, target_commitish: head })]
  let folder: ReturnType<typeof import('./desktopFolder').createFolderProbe> | undefined
  let unexpectedCalls = 0
  const github = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      // Neither case allows GitHub. Count failed attempts without recording
      // draft text, headers or request paths.
      if (memory || calculation) {
        unexpectedCalls++
        return new Response(null, { status: 403 })
      }
      if (folder) return folder.receive(request)
      const url = new URL(request.url)
      if (model && request.method === 'POST') return model.respond(request)
      if (request.method !== 'GET' || request.headers.has('authorization')) return new Response(null, { status: 403 })
      return runtime.send('https://api.github.com' + url.pathname + url.search,
        { method: 'GET', headers: request.headers, redirect: 'manual' })
    },
  })
  const launch = (name: string, command: string[], cwd: string, env: Record<string, string>) => {
    const log = join(out, name + '.log')
    const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
    children.push({ child, name, log })
    void pipeToFile(child.stdout, log)
    void pipeToFile(child.stderr, log)
    return child
  }
  const stop = Promise.withResolvers<void>()
  const interrupt = () => stop.resolve()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  const started = Date.now()
  let failure: unknown
  let upstream: import('../mock-llm/server').MockLlmServer | undefined
  try {
    const project = join(sandbox.home, 'project')
    mkdirSync(project)
    const probe = selection ? (await import('./desktopSelection')).selectionProbe(project)
      : calculation ? (await import('./desktopCalculation')).calculationProbe(project) : undefined
    if (question || probe) upstream = (await import('../mock-llm/server')).startMockLlmServer(async request => {
      const reply = probe ? probe.reply(request) : question!.questionReply(request, blocked)
      // Do not race the renderer with a zero-latency scripted tool call.
      if (reply.kind === 'message' && reply.stopReason === 'tool_use') {
        const call = reply.content[0]
        const afterPlan = call?.type === 'tool_use' && (call.name === 'Glob' || call.name === 'Read')
        const screenshot = join(out, afterPlan ? 'question-receipt.png' : 'question-planning.png')
        const deadline = Date.now() + 12_000
        while (!existsSync(screenshot) && Date.now() < deadline) await Bun.sleep(50)
      }
      return reply
    })
    seedDesktopUiSmokeProvider(sandbox.configDir, upstream ? Number(new URL(upstream.url).port) : model || folderMode || memory ? github.port : undefined)
    if (mode === 'assistant' || mode === 'tree' || folderMode) {
      // The prewarmed mock SDK acknowledges "mock-opus". The composer's
      // disclosure and the actual research transport must select that same model.
      const file = join(sandbox.configDir, 'cloudspire', 'providers.json')
      const seed = JSON.parse(readFileSync(file, 'utf8')) as {
        activeId: string; providers: { id: string; models: Record<string, string> }[]
      }
      const active = seed.providers.find(provider => provider.id === seed.activeId)
      assert.ok(active && active.models.main === 'desktop-ui-smoke-model')
      for (const name of Object.keys(active.models)) active.models[name] = 'mock-opus'
      writeFileSync(file, JSON.stringify(seed) + '\n')
    }
    const pdf = mode === 'assistant' ? join(sandbox.home, assistantFileName) : join(project, 'alpha.pdf')
    const pages = mode === 'assistant' ? [['Methods', (await import('./desktopDraft')).draftExcerpt]]
      : [['Introduction', 'Source comparison.'], ['Methods', paper]]
    if (folderMode) {
      folder = folderMode.createFolderProbe(project, async () => {
        const deadline = Date.now() + 12_000
        while (!existsSync(join(out, 'folder-planning.png')) && Date.now() < deadline) await Bun.sleep(50)
        assert.ok(existsSync(join(out, 'folder-planning.png')))
      }, () => existsSync(join(out, 'folder-inventory.png')))
    } else if (mode !== 'tree' && !realCli) writeFileSync(pdf, createSyntheticPdf(pages, { title: 'Evidence fixture', author: 'Synthetic' }))
    const serverPort = await getPort()
    let uiPort = await getPort()
    while (uiPort === serverPort) uiPort = await getPort()
    const base = 'http://127.0.0.1:' + serverPort
    const origin = 'http://127.0.0.1:' + uiPort
    const page = '/research-' + id + '.html'
    const token = 'fixture-' + crypto.randomUUID()
    const server = launch('server', [process.execPath, '--no-env-file', '--preload',
      join(import.meta.dir, 'desktopTransport.ts'), 'src/server/index.ts', '--host', '127.0.0.1', '--port', String(serverPort)], root, {
      ...sandbox.env, SERVER_PORT: String(serverPort), CLOUDSPIRE_LOCAL_ACCESS_TOKEN: token,
      CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN: origin, CLOUDSPIRE_SMOKE_GITHUB: 'http://127.0.0.1:' + github.port,
    })
    const exited = (child: Bun.Subprocess, name: string) => child.exited.then(code => {
      throw Error(name + ' exited early (' + code + '). See ' + out)
    })
    await Promise.race([waitForHttp(base + '/health', 25_000), exited(server, 'server')])
    const session = await fetch(base + '/api/sessions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + token, Origin: 'file://', 'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json' },
      body: JSON.stringify({ workDir: project, permissionMode: 'default', agentProfile: 'standard' }),
    })
    assert.ok(session.ok, 'Session creation failed with ' + session.status)
    const { sessionId } = await session.json() as { sessionId: string }
    assert.match(sessionId, /^[a-f0-9-]{36}$/i)
    const entry = join(sandbox.home, 'fixture.html')
    writeFileSync(entry, shell(readFileSync(join(desktop, 'index.html'), 'utf8'), sessionId, base, token,
      mode === 'trial-paired' ? { locale: 'zh', theme: 'dark' } : mode === 'tree' ? { locale: 'zh', theme: 'white' } : undefined,
      mode === 'assistant' ? { path: pdf, data: readFileSync(pdf).toString('base64') }
        : folder && folderMode ? { folderBridge: folderMode.folderFiles(folder.route) } : undefined))
    const vite = launch('vite', ['node', '--input-type=module', '-e', viteSource], desktop, {
      ...sandbox.env, VITE_DESKTOP_SERVER_URL: base, SMOKE_HTML: entry, SMOKE_CACHE: join(sandbox.home, 'vite-cache'),
      SMOKE_PAGE: page, SMOKE_PORT: String(uiPort),
      ...(folder && { SMOKE_FOLDER_ROUTE: folder.route, SMOKE_FOLDER_HOST: 'http://127.0.0.1:' + github.port }),
    })
    const url = origin + page
    const failureWatch = Promise.race([exited(server, 'server'), exited(vite, 'vite')])
    await Promise.race([waitForHttp(url, 25_000), failureWatch])
    console.log('[research-ui] artifacts ' + out)
    if (mode === 'preview') {
      console.log('[research-ui] Preview ' + url)
      console.log('[research-ui] Synthetic PDF ' + pdf)
      console.log('[research-ui] Mock Write prompt ' + buildDesktopUiSmokePrompt(project).prompt)
      console.log('[research-ui] Press Ctrl+C to stop and delete the isolated profile.')
      const control = watch(out, (_, name) => {
        if (name === 'stop-preview') stop.resolve()
      })
      try { await Promise.race([stop.promise, failureWatch]) }
      finally { control.close() }
    } else {
      const flags = mode.startsWith('trial') || mode === 'assistant' || mode === 'tree' || realCli || folder ? ['--' + scenario] : ['--full', mode]
      const driver = launch('driver', [process.execPath, '--no-env-file', join(import.meta.dir, 'desktopScenario.ts'), ...flags], root, {
        ...sandbox.env, AGENT_BROWSER_EXECUTABLE_PATH: executable!, SMOKE_URL: url, SMOKE_API: base, SMOKE_SESSION: sessionId,
        SMOKE_TOKEN: token, SMOKE_OUT: out, SMOKE_PROJECT: project, SMOKE_PDF: pdf,
        ...(folder && { SMOKE_FOLDER_LINE: folder.line }),
      })
      const code = await Promise.race([driver.exited, failureWatch, stop.promise.then(() => -1)])
      assert.equal(code, 0, 'UI driver failed. See ' + out)
      if (model) writeFileSync(join(out, 'model-stages.json'), JSON.stringify(model.verifiedStages()) + '\n')
      if (mode === 'assistant' || mode === 'tree' || folder || memory) {
        const { sanitizePath } = await import('../../../src/utils/sessionStoragePortable')
        const transcript = join(sandbox.configDir, 'projects', sanitizePath(project), sessionId + '.jsonl')
        if (mode === 'assistant') verifyAssistantHistory(readFileSync(transcript, 'utf8'))
        else if (existsSync(transcript)) {
          const rows = readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
          assert.ok(!rows.some(row => row.type === 'user' || row.type === 'assistant'),
            'A local research turn reached the ordinary chat transcript')
        }
      }
      if (probe) {
        const label = selection ? 'selection' : 'calculation'
        assert.ok(upstream && existsSync(join(out, 'question-' + label + '.png')))
        assert.equal(unexpectedCalls + state.requests.length + upstream.searchRequests.length + upstream.imageRequests.length, 0)
        assert.ok(!existsSync(join(sandbox.home, 'question-network.log')), 'Unexpected public lookup')
        const checks = selection ? 'question-selection-checks.json' : 'calculation-checks.json'
        writeFileSync(join(out, checks), JSON.stringify(probe.verify(upstream.requests)) + '\n')
      } else if (memory) {
        assert.equal(unexpectedCalls, 0, 'Changing session memory reached the model or GitHub endpoint')
        assert.ok(!existsSync(join(sandbox.home, 'question-network.log')), 'Unexpected public lookup')
        assert.ok(existsSync(join(out, 'memory-reloaded.png')), 'Missing the final memory view')
      } else if (folder) {
        assert.equal(state.requests.length, 0)
        assert.ok(!existsSync(join(sandbox.home, 'folder-network.log')), 'Unexpected public fetch attempt')
        assert.ok(existsSync(join(out, 'folder-reading.png')))
        assert.ok(existsSync(join(out, 'folder-verified.png')))
        for (const name of ['folder-table', 'folder-cell-original', 'folder-selection-review', 'folder-verified-draft', 'folder-ended-draft']) {
          assert.ok(existsSync(join(out, name + '.png')), 'Missing ' + name)
        }
        const result = folder.verify()
        // Both imports and each local review re-read the original file.
        assert.ok(result.paperReads >= 6)
        writeFileSync(join(out, 'folder-checks.json'), JSON.stringify(result) + '\n')
      } else if (question && upstream) {
        const events = readFileSync(join(sandbox.home, 'question-network.log'), 'utf8').trim().split('\n')
        const result = question.verifyQuestion(upstream.requests.map(row => row.body), events, blocked)
        if (blocked) assert.ok(existsSync(join(out, 'question-blocked.png')), 'Missing blocked review screenshot')
        assert.equal(state.requests.length, 1, 'Expected one anonymous repository search and no subscriptions')
        const [search] = state.requests
        assert.ok(search && search.method === 'GET' && !search.auth && search.path.startsWith('/search/repositories?'))
        assert.equal(upstream.searchRequests.length + upstream.imageRequests.length, 0)
        writeFileSync(join(out, 'question-checks.json'), JSON.stringify(result) + '\n')
      } else if (mode === 'sources' || mode === 'both') {
        assert.ok(state.requests.some(r => r.path.includes('/releases')), 'Missing loopback release')
      } else if (mode === 'assistant') {
        // Sync also reads /commits. Require the pinned history page explicitly
        // so a stale copy of the local graph cannot satisfy the online check.
        assert.ok(state.requests.some(({ path }) => {
          const { pathname, searchParams } = new URL(path, 'https://api.github.com')
          return pathname === '/repos/lab/example/commits' && searchParams.get('sha') === head &&
            searchParams.get('per_page') === '40' && searchParams.get('page') === '1' && !searchParams.has('since')
        }), 'Missing explicit GitHub history page at the selected head')
        assert.ok(state.requests.every(r => r.method === 'GET' && !r.auth && r.path.startsWith('/repos/lab/example')),
          'The automatic flow must stay on the selected anonymous fixture')
      } else {
        assert.equal(state.requests.length, 0, 'Unexpected GitHub request without an enabled public source')
      }
    }
  } catch (error) {
    failure = error
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    for (const { child, name, log } of children.reverse()) {
      if (child.exitCode === null) await stopDesktopSmokeProcess(child, name, log)
    }
    github.stop(true)
    try {
      await upstream?.stop()
      const network = join(sandbox.home, 'question-network.log')
      if ((question || calculation) && existsSync(network)) {
        const events = readFileSync(network, 'utf8').trim().split('\n')
        writeFileSync(join(out, 'question-network.json'), JSON.stringify({
          paperLookups: events.filter(event => event === 'crossref').length,
          citationLookups: events.filter(event => event === 'citations').length,
          blockedRequests: events.filter(event => event === 'blocked').length,
        }) + '\n')
      }
      const status = failure ? 'failed' : mode === 'preview' ? 'preview-ended' : 'passed'
      const result = applyUserStateGuard({
        mode: scenario, status, error: failure ? String(failure) : undefined, ms: Date.now() - started, githubRequests: state.requests,
      }, sandbox, out)
      writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n')
      if (result.status === 'failed') throw Error(result.error + ' (artifacts ' + out + ')')
      console.log('[research-ui] ' + result.status + ' (' + result.ms + 'ms)')
    } finally { sandbox.cleanup() }
  }
}

if (import.meta.main) {
  const mode = parse(process.argv.slice(2))
  if (mode === 'help') console.log(help)
  else if (mode === 'self-test') await selfTest()
  else await run(mode)
}
