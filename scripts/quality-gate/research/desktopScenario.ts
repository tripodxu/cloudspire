// Private child of desktop.ts. UI actions use the renderer. The observer below
// only reads the local session after an action, never changing its selection.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  agentBrowserCommand, buildDesktopSmokeBrowserEnv, cleanupAgentBrowserSession, cleanupBrowserProfileProcesses,
  DESKTOP_SMOKE_COMPOSER_SELECTOR, DESKTOP_SMOKE_RUN_SELECTOR, getPort, pipeToFile, runLoggedCommand,
  stopDesktopSmokeProcess, waitForHttp,
} from '../desktop-smoke/execute'
import {
  buildDesktopUiSmokePrompt, DESKTOP_UI_SMOKE_ALLOW_SELECTOR, DESKTOP_UI_SMOKE_ATTENTION_PROBE,
  DESKTOP_UI_SMOKE_ATTENTION_TAB,
} from '../desktop-smoke/deterministic'
import { appearanceCases, appearanceSetup, paper, releaseBody, viewports, type Appearance } from './desktopShell'
import {
  assistantFileName, assistantQuestion, columns, draftExcerpt, grid, ordinaryPrompt, paperTableQuestion, signalTable,
  dataFolder, folderPrompt, folderQuestion, headerQuestion, paperTerms, paperTermsFollowUp, paperTermsQuestion,
  proposalFolder, verifyAssistantPrompts,
} from './desktopAssistant'
import { captureReport, reportExcluded, reportFolder, reportVisible } from './desktopTableReport'
import type { MemoryMode, MemorySelection } from './desktopMemory'

const { CLOUDSPIRE_TEST_HOME: home, AGENT_BROWSER_EXECUTABLE_PATH: executable, SMOKE_URL: url,
  SMOKE_API: base, SMOKE_SESSION: id, SMOKE_OUT: out, SMOKE_PROJECT: project, SMOKE_PDF: pdf, SMOKE_TOKEN: token } = process.env
const root = resolve(import.meta.dir, '../../..')
const pairedTrial = process.argv.length === 3 && process.argv[2] === '--trial-paired'
const draftTrial = process.argv.length === 3 && process.argv[2] === '--trial-draft'
const assistantCompute = process.argv.length === 3 && process.argv[2] === '--assistant-compute'
const assistantOnly = assistantCompute || process.argv.length === 3 && process.argv[2] === '--assistant'
const blockedOnly = process.argv.length === 3 && process.argv[2] === '--assistant-blocked'
const calculationOnly = process.argv.length === 3 && process.argv[2] === '--assistant-calculation'
const selectionOnly = process.argv.length === 3 && process.argv[2] === '--assistant-selection'
const questionOnly = blockedOnly || calculationOnly || selectionOnly || process.argv.length === 3 && process.argv[2] === '--assistant-question'
const folderOnly = process.argv.length === 3 && process.argv[2] === '--assistant-folder'
const memoryOnly = process.argv.length === 3 && process.argv[2] === '--assistant-memory'
const treeOnly = process.argv.length === 3 && process.argv[2] === '--tree'
const trialOnly = pairedTrial || draftTrial || process.argv.length === 3 && process.argv[2] === '--trial'
const mode = trialOnly ? 'trial' : assistantOnly ? 'assistant' : treeOnly ? 'tree' : process.argv[3]
assert.ok(import.meta.main && (trialOnly || assistantOnly || questionOnly || folderOnly || memoryOnly || treeOnly ||
  (process.argv[2] === '--full' && ['permission', 'sources', 'both', 'appearance'].includes(mode ?? ''))))
assert.ok(home && home === process.env.HOME && project === join(home, 'project'))
assert.ok(pdf && pdf === (assistantOnly ? join(home, assistantFileName) : join(project, 'alpha.pdf')))
assert.ok(out && dirname(out) === join(root, 'artifacts/desktop-ui-smoke/research-07'))
assert.ok(executable && existsSync(executable) && id && /^[a-f0-9-]{36}$/i.test(id))
assert.ok(token && token.startsWith('fixture-'))
assert.ok(url && /^http:\/\/127\.0\.0\.1:\d+\/research-[a-f0-9-]{36}\.html$/i.test(url))
assert.ok(base && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))

const profile = join(home, 'browser-profile')
const session = 'research-' + crypto.randomUUID().slice(0, 8)
const log = join(out, 'browser.log')
const env = {
  ...buildDesktopSmokeBrowserEnv(session, profile),
  AGENT_BROWSER_SOCKET_DIR: join(home, '.agent-browser'),
  AGENT_BROWSER_CONFIG: join(home, 'browser-config.json'),
  AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1,localhost',
  AGENT_BROWSER_DEFAULT_TIMEOUT: '16000',
  ...(trialOnly || assistantOnly ? { AGENT_BROWSER_DOWNLOAD_PATH: project } : {}),
}
mkdirSync(env.AGENT_BROWSER_SOCKET_DIR)
mkdirSync(profile)
// Chromium on Windows resolves its default profile using the shell known
// folders, even with a separate --user-data-dir. Keep both under the fixture.
if (process.platform === 'win32') {
  for (const name of ['Local', 'Roaming']) mkdirSync(join(home, 'AppData', name), { recursive: true })
}
writeFileSync(env.AGENT_BROWSER_CONFIG, '{}')
const port = await getPort()
const runStep = (args: string[], allowFailure = false) => runLoggedCommand(agentBrowserCommand(['--cdp', String(port), ...args]), {
  // The first navigation includes a cold Vite dependency build in a new
  // sandbox. Keep ordinary actions short and never replay the navigation.
  cwd: root, env, logPath: log, timeoutMs: args[0] === 'open' ? 65_000 : 20_000, maxLogChars: 2400, allowFailure,
})
const step = (...args: string[]) => runStep(args)
const shot = (name: string) => step('screenshot', join(out, name + '.png'))
async function wait(condition: string, coldStart = false) {
  const args = ['wait', '--fn', condition]
  if (!assistantOnly && !questionOnly && !folderOnly && !memoryOnly && !treeOnly) return step(...args)
  // Initial Vite transformation and cold CLI startup may take a second window. The
  // Windows daemon can also drop a read reply. Never replay a mutation.
  const result = await runStep(args, true)
  if (result.exitCode === 0) return result
  const message = result.stdout + result.stderr
  if (message.includes('Invalid response: EOF while parsing a value') ||
      coldStart && message.includes('Wait timed out after')) return step(...args)
  throw Error('Assistant UI condition failed. See browser.log')
}
const quote = (value: string) => JSON.stringify(value)
const one = (selector: string) => 'document.querySelector(' + quote(selector) + ')'
const all = (selector: string) => '[...document.querySelectorAll(' + quote(selector) + ')]'
const contains = (selector: string, text: string) => one(selector) + '?.innerText.includes(' + quote(text) + ')'
const nav = '[data-testid="sidebar-primary-nav"]'
const dialog = '[role="dialog"]'
const named = (scope: string, label: string) => scope + '[aria-label=' + quote(label) + ']'
const brainstorm = dialog + '[aria-label="Brainstorm"]'
const library = dialog + '[aria-label="Original PDF"]'
const git = dialog + '[aria-label="Verify source"]'

// Match the existing paper-library smoke's visible button approach. Resolve
// again after waiting for React, never retry a mutation on a transport error.
function button(label: string, scope = 'body') {
  return all(scope + ' button') + '.find(b=>b.getClientRects().length && ' +
    '(b.innerText.trim()===' + quote(label) + ' || b.getAttribute("aria-label")===' + quote(label) + '))'
}

async function activate(find: string, key?: 'Enter' | 'Space') {
  await wait('!!(' + find + ')?.getClientRects().length && !(' + find + ').matches(":disabled")')
  if (key) {
    await step('eval', '(() => { const el = (' + find + '); el.focus(); if(document.activeElement!==el) throw Error("No focus") })()')
    await step('press', key)
  } else {
    await step('eval', '(' + find + ').click()')
  }
}
function click(label: string, scope = 'body') {
  return activate(button(label, scope))
}
async function researchNav(label = 'Research') {
  const group = named('.workspace-tools [role="group"]', label)
  await wait('!!' + one(group) + '?.getClientRects().length && !' + one(named(nav + ' [role="group"]', label)))
  return group
}
async function closeModal(scope: string) {
  await click('Close dialog', scope)
  await wait('!' + one(scope))
}

type Name = 'papers' | 'github' | 'brainstorm'
type Status = Record<Name, boolean>
type State = MemorySelection & {
  version: number
  chatId?: string; paperScope?: string
  picks: { sourceRevision?: string }[]
  access?: { mode: string; preferences: { notify: string; auto: string } }
}
async function readSelectionState(stage: string) {
  const response = await fetch(base + '/api/research/selection/' + id, {
    headers: { Authorization: 'Bearer ' + token, Origin: 'file://', 'Sec-Fetch-Mode': 'cors' },
    redirect: 'error', signal: AbortSignal.timeout(3000),
  })
  assert.equal(response.status, 200, stage + ' selection read')
  return await response.json() as State
}
const checks: object[] = []
let previous: State | undefined
async function observe(stage: string, expected: Status, pickCount = Number(expected.papers), accessMode = 'public',
  memory: MemoryMode = 'standard') {
  const deadline = Date.now() + 5000
  const names = Object.keys(expected) as Name[]
  for (;;) {
    const state = await readSelectionState(stage)
    const { selection, moduleRevisions, picks, access } = state
    assert.equal(state.sessionId, id)
    assert.equal(state.version, 1)
    assert.equal(selection.memory, memory, stage + ' memory')
    assert.equal(selection.insights, false)
    assert.ok(state.revision && moduleRevisions.memory && moduleRevisions.insights)
    if (Date.now() < deadline && (names.some(name => selection[name] !== expected[name]) ||
      picks.length !== pickCount)) {
      await Bun.sleep(120)
      continue
    }
    checks.push({ stage, selection, revision: state.revision, moduleRevisions, picks: picks.length, mode: access?.mode,
      ...(memoryOnly && { pending: state.pending, authorized: state.authorized }) })
    writeFileSync(join(out!, 'selection-checks.json'), JSON.stringify(checks, null, 2) + '\n')
    for (const name of names) {
      assert.ok(state.available.includes(name) && moduleRevisions[name], stage + ' ' + name)
      assert.equal(selection[name], expected[name], stage + ' ' + name)
      const samePicks = name !== 'papers' || previous?.picks.length === pickCount
      if (previous && samePicks && previous.selection[name] === expected[name] && expected[name]) {
        assert.equal(moduleRevisions[name], previous.moduleRevisions[name], stage + ' preserved ' + name)
      }
    }
    if (previous && names.some(name => previous!.selection[name] !== expected[name])) {
      assert.notEqual(previous.revision, state.revision, stage + ' global revision changed')
    }
    assert.equal(picks.length, pickCount)
    if (pickCount) assert.ok(picks[0]?.sourceRevision)
    if (expected.github) {
      assert.ok(access && access.mode === accessMode)
      assert.equal(access.preferences.notify, 'off')
      assert.equal(access.preferences.auto, 'off')
    }
    previous = state
    return state
  }
}

async function permission() {
  const { target, prompt } = buildDesktopUiSmokePrompt(project!)
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, prompt)
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await step('wait', DESKTOP_UI_SMOKE_ALLOW_SELECTOR)
  await wait(DESKTOP_UI_SMOKE_ATTENTION_PROBE)
  await shot('permission-before')
  assert.ok(!existsSync(target), 'Write ran before confirmation')
  await step('click', DESKTOP_UI_SMOKE_ALLOW_SELECTOR)
  await wait('!' + one(DESKTOP_UI_SMOKE_ATTENTION_TAB))
  // The outgoing mock prompt already contains its reply. Seeing it in body is not a receipt.
  const expected = 'written-through-the-desktop-ui'
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline && (!existsSync(target) || readFileSync(target, 'utf8') !== expected)) await Bun.sleep(100)
  assert.ok(existsSync(target), 'No file after accepting Write')
  assert.equal(readFileSync(target, 'utf8'), expected)
  await step('wait', 'button[aria-label="Run"]')
  await wait('!' + one(DESKTOP_UI_SMOKE_ALLOW_SELECTOR) + ' && !!' + one('[data-tool-use-id]') +
    ' && ' + contains('body', 'ui-smoke-output.txt'))
  await shot('permission-after')
}

async function submitLocal(text: string) {
  // A plain Enter submits. Keep paths on separate lines in the same editor.
  for (const [index, line] of text.split('\n').entries()) {
    if (index) await step('press', 'Shift+Enter')
    await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, line)
  }
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
}

