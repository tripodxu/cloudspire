import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { SessionSocket } from '../agent-flow/execute'
import { executeAgentFlowAgainstProvider, type LiveContext } from '../agent-flow/live'
import { startMockLlmServer, type MockLlmServer } from '../mock-llm/server'
import { shell, viteSource } from '../research/desktopShell'
import { describeDesktopUiSmokePrerequisites } from './deterministic'
import { checkQuestion, questionReply } from './research-question'
import {
  agentBrowserCommand, buildDesktopSmokeBrowserEnv, cleanupAgentBrowserSession,
  DESKTOP_SMOKE_COMPOSER_SELECTOR, DESKTOP_SMOKE_RUN_SELECTOR,
  getPort, pipeToFile, runLoggedCommand, stopDesktopSmokeProcess, waitForHttp,
} from './execute'

const questionOnly = process.argv.includes('--research-question-only')
const switchOnly = process.argv.includes('--research-context-switch-only')
const scenario = questionOnly ? 'desktop-question' : switchOnly ? 'desktop-context-switch' : 'desktop-context'
const model = 'mock-model'
const localCredential = 'fixture-' + crypto.randomUUID()
const code = 'CLOVER_8359'
const sample = 'Read the reference row'
const answer = 'Reference row. '.repeat(25) + code + ' end of record. '.repeat(40)
const dialogue: [string, string][] = [
  ['Inspect this project', 'Project inspected'],
  [sample, answer],
  ['Review layout', 'Layout checked'],
  ['Check spacing', 'Spacing checked'],
  ['Use saved context', 'History checked'],
  ['Check the normal follow up', 'One turn finished'],
  ['Confirm standard mode', 'Standard confirmed'],
]

