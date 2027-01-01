#!/usr/bin/env bun

// Standalone deterministic desktop smoke. Render the real app and use its
// authenticated local server with a fixture preload and isolated CLI or model.
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureLocaleLoaded, isLocaleLoaded, translate, type Locale } from '../../../desktop/src/i18n/catalog'
import { createSyntheticPdf } from '../../../src/server/services/research/library/pdfFixture'
import { applyUserStateGuard, createQualityGateSandbox } from '../sandbox'
import { startMockLlmServer } from '../mock-llm/server'
import { installedBrowser } from '../research/desktop'
import type { MockRequest } from '../mock-llm/scriptedModel'
import {
  buildDesktopUiSmokeBootstrap, describeDesktopUiSmokePrerequisites,
  DESKTOP_UI_SMOKE_ALLOW_SELECTOR, seedDesktopUiSmokeProvider,
} from './deterministic'
import {
  agentBrowserCommand, buildDesktopSmokeBrowserEnv, cleanupAgentBrowserSession, cleanupBrowserProfileProcesses,
  DESKTOP_SMOKE_COMPOSER_SELECTOR,
  getPort, launchSmokeBrowser, pipeToFile, removeDesktopSmokeTree, resolveDesktopViteExecutable,
  runLoggedCommand, stopDesktopSmokeProcess, waitForHttp,
} from './execute'

const root = process.cwd()
const out = join(root, 'artifacts', 'desktop-ui-smoke', 'papers')

function testShell(baseUrl: string, session: string, syntheticToken: string) {
  const html = readFileSync(join(root, 'desktop/index.html'), 'utf8')
  const entry = '<script type="module" src="/src/main.tsx"></script>'
  if (!html.includes(entry)) throw Error('Expected desktop entry')
  return html.replace(entry, `<script type="module">
    import { browserHost } from '/src/lib/desktopHost/browserHost.ts'
    // Ask Vite to discover the PDF worker before the run so a cold optimizer
    // cannot force a full-page reload while an annotation is being typed.
    import 'pdfjs-dist/legacy/build/pdf.worker.mjs?url'
    ${buildDesktopUiSmokeBootstrap(session)}
    const language = new URLSearchParams(location.search).get('fixtureLocale')
    if (['zh', 'zh-TW', 'jp', 'kr'].includes(language)) localStorage.setItem('cloudspire-locale', language)
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      runtime: {
        async getServerUrl() { return ${JSON.stringify(baseUrl)} },
        async getLocalAccessToken() { return ${JSON.stringify(syntheticToken)} },
      },
      serverProfiles: {
        ...browserHost.serverProfiles,
        async getState() { return { activeMode: 'local', activeProfileId: 'local', profiles: [], localSidecarRunning: true } },
      },
    }
    await import('/src/main.tsx')
  </script>`)
}

// Run the full composer → server → CLI → tool → permission card loop.
// Only the isolated provider fixture may be redirected to the local model.
function paperTurn(configDir: string) {
  const calls: Record<string, unknown>[] = []
  const main: MockRequest[] = []
  const upstream = startMockLlmServer(request => {
    const selected = request.tools?.some(tool => tool.name === 'ResearchLibrary')
    if (selected) main.push(request)
    const input = selected ? calls[main.length - 1] : undefined
    console.log('Loopback message', selected ? 'selected' : 'auxiliary', request.tools?.length ?? 0, input?.action ?? 'end')
    return input ? {
      kind: 'message', stopReason: 'tool_use',
      content: [{ type: 'tool_use', name: 'ResearchLibrary', id: 'paper_ui_' + main.length, input }],
    } : {
      kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: selected ? 'Selection checked.' : 'Local smoke' }],
    }
  })
  const path = join(configDir, 'cloudspire', 'providers.json')
  const fixture = JSON.parse(readFileSync(path, 'utf8'))
  const current = fixture.providers.find((p: { id: string }) => p.id === fixture.activeId)
  if (current?.baseUrl !== 'http://127.0.0.1:1') throw Error('Expected a fresh mock provider')
  current.baseUrl = upstream.url
  writeFileSync(path, JSON.stringify(fixture))
  return { upstream, main, calls }
}