// One dataset inspection, one header read and one follow-up on that
// snapshot. The last question must not reopen the source or read rows.
async function localInventories(response: string, off: Status, composerOff: string) {
  const { en } = await import('../../../desktop/src/i18n/locales/en')
  const ready = response + '[data-stage="ready"]'
  const calls = 'window.desktopHost.files.smokeReads()'
  const reads = calls + '.join(",")==="dataset,header"'
  for (const item of [
    { kind: 'dataset', name: grid.name, prompt: 'Inspect', labels: [
      'CDF-2', grid.variable, grid.start, grid.end, en['research.assistant.datasetContinuity'],
    ] },
    { kind: 'header', name: columns.name, prompt: 'Column names only', labels: columns.fields },
  ]) {
    const path = join(home!, item.name)
    await submitLocal(item.prompt + ' "' + path + '"')
    await wait([
      composerOff, contains(ready + ' h2', en['research.assistant.datasetTitle']), contains(ready + ' h3', item.name),
      contains(ready, en['research.assistant.datasetLocal']), '!' + contains(ready, path),
      ...item.labels.map(text => contains(ready, text)),
      calls + '.includes(' + quote(item.kind) + ')', '!' + calls + '.includes("file")',
    ].join(' && '))
    await observe('assistant local ' + item.kind, off)
    await shot('assistant-' + item.kind)
    if (item.kind === 'header') {
      const labels = all(ready + ' li bdi')
      const visible = labels + '.filter(el=>!el.closest("details:not([open])") && el.getClientRects().length).map(el=>el.textContent)'
      await wait(reads + ' && ' + visible + '.join(",")===' + quote(columns.fields.join(',')))
      await submitLocal(headerQuestion)
      await wait([
        composerOff, reads, contains(ready, headerQuestion), contains(ready + ' h3', item.name),
        contains(ready, en['research.assistant.headerSnapshot']), '!' + contains(ready, path),
        visible + '.join(",")===' + quote(columns.fields[1]!),
        contains(ready + ' details:not([open]) summary', en['research.assistant.tableHeaderMore']),
        labels + '.some(el=>el.closest("details") && el.textContent===' + quote(columns.fields[0]!) + ')',
      ].join(' && '))
      await observe('assistant local header follow-up', off)
      await shot('assistant-header-follow-up')
    }
    await click(en['common.close'], ready)
    await wait('!' + one(response) + ' && ' + composerOff)
  }
  await wait(reads)

  // A single directory prompt must add just one listing and one read per
  // child. The follow-up must focus both inventories from the same snapshot.
  const inventory = ready + ' > section'
  const fields = all(inventory + ' li bdi')
  const field = (name: string) => fields + '.some(el=>!el.closest("details:not([open])") && ' +
    'el.getClientRects().length && el.textContent===' + quote(name) + ')'
  const folded = (name: string) => all(inventory + ' details:not([open]) li bdi') +
    '.some(el=>el.textContent===' + quote(name) + ')'
  const folderChecks = [
    composerOff, calls + '.sort().join(",")==="dataset,dataset,directory,header,header"',
    contains(ready + ' h2', en['research.assistant.datasetTitle']), contains(inventory, en['research.assistant.folderScope']),
    '!' + contains(ready, dataFolder.name), '!' + contains(ready, home!),
    ...[dataFolder.table, dataFolder.dataset].map(name => all(inventory + ' h3') +
      '.some(el=>el.getClientRects().length && el.textContent===' + quote(name) + ')'),
    field(dataFolder.fields[1]!), contains(inventory, 'CDF-2'),
    all(inventory + ' li') + '.some(el=>!el.closest("details:not([open])") && el.getClientRects().length && ' +
      'el.querySelector("bdi")?.textContent===' + quote(dataFolder.variable) +
      ' && [...el.querySelectorAll("bdi")].some(unit=>unit.textContent==="K"))',
  ]
  await submitLocal(folderPrompt(home!))
  await wait([...folderChecks, field(dataFolder.fields[0]!), field('time')].join(' && '))
  await observe('assistant local data folder', off)
  await shot('assistant-folder')
  await submitLocal(folderQuestion)
  await wait([
    ...folderChecks, contains(ready, folderQuestion), contains(ready, en['research.assistant.inventorySnapshot']),
    '!' + field(dataFolder.fields[0]!), folded(dataFolder.fields[0]!), folded('time'),
  ].join(' && '))
  await observe('assistant local data folder follow-up', off)
  await shot('assistant-folder-follow-up')
  await click(en['common.close'], ready)
  await wait('!' + one(response) + ' && ' + composerOff)
}

// Keep the selection open across the two follow-ups. Check output elements,
// not the question bubble, and require a fresh local file read on every turn.
async function localChanges(response: string, off: Status, composerOff: string) {
  const { translate } = await import('../../../desktop/src/i18n/catalog')
  const ready = response + '[data-stage="ready"]'
  const result = ready + ' section'
  const path = join(home!, signalTable.name)
  const unavailable = translate('en', 'research.assistant.tableNoChange')
  const turns = [
    { name: 'quality', text: signalTable.restricted + ' "' + path + '"', codes: ['01'], excluded: 2, checks: [
      contains(result + ' h4', unavailable), contains(result, translate('en', 'research.assistant.tableRejected')),
    ] },
    { name: 'absent', text: signalTable.absent, codes: ['01'], excluded: 2, checks: [
      contains(result + ' h4', unavailable), contains(result, translate('en', 'research.assistant.tableNoRow')),
      '!!' + one(result + ' time[datetime=' + quote(signalTable.missingTime) + ']'),
    ] },
    { name: 'change', text: signalTable.expanded, codes: ['01', '1'], excluded: 1, checks: [
      contains(result + ' h4', translate('en', 'research.assistant.tableChange', { delta: '−9' })),
      contains(result + ' h4', translate('en', 'research.assistant.tableElapsed', { minutes: 30 })),
      contains(result, translate('en', 'research.assistant.tableRow', { row: 4 })),
    ] },
  ]
  for (const [index, turn] of turns.entries()) {
    await submitLocal(turn.text)
    await wait([
      composerOff, contains(ready + ' h3', signalTable.name), contains(result + ' h4', signalTable.field),
      '!' + contains(ready, path), '!' + contains(ready, '7314.625'),
      all(ready + ' code') + '.map(el=>el.textContent).join(",")===' + quote(turn.codes.join(',')),
      contains(ready, translate('en', 'research.assistant.tableExcluded', { count: turn.excluded })),
      'window.desktopHost.files.smokeReads().filter(kind=>kind==="file").length===' + (index + 1),
      ...turn.checks,
    ].join(' && '))
    await observe('assistant table ' + turn.name, off)
    await shot('assistant-table-' + turn.name)
  }
  await click(translate('en', 'common.close'), ready)
  await wait('!' + one(response) + ' && ' + composerOff)
}

// Keep the same mixed selection through all four turns. The proposal may
// use the names and header only. Testing reads the rows and original PDFs.
async function localProposal(response: string, off: Status, composerOff: string) {
  const { translate } = await import('../../../desktop/src/i18n/catalog')
  const ready = response + '[data-stage="ready"]'
  const proposal = ready + ' > section + section'
  const tested = ready + ' > section'
  const [related, control] = proposalFolder.papers
  const selected = { ...off, papers: true }
  const command = translate('en', 'research.assistant.proposalCommand')
  const calls = 'window.desktopHost.files.smokeReads()'
  const before = Number((await step('eval', calls + '.length')).stdout.trim())
  assert.ok(Number.isSafeInteger(before) && before > 0)
  const reads = calls + '.slice(' + before + ').join(",")'
  const local = [
    composerOff, contains(ready + ' h3[dir="auto"]', proposalFolder.table), '!' + contains(ready, home!),
    '!' + contains(ready, proposalFolder.name),
    '!' + one(ready + ' :is(form,input,textarea,select,[role="textbox"],[contenteditable="true"])'),
    '!' + one(ready + ' [data-testid="research-assistant-details"]'),
  ]
  const inventory = [
    ...local, reads + '==="directory,papers,header"', '!' + one(ready + ' :is(dd,figure)'), '!' + contains(ready, 'RMSE'),
    contains(ready + ' h2', translate('en', 'research.assistant.datasetTitle')),
    contains(ready, translate('en', 'research.assistant.mixedPdfNames')),
    ...proposalFolder.papers.map(paper => contains(ready, paper.name)),
    '!' + JSON.stringify(['24.125', '7.625', proposalFolder.tableDigest,
      ...proposalFolder.papers.flatMap(paper => [paper.title, paper.excerpt, paper.digest])]) +
      '.some(value=>' + one(ready) + '.textContent.includes(value))',
  ]
  await submitLocal(join(home!, proposalFolder.name))
  await wait([...inventory, '!' + one(proposal),
    all(ready + ' li bdi') + '.filter(el=>el.getClientRects().length).map(el=>el.textContent).join(",")===' +
      quote([related.name, control.name, ...proposalFolder.header.split('\t')].join(',')),
  ].join(' && '))
  await observe('assistant mixed names and header', off)
  await submitLocal(proposalFolder.question)
  await wait([
    ...inventory, contains(ready, translate('en', 'research.assistant.headerSnapshot')),
    contains(proposal + ' h3', translate('en', 'research.assistant.proposalTitle')),
    contains(proposal + ' bdi', 'forecast − obs'), one(proposal + ' > code') + '?.innerText===' + quote(command),
    contains(proposal, translate('en', 'research.assistant.proposalClaim')),
    contains(proposal, translate('en', 'research.assistant.proposalCheck')),
    contains(proposal, translate('en', 'research.assistant.mixedTestNext')),
    contains(proposal + ' details summary', translate('en', 'research.assistant.mixedHeaderVersion')),
    one(proposal + ' details > code') + '?.textContent===' + quote(proposalFolder.headerDigest),
  ].join(' && '))
  await observe('assistant hypothesis without rows or PDF text', off)
  await shot('assistant-hypothesis')
  await submitLocal(command)
  await wait([
    ...local, reads + '==="directory,papers,header,table,pdf,pdf"', '!' + one(proposal),
    contains(ready + ' h2', translate('en', 'research.assistant.tablePapers')),
    contains(tested + ' h3', translate('en', 'research.assistant.mixedTestTitle')),
    contains(tested + ' bdi', 'forecast − obs'), contains(tested, translate('en', 'research.assistant.reportRejected')),
    all(tested + ' details > code') + '.map(el=>el.textContent).join(",")===' +
      quote([proposalFolder.headerDigest, proposalFolder.tableDigest].join(',')),
    contains(ready, translate('en', 'research.assistant.pairAuto')),
    contains(ready, translate('en', 'research.assistant.tablePairs', { valid: 2, rows: 2 })),
    contains(ready, translate('en', 'research.assistant.pairCheck', { excluded: 0 })),
    contains(ready, translate('en', 'research.assistant.pairSensitive')),
    all(ready + ' dl dt') + '.some(el=>el.getClientRects().length && el.innerText===' +
      quote(translate('en', 'research.assistant.tableBias')) + ' && el.nextElementSibling?.innerText==="0.5")',
  ].join(' && '))
  const location = translate('en', 'research.library.reader.location', { page: 1, paragraph: 2 })
  await wait([
    contains(ready, translate('en', 'research.assistant.mixedContext')),
    all(ready + ' figure') + '.length===1',
    contains(ready + ' figcaption bdi', related.title), contains(ready + ' figcaption', location),
    one(ready + ' figcaption details > code') + '?.textContent===' + quote(related.digest),
    contains(ready + ' figure blockquote', related.excerpt),
    all(ready + ' bdi') + '.some(el=>el.textContent===' + quote(control.title) +
      ' && el.parentElement.innerText.includes(' + quote(translate('en', 'research.assistant.mixedUnrelated')) +
      ') && el.parentElement.querySelector("details > code")?.textContent===' + quote(control.digest) + ')',
    '!' + one(ready) + '.textContent.includes(' + quote(control.excerpt) + ')',
  ].join(' && '))
  await observe('assistant hypothesis checked locally', selected, 2)
  await shot('assistant-hypothesis-tested')

  // Reverse the previous comparison for one timestamp, without resending the path.
  const point = ready + ' section'
  const reread = reads + '==="directory,papers,header,table,pdf,pdf,table"'
  await submitLocal(proposalFolder.point)
  await wait([
    ...local, reread, '!' + one(ready + ' :is(dd,figure)'), '!' + contains(ready, related.title),
    contains(ready, translate('en', 'research.assistant.tableShape', { rows: 2, columns: 3 })),
    all(point + ' h4') + '.some(el=>el.getClientRects().length && el.textContent==="obs − forecast = 1")',
    contains(point, 'obs = '), contains(point, 'forecast = '),
    '!!' + one(point + ' time[datetime="2018-01-01T01:00:00.000Z"]'),
    contains(point, translate('en', 'research.assistant.tableRow', { row: 2 })),
    contains(point, translate('en', 'research.assistant.pointLimit')),
  ].join(' && '))
  await observe('assistant exact-time difference', selected, 2)
  await shot('assistant-table-point')
  await click(translate('en', 'common.close'), ready)
  await wait('!' + one(response) + ' && ' + composerOff + ' && ' + reread)
  await observe('assistant hypothesis closed', off)
}