// Boot in a new process so even the browser daemon, Vite and the outer guard
// resolve HOME, OS profile, XDG paths and provider configuration inside the fixture.
export async function runContextBrowserSmoke(rootDir: string, artifactDir: string) {
  const home = mkdtempSync(join(tmpdir(), 'cs-context-ui-'))
  try {
    const env = createSandboxedTestEnvironment(home, {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      DISABLE_AUTOUPDATER: '1', NO_PROXY: 'localhost,127.0.0.1,::1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    })
    delete env.NODE_ENV
    if (process.platform === 'win32') {
      env.APPDATA = join(home, 'AppData', 'Roaming')
      env.LOCALAPPDATA = join(home, 'AppData', 'Local')
      mkdirSync(env.APPDATA, { recursive: true })
      mkdirSync(env.LOCALAPPDATA, { recursive: true })
      const browserPath = [
        process.env.AGENT_BROWSER_EXECUTABLE_PATH,
        process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ].find(path => path && existsSync(path))
      if (browserPath) env.AGENT_BROWSER_EXECUTABLE_PATH = browserPath
    }
    env.AGENT_BROWSER_SOCKET_DIR = join(home, '.agent-browser')
    env.AGENT_BROWSER_CONFIG = join(home, 'browser-config.json')
    env.AGENT_BROWSER_ALLOWED_DOMAINS = '127.0.0.1,localhost'
    mkdirSync(env.AGENT_BROWSER_SOCKET_DIR)
    writeFileSync(env.AGENT_BROWSER_CONFIG, '{}')
    const child = Bun.spawn([
      process.execPath, '--no-env-file', import.meta.path, resolve(artifactDir),
      ...(questionOnly ? ['--research-question-only'] : []),
      ...(switchOnly ? ['--research-context-switch-only'] : []),
    ], { env, cwd: rootDir, stdout: 'inherit', stderr: 'inherit' })
    assert.equal(await child.exited, 0, 'Context desktop smoke failed')
  } finally {
    removeTestSandbox(home, scenario)
  }
}

async function browserSession(ctx: LiveContext, upstream: MockLlmServer, port: number) {
  const rootDir = process.cwd()
  const { artifactDir, baseUrl } = ctx
  const sessionId = await ctx.createSession()
  const origin = 'http://127.0.0.1:' + port
  const page = '/context-' + crypto.randomUUID() + '.html'
  const appUrl = origin + page
  const session = 'context-' + crypto.randomUUID().slice(0, 8)
  const browserLog = join(artifactDir, 'browser.log')
  const viteLog = join(artifactDir, 'vite.log')
  const executable = process.env.AGENT_BROWSER_EXECUTABLE_PATH
  const profile = join(process.env.CLOUDSPIRE_TEST_HOME!, 'browser-profile')
  mkdirSync(profile)
  const env = buildDesktopSmokeBrowserEnv(session, profile)
  const debugPort = executable ? await getPort() : null
  const browser = executable && debugPort && Bun.spawn([
    executable, '--headless=new', '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + debugPort, '--disable-extensions', '--disable-sync', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:1',
    '--proxy-bypass-list=localhost;127.0.0.1', 'about:blank',
  ], { cwd: rootDir, stdout: 'pipe', stderr: 'pipe' })
  if (browser) {
    void pipeToFile(browser.stdout, browserLog)
    void pipeToFile(browser.stderr, browserLog)
  }
  let opened = false
  writeFileSync(browserLog, '')
  writeFileSync(viteLog, '')
  // Session selection requires the trusted renderer origin. Exercise real
  // cross-origin reads, changes and socket handshakes with a disposable host.
  const entry = join(process.env.CLOUDSPIRE_TEST_HOME!, 'context.html')
  writeFileSync(entry, shell(readFileSync(join(rootDir, 'desktop/index.html'), 'utf8'), sessionId, baseUrl, localCredential))
  const vite = Bun.spawn(['node', '--input-type=module', '-e', viteSource], {
    cwd: join(rootDir, 'desktop'), env: {
      ...process.env, VITE_DESKTOP_SERVER_URL: baseUrl, SMOKE_HTML: entry,
      SMOKE_PAGE: page, SMOKE_PORT: String(port), SMOKE_CACHE: join(process.env.CLOUDSPIRE_TEST_HOME!, 'vite-cache'),
    },
    stdout: 'pipe', stderr: 'pipe',
  })
  void pipeToFile(vite.stdout, viteLog)
  void pipeToFile(vite.stderr, viteLog)
  const step = (...args: string[]) => runLoggedCommand(agentBrowserCommand(debugPort ? ['--cdp', String(debugPort), ...args] : args), {
    cwd: rootDir, env, logPath: browserLog, timeoutMs: 45_000, maxLogChars: 6_000,
  })
  const waitText = (text: string) => step('wait', '--text', text)
  const click = (label: string) => step('find', 'text', label, 'click', '--exact')
  const screenshot = (name: string) => step('screenshot', join(artifactDir, name + '.png'))
  const dialog = '[role="dialog"][aria-label="Session memory"]'
  const menu = async () => {
    const row = '.sidebar-session-row--active'
    await step('wait', row)
    await step('hover', row)
    // Use the row's keyboard action. Its pointer target can still be
    // transitioning in while the sidebar replaces a provisional session title.
    await step('focus', row + ' ~ span button[aria-label="More actions"]')
    await step('press', 'Enter')
    await step('wait', '[role="menu"]')
    await click('Session memory')
  }
  const open = async () => {
    await menu()
    await step('wait', dialog + ' [role="radio"][aria-checked="true"]')
  }
  const selectedMode = (name: 'Standard' | 'Billion Context') => step('wait', '--fn',
    `document.querySelector('${dialog} [role="radio"][aria-checked="true"]:not(:disabled)')?.textContent.trim() === ${JSON.stringify(name)}`)
  const manage = async () => {
    await waitText('Manage history')
    await step('click', dialog + ' button[aria-expanded="false"]')
    await step('wait', dialog + ' select')
  }
  const close = async () => {
    await step('press', 'Escape')
    await step('wait', '--fn', `!document.querySelector('${dialog}')`)
  }
  const observations: object[] = []
  const send = async (index: number, tools: boolean) => {
    const [prompt, response] = dialogue[index]!
    const start = upstream.requests.length
    await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, prompt)
    await step('wait', 'button[aria-label="Run"]:not(:disabled)')
    await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
    await waitText(response.includes(code) ? code : response)
    await step('wait', 'button[aria-label="Run"]')
    const calls = upstream.requests.slice(start).filter(entry => entry.body.tools?.length)
    assert.ok(calls.length, 'No model-bound message for ' + prompt)
    for (const { body } of calls) {
      const hasTool = body.tools?.some(tool => tool.name === 'ResearchContext')
      const history = JSON.stringify(body.messages)
      observations.push({
        prompt, model: body.model, toolCount: body.tools?.length, hasTool,
        hasOriginal: history.includes(code), hasExcerpt: history.includes('[Excerpt '),
      })
      assert.equal(body.model, model)
      assert.equal(hasTool, tools)
    }
    return calls[0]!.body
  }
  try {
    await waitForHttp(appUrl, 60_000)
    if (debugPort) {
      await waitForHttp('http://127.0.0.1:' + debugPort + '/json/version', 25_000)
      assert.ok(existsSync(join(profile, 'Default')), 'The owned browser profile is missing')
    }
    await step('open', baseUrl + '/health')
    assert.ok(existsSync(join(process.env.AGENT_BROWSER_SOCKET_DIR!, session + '.pid')), 'Missing isolated browser daemon')
    opened = true
    await step('open', appUrl)
    await step('set', 'viewport', '1440', '1050')
    await step('wait', DESKTOP_SMOKE_COMPOSER_SELECTOR)
    await step('wait', 'button[aria-label="mock-model, Loopback"]')
    await step('snapshot', '-i')
    await step('eval', 'performance.setResourceTimingBufferSize(4096); performance.clearResourceTimings()')
    if (questionOnly) {
      await checkQuestion(step, screenshot, upstream, observations)
      return
    }
    const ordinary = await send(0, false)
    await step('wait', '--fn', '!performance.getEntriesByType("resource").some(e => e.name.includes("/api/research/"))')
    await open()
    await selectedMode('Standard')
    await waitText('Standard is the default')
    await screenshot('01-standard')
    await click('Billion Context')
    await selectedMode('Billion Context')
    await screenshot('02-selection')
    // Closing and reopening must read the committed choice without requiring
    // a second confirmation or giving the model history tools.
    await close()
    await open()
    await selectedMode('Billion Context')
    await waitText('Allow for next message')
    await screenshot('03-enabled')
    await close()
    const view = async (name: string) => {
      const find = `[...document.querySelectorAll('[role="tablist"][aria-label="Session view"] [role="tab"]')].find(tab=>tab.innerText.trim()===${JSON.stringify(name)})`
      await step('wait', '--fn', '!!(' + find + ')')
      await step('eval', '(' + find + ').click()')
    }
    await view('Context')
    const panel = 'section[aria-label="Context insights"]'
    const modeLabel = panel + ' button[title="Manage session memory"]'
    const displayedMode = (name: 'Standard' | 'Billion Context') => step('wait', '--fn',
      `document.querySelector('${modeLabel}')?.textContent.trim() === ${JSON.stringify(name)}`)
    await displayedMode('Billion Context')
    await screenshot('03-context-view')
    // The sidebar owns a separate dialog. A fresh receipt must update the
    // already mounted view without a tab switch or another model request.
    const beforeSidebar = upstream.requests.length
    const flipFromSidebar = async (next: 'Standard' | 'Billion Context') => {
      await open()
      await selectedMode(next === 'Standard' ? 'Billion Context' : 'Standard')
      await step('click', dialog + ' [role="radio"][aria-checked="false"]')
      await selectedMode(next)
      await close()
      await displayedMode(next)
    }
    await flipFromSidebar('Standard')
    await screenshot('03-sidebar-standard')
    const insightSwitch = panel + ' [role="switch"]'
    await step('eval', `document.querySelector('${insightSwitch}').click()`)
    await step('wait', panel + ' [role="tablist"]')
    await click('Manage')
    const management = panel + ' [role="tabpanel"][aria-label="Manage"]'
    const readOnly = `document.querySelector('${management}')?.innerText.includes('Management is read-only')`
    await step('wait', '--fn', readOnly)
    await flipFromSidebar('Billion Context')
    await step('wait', management + ' input[type="search"]')
    await screenshot('03-sidebar-enabled')
    await flipFromSidebar('Standard')
    await step('wait', '--fn', readOnly + ` && !document.querySelector('${management} input[type="search"]')`)
    await screenshot('03-sidebar-revoked')
    await step('eval', `document.querySelector('${insightSwitch}').click()`)
    await step('wait', '--fn', `document.querySelector('${insightSwitch}')?.checked===false`)
    await flipFromSidebar('Billion Context')
    assert.equal(upstream.requests.length, beforeSidebar, 'Switching memory mode contacted the provider')
    observations.push({ samePanel: true, manageRevoked: true, modelRequests: 0 })
    await view('Chat')
    await open()
    await selectedMode('Billion Context')
    await close()
    const short = await send(1, false)
    assert.deepEqual(short.tools, ordinary.tools)
    await send(2, false)
    await send(3, false)

    await open()
    await manage()
    const selected = await step('eval', `Array.from(document.querySelectorAll('${dialog} option')).find(o => o.text.includes('${sample}'))?.value`)
    const digest = selected.stdout.match(/[0-9a-f]{64}/)?.[0]
    assert.ok(digest, 'The exact earlier exchange was not listed')
    const choose = async () => {
      await step('wait', dialog + ' select:not(:disabled)')
      await step('select', dialog + ' select', digest)
    }
    for (const [action, next] of [
      ['Pin', 'Pinned 1'], ['Unpin', 'No manual changes planned.'],
      ['Archive', 'Archived 1'], ['Restore', 'Restored 1'],
    ] as const) {
      await choose()
      await click(action)
      await waitText(next)
    }
    await choose()
    await click('Preview compaction')
    await waitText('Apply this preview')
    await screenshot('04-preview')
    await click('Apply this preview')
    await waitText('Summarized 1')
    await screenshot('05-plan')
    await click('Allow for next message')
    await waitText('authorized for your next message only')
    await screenshot('06-authorized')
    await close()

    const authorized = await send(4, true)
    assert.ok(JSON.stringify(authorized.messages).includes('[Excerpt '))
    await send(5, false)
    await step('click', 'button[aria-label="Switch to dark mode"]')
    await step('wait', 'html[data-theme="dark"]')
    await open()
    await waitText('Allow for next message')
    await manage()
    await waitText('Reported tokens')
    await screenshot('07-receipt')
    await step('click', dialog + ' [role="radio"][aria-checked="false"]')
    await waitText('Standard is the default')
    await screenshot('08-revoked')
    await close()
    const standard = await send(6, false)
    assert.deepEqual(standard.tools, ordinary.tools)
    assert.ok(JSON.stringify(standard.messages).includes(code))
    assert.ok(!JSON.stringify(standard.messages).includes('[Excerpt '))
    await screenshot('09-final')

    // Drop just the selection read. A failed check must not become a mode
    // switch, and the UI must recover against the real service on Retry.
    const endpoint = baseUrl + '/api/research/selection/' + sessionId
    await step('network', 'route', endpoint, '--abort')
    await menu()
    await waitText('Could not confirm the memory mode')
    await step('wait', '--fn', `!document.querySelector('${dialog} [role="radio"]')`)
    await screenshot('10-error')
    await step('network', 'unroute', endpoint)
    await click('Retry')
    await waitText('Standard is the default')
    await screenshot('11-recovered')
    await close()

    // A short run covers switching, one-turn authorization and recovery.
    // Keep pagination and gallery checks on the full context lane.
    if (switchOnly) return

    // Exercise an old exchange beyond the newest 32 using the real session
    // writer. Avoid synthetic renderer state and any editing of the transcript.
    const filler = await new SessionSocket(baseUrl, sessionId, 'token=' + localCredential).open()
    const beforeFiller = upstream.requests.length
    try {
      for (let index = 0; index < 29; index++) {
        const start = filler.messages.length
        const content = 'History paging fixture ' + index
        filler.send({ type: 'user_message', content })
        await filler.waitFor(message => message.type === 'message_complete', ctx.stepTimeoutMs, content, start)
      }
    } finally {
      filler.close()
    }
    const extra = upstream.requests.slice(beforeFiller).filter(entry => entry.body.tools?.length)
    assert.equal(extra.length, 29)
    for (const { body } of extra) assert.deepEqual(body.tools, ordinary.tools)
    observations.push({ ordinaryPaginationTurns: extra.length })
    await open()
    await click('Billion Context')
    await selectedMode('Billion Context')
    await manage()
    await waitText('Older')
    await click('Older')
    await waitText('Earlier exchanges and saved items')
    await choose()
    await waitText('Restore')
    await screenshot('14-older')
    await click('Restore')
    await step('wait', dialog + ' select:not(:disabled)')
    await click('Newer')
    await waitText('Recent exchanges and saved items')
    await waitText('Restored 1')
    await screenshot('15-newer')
    await step('click', dialog + ' [role="radio"][aria-checked="false"]')
    await waitText('Standard is the default')
    await close()

    // The settings entry has its own memorySettings.test.tsx coverage.
    const paths = await step('eval', 'performance.getEntriesByType("resource").map(e => new URL(e.name).pathname).filter(p => p.startsWith("/api/research/"))')
    for (const operation of ['selection', 'state', 'commands', 'previews', 'authorize']) {
      assert.ok(paths.stdout.includes('/' + operation), 'Missing request for ' + operation)
    }

    await step('open', origin + '/gallery.html')
    await waitText('Session memory')
    await click('Billion Context')
    await waitText('Last request with Billion Context')
    await step('wait', 'html[data-theme="white"]')
    await screenshot('12-gallery-white')
    await click('dark')
    await step('wait', 'html[data-theme="dark"]')
    await screenshot('13-gallery-dark')
  } catch (error) {
    if (opened) {
      await step('snapshot', '-i').catch(() => {})
      await screenshot('failure').catch(() => {})
      await step('errors').catch(() => {})
    }
    throw error
  } finally {
    writeFileSync(join(artifactDir, 'observations.json'), JSON.stringify(observations, null, 2) + '\n')
    const closed = opened && await step('close').catch(() => null)
    if (!closed) await cleanupAgentBrowserSession(session, browserLog)
    if (browser && browser.exitCode === null) await stopDesktopSmokeProcess(browser, 'Chromium', browserLog)
    await stopDesktopSmokeProcess(vite, 'Vite', viteLog)
  }
}

if (import.meta.main) {
  assert.ok(process.env.CLOUDSPIRE_TEST_HOME && process.env.CLOUDSPIRE_TEST_HOME === process.env.USERPROFILE)
  assert.equal(process.env.AGENT_BROWSER_SOCKET_DIR, join(process.env.CLOUDSPIRE_TEST_HOME, '.agent-browser'))
  assert.equal(process.env.AGENT_BROWSER_CONFIG, join(process.env.CLOUDSPIRE_TEST_HOME, 'browser-config.json'))
  const rootDir = process.cwd()
  const artifactDir = process.argv[2]!
  mkdirSync(artifactDir, { recursive: true })
  const missing = describeDesktopUiSmokePrerequisites(rootDir)
  if (missing) throw new Error(missing)
  const upstream = startMockLlmServer(request => {
    if (questionOnly) return questionReply(request)
    const last = JSON.stringify(request.messages?.at(-1)?.content ?? '')
    const text = request.tools?.length ? dialogue.find(([prompt]) => last.includes(prompt))?.[1] : undefined
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: text ?? 'Session notes' }] }
  })
  try {
    const port = await getPort()
    const results = await executeAgentFlowAgainstProvider({
      rootDir, artifactDir, label: scenario, seedProviders: false, stepTimeoutMs: 60_000,
      envOverrides: {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
        CLOUDSPIRE_LOCAL_ACCESS_TOKEN: localCredential,
        CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN: 'http://127.0.0.1:' + port,
      },
      scenarios: [{ id: scenario, title: questionOnly
        ? 'One question through the desktop, study tool and research tree'
        : switchOnly
          ? 'Session memory switches, one-turn access and retry'
          : 'Session memory through the desktop, CLI and loopback provider' }],
      runners: { [scenario]: ctx => browserSession(ctx, upstream, port) },
      async resolveTarget({ baseUrl }) {
        const response = await fetch(baseUrl + '/api/providers', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            presetId: 'custom', name: 'Loopback', apiKey: 'fake-context-key',
            baseUrl: upstream.url, apiFormat: 'anthropic',
            models: { main: model, haiku: model, sonnet: model, opus: model },
          }),
        })
        assert.ok(response.ok)
        const body = await response.json() as { id?: string; provider?: { id?: string } }
        const providerId = body.provider?.id ?? body.id
        assert.ok(providerId)
        const activate = await fetch(baseUrl + '/api/providers/' + providerId + '/activate', { method: 'POST' })
        assert.ok(activate.ok)
        return { providerId, providerName: 'Loopback', modelId: model, host: upstream.url, source: scenario }
      },
    })
    writeFileSync(join(artifactDir, 'result.json'), JSON.stringify(results, null, 2) + '\n')
    console.log(results)
    assert.ok(results.every(result => result.status === 'passed'))
  } finally {
    await upstream.stop()
  }
  // End after shutdown instead of waiting on completed browser command deadlines.
  process.exit(0)
}