// Only the optional --local-ocr run needs Poppler and Tesseract with English.
// Rasterize a known page, then embed only pixels, so PDF.js cannot find the
// expected words in a text layer, attachment metadata or hidden accessibility text.
async function syntheticScan() {
  const { execa } = await import('execa')
  const { deflateSync } = await import('node:zlib')
  const { buildPdf } = await import('../../../desktop/src/test/fixtures/pdf.js')
  const rasterizer = Bun.which('pdftoppm')
  if (!rasterizer) throw Error('The local OCR smoke requires pdftoppm on PATH')
  const input = createSyntheticPdf([[
    'Field methods', 'We measured rainfall in seven regions', 'The baseline uses monthly averages',
    'A separate sample was used for testing',
  ]], { lineStep: 28 })
  const { stdout } = await execa(rasterizer, ['-q', '-gray', '-scale-to', '1800', '-singlefile', '-'], {
    input, encoding: 'buffer', stripFinalNewline: false, timeout: 30_000, maxBuffer: 4_500_000, windowsHide: true,
  })
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\r?\n/.exec(Buffer.from(stdout.subarray(0, 128)).toString('latin1'))
  if (!header || header[0].length + Number(header[1]) * Number(header[2]) !== stdout.length) throw Error('Unexpected scan raster')
  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Scan 5 0 R >> >> /Contents 4 0 R >>',
    { dict: '', data: Buffer.from('q 612 0 0 792 0 0 cm /Scan Do Q') },
    {
      dict: `/Type /XObject /Subtype /Image /Width ${header[1]} /Height ${header[2]} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: deflateSync(stdout.subarray(header[0].length)),
    },
    // Same raster with a selectable footer. The number must not mask
    // missing text or be presented as an OCR transcription.
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Scan 5 0 R >> /Font << /F1 8 0 R >> >> /Contents 7 0 R >>',
    { dict: '', data: Buffer.from('q 612 0 0 792 0 0 cm /Scan Do Q BT /F1 12 Tf 298 25 Td (2) Tj ET') },
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ])
}

export async function exercisePaperLibrary() {
  const missing = describeDesktopUiSmokePrerequisites(root)
  if (missing) throw Error(missing)
  const started = Date.now()
  const large = process.argv.includes('--large-backup') || process.argv.includes('--large')
  const compiled = process.argv.includes('--compiled')
  const agentTurn = process.argv.includes('--agent-turn')
  const launch = compiled
    ? [(await import('../../../desktop/electron/services/sidecarManager')).resolveSidecarExecutable(join(root, 'desktop')), 'server', '--app-root', root]
    : [process.execPath, '--no-env-file', 'run', 'src/server/index.ts']
  if (compiled && !statSync(launch[0]!).isFile()) throw Error('Build the desktop sidecar first')
  const work = mkdtempSync(join(tmpdir(), 'desktop-paper-'))
  const profile = join(work, 'profile')
  const project = join(work, 'project')
  const pdf = join(project, 'sample.pdf')
  const serverPort = await getPort()
  const vitePort = await getPort()
  const session = 'paper-' + randomUUID().slice(0, 8)
  const origin = 'http://127.0.0.1:' + vitePort
  const base = 'http://127.0.0.1:' + serverPort
  const shell = 'paper-smoke-' + randomUUID() + '.html'
  const entry = join(root, 'desktop', shell)
  const second = 'restore-' + shell
  let restoreSession = ''
  let destination = ''
  const fake = 'local-fixture-' + randomUUID()
  const sandbox = createQualityGateSandbox({
    label: 'paper-smoke', seedProviders: false,
    sourceConfigDir: process.env.CLOUDSPIRE_TEST_HOME ? undefined : join(work, 'unused-user-config'),
    envOverrides: {
      ...(agentTurn ? {
        CI: '', CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
      } : { CLAUDE_CLI_PATH: join(root, 'src/server/__tests__/fixtures/mock-sdk-cli.ts') }),
      CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
      CLOUDSPIRE_LOCAL_ACCESS_TOKEN: fake, CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN: origin,
      SERVER_PORT: String(serverPort),
    },
  })
  seedDesktopUiSmokeProvider(sandbox.configDir)
  mkdirSync(out, { recursive: true })
  mkdirSync(project)
  writeFileSync(pdf, createSyntheticPdf([
    ['Abstract', 'A synthetic example.', 'We evaluate a method for evidence retriev-', 'al using printed pages.'],
    ['Methods', 'Compare the samples', 'A result on page two.'],
    ['References', ...Array.from({ length: 32 }, (_, i) => 'Synthetic 10.1234/source-' + i + '.'), 'Synthetic 10.1234/last-link.'],
    ['Supporting information', 'A withheld measurement changed the interpretation.'],
  ], { title: 'Evidence fixture', author: 'A. Example', lineStep: 14 }))
  const saved = readFileSync(pdf)
  const external = join(project, 'linked.pdf')
  const reference = createSyntheticPdf([['Methods', 'A linked project file.']], { title: 'Second fixture' })
  writeFileSync(external, reference)
  const log = join(out, 'browser.log')
  const serverLog = join(out, 'server.log')
  const viteLog = join(out, 'vite.log')
  const executable = installedBrowser()
  const debugPort = executable ? await getPort() : undefined
  const browser = {
    ...buildDesktopSmokeBrowserEnv(session, profile),
    AGENT_BROWSER_SOCKET_DIR: join(work, '.agent-browser'),
    AGENT_BROWSER_CONFIG: join(work, 'browser-config.json'),
  }
  mkdirSync(profile)
  mkdirSync(browser.AGENT_BROWSER_SOCKET_DIR)
  writeFileSync(browser.AGENT_BROWSER_CONFIG, '{}')
  if (process.platform === 'win32') {
    for (const name of ['Local', 'Roaming']) mkdirSync(join(sandbox.home, 'AppData', name), { recursive: true })
  }
  const command = (args: string[]) => agentBrowserCommand(debugPort ? ['--cdp', String(debugPort), ...args] : args)
  const step = (args: string[], allowFailure = false) => runLoggedCommand(command(args), {
    cwd: root, logPath: log, maxLogChars: 8000, allowFailure, timeoutMs: 55000,
    env: { ...browser, AGENT_BROWSER_DOWNLOAD_PATH: work, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1,localhost', AGENT_BROWSER_DEFAULT_TIMEOUT: '16000' },
  })
  const evaluate = (expression: string) => step(['eval', expression])
  const shot = (name: string) => step(['screenshot', join(out, name + '.png')])
  // Use accessible control labels for real input. A few actions are repeated
  // on every passage, so scope those explicitly to the visible source text.
  const wait = async (expression: string) => {
    const command = ['wait', '--fn', expression]
    const result = await step(command, true)
    if (!result.exitCode) return
    // Only retry a read-only assertion after a dropped automation socket.
    // Never repeat a click or an upload, or ignore a failed UI assertion.
    const output = result.stdout + result.stderr
    if (/os error 100(54|60)|unexpected EOF|invalid response: EOF/i.test(output)) await step(command)
    else throw Error('Browser assertion failed: ' + expression)
  }
  const button = (name: string, rootSelector = 'body') =>
    `[...document.querySelectorAll(${JSON.stringify(rootSelector + ' button')})].find(b=>b.getClientRects().length && !b.disabled && (b.getAttribute('aria-label') ?? b.innerText.trim())===${JSON.stringify(name)})`
  const click = async (name: string, rootSelector = 'body') => {
    const find = button(name, rootSelector)
    await wait('!!' + find)
    await evaluate(find + '.click()')
  }
  const library = (locale: Locale = 'en') => 'section[aria-label=' + JSON.stringify(translate(locale, 'research.library.title')) + ']'
  const openLibrary = async (locale: Locale = 'en') => {
    const tools = '.workspace-tools [role="group"][aria-label=' +
      JSON.stringify(translate(locale, 'research.workspace.title')) + ']'
    await click(translate(locale, 'research.library.title'), tools)
  }
  const closedLibrary = (locale: Locale = 'en') => wait('!!' + button(translate(locale, 'research.library.enable'), library(locale)))
  const enableLibrary = async (owner: string, locale: Locale = 'en') => {
    // A sidebar can be ready before the restored project. Never open the
    // first available project by accident when several sessions are present.
    const picker = 'document.querySelector(' + JSON.stringify(library(locale) + ' select') + ')'
    await wait(picker + '?.value === ' + JSON.stringify(owner))
    await click(translate(locale, 'research.library.enable'), library(locale))
  }
  const closeLibrary = async (locale: Locale = 'en') => {
    await click(translate(locale, 'research.library.disable'), library(locale))
    await closedLibrary(locale)
  }
  const tab = (name: string, locale: Locale = 'en') => click(name, library(locale) + ' [role="radiogroup"]')
  const selectRead = (locale: Locale = 'en') => tab(translate(locale, 'research.library.selectRead'), locale)
  const readerSearch = (locale: Locale = 'en') =>
    library(locale) + ' input[type="search"][aria-label=' + JSON.stringify(translate(locale, 'research.library.reader.query')) + ']'
  const catalogEntry = (title: string, locale: Locale = 'en') =>
    'document.querySelector(' + JSON.stringify(library(locale) + ' li button[title=' + JSON.stringify(title) + ']') + ')'
  const openPaper = async (title: string, locale: Locale = 'en') => {
    const entry = catalogEntry(title, locale)
    await wait('!!' + entry + '?.getClientRects().length')
    await evaluate(entry + '.focus()')
    await step(['press', 'Enter'])
    await wait(entry + '?.getAttribute("aria-current") === "true" && document.querySelector(' +
      JSON.stringify(library(locale) + ' h2[title=' + JSON.stringify(title) + ']') + ')?.getClientRects().length > 0')
  }
  const passageAction = async (text: string, name: string) => {
    const passage = `[...document.querySelectorAll('article [data-paper-quote]')].find(q=>q.textContent.includes(${JSON.stringify(text)}))?.closest('article')`
    const action = `[...(${passage}?.querySelectorAll('button') ?? [])].find(b=>!b.disabled && b.innerText.trim()===${JSON.stringify(name)})`
    await wait('!!' + action)
    await evaluate(action + '.click()')
  }
  console.log('Desktop smoke server', compiled ? 'compiled' : 'source')
  const turn = agentTurn ? paperTurn(sandbox.configDir) : undefined
  const server = Bun.spawn([...launch, '--host', '127.0.0.1', '--port', String(serverPort)], {
    cwd: root, stdout: 'pipe', stderr: 'pipe', env: sandbox.env,
  })
  void pipeToFile(server.stdout, serverLog)
  void pipeToFile(server.stderr, serverLog)
  const vite = Bun.spawn([resolveDesktopViteExecutable(root)!, '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    cwd: join(root, 'desktop'), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, VITE_DESKTOP_SERVER_URL: base },
  })
  void pipeToFile(vite.stdout, viteLog)
  void pipeToFile(vite.stderr, viteLog)
  let created = false
  let alternate = false
  let opened = false
  let chromium: ReturnType<typeof launchSmokeBrowser> | undefined
  try {
    await waitForHttp(base + '/health', 45000)
    const headers = { Authorization: 'Bearer ' + fake, Origin: 'file://', 'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json' }
    const response = await fetch(base + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ workDir: project }) })
    if (!response.ok) throw Error('Session creation failed ' + response.status)
    const { sessionId } = await response.json() as { sessionId: string }
    writeFileSync(entry, testShell(base, sessionId, fake), { flag: 'wx' })
    created = true
    if (large) {
      const workDir = join(work, 'restore')
      mkdirSync(workDir)
      writeFileSync(join(workDir, 'wrong.pdf'), saved)
      writeFileSync(join(workDir, 'moved.pdf'), reference)
      const restore = await fetch(base + '/api/sessions', { method: 'POST', headers, body: JSON.stringify({ workDir }) })
      if (!restore.ok) throw Error('Second project unavailable')
      const other = await restore.json() as { sessionId: string }
      restoreSession = other.sessionId
      writeFileSync(join(root, 'desktop', second), testShell(base, other.sessionId, fake), { flag: 'wx' })
      alternate = true
    }
    const url = origin + '/' + shell
    await waitForHttp(url, 45000)
    if (executable && debugPort) {
      chromium = launchSmokeBrowser(executable, profile, debugPort, root, log, sandbox.env)
      await waitForHttp('http://127.0.0.1:' + debugPort + '/json/version', 20_000)
      if (!statSync(join(profile, 'Default')).isDirectory()) throw Error('Expected a disposable browser profile')
    }
    await step(['open', url])
    opened = true
    await step(['set', 'viewport', '1440', '960'])
    // Wait for the originating project before opening its workspace tools.
    await wait("document.readyState === 'complete' && !!document.querySelector('[data-composer-editor]') && " +
      "document.body.innerText.includes('project')")
    await openLibrary()
    await closedLibrary()
    await shot('closed')
    await enableLibrary(sessionId)
    await wait("document.body.innerText.includes('Your library is empty')")
    await click('Import')
    await step(['upload', '[role="dialog"] input[type="file"]', pdf])
    const layout = `[...document.querySelectorAll('[role="dialog"] label')].find(label=>
      label.innerText.includes('Detect columns and tables'))?.querySelector('input')`
    await wait(layout + '?.checked === false')
    await evaluate(layout + '.click()')
    await click('Import', '[role="dialog"]')
    await wait("document.querySelector('[role=dialog]')?.innerText.includes('Added 1 · Updated 0 · Unchanged 0')")
    await click('Close', '[role="dialog"]')
    await openPaper('Evidence fixture')
    await selectRead()
    await wait("document.body.innerText.includes('Compare the samples')")
    await shot('reading')
    const sections = library() + ' select[aria-label="Section"]'
    await wait('!!document.querySelector(' + JSON.stringify(sections + ' option[value="appendix"]') + ')')
    await step(['select', sections, 'appendix'])
    await click('Apply', library())
    const extra = 'A withheld measurement changed the interpretation.'
    await wait("document.body.innerText.includes('Appendix and supplementary material') && " +
      "document.body.innerText.includes(" + JSON.stringify(extra) + ") && !document.body.innerText.includes('Compare the samples')")
    await shot('appendix')
    await passageAction(extra, 'Check original page')
    await wait(`document.querySelector('[role="dialog"] input')?.value === '4' &&
      document.querySelector('[role="dialog"] blockquote')?.innerText === ${JSON.stringify(extra)} &&
      !!document.querySelector('[role="dialog"] canvas') && !!document.querySelector('[role="dialog"] svg[viewBox] rect')`)
    await shot('appendix-original')
    await step(['press', 'Escape'])
    await click('Clear filters', library() + ' form[role="search"]')
    await wait("document.body.innerText.includes('Compare the samples')")
    await step(['fill', readerSearch(), 'evidence retrieval'])
    await step(['press', 'Enter'])
    const wrapped = JSON.stringify('evidence retriev-\nal')
    await wait(`document.querySelector('article mark')?.textContent === ${wrapped}`)
    await passageAction('evidence retriev-\nal', 'Check original page')
    await wait(`document.querySelector('[role="dialog"] input')?.value === '1'
      && document.querySelector('[role="dialog"] blockquote')?.textContent.includes(${wrapped})
      && document.querySelectorAll('[role="dialog"] svg[viewBox] rect').length === 2`)
    await shot('wrapped')
    await step(['press', 'Escape'])
    await click('Clear filters', library() + ' form[role="search"]')
    await wait("document.body.innerText.includes('Compare the samples')")
    await passageAction('Compare the samples', 'Check original page')
    await wait(`!!document.querySelector('[role="dialog"] canvas') && !!document.querySelector('[role="dialog"] svg[viewBox] rect')`)
    await wait(`document.querySelector('[role="dialog"] input')?.value === '2' && document.querySelector('[role="dialog"] blockquote')?.innerText === 'Compare the samples'`)
    await step(['wait', '600'])
    await shot('page-2')
    await step(['press', 'Escape'])
    await passageAction('Compare the samples', 'Annotate paragraph')
    await step(['fill', 'section[aria-label="Research library"] textarea', 'A note from the original page'])
    await click('Save note')
    await wait("document.body.innerText.includes('Notes (1)')")
    await selectRead()
    await wait("!!document.querySelector('article [data-paper-quote]')")
    await click('Import')
    await click('Project path', '[role="dialog"]')
    await step(['fill', '[role="dialog"] input[autocomplete="off"]', 'linked.pdf'])
    await click('Import', '[role="dialog"]')
    await wait("document.querySelector('[role=dialog]')?.innerText.includes('Added 1 · Updated 0 · Unchanged 0')")
    await click('Close', '[role="dialog"]')
    await openPaper('Second fixture')
    await selectRead()
    await wait("document.body.innerText.includes('A linked project file.') && document.body.innerText.includes('2 selected')")
    await click('Compare')
    await wait("document.querySelector('[role=dialog]')?.innerText.includes('Evidence fixture') && document.querySelector('[role=dialog]')?.innerText.includes('Second fixture')")
    await shot('comparison')
    await click('Citations', '[role="dialog"]')
    const network = "document.querySelector('[role=dialog]')?.innerText"
    await wait(network + ".includes('10.1234/source-31') && !" + network + ".includes('10.1234/last-link')")
    await click('Next page', '[role="dialog"]')
    await wait(network + ".includes('10.1234/last-link') && !" + network + ".includes('10.1234/source-31')")
    await shot('citation-page')
    await click('Verify on page', '[role="dialog"]')
    await wait("document.querySelector('[role=dialog] input')?.value === '3' && " +
      "document.querySelector('[role=dialog] blockquote')?.textContent.includes('10.1234/last-link') && " +
      "!!document.querySelector('[role=dialog] svg[viewBox] rect')")
    await shot('citation-original')
    await step(['press', 'Escape'])
    await wait(network + ".includes('10.1234/last-link')")
    await click('Previous page', '[role="dialog"]')
    await wait(network + ".includes('10.1234/source-31')")
    await step(['press', 'Escape'])
    await click('Chat with selection')
    await wait("document.querySelector('[role=dialog]')?.innerText.includes('linked.pdf') && document.querySelector('[role=dialog]')?.innerText.includes('sample.pdf')")
    await shot('consent')
    await click('Allow and open new chat', '[role="dialog"]')
    await wait("!document.querySelector('section[aria-label=\"Research library\"]') && !!document.querySelector('[data-composer-editor]')")
    const selectionUrl = base + '/api/research/selection/' + sessionId
    const linked = await (await fetch(selectionUrl, { headers })).json() as {
      chatId?: string; moduleRevisions: { papers: string }; picks?: { sourceId: string; id: string; revision: string }[]
    }
    if (!linked.chatId || linked.picks?.length !== 2) throw Error('No linked chat')
    const note = 'Recheck both samples.'
    if (turn) {
      const [first, secondPaper] = linked.picks
      if (!first || !secondPaper || turn.upstream.requests.length) throw Error('Unexpected automatic model turn')
      const selectedUrl = base + '/api/research/papers/' + secondPaper.id + '?sessionId=' + sessionId +
        '&revision=' + encodeURIComponent(linked.moduleRevisions.papers)
      const notes = async () => {
        const response = await fetch(selectedUrl, { headers })
        if (!response.ok) throw Error('Could not verify paper after tool use')
        return (await response.json() as { notes: { text: string; author: string }[] }).notes
      }
      turn.calls.push(
        { action: 'catalog' },
        { action: 'read', sourceId: first.sourceId, page: 2 },
        { action: 'note', id: secondPaper.id, expectedRevision: secondPaper.revision, kind: 'note', text: note },
      )
      const prompt = 'Read page two and ask me about saving a comparison note on the second paper.'
      await step(['type', DESKTOP_SMOKE_COMPOSER_SELECTOR, prompt])
      // A paper-scoped chat exposes Send, not the normal project Run action.
      const send = 'button[aria-label=' + JSON.stringify(translate('en', 'common.send')) + ']'
      await wait(`document.querySelector(${JSON.stringify(DESKTOP_SMOKE_COMPOSER_SELECTOR)})?.textContent?.trim() === ${JSON.stringify(prompt)}
        && [...document.querySelectorAll(${JSON.stringify(send)})]
          .some(button => button.getClientRects().length && !button.disabled)`)
      if (turn.upstream.requests.length) throw Error('Model request before the user submitted a message')
      await step(['click', send])
      await wait('!!document.querySelector(' + JSON.stringify(DESKTOP_UI_SMOKE_ALLOW_SELECTOR) + ')')
      if ((await notes()).length) throw Error('Wrote note before permission')
      await shot('agent-approval')
      await step(['click', DESKTOP_UI_SMOKE_ALLOW_SELECTOR])
      await wait("document.body.innerText.includes('Selection checked.')")
      const after = await notes()
      if (after.length !== 1 || after[0]!.author !== 'agent' || after[0]!.text !== note) throw Error('Missing approved note')
      if (turn.main.length !== 4 || turn.main.some(request => request.tools?.length !== 1)) throw Error('Unexpected tool pool')
      const messages = JSON.stringify(turn.main.at(-1)!.messages)
      if (!messages.includes('Compare the samples') || !messages.includes('noteId') || messages.includes(fake)) {
        throw Error('Tool round-trip mismatch')
      }
      console.log('Desktop approved paper note', turn.main.length, 'selected model requests,', turn.upstream.requests.length, 'total')
      await shot('agent-result')
    }
    // Linked chats have no project toolbar. Return via the existing library tab.
    const papersTab = '[data-testid="tab-bar"] .tab-strip-item:has([data-tab-type-icon="papers"])'
    await step(['click', papersTab])
    await wait("document.body.innerText.includes('Return to chat')")
    await closeLibrary()
    const control = await fetch(base + '/api/research/selection/' + sessionId, { headers })
    const state = await control.json() as { selection?: { papers: boolean } }
    if (!control.ok || state.selection?.papers !== false) throw Error('Selection not revoked')
    if (!readFileSync(pdf).equals(saved) || !readFileSync(external).equals(reference)) throw Error('Original changed')
    await enableLibrary(sessionId)
    await wait("document.body.innerText.includes('Second fixture')")
    const reopened = await (await fetch(selectionUrl, { headers })).json() as { selection?: { papers?: boolean } }
    if (!reopened.selection?.papers) throw Error('No live grant before reload')
    if (large) {
      const extra = ['alpha', 'beta'].map(label => {
        const path = join(project, label + '.pdf')
        writeFileSync(path, createSyntheticPdf([['Methods', 'Test ' + label]], {
          title: 'Large ' + label, paddingBytes: 19 * 1024 ** 2,
        }))
        return path
      })
      await click('Import')
      await step(['upload', '[role="dialog"] input[type="file"]', ...extra])
      await click('Import', '[role="dialog"]')
      await wait("document.body.innerText.includes('Processed 2 of 2')")
      await click('Close', '[role="dialog"]')
      await wait("document.body.innerText.includes('Large alpha') && document.body.innerText.includes('Large beta')")
      await click('Export, backup and index')
      await wait("document.querySelector('[role=dialog]')?.innerText.includes('Download backup')")
      await evaluate("[...document.querySelectorAll('[role=dialog] button')].find(b => b.innerText.trim() === 'Download backup').id='test-backup'")
      await step(['click', '#test-backup'])
      await wait("document.body.innerText.includes('Backup download started.')")
      const until = Date.now() + 30_000
      while (!destination && Date.now() < until) {
        const downloaded = readdirSync(work).find(name => /^paper-library-\d+-\d+-\d+\.jsonl$/.test(name))
        if (downloaded) destination = join(work, downloaded)
        else await Bun.sleep(100)
      }
      if (!destination) throw Error('No downloaded backup in fixture directory: ' + readdirSync(work).join(' '))
      const size = statSync(destination).size
      if (size < 48 * 1024 ** 2) throw Error('Expected multi-part archive')
      console.log('Large backup downloaded', size, 'bytes')
      await step(['press', 'Escape'])
    }
    await step(['reload'])
    await wait("!!document.querySelector('[data-testid=sidebar-primary-nav]')")
    const afterReload = await (await fetch(selectionUrl, { headers })).json() as { selection?: { papers?: boolean } }
    if (afterReload.selection?.papers !== false) throw Error('Reload did not revoke')
    if (large) {
      await evaluate("void setTimeout(() => location.assign('/" + second + "'), 0)")
      await wait("location.pathname === '/" + second + "' && !!document.querySelector('[data-composer-editor]') && document.body.innerText.includes('restore')")
      await openLibrary()
      await enableLibrary(restoreSession)
      await wait("document.body.innerText.includes('Your library is empty')")
      await click('Export, backup and index')
      await step(['upload', '[role="dialog"] input[type="file"]', destination])
      await click('Restore into empty library', '[role="dialog"]')
      await wait("document.body.innerText.includes('Records restored · 4. Linked files to reconnect · 1')")
      await shot('restored')
      await step(['press', 'Escape'])
      await wait("document.body.innerText.includes('Large alpha') && document.body.innerText.includes('Large beta')")
      await openPaper('Evidence fixture')
      await tab('Notes (1)')
      await wait("document.body.innerText.includes('A note from the original page')")
      await click('Background · Select this PDF and verify on page')
      await wait(`document.querySelector('[role="dialog"] input')?.value === '2' && document.querySelector('[role="dialog"] blockquote')?.innerText === 'Compare the samples'`)
      await wait(`!!document.querySelector('[role="dialog"] canvas') && !!document.querySelector('[role="dialog"] svg[viewBox] rect')`)
      await shot('restored-evidence')
      await step(['press', 'Escape'])
      // The restored link must stay unreadable until the user supplies the
      // exact original. Reuse a different filename in the second project.
      await openPaper('Second fixture')
      await click('Reconnect this PDF')
      await step(['fill', '[role="dialog"] input[autocomplete="off"]', 'wrong.pdf'])
      await click('Reconnect this PDF', '[role="dialog"]')
      await wait("document.querySelector('[role=dialog]')?.innerText.includes('The file or revision could not be matched.')")
      await click('Edit input', '[role="dialog"]')
      await step(['fill', '[role="dialog"] input[autocomplete="off"]', 'moved.pdf'])
      await click('Reconnect this PDF', '[role="dialog"]')
      await wait("document.querySelector('[role=dialog]')?.innerText.includes('Updated 1')")
      await click('Close', '[role="dialog"]')
      await wait("document.body.innerText.includes('moved.pdf') && !document.body.innerText.includes('Reconnect this PDF')")
      await selectRead()
      await wait("document.body.innerText.includes('A linked project file.') && document.body.innerText.includes('2 selected')")
      await shot('reconnected')
      if (turn) {
        const selector = 'section[aria-label="Research library"] li textarea'
        const editor = 'document.querySelector(' + JSON.stringify(selector) + ')'
        const edited = 'Recheck both samples after reading the methods.'
        await tab('Notes (1)')
        await click('Edit note')
        await wait(editor + '?.value === ' + JSON.stringify(note))
        await step(['fill', selector, 'Cancel this edit'])
        await step(['press', 'Escape'])
        await wait('!' + editor + ' && document.body.innerText.includes(' + JSON.stringify(note) + ')')
        await click('Edit note')
        await step(['fill', selector, edited])
        await step(['press', 'Control+Enter'])
        await wait("document.body.innerText.includes('1 selected') && !" + editor)
        await tab('Notes (1)')
        await wait("[...document.querySelectorAll('section li')].some(li=>li.innerText.includes('Agent') && " +
          "li.innerText.includes('Edited by you on') && li.innerText.includes(" + JSON.stringify(edited) + '))')
        await shot('edited-note')
        const pick = 'input[aria-label="Select Second fixture"]'
        await wait('document.querySelector(' + JSON.stringify(pick) + ')?.checked === false')
        await step(['click', pick])
      }
      await wait("document.body.innerText.includes('2 selected')")
      await click('Organize selection')
      await wait(`document.querySelector('[role="dialog"]')?.innerText.includes('moved.pdf')
        && document.querySelector('[role="dialog"]')?.innerText.includes('sample.pdf')`)
      await step(['find', 'label', 'Tags', 'fill', 'Review batch', '--exact'])
      await shot('organize')
      await click('Apply changes', '[role="dialog"]')
      await wait("!document.querySelector('[role=dialog]') && document.body.innerText.includes('Review batch')")
      await wait("!document.body.innerText.includes('Organize selection')")
      await openPaper('Evidence fixture')
      await wait("document.body.innerText.includes('sample.pdf') && document.body.innerText.includes('Review batch')")
      // The search session is bound to both the current PDF and the whole
      // checked set. Changing another pick must retire page two's cursor.
      await selectRead()
      await wait("document.body.innerText.includes('Compare the samples')")
      await step(['fill', readerSearch(), 'source-'])
      await step(['press', 'Enter'])
      const firstHit = "document.querySelector('article [data-paper-quote]')?.textContent"
      await wait(firstHit + "?.includes('10.1234/source-0.') && document.querySelectorAll('article mark').length === 6")
      await click('Next', 'section[aria-label="Research library"]')
      await wait(firstHit + "?.includes('10.1234/source-6.')")
      await step(['click', 'input[aria-label="Select Second fixture"]'])
      await wait(firstHit + "?.includes('10.1234/source-0.') && document.body.innerText.includes('2 selected')")
      await wait("document.querySelectorAll('article mark').length === 6 && !document.body.innerText.includes('A linked project file.')")
      await shot('reading-new-selection')
      console.log('Selected reader starts from the first verified result after selection changes')
      if (!readFileSync(join(work, 'restore', 'moved.pdf')).equals(reference) ||
        !readFileSync(join(work, 'restore', 'wrong.pdf')).equals(saved)) throw Error('Restored original changed')
      await closeLibrary()
    }
    if (process.argv.includes('--local-ocr')) {
      const scan = join(work, 'scan.pdf')
      writeFileSync(scan, await syntheticScan())
      if (!large) await openLibrary()
      await enableLibrary(large ? restoreSession : sessionId)
      await click('Import')
      await step(['upload', '[role="dialog"] input[type="file"]', scan])
      const option = `[...document.querySelectorAll('[role="dialog"] label')].find(label=>
        label.innerText.includes('Run local OCR on pages missing body text'))?.querySelector('input')`
      await wait(option + '?.disabled === false')
      await wait(option + '?.checked === false')
      await click('Import', '[role="dialog"]')
      await wait("document.body.innerText.includes('Partial text')")
      await click('Close', '[role="dialog"]')
      await wait("document.body.innerText.includes('Some pages yielded no body text or only a page number.')")
      await shot('scan-missing')
      await click('Parse again')
      await wait(option + '?.disabled === false')
      await wait(option + '?.checked === false')
      await evaluate(option + '.click()')
      await click('Parse again', '[role="dialog"]')
      await wait("document.body.innerText.includes('Check OCR text against the scan.')")
      await selectRead()
      const line = "[...document.querySelectorAll('article')].find(a=>a.innerText.includes('rainfall in seven regions'))"
      await wait(line + "?.innerText.includes('OCR · check original')")
      await wait(line + "?.innerText.includes('Lowest word confidence')")
      await wait("[...document.querySelectorAll('article')].filter(a=>a.innerText.includes('rainfall in seven regions')).length === 2")
      await wait("[...document.querySelectorAll('article')].some(a=>a.querySelector('[data-paper-quote]')?.textContent==='2' && !a.innerText.includes('OCR · check original'))")
      await passageAction('rainfall in seven regions', 'Check original page')
      await wait(`!!document.querySelector('[role="dialog"] canvas') && !!document.querySelector('[role="dialog"] svg[viewBox] rect')`)
      await wait(`document.querySelector('[role="dialog"] blockquote')?.innerText.includes('rainfall in seven regions')`)
      await wait(`document.querySelector('[role="dialog"]')?.innerText.includes('OCR · check original')
        && document.querySelector('[role="dialog"]')?.innerText.includes('Lowest word confidence')
        && !document.querySelector('[role="dialog"]')?.innerText.includes('Text verified')`)
      await shot('scan-ocr')
      await step(['press', 'Escape'])
      await closeLibrary()
      console.log('Opt-in local scan, OCR words and original page passed')
    }
    if (process.argv.includes('--locales')) {
      const initialRequests = turn?.upstream.requests.length
      await step(['set', 'viewport', '1240', '840'])
      for (const locale of ['zh', 'zh-TW', 'jp', 'kr'] as const) {
        await ensureLocaleLoaded(locale)
        if (!isLocaleLoaded(locale)) throw Error('Unavailable locale ' + locale)
        await step(['open', url + '?fixtureLocale=' + locale])
        await wait("document.readyState === 'complete' && !!document.querySelector('[data-composer-editor]')")
        await openLibrary(locale)
        await enableLibrary(sessionId, locale)
        const entry = catalogEntry('Evidence fixture', locale)
        await wait('!!' + entry)
        const searchName = JSON.stringify(translate(locale, 'research.library.search'))
        const textOption = JSON.stringify(translate(locale, 'research.library.fullText'))
        const pageHint = JSON.stringify(translate(locale, 'research.library.matchPage', { page: 2 }))
        const toggle = "[...document.querySelectorAll('label')].find(label=>label.innerText.trim()===" + textOption + ")?.querySelector('input')"
        await step(['fill', library(locale) + ' input[type="search"][aria-label=' + searchName + ']', 'Compare the samples'])
        await wait('!!' + toggle)
        await evaluate(toggle + '.click()')
        await wait(entry + '?.innerText.includes(' + pageHint + ')')
        await openPaper('Evidence fixture', locale)
        await wait("!document.querySelector('article [data-paper-quote]')")
        const beforeRead = await fetch(selectionUrl, { headers })
        if (!beforeRead.ok || (await beforeRead.json() as { picks: unknown[] }).picks.length) {
          throw Error('Catalog changed the reviewed selection for ' + locale)
        }
        await selectRead(locale)
        await wait("document.querySelector('article mark')?.textContent === 'Compare the samples'")
        await wait("document.body.innerText.includes('Compare the samples') && " +
          'document.querySelector(' + JSON.stringify(readerSearch(locale)) + ')?.value === "Compare the samples" && ' +
          'document.documentElement.scrollWidth <= innerWidth')
        await shot('reading-' + locale)
        if (locale === 'zh') {
          await tab(translate(locale, 'research.library.notes', { count: 1 }), locale)
          await wait("!document.querySelector('article mark')")
          await tab(translate(locale, 'research.library.readingTab'), locale)
          await wait("document.querySelector('article mark')?.textContent === 'Compare the samples'")
          await shot('reading-return')
        }
        await closeLibrary(locale)
        const check = await fetch(selectionUrl, { headers })
        if (!check.ok || (await check.json() as { selection?: { papers?: boolean } }).selection?.papers !== false) {
          throw Error('Grant still open for ' + locale)
        }
      }
      if (turn?.upstream.requests.length !== initialRequests) throw Error('Unexpected model request on local read')
      await step(['set', 'viewport', '1440', '960'])
      console.log('Five locales, keyboard navigation, explicit full-text selection, tab return and shutdown passed')
    }
    await evaluate("void setTimeout(() => location.assign('/gallery.html'), 0)")
    await wait("!!document.querySelector('input[accept=\"application/pdf\"]')")
    await step(['upload', 'input[accept="application/pdf"]', pdf])
    await evaluate("document.querySelector('[data-testid=gallery-paper]').scrollIntoView({block:'center'})")
    await wait("!!document.querySelector('[data-testid=gallery-paper] canvas')")
    for (const theme of ['white', 'dark']) {
      await click(theme, 'header')
      await wait(`document.documentElement.dataset.theme === '${theme}'`)
      await evaluate("document.querySelector('[data-testid=gallery-paper]').scrollIntoView({block:'center'})")
      // A mounted canvas may still be blank while the PDF worker starts.
      await wait(`(() => {
        const page = document.querySelector('[data-testid=gallery-paper] canvas')
        if (!page || !page.width || !page.height) return false
        return page.getContext('2d').getImageData(0,0,page.width,Math.ceil(page.height/4))
          .data.some((value,i,d) => i%4===0 && value<80 && d[i+3]>0)
      })()`)
      await shot('gallery-' + theme)
    }
    console.log('Research library browser smoke passed', Date.now() - started, 'ms')
  } catch (error) {
    if (turn) console.error('Loopback counts', turn.main.length, turn.upstream.requests.length)
    if (opened) {
      for (const args of [['snapshot', '-i'], ['errors'], ['console']]) await step(args, true).catch(() => {})
      await shot('failure').catch(() => {})
    }
    throw error
  } finally {
    if (opened) await step(['close'], true).catch(() => {})
    await cleanupAgentBrowserSession(session, log, browser.AGENT_BROWSER_SOCKET_DIR)
    if (chromium?.exitCode === null) await stopDesktopSmokeProcess(chromium, 'browser', log)
    cleanupBrowserProfileProcesses(profile, log)
    await Promise.all([stopDesktopSmokeProcess(server, 'server', serverLog), stopDesktopSmokeProcess(vite, 'Vite', viteLog)])
    await turn?.upstream.stop()
    if (created) unlinkSync(entry)
    if (alternate) unlinkSync(join(root, 'desktop', second))
    removeDesktopSmokeTree(work)
    const result = applyUserStateGuard({ status: 'passed', error: '' }, sandbox, out)
    sandbox.cleanup()
    if (result.status !== 'passed') throw Error(result.error)
  }
}

if (import.meta.main) await exercisePaperLibrary()