// One composer turn selects a folder, names the forecasts and asks for a
// report. Only the user's export click should trigger the verification read.
async function localTableReport(response: string, off: Status, composerOff: string) {
  const { en } = await import('../../../desktop/src/i18n/locales/en')
  const ready = response + '[data-stage="ready"]'
  const report = ready + ' section'
  const trigger = button(en['research.assistant.reportExport'], report)
  const calls = 'window.desktopHost.files.smokeReads()'
  const before = Number((await step('eval', calls + '.length')).stdout.trim())
  assert.ok(Number.isSafeInteger(before) && before > 0)
  const reads = calls + '.slice(' + before + ').join(",")'
  await submitLocal(folderPrompt(home!, reportFolder.name) + '\n' + reportFolder.question)
  await wait([
    composerOff, reads + '==="directory,file"', contains(ready + ' h3', reportFolder.table), '!' + contains(ready, home!),
    contains(report + ' header h3', en['research.assistant.reportTitle']),
    contains(report + ' h4 bdi', 'obs'), '!!(' + trigger + ')?.getClientRects().length',
    JSON.stringify(reportVisible) + '.every(value=>' + one(report) + '.innerText.includes(value))',
    '!' + JSON.stringify(reportExcluded) + '.some(value=>' + one(report) + '.textContent.includes(value))',
    all(report + ' table tbody tr') + '.map(row=>[row.querySelector("th bdi").textContent,' +
      '...[...row.querySelectorAll("td")].map(el=>el.textContent)].join("|")).join(";")' +
      '==="baseline|3.5|3.53553|0.5;candidate|3|3.60555|2"',
    all(report + ' details code') + '.some(el=>el.textContent===' + quote(reportFolder.digest) + ')',
  ].join(' && '))
  await observe('assistant three-column report', off)
  await shot('assistant-table-report')
  const exported = await step('eval', captureReport(trigger))
  assert.equal(exported.stdout.trim(), 'true', 'Markdown download and report checks')
  await wait(reads + '==="directory,file,file" && ' + composerOff)
  await observe('assistant Markdown export verified', off)
  await click(en['common.close'], ready)
  await wait('!' + one(response) + ' && ' + composerOff)
}

// The provider only admits the previous proposal and critique, then the
// ordinary title. None of these local turns has a model allowance.
async function localPaperComparison(response: string, off: Status, composerOff: string) {
  const { translate } = await import('../../../desktop/src/i18n/catalog')
  const ready = response + '[data-stage="ready"]'
  const result = ready + ' section h4'
  const location = translate('en', 'research.library.reader.location', { page: 1, paragraph: 2 })
  const table = join(home!, signalTable.name)
  async function submit(name: string, text: string, checks: string[], highlight = false) {
    await submitLocal(text)
    await wait([
      composerOff, contains(ready + ' h2', translate('en', 'research.assistant.tablePapers')),
      contains(ready, translate('en', 'research.assistant.tablePapersLimit')),
      contains(ready + ' h3', signalTable.name),
      all(ready + ' code') + '.map(el=>el.textContent).join(",")==="01,1"',
      contains(ready, translate('en', 'research.assistant.tableExcluded', { count: 1 })),
      all(ready + ' figure') + '.some(el=>el.getClientRects().length && el.querySelector("figcaption")?.innerText.includes(' +
        quote(location) + ') && el.querySelector("blockquote")?.innerText.includes(' + quote(draftExcerpt) + ')' +
        (highlight ? ' && el.querySelector("blockquote mark")?.textContent===' + quote(paperTerms.match) : '') + ')',
      '!' + one(ready + ' [data-testid="research-assistant-details"]'),
      '!' + contains(ready, home!), '!' + contains(ready, '7314.625'),
      ...checks,
    ].join(' && '))
    await observe('assistant ' + name, { ...off, papers: true })
    await shot('assistant-' + name)
  }
  async function close(stage: string) {
    await click(translate('en', 'common.close'), ready)
    await wait('!' + one(response) + ' && ' + composerOff)
    await observe(stage, off)
  }
  for (const { name, text, delta, minutes } of [
    { name: 'joint', text: paperTableQuestion(pdf!, table), delta: '−9', minutes: 30 },
    { name: 'joint-follow-up', text: signalTable.earlier, delta: '−6', minutes: 19 },
  ]) {
    await submit(name, text, [
      contains(result, signalTable.field),
      contains(result, translate('en', 'research.assistant.tableChange', { delta })),
      contains(result, translate('en', 'research.assistant.tableElapsed', { minutes })),
    ])
  }
  await close('assistant joint closed')

  // A new joint input can ask about a quoted term without a calculation.
  // The next turn reuses both selections and the filter, not the old match.
  const matches = translate('en', 'research.assistant.passageMatches')
  const noMatch = translate('en', 'research.assistant.passageNoMatch')
  const field = all(ready + ' dt') + '.some(el=>el.textContent===' + quote(signalTable.field) + ')'
  await submit('joint-match', paperTableQuestion(pdf!, table, paperTermsQuestion), [
    field, contains(ready, paperTermsQuestion), contains(ready, matches), '!' + contains(ready, noMatch),
  ], true)
  await submit('joint-no-match', paperTermsFollowUp, [
    field, contains(ready, paperTermsFollowUp), contains(ready, noMatch),
    '!' + contains(ready, matches), '!' + contains(ready, paperTermsQuestion), '!' + one(ready + ' mark'),
  ])
  await close('assistant joint passages closed')

  // A fresh PDF, followed by a pathless query. The second lookup must
  // replace the first set of hits without borrowing the paper overview.
  for (const [index, term] of [paperTerms.match, paperTerms.absent].entries()) {
    const text = 'Search my local PDFs for "' + term + '"'
    await submitLocal(index === 0 ? text + '\n"' + pdf + '"' : text)
    const summary = translate('en', 'research.assistant.lookupSummary', { terms: term })
    await wait([
      composerOff, contains(ready, summary), '!' + contains(ready, home!),
      '!' + one(ready + ' [data-testid="research-assistant-details"]'),
      ...(index === 0
        ? [contains(ready + ' blockquote mark', term), contains(ready + ' figcaption', location)]
        : [contains(ready, translate('en', 'research.library.reader.empty')), '!' + one(ready + ' blockquote'),
          '!' + contains(ready, translate('en', 'research.assistant.passagesPartial'))]),
    ].join(' && '))
    const stage = index === 0 ? 'lookup' : 'lookup-miss'
    await observe('assistant ' + stage, { ...off, papers: true })
    await shot('assistant-' + stage)
  }
  await close('assistant paper lookup closed')
}

const researchSwitches = (label: string) => all('[role="switch"]') + '.filter(el=>el.getClientRects().length && ' +
  '(el.getAttribute("aria-label") || document.getElementById(el.getAttribute("aria-labelledby"))?.textContent' +
  ' || el.labels?.[0]?.innerText.trim())===' + quote(label) + ')'

async function promptHistory(session = id) {
  const history = await fetch(base + '/api/sessions/prompt-history?sessionOnly=1&sessionId=' + session, {
    headers: { Authorization: 'Bearer ' + token, Origin: 'file://', 'Sec-Fetch-Mode': 'cors' },
    redirect: 'error', signal: AbortSignal.timeout(3000),
  })
  assert.equal(history.status, 200, 'Assistant prompt history read')
  return (await history.json() as { entries: { display: string }[] }).entries
}

async function assistantFolderOnly() {
  const { folderName, reviewName, scriptName, otherName, paperName } = await import('./desktopFolder')
  const line = process.env.SMOKE_FOLDER_LINE
  assert.ok(line && /^precipitation = \[\]  # offline sample [a-f0-9]{8}$/.test(line))
  const directory = join(project!, folderName)
  const off = { papers: false, github: false, brainstorm: false }
  const active = { papers: true, github: true, brainstorm: true }
  const group = await researchNav()
  const switches = researchSwitches('Research Brainstorm')
  const toggle = switches + '[0]'
  const composer = switches + '.length===1 && ' + all(DESKTOP_SMOKE_COMPOSER_SELECTOR) +
    '.filter(el=>el.getClientRects().length).length===1 && !' + one(brainstorm)
  const response = '[data-testid="research-assistant-response"]'
  const ready = response + '[data-stage="ready"]'
  const inventory = [paperName, scriptName].map(name => contains(ready, name)).join(' && ') +
    ' && !' + contains(ready, otherName) + ' && !' + contains(ready, directory) + ' && !' + one(response + ' [role="alert"]')
  await wait(composer + ' && !' + toggle + '.checked')
  await observe('before local folder search', off)
  await activate(toggle, 'Space')
  await wait(composer + ' && ' + toggle + '.checked && ' + all(group + ' button[aria-description="Ready"]') + '.length===3')
  const proposed = '[data-testid="research-plan"] ol[aria-label="拟进行"]'
  await submitLocal('请自行查找 ' + directory + ' 中的降水相关论文和脚本')
  await wait('!!' + one(response + '[data-stage="reading"]') + ' && ' + composer +
    ' && ' + contains(proposed, '在指定目录中筛选资料') + ' && ' + contains(proposed, '列出可用资料与限制'))
  await shot('folder-planning')
  await wait(inventory + ' && !' + one(ready + ' blockquote') + ' && !' + contains(ready, line) + ' && ' + composer)
  await observe('local inventory only', active, 0, 'offline')
  await shot('folder-inventory')
  await submitLocal('再读刚才找到的脚本')
  await wait(contains(proposed, '从上次清单中筛选资料') + ' && ' + contains(proposed, '核对文件版本，定位原文'))
  // Once excerpts exist, unopened resources move under the disclosure.
  // Check the visible preview first, then expand to check the full inventory.
  await wait('!!' + one(ready + ' details:not([open]) > summary') + ' && ' + all(ready + ' blockquote') + '.length===1' +
    ' && ' + contains(ready + ' figure figcaption', scriptName) + ' && ' + contains(ready + ' figure figcaption', 'Line 4') +
    ' && ' + one(ready + ' blockquote code') + '?.textContent===' + quote(line) + ' && ' + composer + ' && ' + toggle + '.checked')
  await activate(one(ready + ' details > summary'), 'Enter')
  await wait(inventory + ' && !!' + one(ready + ' details[open]') + ' && ' + all(ready + ' blockquote') + '.length===1')
  await observe('bound local script excerpt only', active, 0, 'offline')
  assert.deepEqual(await promptHistory(), [], 'Folder requests must stay out of ordinary history')
  await shot('folder-reading')
  const study = join(project!, reviewName)
  await submitLocal('请比较两套风速预报在共同站点上的误差，核对文献索引与原文。\n"' + study + '"')
  const checked = ['candidate.csv', 'baseline.csv', 'MAE', 'RMSE', '0.75', '10.5555/offline-index',
    '10.5555/offline-body', '不一致'].map(label => contains(ready, label)).join(' && ')
  await wait(checked + ' && ' + contains(proposed, '共同样本') + ' && ' + composer +
    ' && !' + one(response + ' [role="alert"]') + ' && !' + contains(ready, study))
  await observe('mixed sources verified on device', active, 0, 'offline')
  assert.deepEqual(await promptHistory(), [], 'Calculations and citation identities leaked into ordinary history')
  await shot('folder-verified')

  const { zh } = await import('../../../desktop/src/i18n/locales/zh')
  const question = '请核对论文表 2 的表头、单位和所有数值。\n"' + pdf + '"'
  const table = ready + ' figure [role="table"]'
  const values = ['Depth (m)', 'Probability', '0.1', '85 %', '0.5', '62 %']
  const discuss = button(zh['research.assistant.paperDiscuss'], ready)
  const printed = [
    composer, toggle + '.checked', contains(ready, zh['research.assistant.figureText']),
    contains(ready + ' figure blockquote', 'probability of freezing.'),
    all(table) + '.length===1', all(table + ' [role="row"]') + '.length===3',
    all(table + ' button') + '.map(el=>el.textContent).join("|")===' + quote(values.join('|')),
    '!' + contains(ready, project!), '!' + one(response + ' [role="alert"]'),
  ].join(' && ')
  await submitLocal('仅本机。' + question)
  await wait(printed + ' && !(' + discuss + ')')
  await observe('printed values checked without sharing', active, 1, 'offline')
  await step('eval', one(table) + '.scrollIntoView({block:"center",behavior:"instant"})')
  await shot('folder-table')
  await click('62 %', table)
  await wait(one(library + ' blockquote') + '?.textContent==="62 %" && ' +
    contains(library, 'Text verified · page 1, paragraph') + ' && !!' + one(library + ' canvas') +
    ' && !!' + one(library + ' svg[viewBox][preserveAspectRatio="none"] rect'))
  await shot('folder-cell-original')
  await step('press', 'Escape')
  await wait('!' + one(library) + ' && ' + printed + ' && !(' + discuss + ')')

  // A new explicit path starts a fresh research turn. Inspect the proposed
  // hand-off, then dismiss it without creating a chat or authorizing a model.
  await submitLocal(question)
  await wait(printed + ' && !!(' + discuss + ')')
  await activate(discuss)
  const consent = named(dialog, zh['research.library.chat'])
  await wait(contains(consent, zh['research.assistant.paperDraft']) + ' && ' +
    contains(consent, zh['research.library.newChat']) + ' && !' + contains(consent, project!))
  await shot('folder-selection-review')
  await click(zh['common.cancel'], consent)
  await wait('!' + one(consent) + ' && ' + printed + ' && !!(' + discuss + ')')
  await observe('selection review cancelled', active, 1, 'offline')
  assert.deepEqual(await promptHistory(), [], 'A paper or consent turn reached ordinary history')
  // Consent binds the reviewed set. It must not submit the user's draft.
  await activate(discuss)
  await wait(contains(consent, zh['research.assistant.paperDraft']) + ' && ' + contains(consent, 'alpha.pdf'))
  await click(zh['research.library.newChat'], consent)
  const live = (selector: string) => all(selector) + '.find(el=>el.getClientRects().length && !el.closest("[inert]"))'
  const hero = live('[data-testid="empty-session-hero"]')
  const field = live(DESKTOP_SMOKE_COMPOSER_SELECTOR)
  const draft = '((' + field + ')?.value ?? (' + field + ')?.innerText ?? "")'
  const retained = draft + '.trim()===' + quote(question.split('\n')[0]!) +
    ' && !' + draft + '.includes(' + quote(project!) + ')'
  const trailer = live('[data-testid="chat-input-toolbar-leading"]')
  const send = live(named('button', zh['common.send']))
  const otherTab = '[data-testid="tab-bar"] .tab-strip-item[data-active="false"]'
  await wait([
    '!' + one(consent), retained, hero + '?.innerText.includes(' + quote(zh['research.library.chat']) + ')',
    trailer + '?.innerText.includes(' + quote(zh['research.library.readingCount'].replace('{count}', '1')) + ')',
    send + '?.disabled===false', '!(' + live(group) + ')', all(otherTab) + '.length===1',
  ].join(' && '))
  await shot('folder-verified-draft')
  const linked = await readSelectionState('reviewed selection')
  assert.ok(linked.chatId && linked.chatId !== id && linked.paperScope && linked.picks.length === 1)
  assert.deepEqual(await promptHistory(linked.chatId), [])
  await activate(one(otherTab))
  await wait('!!(' + live(group) + ') && ' + all(otherTab) + '.length===1')
  await activate(one(otherTab))
  await wait(retained + ' && ' + send + '?.disabled===true && ' +
    hero + '?.innerText.includes(' + quote(zh['research.library.readingEnded']) + ')')
  await shot('folder-ended-draft')
  const ended = await readSelectionState('released selection')
  assert.ok(!ended.chatId && !ended.paperScope)
  await click(zh['research.library.readingBack'])
  await wait('!!(' + live(group) + ')')
  assert.deepEqual(await promptHistory(), [])
  assert.deepEqual(await promptHistory(linked.chatId), [])
}

async function assistantQuestionOnly() {
  const { question, blockedQuestion, blockedAnswer, objective, paperTitle, repoName } = await import('./desktopQuestion')
  const calculation = calculationOnly ? await import('./desktopCalculation') : undefined
  const selection = selectionOnly ? await import('./desktopSelection') : undefined
  const local = selection?.fixture ?? calculation?.fixture
  const goal = local?.objective ?? objective
  const publicCount = local ? '—' : '1'
  const off = { papers: false, github: false, brainstorm: false }
  const active = { papers: true, github: true, brainstorm: true }
  const group = await researchNav()
  const labels = ['Research library', 'GitHub tracking', 'Brainstorm']
  const tools = one(group)
  const shortcuts = all(named('[role="group"]', 'Research')) + '.length===1 && ' +
    tools + '?.getBoundingClientRect().left>innerWidth/2 && ' + tools + '.getBoundingClientRect().top<100 && ' +
    all(group + ' button') + '.length===3 && ' + labels.map(label =>
      all(named('button', label)) + '.filter(b=>b.getClientRects().length).length===1 && !!(' + button(label, group) + ')'
    ).join(' && ')
  const switches = researchSwitches('Research Brainstorm')
  const toggle = switches + '[0]'
  const composer = switches + '.length===1 && ' + all(DESKTOP_SMOKE_COMPOSER_SELECTOR) +
    '.filter(el=>el.getClientRects().length).length===1 && !' + one(brainstorm)
  const plan = '[data-testid="research-plan"]'
  const sources = plan + ' [data-testid="research-sources"]'
  const status = sources + ' [role="status"]'
  await wait('document.documentElement.lang.startsWith("en") && ' + shortcuts + ' && ' + composer + ' && !' + toggle + '.checked')
  await observe('before ordinary question', off)
  await activate(toggle, 'Space')
  await wait(composer + ' && ' + toggle + '.checked && ' + all(group + ' button[aria-description="Ready"]') + '.length===3')
  const watch = selection?.watchSelection ?? calculation?.watchDraft
  if (watch) await step('eval', watch)
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR,
    selection?.selectionQuestion ?? calculation?.calculationQuestion ?? (blockedOnly ? blockedQuestion : question))
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(contains(plan + ' ol[aria-label="拟进行"]', '盘点资料，核对来源和可用范围') +
    ' && !' + contains(plan, '条研究回执') + ' && ' + composer)
  await shot('question-planning')
  await wait([goal.question, goal.alternative, goal.test, '仅有计划', '已收到 1 条研究回执']
    .map(text => contains(plan, text)).join(' && ') + ' && ' + contains(status, '公开文献 ' + publicCount) +
    ' && ' + contains(status, '公开仓库 ' + publicCount) + ' && !' + contains(status, '检索中…'), true)
  await wait(shortcuts + ' && ' + composer + ' && ' + toggle + '.checked')
  await observe('question and automatic sources', active, 0, 'offline')
  await shot('question-receipt')
  if (local) {
    const answer = all('[data-message-shell="assistant"] .chat-reading-markdown')
    await wait(contains(plan + ' span[role="status"]', '1 项中 1 项待补') +
      ' && ' + contains(plan + ' ol li', '证据不足') + ' && ' + contains(plan + ' ol li', '已引用计算结果') +
      ' && ' + contains(plan, selection ? '已收到 4 条研究回执' : '已收到 3 条研究回执') +
      (selection ? ' && ' + contains(plan + ' ol li', selection.fixture.label) : '') +
      ' && ' + answer + '.length===1 && ' + answer + '[0].innerText.trim()===' + quote(local.final) +
      ' && ' + shortcuts + ' && ' + composer + ' && ' + toggle + '.checked')
    await observe('one local calculation, inconclusive review, no imports', active, 0, 'offline')
    await shot(selection ? 'question-selection' : 'question-calculation')
    await step('eval', 'window.checkFixtureAnswer()')
    if (selection) {
      const open = plan + ' ol li button[aria-haspopup="dialog"]'
      const data = '[role="dialog"] [data-testid="study-source"]'
      await wait(all(open) + '.length===1 && !' + one(data))
      await step('eval', '(() => { const el=' + one(open) + '; const r=el.getBoundingClientRect(); ' +
        'const hit = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); ' +
        'if (!el.contains(hit)) throw Error("Evidence control is occluded by " + hit?.tagName) })()')
      await step('click', open)
      await wait(contains('[role="dialog"]', '查看依据'))
      await wait(contains(dialog + ' strong[title="change.delta"]', '终值 − 初值 = 4.5'))
      const records = all(data + ' table tr') + '.map(tr=>Array.from(tr.cells).slice(1).map(cell=>cell.textContent).join(","))'
      await wait(records + '[0]==="station_id,level,fixture_utc,fixture_temp_c" && ' +
        records + '.includes("007,0850,2024-03-10T02:00Z,21.625") && ' + contains(data, 'SHA-256') +
        ' && !' + contains(plan, 'fixture_temp_c') + ' && !' + contains(data, 'synthetic-atmosphere.csv'))
      await wait(all(data + ' [data-selected-row]') + '.map(el=>el.getAttribute("data-selected-row")).join(",")==="1,4,7"')
      await shot('question-verified-source')
      await step('press', 'Escape')
      await wait('!' + one(data) + ' && ' + contains(plan + ' ol li', selection.fixture.label))
    }
    return
  }
  if (blockedOnly) {
    // Glob is a separate read-only tool. Only plan, inspect and review
    // contribute to the study count. Never accept prose as a verdict badge.
    const summaries = all('[data-activity-summary]') + '.filter(el=>el.getClientRects().length)'
    await wait(contains(plan + ' span[role="status"]', '1 项中 1 项待补') +
      ' && ' + contains(plan + ' ol li', '受阻') + ' && ' + contains(plan, '已收到 3 条研究回执') +
      ' && !' + contains(plan, '记录已核对') + ' && ' + contains('body', blockedAnswer) +
      ' && ' + summaries + '.some(el=>el.innerText.includes("searched for files"))' +
      ' && !' + summaries + '.some(el=>el.innerText.includes("found files"))' +
      ' && ' + shortcuts + ' && ' + composer + ' && ' + toggle + '.checked')
    await observe('CSV search empty, review blocked, no imports', active, 0, 'offline')
    await shot('question-blocked')
    return
  }
  await activate(one(sources + ' button[aria-expanded="false"]'))
  await wait([paperTitle, repoName, '引用前需核对原文或代码。', '使用文献', '使用仓库']
    .map(text => contains(sources, text)).join(' && '))
  await shot('question-candidates')
  // Inspect only after the agent has finished planning and locating the sources.
  await click('Brainstorm', group)
  // The surrounding desktop stays English. The review follows the question language.
  await wait([question, objective.question, objective.alternative, objective.test, '待核验', '计划已记录']
    .map(text => contains(brainstorm, text)).join(' && '))
  await shot('question-review')
  await click('返回研究对话', brainstorm)
  await wait(composer + ' && ' + toggle + '.checked && ' + contains(plan, objective.question))
  await observe('review returned to the same session without imports', active, 0, 'offline')
}

// No PDF or other source is seeded. The local provider accepts only this
// question and the exact preceding result for each independent review.
async function modelTree() {
  const { correction, directions, findings, recheck, treeQuestion } = await import('./desktopTree')
  const off = { papers: false, github: false, brainstorm: false }
  const active = { papers: true, github: true, brainstorm: true }
  const toggle = researchSwitches('科研创新') + '[0]'
  const tree = named(dialog, '研究树')
  const details = named(tree + ' section', '节点详情')
  const nodes = tree + ' [role="treeitem"]'
  const node = (kind: string, text: string) => all(nodes) + '.find(el=>el.textContent.startsWith(' +
    quote(kind) + ') && el.textContent.includes(' + quote(text) + '))'
  const selected = nodes + '[aria-selected="true"]'
  const model = all(details + ' [role="switch"]') +
    '.find(el=>document.getElementById(el.getAttribute("aria-labelledby"))?.textContent.includes("探索和独立复核"))'
  const start = button('启动探索', details)
  await wait('document.documentElement.lang==="zh-CN" && ' + toggle + '?.checked===false')
  await observe('before question', off)
  await activate(toggle, 'Space')
  await wait(contains('body', 'Desktop UI Smoke (isolated) · mock-opus'))
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, '研究树：' + treeQuestion)
  await step('wait', 'button[aria-label="运行"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(contains(selected, treeQuestion) + ' && ' + contains(tree, '树内任务调用模型 0 次'))
  await observe('question only', active, 0, 'offline')
  await click('从这里继续', details)
  await wait(model + '?.checked===false && ' + all(details + ' textarea') + '[1]?.value==="" && (' + start + ')?.disabled')
  await activate(model, 'Space')
  await wait(model + '?.checked && ' + contains(details, '模型意见不能替代实验复算') + ' && !(' + start + ')?.disabled')
  await shot('tree-model-opt-in')
  await activate(start)
  await wait(contains(tree, '0/2 个方向已处理') + ' && ' + contains(tree, '探索中') + ' && ' + contains(tree, '树内任务调用模型 3 次'))
  await shot('tree-running')
  await wait(contains(tree, '树内任务调用模型 7 次') + ' && !!' + node('独立校验', recheck) +
    ' && !!' + node('修正分支', correction) + ' && ' + directions.map(text => '!!' + node('研究方向', text)).join(' && '))
  await activate(node('阶段结论', findings[0].hypothesis), 'Enter')
  await wait(contains(details, '已有修正，待重查') + ' && (' + button('从这里继续', details) + ')?.disabled')
  await shot('tree-superseded')
  await activate(all(details + ' button') + '.find(el=>el.innerText.startsWith("修正分支 #"))', 'Enter')
  await wait(contains(selected, correction) + ' && ' + node('阶段结论', findings[0].hypothesis) +
    '?.textContent.includes("待重查")')
  await step('click', details + ' h4')
  await shot('tree-correction')
  await activate(node('假设', findings[2].hypothesis), 'Enter')
  await click('对比分支', details)
  await activate(node('独立校验', recheck), 'Enter')
  const agents = all(details + ' bdi') + '.map(el=>el.innerText.trim()).filter(Boolean)'
  await wait('new Set(' + agents + ').size===2 && ' + contains(details, recheck) + ' && ' +
    contains(details, findings[2].reasoning) + ' && ' + contains(details, '引文 缺少依据'))
  await step('click', details + ' h4')
  await shot('tree-independent-review')
  await click('阶段结论', tree)
  const rows = tree + ' section:first-child li'
  await wait(all(rows) + '.length===2 && ' + all(rows) + '.every(el=>el.innerText.includes("待核验")) && ' +
    [1, 2].map(i => all(rows) + '.some(el=>el.innerText.includes(' + quote(findings[i]!.hypothesis) + '))').join(' && '))
  await shot('tree-findings')
  await activate(all(rows) + '.find(el=>el.innerText.includes(' + quote(findings[2].hypothesis) + ')).querySelector("button")')
  await wait(contains(selected, '阶段结论') + ' && ' + contains(selected, findings[2].hypothesis) +
    ' && ' + contains(selected, '待核验') + ' && ' + contains(details, '执行者') +
    ' && ' + contains(details, '假设和结论仍待核验'))
  await shot('tree-revised-finding')
  await observe('reviewed without source access', active, 0, 'offline')
  await step('press', 'Escape')
  await wait('!' + one(tree))
  const summary = '待核验 · ' + findings[2].hypothesis
  await wait('!!(' + button(summary) + ') && !(' + button('待核验 · ' + findings[0].hypothesis) + ')')
  await shot('tree-chat-summary')
  await click(summary)
  await wait(contains(selected, findings[2].hypothesis) + ' && ' + contains(tree, '树内任务调用模型 7 次'))
  await step('press', 'Escape')
  await wait('!' + one(tree))
  // Use the number shown by the conversation, not the visual sort position.
  const response = one('[data-testid="research-assistant-response"]')
  const ordinal = Number((await step('eval', 'Number(' + response + '.innerText.match(/研究树 #(\\d+)：/)?.[1])')).stdout)
  assert.ok(Number.isSafeInteger(ordinal) && ordinal > 1)
  const question = '按季节拆开后还成立吗？'
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, '研究树 #' + ordinal + '：' + question)
  await step('wait', 'button[aria-label="运行"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(contains(selected, findings[2].hypothesis) + ' && ' + contains(tree, '树内任务调用模型 7 次') +
    ' && ' + one(details + ' textarea') + '?.value.endsWith(' + quote(question) + ') && ' + model + '?.checked===false')
  await wait(one(details + ' select option:checked') + '?.textContent.startsWith(' + quote('#' + ordinal + ' · ') + ')' +
    ' && (el => el.scrollHeight - el.scrollTop <= el.clientHeight + 1)(' + one(details + ' textarea') + ')')
  await step('eval', one(details + ' textarea') + '.scrollIntoView({block:"center",behavior:"instant"})')
  await shot('tree-chat-follow-up')
  await step('press', 'Escape')
  await wait('!' + one(tree))
  await observe('follow-up retained the selected node', active, 0, 'offline')
  await activate(toggle, 'Space')
  await observe('model tree disabled', off)
  assert.deepEqual(await promptHistory(), [], 'Tree-only prompts must stay out of ordinary history')
}

// Exercise the normal composer, its native switch and the production report.
// No form values, research endpoints, grants or store mutations are injected.
async function assistant() {
  const off = { papers: false, github: false, brainstorm: false }
  const active = { papers: true, github: true, brainstorm: true }
  const switches = researchSwitches('Research Brainstorm')
  const toggle = switches + '[0]'
  const editor = DESKTOP_SMOKE_COMPOSER_SELECTOR
  const mainOnly = all(editor) + '.filter(el=>el.getClientRects().length).length===1 && !' + one(brainstorm)
  const response = '[data-testid="research-assistant-response"]'
  const report = response + ' details[data-testid="research-assistant-details"]'
  const composerOff = switches + '.length===1 && ' + toggle + '.checked===false && ' + mainOnly
  await wait(composerOff)
  await observe('assistant default', off)
  await localInventories(response, off, composerOff)
  await localChanges(response, off, composerOff)
  await localProposal(response, off, composerOff)
  await localTableReport(response, off, composerOff)
  await activate(toggle, 'Space')
  await wait(toggle + '?.checked && ' + mainOnly + ' && ' +
    contains('body', 'Desktop UI Smoke (isolated) · mock-opus'))
  await step('type', editor, assistantQuestion + ' "' + pdf + '"')
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await shot('assistant-composer')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait('!!' + one(response + '[data-stage="ready"]') + ' && ' + mainOnly)
  await observe('assistant paper and study', active, 1, 'offline')
  await wait(contains(response, 'Recorded automatically'))
  await shot('assistant-result')
  const group = await researchNav()
  await click('Brainstorm', group)
  await wait(contains(brainstorm, 'The 24-hour rainfall total may reach 35 mm.') + ' && !' +
    one(brainstorm + ' select') + ' && !' + one(brainstorm + ' textarea'))
  await shot('assistant-brainstorm')
  await click('Back to research chat', brainstorm)
  await wait(mainOnly + ' && ' + toggle + '?.checked')
  await click('Research library', group)
  const papers = named('section', 'Research library')
  await wait('!!(' + button('Use selection in chat', papers) + ') && !(' + button('Open project library', papers) + ')')
  await observe('same selection in the library', active, 1, 'offline')
  await shot('assistant-library')
  await click('Use selection in chat', papers)
  await wait(mainOnly + ' && ' + toggle + '?.checked && !!' + one(response))
  await click('Remove selection from this turn')
  await observe('back from the library', active, 1, 'offline')
  await activate(one(report + ':not([open]) > summary'))
  await wait(contains(report, assistantQuestion))
  await click('Hypotheses · 1', report)
  const hypotheses = named(report + ' [role="tabpanel"]', 'Hypotheses')
  await wait(contains(hypotheses, 'The 24-hour rainfall total may reach 35 mm.') + ' && ' +
    contains(hypotheses, 'Check sample completeness.'))
  await step('eval', one(hypotheses) + '.scrollIntoView({block:"start",behavior:"instant"})')
  await shot('assistant-critique')
  await click('Evidence · 1', report)
  const article = named(report + ' [role="tabpanel"]', 'Evidence') + ' article'
  await wait(contains(article + ' blockquote', draftExcerpt))
  await activate(one(article + ' button[aria-label^="Verify source"]'))
  await wait(contains(library + ' blockquote', draftExcerpt) + ' && ' +
    contains(library, 'Text verified · page 1, paragraph 2') + ' && !!' + one(library + ' canvas') +
    ' && !!' + one(library + ' svg[viewBox][preserveAspectRatio="none"] rect'))
  await shot('assistant-original')
  await step('press', 'Escape')
  await wait('!' + one(library) + ' && !!' + one(report + '[open]'))
  await assistantTree(response, draftExcerpt)
  await observe('tree kept the original study grant', active, 1, 'offline')
  await activate(toggle, 'Space')
  await wait(toggle + '?.checked===false && !' + one(response) + ' && ' + mainOnly)
  await observe('assistant disabled', off)
  // A fresh activation may recover the project, never the released paper grant.
  await activate(toggle, 'Space')
  await step('type', editor, 'Research tree')
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  const tree = named(dialog, 'Research tree')
  const saved = named(tree + ' select', 'Open a project')
  await wait(one(saved) + '?.options.length===2 && ' + one(saved) + '.options[1].text.includes(' + quote(assistantQuestion) + ')')
  await step('focus', saved)
  await step('press', 'ArrowDown')
  await wait(contains(tree, 'Some sources need to be checked again') + ' && ' +
    contains(tree, 'Check the final observation window') + ' && !' + contains(tree, 'The 24-hour rainfall total may reach 35 mm.') +
    ' && !' + contains(tree, draftExcerpt))
  await observe('tree restored without selected originals', active, 0, 'offline')
  await shot('assistant-tree-restored')
  await closeModal(tree)
  await checkRepositoryHistory(group, active, mainOnly)
  await activate(toggle, 'Space')
  await wait(toggle + '?.checked===false && !' + one(response) + ' && ' + mainOnly)
  await observe('tree disabled', off)
  await localPaperComparison(response, off, composerOff)
  await step('type', editor, ordinaryPrompt)
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(contains('body', 'Echo: ' + ordinaryPrompt) + ' && ' +
    contains('body', 'Ordinary chat check') + ' && !' + contains('body', assistantFileName) +
    ' && !' + contains('body', dataFolder.name) + ' && !' + contains('body', folderQuestion) +
    ' && !' + contains('body', proposalFolder.table) + ' && !' + contains('body', proposalFolder.question) +
    ' && !' + contains('body', proposalFolder.point) +
    ' && !' + JSON.stringify(proposalFolder.papers.flatMap(paper => [paper.name, paper.title, paper.excerpt])) +
      '.some(value=>document.body.innerText.includes(value))' +
    ' && !' + contains('body', reportFolder.table) + ' && !' + contains('body', reportFolder.question) +
    ' && !' + contains('body', signalTable.name) + ' && !' + contains('body', draftExcerpt) +
    ' && !' + contains('body', headerQuestion) + ' && !' + contains('body', paperTermsQuestion) + ' && !' + contains('body', paperTermsFollowUp))
  await observe('ordinary conversation', off)
  await shot('assistant-back-to-chat')
  await checkContextView()
  await observe('context closed with research still off', off)
  await assistantTreeAppearance(draftExcerpt)
  verifyAssistantPrompts(await promptHistory())
}

// Use the real controls with a draft, before granting history access or
// sending any message. Check the separately read session after each change.
async function assistantMemoryOnly() {
  const { en } = await import('../../../desktop/src/i18n/locales/en')
  const { memoryLabel } = await import('./desktopMemory')
  const modal = named(dialog, en['research.context.mode'])
  const rows = all('button.sidebar-session-row--active') + '.filter(el=>el.getClientRects().length)'
  const tabs = '[data-testid="tab-bar"] .tab-strip-item'
  const scheduled = named(nav + ' button', en['sidebar.scheduled']) + '[aria-current="page"]'
  const editor = DESKTOP_SMOKE_COMPOSER_SELECTOR
  const draft = 'Keep this comparison in the unsent draft'
  const off = { papers: false, github: false, brainstorm: false }
  const standard = en['research.context.standard']
  const enhanced = en['research.context.enhanced']
  const preserved = one(editor) + '?.innerText.trim()===' + quote(draft) + ' && ' +
    one(editor) + '?.getClientRects().length>0 && !' + one(editor) + '?.closest(\'[aria-hidden="true"],[inert]\') && ' +
    researchSwitches('Research Brainstorm') + '[0]?.checked===false'
  const selected = (label: string) => wait('!!' + one(modal + ' span[title=' + quote(id!) + ']') + ' && (' +
    button(label, modal) + ')?.matches(\'[role="radio"][aria-checked="true"]:not(:disabled)\')')
  // An unsent session has no Session view tabs. Its sidebar context menu
  // opens the same memory dialog without having to manufacture a first turn.
  async function openMenu() {
    await wait(rows + '.length===1')
    await step('eval', '(()=>{const [row]=' + rows + '; const rect=row.getBoundingClientRect();' +
      'row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,' +
      'clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}))})()')
    await click(en['research.context.mode'], '[role="menu"]')
  }
  async function checkModal(stage: string, expected: MemoryMode) {
    await selected(expected === 'standard' ? standard : enhanced)
    const prior = previous
    const state = await observe(stage, off, 0, 'public', expected)
    await wait(contains(modal, en[memoryLabel(expected, state, prior)]))
  }
  await step('type', editor, draft)
  await wait(preserved)
  await openMenu()
  await checkModal('before memory change', 'standard')
  await click(enhanced, modal)
  await checkModal('memory enabled', 'billion-context')
  await shot('memory-enabled')
  await closeModal(modal)
  await wait(preserved)
  await click(en['sidebar.scheduled'], nav)
  const session = tabs + '[data-active="false"]'
  await wait('!!' + one(scheduled) + ' && !!' + one(tabs + '[data-active="true"] [data-tab-type-icon="scheduled"]') +
    // ContentRouter keeps the editor mounted with a layout box behind the current page.
    ' && ' + all(session) + '.length===1 && !!' + one(editor) + '?.closest(\'[aria-hidden="true"][inert]\')')
  await shot('memory-scheduled')
  await activate(one(session))
  await wait(preserved + ' && !' + one(scheduled))
  await shot('memory-chat-draft')
  await openMenu()
  await checkModal('memory after returning', 'billion-context')
  await shot('memory-returned')
  await click(standard, modal)
  await checkModal('memory disabled', 'standard')
  await closeModal(modal)
  await wait(preserved)
  assert.deepEqual(await promptHistory(), [], 'Switching views submitted the draft')
  await step('reload')
  await wait('document.readyState==="complete" && !!' + one(editor) + '?.getClientRects().length', true)
  await openMenu()
  await checkModal('memory after reload', 'standard')
  await shot('memory-reloaded')
  assert.deepEqual(await promptHistory(), [], 'Reload submitted the draft')
}

// Use the visible desktop entry and the same session after a normal exchange.
// Inspecting usage never enables memory tools or sends the unsent next question.
async function checkContextView() {
  const chat = named('[role="tablist"]', 'Session view')
  const panel = named('section', 'Context insights')
  const tabs = named(panel + ' [role="tablist"]', 'Context insights')
  const toggle = researchSwitches('Enable insights for this session') + '[0]'
  const draft = 'Compare the two source windows'
  const editor = DESKTOP_SMOKE_COMPOSER_SELECTOR
  const preserved = one(editor) + '?.innerText.trim()===' + quote(draft)
  await step('type', editor, draft)
  await wait(preserved)
  await click('Context', chat)
  await wait(toggle + '?.checked===false && !' + one(tabs))
  await activate(toggle, 'Space')
  const windowPanel = named(panel + ' [role="tabpanel"]', 'Window')
  await wait(contains(windowPanel, 'Window composition'))
  await shot('context-window')
  await click('Show beside chat')
  await wait('!!(' + button('Expand context view') + ') && ' + preserved + ' && ' +
    one(editor) + '?.getClientRects().length>0 && !!' + one(windowPanel))
  await shot('context-beside-chat')
  await step('set', 'viewport', '760', '960')
  await wait('!(' + button('Expand context view') + ') && !!' + one(windowPanel) +
    ' && !' + one(editor) + '?.getClientRects().length')
  await shot('context-narrow')
  await step('set', 'viewport', '1440', '1040')
  await click('Expand context view')
  for (const [label, text] of [
    ['Requests', 'Trace'], ['Agents', 'Agent fleet'], ['Dashboard', 'recent main sessions'], ['Manage', 'Insights never changes memory mode.'],
  ] as const) {
    await click(label, tabs)
    const page = named(panel + ' [role="tabpanel"]', label)
    await wait(contains(page, text))
    await shot('context-' + label.toLowerCase())
  }
  await click('Chat', chat)
  await wait(preserved)
  await click('Context', chat)
  await wait(toggle + '?.checked===true && !!' + one(tabs))
  await activate(toggle, 'Space')
  await wait(toggle + '?.checked===false && !' + one(tabs))
  await click('Chat', chat)
  await wait(preserved)
  await step('focus', editor)
  await step('press', process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
  await step('press', 'Backspace')
  await wait(one(editor) + '?.innerText.trim()===""')
}

async function checkRepositoryHistory(group: string, active: Status, mainOnly: string) {
  const tracker = named('section', 'GitHub tracking')
  const add = named(dialog, 'Add subscription')
  const history = named('section', 'Commit history')
  const rows = all(history + ' ol > li')
  const search = history + ' input[type="search"]'
  // A cache miss must not silently enable public access or add a watch.
  // The server-side request audit also rejects any call for this other repo.
  const response = '[data-testid="research-assistant-response"]'
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, 'Use cached data only https://github.com/local-sample/observations')
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(contains(response, 'No usable local records for this repository') + ' && ' + mainOnly)
  await observe('cache miss leaves GitHub offline', active, 0, 'offline')
  await shot('assistant-github-cache-miss')
  await click('Close', response)
  await wait('!' + one(response))
  await click('GitHub tracking', group)
  await wait(contains(tracker, 'Your watchlist is empty') + ' && !(' + button('Enable for this session', tracker) + ')')
  await observe('watchlist opened without network access', active, 0, 'offline')
  await click('Add subscription', tracker)
  await step('fill', add + ' input[placeholder="owner/repository"]', 'https://github.com/lab/example')
  await click('Follow and refresh', add)
  await wait('!' + one(add) + ' && !!(' + button('Use in chat', tracker) + ')')
  await click('Commit history', tracker)
  await wait(rows + '.length===9 && ' + contains(history, 'Merge metadata checks') + ' && ' +
    rows + '.filter(row=>[...row.querySelectorAll("span")].some(el=>el.innerText==="Merge")).length===2')
  await observe('anonymous public commit history', active, 0)
  await shot('assistant-commit-history')
  await activate(all(history + ' button') + '.find(el=>el.innerText.includes("Merge metadata checks"))')
  const detail = named(dialog, 'Commit details')
  await wait(contains(detail, 'bbbbbbbb') + ' && ' + contains(detail, 'cccccccc'))
  await shot('assistant-commit-detail')
  await closeModal(detail)
  await step('fill', search, 'station')
  await wait(rows + '.length===3 && ' + contains(history, 'Dashed lines'))
  await step('fill', search, '')
  await click('Browse GitHub', history)
  await wait('(' + button('Browse GitHub', history) + ')?.getAttribute("aria-checked")==="true" && ' +
    rows + '.length===9 && ' + contains(history, 'Merge metadata checks'))
  await shot('assistant-commit-online')
  await click('Use in chat', tracker)
  await wait(mainOnly + ' && !!(' + button('Remove repository from this question') + ')')
  await click('Remove repository from this question')
  await observe('repository returned to composer', active, 0)
}

// Reload the disposable profile and inspect the saved tree without editing it
// or renewing paper access. At the narrow width the details move below the map.
async function assistantTreeAppearance(excerpt: string) {
  const test = (await appearanceCases()).find(row => row.locale === 'zh' && row.theme === 'dark')!
  const off = { papers: false, github: false, brainstorm: false }
  const toggle = researchSwitches(test.labels.toggle) + '[0]'
  const tree = named(dialog, '研究树')
  const saved = named(tree + ' select', '打开已有课题')
  const details = named(tree + ' section', '节点详情')
  const selected = tree + ' [role="treeitem"][aria-selected="true"]'
  const note = 'Check the final observation window'
  await step('eval', appearanceSetup(test))
  await step('reload')
  await wait('document.documentElement.lang==="zh-CN" && document.documentElement.dataset.theme==="dark" && ' +
    toggle + '?.checked===false && !!' + one(DESKTOP_SMOKE_COMPOSER_SELECTOR))
  await observe('dark profile reloaded', off)
  await activate(toggle, 'Space')
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, '研究树')
  await step('wait', 'button[aria-label="运行"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await wait(one(saved) + '?.options.length===2 && ' + one(saved) + '.options[1].text.includes(' + quote(assistantQuestion) + ')')
  await step('focus', saved)
  await step('press', 'ArrowDown')
  await wait(contains(tree, '部分依据需要重新核对') + ' && ' + contains(selected, assistantQuestion))
  for (const { width, height } of viewports) {
    await step('set', 'viewport', String(width), String(height))
    await wait('innerWidth===' + width + ' && innerHeight===' + height)
    await step('click', named(tree + ' button', '适应画布'))
    await capture(test, width, tree, 'tree', ['回到主问题', '缩小', '放大', '适应画布', '定位所选节点'])
  }
  const size = one(selected) + '.getBoundingClientRect().width'
  const before = Number((await step('eval', size)).stdout.trim())
  assert.ok(before > 0)
  await click('放大', tree)
  await wait(size + '>' + before)
  await click('缩小', tree)
  await wait(size + '<=' + (before + 1))
  await activate(all(tree + ' button') + '.find(b=>/^\\d+%$/.test(b.innerText))')
  await wait('Math.abs(' + size + '-' + one(selected) + '.offsetWidth)<1')
  await activate(all(tree + ' [role="treeitem"]') + '.find(el=>el.textContent.includes(' + quote(note) + '))', 'Enter')
  await wait(contains(selected, note) + ' && ' + contains(details, note) + ' && !' + contains(tree, excerpt) +
    ' && !' + contains(tree, 'The 24-hour rainfall total may reach 35 mm.'))
  await step('click', named(tree + ' button', '定位所选节点'))
  await shot('zh-dark-760-tree-selected')
  await step('eval', one(details) + '.scrollIntoView({block:"nearest",behavior:"instant"})')
  await capture(test, viewports[1].width, details, 'tree-details', ['从这里继续'])
  await observe('dark tree read without selected originals', { papers: true, github: true, brainstorm: true }, 0, 'offline')
  await step('press', 'Escape')
  await wait('!' + one(tree))
  await activate(toggle, 'Space')
  await observe('dark tree closed', off)
}

// Reopen a real, saved project from the same chat. The loopback provider
// rejects any extra request, including accidentally enabling a model on follow-up.
async function assistantTree(response: string, excerpt: string) {
  const modal = named(dialog, 'Research tree')
  const tree = '[data-testid="research-tree"]'
  const details = named(tree + ' section', 'Node details')
  const nodes = tree + ' [role="treeitem"]'
  const selected = nodes + '[aria-selected="true"]'
  const node = (text: string) => all(nodes) + '.find(el=>el.textContent.includes(' + quote(text) + '))'
  const hypothesis = 'The 24-hour rainfall total may reach 35 mm.'
  const note = 'Check the final observation window'
  const direction = 'Compare missing and complete hours'
  await click('Research tree', response)
  await wait(contains(selected, assistantQuestion) + ' && !!' + node(hypothesis))
  await activate(node(hypothesis), 'Enter')
  // The critic returned “uncertain”. A saved study must retain that disagreement.
  await wait(contains(details, hypothesis) + ' && ' + contains(details, 'Disputed'))
  await click('Check source 1', details)
  await wait(contains(library + ' blockquote', excerpt) + ' && ' +
    contains(library, 'Text verified · page 1, paragraph 2') + ' && !!' + one(library + ' canvas'))
  await step('press', 'Escape')
  await wait('!' + one(library) + ' && ' + contains(selected, hypothesis))
  await step('click', details + ' h4')
  await shot('assistant-tree-evidence')

  await click('Add a branch or note', details)
  await step('fill', details + ' textarea', note)
  await click('Save', details)
  const pause = all(details + ' [role="switch"]') +
    '.find(el=>document.getElementById(el.getAttribute("aria-labelledby"))?.textContent==="Pause further work")'
  const next = button('Continue here', details)
  await wait(contains(selected, note))
  await activate(pause, 'Space')
  await wait(pause + '?.checked && (' + next + ')?.disabled')
  await click('Go to root', tree)
  await wait(contains(selected, assistantQuestion) + ' && !(' + next + ')?.disabled')
  await activate(node(note), 'Enter')
  await wait(contains(selected, note) + ' && ' + pause + '?.checked && (' + next + ')?.disabled')
  await activate(pause, 'Space')
  await activate(next)
  await wait(one(details + ' textarea') + '?.value.includes(' + quote(note) + ') && ' +
    contains(details, 'Organize locally without a model'))
  await step('find', 'label', 'Research directions', 'fill', direction)
  await click('Start exploration', details)
  await activate(node(direction), 'Enter')
  await wait(contains(selected, direction) + ' && ' + contains(tree, '2 model calls in tree runs') + ' && ' +
    contains(details, 'Blocked'))
  await shot('assistant-tree-local')

  await click('Experiments & resources', tree)
  await wait(one(tree + ' textarea') + '?.value===' + quote(assistantQuestion))
  await click('Set local limits', tree)
  await click('Reserve experiment', tree)
  const ticket = all(tree + ' summary') + '.find(el=>el.innerText.includes("Regional model errors"))'
  await wait(ticket + '?.innerText.includes("Reserved")')
  await shot('assistant-tree-resources')
  await closeModal(modal)
  await click('Research tree', response)
  await wait(contains(selected, direction) + ' && !!' + node(hypothesis))
  await activate(node('regional-errors'), 'Enter')
  await click('Open experiment plan and receipt', details)
  await wait(ticket + '?.parentElement.open && !!(' + button('Export compute plan', tree) + ')')
  await shot('assistant-tree-ticket')
  if (assistantCompute) {
    const { capturePlan, computeExample } = await import('./desktopCompute')
    const captured = await step('eval', capturePlan(button('Export compute plan', tree)))
    const job = await computeExample(captured.stdout, project!, out!, 'ocean')
    const upload = (label: string) => step('upload', named(tree + ' input[type="file"]', label), job.file)
    const table = tree + ' table'
    const measured = [contains(table, 'bay / A / summer'), contains(table, 'Worse'), contains(table, '2.25 → 1.5'),
      contains(table, '1 → 3'), contains(tree, job.digest), contains(tree, 'Calculation complete, pending review')].join(' && ')
    await upload('Import receipt')
    await wait(measured)
    await step('eval', one(table) + '.scrollIntoView({block:"center",behavior:"instant"})')
    await shot('assistant-tree-ocean')
    await step('find', 'label', 'Elapsed seconds', 'fill', String(job.elapsed))
    await step('find', 'label', 'Exit code', 'fill', String(job.exit))
    await step('find', 'label', 'Job accounting reference', 'fill', 'Synthetic ocean run and replay')
    await click('Record status', tree)
    const finished = ticket + '?.innerText.includes("Reported finished")'
    await wait(finished + ' && ' + contains(tree, 'Synthetic ocean run and replay'))
    // The project keeps digests and a summary. Detail must come from a new
    // check of the exact receipt, never from a previous component's preview.
    await closeModal(modal)
    await click('Research tree', response)
    await click('Open experiment plan and receipt', details)
    await wait(finished + ' && !' + one(table))
    await upload('Recheck receipt and view details')
    await wait(measured)
    // A successful compute job can invalidate the experiment. Use a fresh ticket
    // and real sample bytes to exercise the data check independently of job status.
    await step('select', tree + ' select:has(option[value="classification"])', 'classification')
    await click('Reserve experiment', tree)
    const classification = all(tree + ' summary') + '.find(el=>el.innerText.includes("Classification and split checks"))'
    await wait(classification + '?.innerText.includes("Reserved")')
    await activate(classification, 'Enter')
    const withinTicket = '[...(' + classification + ').parentElement.querySelectorAll("button")]'
    const exportSplit = withinTicket + '.find(el=>el.innerText.trim()==="Export compute plan")'
    await wait('!!(' + exportSplit + ')?.getClientRects().length')
    const splitPlan = await step('eval', capturePlan(exportSplit))
    const split = await computeExample(splitPlan.stdout, project!, out!, 'leakage')
    assert.notEqual(split.digest, job.digest)
    await step('upload', named(tree + ' input[type="file"]', 'Import receipt'), split.file)
    const correction = withinTicket + '.find(el=>el.innerText.startsWith("Correction #"))'
    await wait(contains(tree, 'Train and test sets overlap') + ' && ' + contains(tree, 'Blocks 1. Scores withheld.') +
      ' && ' + contains(tree, split.digest) + ' && !(' + classification + ').parentElement.querySelector("table")')
    await step('eval', '(' + classification + ').scrollIntoView({block:"start",behavior:"instant"})')
    await shot('assistant-tree-leakage')
    await activate(correction, 'Enter')
    await wait(contains(details, 'Split training and test data by spatial block') + ' && ' + contains(tree, '2 model calls in tree runs'))
    await click('Continue here', details)
    await wait(one(details + ' textarea') + '?.value.includes("neither samples nor blocks overlap") && ' +
      contains(details, 'Organize locally without a model') + ' && !' + contains(details, 'Explore and review with') +
      ' && ' + contains(tree, '2 model calls in tree runs'))
    await shot('assistant-tree-repair')
  } else {
    await click('Release unused ticket', tree)
    await wait(ticket + '?.innerText.includes("Cancelled")')
  }
  await closeModal(modal)
}

const evidence = named(brainstorm + ' [role="tabpanel"]', 'Evidence')
const evidenceCount = all(evidence + ' article') + '.length===2'

async function dismissOriginal(scope: string) {
  // Escape belongs to the topmost dialog. Closing a source must keep its report and grants alive.
  await step('press', 'Escape')
  await wait('!' + one(scope) + ' && ' + evidenceCount + ' && !!' + one(evidence) + '?.getClientRects().length')
}

async function verifySource(kind: string) {
  const entry = all(evidence + ' article') +
    '.find(a=>a.innerText.includes(' + quote(kind) + ') && a.querySelector("blockquote")?.innerText.includes("Alpha"))'
  await activate(entry + '?.querySelector("details:not([open]) > summary")')
  await wait('!!(' + entry + ')?.querySelector("details[open] > :not(summary)")?.textContent.trim()')
  await activate(entry + '?.querySelector(\'button[aria-label^="Verify source"]\')')
}

const thresholdChange = 'Original hypothesis ≥ 35 mm · This run ≥ 30 mm'
const visibleTrialRow = (selector: string) => '!!' + one(selector) + ' && ' + all(selector) + '.every(el=>{' +
  'const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight && ' +
  'el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})'

async function openTrialDraft(study: string) {
  const { draftQuestion } = await import('./desktopDraft')
  const source = study + ' section[aria-label] '
  const field = study + ' textarea[required]'
  await wait('!!' + one(field) + ' && !!' + one(study + ' input[max="12"]:enabled'))
  await step('fill', field, draftQuestion)
  await step('fill', source + 'input[maxlength="120"]:not([placeholder])', 'Synthetic bulletin')
  await step('fill', source + 'textarea', draftExcerpt)
  await step('fill', study + ' input[max="12"]', '2')
  await step('fill', study + ' input[max="1048576"]', '24000')
  await activate(all(study + ' label') + '.find(l=>l.innerText.includes("Local material"))?.querySelector(\'input[type="checkbox"]\')')
  await click('Start · up to 2 calls and 24000 tokens', study)
  await activate(all(study + ' [role="tab"]') + '.find(el=>el.innerText.includes("Hypotheses") && el.innerText.includes("1"))')
  const open = button('Review local draft', study)
  await wait('!!(' + open + ') && ' + contains(study, '24-hour rainfall ≥ 35 mm'))
  await step('eval', '(' + open + ').scrollIntoView({block:"center"})')
  await shot('trial-draft-offer')
  await activate(open, 'Enter')
  const draft = named(dialog, 'Review local draft')
  const changes = draft + ' [data-trial-changes="draft"]'
  const threshold = draft + ' input[inputmode="decimal"]'
  await wait(one(threshold) + '?.value==="35" && ' + one(draft + ' textarea') + '?.value==="" && ' +
    '!!(' + button('Calculate locally', draft) + ')?.disabled && !(' + button('Use synthetic sample', draft) + ')')
  await shot('trial-draft-empty')
  // Confirm that changing a parameter in the new form does not mutate the proposed experiment.
  await step('fill', threshold, '30')
  await wait(contains(changes, thresholdChange))
  await step('press', 'Escape')
  await wait('!' + one(draft) + ' && ' + contains(study, '24-hour rainfall ≥ 35 mm'))
  await activate(open)
  await wait(one(threshold) + '?.value==="35" && ' + one(draft + ' textarea') + '?.value==="" && !' + one(changes))
  await step('fill', threshold, '30')
  await wait(contains(changes, thresholdChange))
  return draft
}

// Start with a missing hour. A correction must reopen the exact draft
// only on request. Cancelling it must leave the no-score record intact.
async function correctRainSample(study: string, sample: string) {
  const { en } = await import('../../../desktop/src/i18n/locales/en')
  const missing = sample.replace('2024-07-01T12:00Z,1\n', '')
  assert.notEqual(missing, sample)
  // On Windows, filling a nonempty controlled textarea can append the
  // replacement. Clear through the UI, then assert the exact submitted text.
  async function replaceSample(selector: string, text: string) {
    await step('eval', '(() => { const el = ' + one(selector) + '; el.focus(); el.select() })()')
    await step('press', 'Backspace')
    await wait(one(selector) + '?.value===""')
    await step('fill', selector, text)
    await wait(one(selector) + '?.value===' + quote(text))
  }
  const label = en['research.brainstorm.trialResult.revise']
  const editor = named(dialog, label)
  const row = editor + ' textarea'
  const noScore = contains(study, en['research.brainstorm.trialResult.status.insufficient']) +
    ' && ' + contains(study, en['research.brainstorm.trialResult.issue.coverage']) +
    ' && ' + contains(study, '23 / 24')
  await replaceSample(study + ' textarea', missing)
  await click(en['research.brainstorm.trialInput.submit'], study)
  await wait(noScore + ' && !' + one(study + ' textarea'))
  await shot('trial-missing')
  for (const cancel of [true, false]) {
    await activate(button(label, study), 'Enter')
    await wait(one(row) + '?.value===' + quote(missing))
    await replaceSample(row, sample)
    if (cancel) {
      await step('press', 'Escape')
      await wait('!' + one(editor) + ' && ' + noScore)
    } else {
      await shot('trial-correction')
      await click(en['research.brainstorm.trialInput.submit'], editor)
      await wait('!' + one(editor))
    }
  }
}

async function trial() {
  const { trialFixture, injectPairedFile, pairedFileName } = await import('./desktopTrial')
  const fixture = trialFixture(pairedTrial)
  const { t, sample, digest, capture, status, metrics } = fixture
  const prefix = draftTrial ? 'trial-draft' : fixture.prefix
  const study = named(dialog, t['research.workspace.brainstorm'])
  const original = named(dialog, t['research.brainstorm.source'])
  const off = { papers: false, github: false, brainstorm: false }
  const active = { ...off, brainstorm: true }
  if (pairedTrial) {
    await wait('document.documentElement.lang==="zh-CN" && document.documentElement.dataset.theme==="dark" && !!' +
      one(DESKTOP_SMOKE_COMPOSER_SELECTOR))
  }
  // The Windows daemon can lose the first eval acknowledgement. Only this
  // idempotent setup may be repeated, before any study or export action.
  const setup = await runStep(['eval', capture], true)
  if (setup.exitCode !== 0) {
    if (!(setup.stdout + setup.stderr).includes('Invalid response: EOF while parsing a value')) {
      throw Error('Export capture setup failed. See browser.log')
    }
    await step('eval', capture)
  }
  await wait('document.documentElement.dataset.trialExport==="armed"')
  const group = await researchNav(t['research.workspace.title'])
  await click(t['research.workspace.brainstorm'], group)
  if (pairedTrial) {
    await step('set', 'viewport', '800', '960')
    await wait('innerWidth===800 && innerHeight===960 && !!' + one(study) + '?.getClientRects().length')
  }
  await observe('before local trial', off)
  await activate(one(study + ' input[role="switch"]:not(:checked)'))
  const form = draftTrial ? await openTrialDraft(study) : study
  if (!draftTrial) await click(t['research.brainstorm.trialInput.trial'], study)
  if (pairedTrial) {
    const method = study + ' select:has(option[value="paired-mae"])'
    await wait('!!' + one(method))
    await step('select', method, 'paired-mae')
    await wait(contains(study, t['research.brainstorm.trialInput.pairedHint']))
  }
  if (!draftTrial) {
    const threshold = study + ' input[inputmode="decimal"]'
    if (!pairedTrial) await step('fill', threshold, '35')
    await click(t['research.brainstorm.trialInput.sample'], study)
    if (!pairedTrial) {
      // Filling synthetic rows must not weaken a cutoff the user has set.
      await wait(one(threshold) + '?.value==="35" && ' + one(study + ' textarea') + '?.value===' + quote(sample))
      await step('fill', threshold, '30')
    }
  }
  const privateName = '!document.body.textContent.includes(' + quote(pairedFileName) + ')'
  if (pairedTrial) {
    await wait(contains(study, t['research.brainstorm.trialInput.pairedExample']) +
      ' && !!(' + button(t['research.brainstorm.trialInput.importFile'], study) + ')')
    await step('eval', injectPairedFile(study + ' input[type="file"]'))
    await wait(contains(study, t['research.brainstorm.trialInput.imported']) + ' && ' + privateName)
  }
  // With a proposal there is no sample yet. With an imported file its name
  // and rows must still stay out of the parameters sent to the Linux host.
  await click(t['research.brainstorm.trialInput.exportPlan'], form)
  await wait('["plan-verified","rejected"].includes(document.documentElement.dataset.trialExport)')
  await step('eval', '(() => { const s = document.documentElement.dataset; if (s.trialExport !== "plan-verified") throw Error("Parameter file check failed: " + s.trialFailure) })()')
  if (draftTrial) {
    await wait(one(form + ' textarea') + '?.value==="" && !!(' + button('Calculate locally', form) + ')?.disabled')
    await step('fill', form + ' textarea', sample)
  }
  // The textarea normalizes line endings. The source and export must not.
  await wait(one(form + ' textarea') + '?.value===' + quote(sample.replaceAll('\r\n', '\n')))
  if (pairedTrial) await wait(visibleTrialRow(study + ' input[inputmode="decimal"]'))
  await shot(prefix + '-input')

  if (pairedTrial || draftTrial) await click(t['research.brainstorm.trialInput.submit'], form)
  else await correctRainSample(study, sample)
  const verified = button(t['research.brainstorm.trialResult.verify'], study)
  await wait('!!(' + verified + ') && ' + contains(study, status) +
    ' && ' + contains(study, t['research.brainstorm.usage'].replace(/\{\w+\}/g, '0')) +
    ' && ' + all(study + ' dd') + '.map(d=>d.textContent.trim()).join("|")===' + quote(metrics) +
    ' && ' + one(study) + '.textContent.includes(' + quote(digest) + ')' +
    ' && !' + one(study) + '.textContent.includes(' + quote(pairedTrial ? 'issue_time' : 'end_time,amount_mm') +
    ') && !' + one(original))
  const changes = study + ' [data-trial-changes="result"]'
  if (draftTrial) await wait(contains(changes, thresholdChange) + ' && ' + visibleTrialRow(changes))
  else await wait('!' + one(changes))
  if (pairedTrial) {
    await wait(privateName + ' && ' + visibleTrialRow(study + ' dd') + ' && ' +
      one(study) + '.scrollWidth<=' + one(study) + '.clientWidth+2 && ' +
      all(study + ' table tbody tr > *') + '.map(el=>el.textContent.trim()).join("|")==="MAE|2|1.4375|RMSE|2|1.625"')
  }
  await observe('trial result', active)
  await shot(prefix + '-result')

  await activate(verified, 'Enter')
  const preview = one(original + ' pre')
  await wait(preview + '?.textContent===' + quote(sample) + ' && ' + preview + '.scrollTop===0 && ' + privateName)
  await shot(prefix + '-verified')
  await step('press', 'Escape')
  await wait('!' + one(original) + ' && !!(' + verified + ') && ' + contains(study, status))
  await click(t['research.brainstorm.trialResult.export'], study)
  await wait('["verified","rejected"].includes(document.documentElement.dataset.trialExport)')
  await step('eval', '(() => { const s = document.documentElement.dataset; if (s.trialExport !== "verified") throw Error("Export check failed: " + s.trialFailure) })()')
  await observe('trial export verified', active)
  await closeModal(study)
  await observe('trial closed', off)
}

async function sources() {
  const off = { papers: false, github: false, brainstorm: false }
  const picked = { ...off, papers: true }
  const tracked = { ...picked, github: true }
  const group = await researchNav()
  const papers = named('section', 'Research library')
  await click('Research library', group)
  await wait('!!(' + button('Open project library', papers) + ')')
  await observe('default', off)
  await click('Open project library', papers)
  await wait(contains(papers + ' h2', 'Your library is empty'))
  await observe('empty library', picked, 0)
  await click('Import', papers)
  const importer = named(dialog, 'Import')
  await step('upload', importer + ' input[type="file"]', pdf!)
  await click('Import', importer)
  // Import reports filenames and counts. The extracted title belongs to
  // the library entry, which is visible once the dialog has closed.
  await wait(contains(importer, basename(pdf!)) + ' && ' +
    contains(importer, 'Added 1 · Updated 0 · Unchanged 0'))
  await click('Close', importer)
  await wait('!' + one(importer) + ' && ' + contains(papers, 'Evidence fixture'))
  await click('Select and read', papers)
  await wait(contains(papers, paper))
  await observe('picked', picked)
  await shot('paper-selected')

  await click('GitHub tracking', group)
  const tracker = 'section[aria-label="GitHub tracking"]'
  await click('Enable for this session', tracker)
  await wait(contains(tracker + ' h2', 'Your watchlist is empty'))
  const access = named(dialog, 'Access')
  await click('Local only', tracker)
  await step('select', access + ' select', 'public')
  await click('Apply', access)
  await wait('!' + one(access) + ' && !!(' + button('Public repositories', tracker) + ')')
  const add = named(dialog, 'Add subscription')
  await click('Add subscription', tracker)
  await step('select', add + ' select', 'release')
  await step('fill', add + ' input[placeholder="owner/repository"]', 'lab/example')
  await click('Follow', add)
  await wait('!' + one(add))
  await click('Refresh all', tracker)
  // The first Release sync also stores the repository and its tag. Ignore order, bytes and elapsed time.
  const events = all(tracker + ' ol > li')
  await wait(contains(tracker, 'Batch · 3 new · 3 requests · 0 unchanged') +
    ' && (rows => rows.length===3 && ["Tag","Repository","Release"].every(kind=>' +
    'rows.some(row=>[...row.querySelectorAll("span")].some(s=>s.innerText.trim()===kind)' +
    ' && (kind!=="Release" || row.querySelector("h3")?.innerText.trim()==="v1.1.0 · Edition 1"))))(' + events + ')')
  await observe('tracked', tracked)
  await shot('github-release')

  await click('Brainstorm', group)
  await activate(one(brainstorm + ' input[role="switch"]:not(:checked)'))
  await step('fill', brainstorm + ' textarea[required]', 'Alpha')
  const materials = named(brainstorm + ' section', 'Selected materials')
  const paperBox = all(materials + ' label') +
    '.find(l=>l.innerText.includes("Paper library"))?.querySelector(\'input[type="checkbox"]\')'
  const repositoryBox = all(materials + ' legend') +
    '.find(l=>l.innerText.includes("GitHub subscriptions"))?.parentElement.querySelector(\'input[type="checkbox"]\')'
  await wait('(' + paperBox + ')?.checked===false && (' + repositoryBox + ')?.checked===false')
  await activate(paperBox)
  await activate(repositoryBox)
  await wait('(' + paperBox + ')?.checked && (' + repositoryBox + ')?.checked')
  // Expand only the source disclosures. Model grants and other checkboxes remain untouched.
  await activate(one(materials + ' details:not([open]) > summary'))
  await activate(one(materials + ' details:not([open]) > summary'))
  await wait(contains(materials + ' details[open] ol', previous!.picks[0]!.sourceRevision!) +
    ' && !!' + one(materials + ' fieldset details[open] p') + '?.innerText.trim()')
  await wait(all(brainstorm + ' input[type="number"]') + '.slice(0,2).map(e=>e.value).join(",")==="0,0"')
  await shot('source-revisions')
  await click('Confirm and compare', brainstorm)
  await activate(all(brainstorm + ' [role="tab"]') + '.find(tab=>/^Conflicts 1 · Gaps \\d+$/.test(tab.innerText.trim()))')
  const conflict = brainstorm + ' [role="tabpanel"][aria-label="Conflicts and gaps"] article'
  await wait(contains(conflict, 'Support [') + ' && ' + contains(conflict, 'Counterevidence [') +
    ' && ' + contains(brainstorm, 'Calls 0/0 · Tokens 0/0'))
  await shot('conflicts')
  await click('Evidence · 2', brainstorm)
  await wait(evidenceCount)
  await observe('compared', { ...tracked, brainstorm: true })
  await shot('evidence')

  await verifySource('Paper excerpt')
  await wait(contains(library + ' blockquote', paper) + ' && ' + contains(library, 'Text verified · page 2, paragraph 2') +
    ' && ' + one(library + ' input[aria-label="Page number"]') + '?.value==="2" && !!' +
    one(library + ' canvas') + ' && !!' + one(library + ' svg[viewBox][preserveAspectRatio="none"] rect'))
  await shot('original-pdf')
  await dismissOriginal(library)
  await verifySource('Code or event observation')
  await wait(contains(git + ' mark', releaseBody.split('.')[0]!) + ' && ' + contains(git, 'Open on GitHub') +
    ' && ' + contains(git, 'a'.repeat(40)) + ' && ' + one(git) + '?.innerText.toLowerCase().includes("lab/example")')
  await shot('original-github')
  await dismissOriginal(git)
  await observe('originals closed', { ...tracked, brainstorm: true })
  await closeModal(brainstorm)
  await observe('brainstorm closed', tracked)
  await click('Turn off', tracker)
  await observe('tracking off', picked)
  await click('Research library', group)
  await click('Turn off the library and end sharing', papers)
  await observe('library off', off)
  await step('reload')
  await step('wait', DESKTOP_SMOKE_COMPOSER_SELECTOR)
  await wait('(saved => saved?.activeTabId===' + quote(id!) + ' && saved.openTabs?.length===1 && ' +
    'saved.openTabs[0].sessionId===saved.activeTabId && saved.openTabs[0].type==="session")' +
    '(JSON.parse(localStorage.getItem("cloudspire-open-tabs"))) && ' +
    all('[data-testid="tab-bar"] [data-attention]') + '.length===1')
  await observe('reloaded', off)
  await shot('reloaded')
}

const enter = (label: string, scope: string) => activate(button(label, scope), 'Enter')

async function dismissWithKeyboard(scope: string, trigger: string) {
  await wait('!!' + one(scope) + '?.contains(document.activeElement)')
  await step('press', 'Tab')
  await wait('!!' + one(scope) + '?.contains(document.activeElement) && document.activeElement!==(' + one(scope) + ')' +
    ' && !document.activeElement.matches(\'button[aria-label="Close dialog"],input[role="switch"]\')')
  await step('press', 'Escape')
  await wait('!' + one(scope) + ' && document.activeElement===(' + trigger + ')')
}

// Run only in a new, disposable profile. Keyboard actions below use Chromium key events.
// Root bounds and visible controls are checked independently of the screenshots.
async function appearance() {
  const records: object[] = []
  const off = { papers: false, github: false, brainstorm: false }
  for (const test of await appearanceCases()) {
    const { locale, lang, theme, labels: t } = test
    await step('eval', appearanceSetup(test))
    await step('reload')
    await wait('document.documentElement.lang===' + quote(lang) +
      ' && document.documentElement.dataset.theme===' + quote(theme) + ' && !!' + one(DESKTOP_SMOKE_COMPOSER_SELECTOR))
    const group = await researchNav(t.group)
    for (const { width, height } of viewports) {
      const prefix = [locale, theme, width].join('-')
      const papers = named('section', t.papers)
      const tracker = named('section', t.tracking)
      const study = named(dialog, t.brainstorm)
      await step('set', 'viewport', String(width), String(height))
      await wait('innerWidth===' + width + ' && innerHeight===' + height)
      await observe(prefix + ' default', off)

      await enter(t.papers, group)
      await enter(t.enablePapers, papers)
      await wait(contains(papers + ' h2', t.empty))
      await observe(prefix + ' empty library', { ...off, papers: true }, 0)
      await capture(test, width, papers, 'library', [t.import, t.data, t.disablePapers])
      await enter(t.data, papers)
      await dismissWithKeyboard(named(dialog, t.data), button(t.data, papers))
      await enter(t.disablePapers, papers)
      await observe(prefix + ' library closed', off)

      await enter(t.tracking, group)
      await enter(t.enableTracking, tracker)
      await wait(contains(tracker + ' h2', t.nothing))
      await observe(prefix + ' local watchlist', { ...off, github: true }, 0, 'offline')
      await capture(test, width, tracker, 'github', [t.add, t.local, t.disableTracking])
      await enter(t.add, tracker)
      await dismissWithKeyboard(named(dialog, t.add), button(t.add, tracker))
      await enter(t.disableTracking, tracker)
      await observe(prefix + ' tracking closed', off)

      await enter(t.brainstorm, group)
      await activate(one(study + ' input[role="switch"]:not(:checked)'), 'Space')
      await wait(contains(study, t.question) + ' && !!' + one(study + ' textarea[required]'))
      await observe(prefix + ' brainstorm', { ...off, brainstorm: true })
      await capture(test, width, study, 'brainstorm', [t.compare])
      await dismissWithKeyboard(study, button(t.brainstorm, group))
      await observe(prefix + ' brainstorm closed', off)
      records.push({ locale, lang, theme, width, height, prefix })
      writeFileSync(join(out!, 'appearance-checks.json'), JSON.stringify(records, null, 2) + '\n')
    }
  }
  assert.equal(records.length, 20)
}

async function capture(test: Appearance, width: number, scope: string, name: string, controls: string[]) {
  const elements = [one(scope), ...controls.map(label => button(label, scope))]
  await wait('[' + elements.join(',') + '].every(el=>{if(!el || !el.clientWidth || !el.clientHeight) return false;' +
    'const rect=el.getBoundingClientRect();return rect.left>=-1 && rect.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+2})' +
    ' && !/research\\.(workspace|library|github|brainstorm|tree)\\./.test(' + one(scope) + '.innerText)' +
    ' && document.documentElement.lang===' + quote(test.lang) + ' && document.documentElement.dataset.theme===' + quote(test.theme))
  await shot([test.locale, test.theme, width, name].join('-'))
}

const browser = Bun.spawn([
  executable, '--headless=new', '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=' + port, '--disable-extensions', '--disable-sync', '--disable-background-networking',
  '--disable-notifications', '--no-first-run', '--no-default-browser-check', '--proxy-server=http://127.0.0.1:1',
  '--proxy-bypass-list=localhost;127.0.0.1', 'about:blank',
], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
void pipeToFile(browser.stdout, log)
void pipeToFile(browser.stderr, log)
let opened = false
try {
  await waitForHttp('http://127.0.0.1:' + port + '/json/version', 15_000)
  assert.ok(existsSync(join(profile, 'Default')), 'Expected a temporary browser profile')
  await step('open', url)
  opened = true
  await step('set', 'viewport', '1440', '1040')
  await wait('document.readyState === "complete" && !!' + one(DESKTOP_SMOKE_COMPOSER_SELECTOR) +
    ' && ' + contains('body', 'project'), true)
  if (memoryOnly) await assistantMemoryOnly()
  else if (folderOnly) await assistantFolderOnly()
  else if (questionOnly) await assistantQuestionOnly()
  else if (assistantOnly) await assistant()
  else if (treeOnly) await modelTree()
  else if (trialOnly) await trial()
  else if (mode === 'appearance') await appearance()
  else {
    if (mode === 'permission' || mode === 'both') await permission()
    if (mode === 'sources' || mode === 'both') await sources()
  }
} catch (error) {
  if (opened) {
    await shot('failure').catch(() => {})
    await step('errors').catch(() => {})
    await step('console', '--level', 'error').catch(() => {})
    await step('get', 'text', 'body').catch(() => {})
  }
  throw error
} finally {
  if (opened) await step('close').catch(() => {})
  await cleanupAgentBrowserSession(session, log)
  if (browser.exitCode === null) await stopDesktopSmokeProcess(browser, 'browser', log)
  cleanupBrowserProfileProcesses(profile, log)
}
