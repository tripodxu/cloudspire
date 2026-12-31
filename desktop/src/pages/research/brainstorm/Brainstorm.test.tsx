import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import '@/components/research/library/abortSignalAny.testHelpers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { t } from '@/i18n'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useProviderStore } from '@/stores/providerStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import Brainstorm from '@/pages/research/brainstorm/Brainstorm'
import { report, source, view } from '@/pages/research/brainstorm/report.fixture'
import { BrainstormClient, type RunInput, type RunView, type SelectionView } from '@/pages/research/brainstorm/client'
import { createEvidenceRef } from '../../../../../src/services/research/evidence'
import { runInput } from '../../../../../src/server/services/research/brainstorm/contracts'
import { evaluateLocalTrial } from '../../../../../src/server/services/research/brainstorm/localTrial'

vi.mock('@/components/research/library/PaperPdf', () => ({
  PaperPdf: ({ anchor }: { anchor: { page: number } }) => <div>Fixture page {anchor.page}</div>,
}))

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

const selection: SelectionView = {
  version: 1, sessionId: 'first', revision: 'r1', available: ['brainstorm'], recent: [],
  selection: { version: 1, memory: 'standard', insights: false, papers: false, github: false, brainstorm: true },
}
const local = {
  ...view,
  budget: { ...view.budget, calls: 0, tokens: 0 },
  usage: { ...view.usage, modelCalls: 0, modelTokens: 0, contextTokens: 0, inputTokens: 0, outputTokens: 0 },
  report: { ...report, candidates: [] }, reasons: ['no-model'],
}
const running = { ...local, stage: 'search', status: 'running', report: undefined, reasons: [] }
const stopped = { ...running, status: 'stopped', reasons: ['cancelled'] }
const access = '/api/research/selection/first'
const runs = '/api/research/brainstorm/runs'

function mockServer(
  handle: (route: string, init: RequestInit) => Response | Promise<Response>,
  state = selection, enabling?: Promise<void>,
) {
  const revisions = { memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: 'off' }
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const { pathname, search } = new URL(String(url))
    if (pathname === access) {
      if (init?.method === 'GET') return Response.json({
        ...state, revision: 'global1', moduleRevisions: revisions, selection: { ...state.selection, brainstorm: false },
      })
      const body = JSON.parse(String(init?.body))
      expect(body.module).toBe('brainstorm')
      expect(body.expectedRevision).toBe(body.value ? 'global1' : 'global2')
      if (body.value && enabling) await enabling
      return Response.json({
        ...state, revision: body.value ? 'global2' : 'global3',
        selection: { ...state.selection, brainstorm: body.value },
        moduleRevisions: { ...revisions, brainstorm: body.value ? 'r1' : 'off' },
      })
    }
    if (pathname === access + '/watch') {
      expect(search).toBe('?module=brainstorm&revision=r1')
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller
          controller.enqueue(new TextEncoder().encode('{"type":"ready"}\n'))
        },
      }))
    }
    expect(search).toBe(pathname.startsWith('/api/research/papers/')
      ? '?sessionId=first&revision=paper-grant' : '?sessionId=first&revision=r1')
    return handle(pathname, init!)
  })
  return {
    fetch, end: () => stream.close(),
    notify: (notice: unknown) => stream.enqueue(new TextEncoder().encode(JSON.stringify(notice) + '\n')),
  }
}

beforeEach(() => {
  window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
  setBaseUrl('http://127.0.0.1:31415')
  setAuthToken('test-only')
  useSettingsStore.setState({ locale: 'en' })
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  useSessionStore.setState({ sessions: ['first', 'second'].map(id => ({
    id, title: id, workDirExists: true, workDir: '/fixture', projectPath: '/fixture',
    createdAt: '2026-01-02', modifiedAt: '2026-01-02', messageCount: 1,
  })) })
})

afterEach(() => {
  cleanup()
  useProviderStore.setState({ activeId: null })
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useSessionStore.setState({ sessions: [] })
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
  Reflect.deleteProperty(window, 'desktopHost')
})

it('sends only the approved tree node reference and refuses a translation for a different node', async () => {
  const input = { nodeId: 'n1', expectedRevision: 4, modelId: 'demo', language: 'zh', confirm: true } as const
  let wrong = false
  mockServer((path, init) => {
    expect(path).toBe('/api/research/brainstorm/trees/tree/translate')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual(input)
    return Response.json({ nodeId: wrong ? 'n2' : input.nodeId, text: '统计检验' })
  }, { ...selection, treeVersion: 1 })
  const client = new BrainstormClient('first', vi.fn())
  try {
    await client.enable()
    const signal = new AbortController().signal
    expect(await client.translateTree('tree', input, signal)).toEqual({ nodeId: 'n1', text: '统计检验' })
    wrong = true
    await expect(client.translateTree('tree', input, signal)).rejects.toMatchObject({ status: 409 })
  } finally { await client.close() }
})

it('checks project identity and discards a late snapshot when a bound source is withdrawn', async () => {
  const prefix = '/api/research/brainstorm/trees'
  const input = { requestId: 'start', question: 'Which labels changed?' }
  const project = { id: 'tree', version: 2, question: input.question, sources: {},
    nodes: [{ id: 'root', kind: 'question', text: input.question }] }
  let finish!: (response: Response) => void
  const deferred = new Promise<Response>(resolve => { finish = resolve })
  const { notify } = mockServer((path, init) => {
    if (path === prefix && init.method !== 'POST') return Response.json([])
    if (path === prefix) {
      expect(JSON.parse(String(init.body))).toEqual(input)
      return Response.json(project)
    }
    if (path === prefix + '/another') return Response.json(project)
    expect(path).toBe(prefix + '/tree')
    return deferred
  }, { ...selection, treeVersion: 1 })
  const client = new BrainstormClient('first', vi.fn())
  try {
    await client.enable()
    expect(await client.trees()).toEqual([])
    expect(await client.createTree(input)).toEqual(project)
    await expect(client.tree('another')).rejects.toMatchObject({ status: 409 })
    const inChat = vi.fn()
    const inPanel = vi.fn()
    const remove = client.onSourceLoss(inPanel)
    client.onSourceLoss(inChat)
    const pending = client.tree('tree')
    notify({ type: 'source-revoked', kind: 'run', runs: ['job'] })
    await waitFor(() => expect(client.current('job')).toBe(false))
    expect(inChat).toHaveBeenCalledOnce()
    expect(inPanel).toHaveBeenCalledOnce()
    remove()
    notify({ type: 'source-revoked', kind: 'run', runs: ['another'] })
    await waitFor(() => expect(inChat).toHaveBeenCalledTimes(2))
    expect(inPanel).toHaveBeenCalledOnce()
    finish(Response.json({ ...project, sources: { ['a'.repeat(64)]: 'job' } }))
    await expect(pending).rejects.toMatchObject({ status: 409 })
    expect(client.closed).toBe(false)
  } finally {
    await client.close()
  }
})

function trialRun(runId: string, input: RunInput): RunView {
  const material = input.materials[0]!
  const { text } = material
  const ref = createEvidenceRef({
    kind: 'artifact', scopeId: 'scope', sourceId: 'sample', revision: 'r1', unitId: 'text', text,
  }, 0, text.length)
  return {
    ...view, runId, workflowRunId: runId, budget: input.budget, usage: local.usage, reasons: [],
    report: {
      question: 'private question', queries: [], subquestions: [], works: [], gaps: [], combinations: [],
      conflicts: [], candidates: [], evidence: [{ ref, title: '', upstream: '', quote: '' }],
      localTrial: evaluateLocalTrial(material.localTrial!, text),
    },
  }
}

async function localFixture({ change, swap, deferVerification, missing }: {
  change?: (result: RunView) => void
  swap?: boolean
  deferVerification?: boolean
  missing?: boolean
} = {}) {
  const sends: RunInput[] = []
  let release: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const server = mockServer((path, init) => {
    if (path === runs) {
      const input = runInput.parse(JSON.parse(String(init.body)))
      sends.push(input)
      return Response.json(trialRun(sends.length === 1 ? 'job' : 'revised', input), { status: 202 })
    }
    const first = path.startsWith(runs + '/job')
    const input = sends[first ? 0 : 1]!
    const copy = trialRun(first ? 'job' : 'revised', input)
    if (path.endsWith('/verify')) {
      const ref = copy.report!.evidence[0]!.ref
      const text = input.materials[0]!.text
      expect(JSON.parse(String(init.body)).digest).toBe(ref.digest)
      const original = swap ? text.replace(',7', ',8') : text
      const reply = Response.json({ original, quote: original, ref, title: 'private title' })
      return deferVerification ? pending.then(() => reply) : reply
    }
    change?.(copy)
    return Response.json(copy)
  }, { ...selection, localTrialVersion: 1 })
  render(<Brainstorm initialSessionId="first" />)
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.click(await screen.findByRole('radio', { name: 'Local calculation' }))
  fireEvent.click(screen.getByRole('button', { name: 'Use synthetic sample' }))
  if (missing) {
    const data = screen.getByLabelText(/Sample data/) as HTMLTextAreaElement
    fireEvent.change(data, { target: { value: data.value.replace(',7', ',') } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Calculate locally' }))
  const button = await screen.findByRole('button', { name: 'Verify input' })
  return { ...server, sends, button, text: sends[0]!.materials[0]!.text, release: release! }
}

const reviseButton = () => screen.getByRole('button', { name: 'Revise sample' })
async function reviseSample() {
  const button = reviseButton()
  button.focus()
  fireEvent.click(button)
  return within(await screen.findByRole('dialog', { name: 'Revise sample' }))
}

it('revises a verified copy of incomplete data, discards a cancelled edit and keeps both local runs available', async () => {
  const { fetch, sends, text } = await localFixture({ missing: true })
  expect(screen.getByText('No score')).toBeVisible()
  const before = fetch.mock.calls.length
  const cancelled = await reviseSample()
  expect(fetch.mock.calls.slice(before).map(([url]) => new URL(String(url)).pathname))
    .toEqual([runs + '/job', runs + '/job/verify'])
  expect(cancelled.getByLabelText(/Sample data/)).toHaveValue(text)
  fireEvent.change(cancelled.getByLabelText(/Sample data/), { target: { value: text + '999' } })
  fireEvent.click(cancelled.getByRole('button', { name: 'Cancel' }))
  expect(reviseButton()).toHaveFocus()
  expect(screen.getByText('No score')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(before + 2)
  const editor = await reviseSample()
  expect(editor.getByLabelText(/Sample data/)).toHaveValue(text)
  expect(editor.queryByText(/add your own sample/)).toBeNull()
  fireEvent.change(editor.getByLabelText(/Sample data/), { target: { value: text + '7' } })
  fireEvent.change(editor.getByLabelText(/Threshold \(mm\)/), { target: { value: '29' } })
  expect(editor.queryByText(/Original hypothesis/)).toBeNull()
  expect(sends).toHaveLength(1)
  fireEvent.click(editor.getByRole('button', { name: 'Calculate locally' }))
  expect(await screen.findByText('Threshold met')).toBeVisible()
  expect(screen.queryByText(/Original hypothesis/)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sends).toHaveLength(2)
  expect(sends[1]!.requestId).not.toBe(sends[0]!.requestId)
  expect(sends[1]!.chosen).toEqual({ online: false })
  expect(sends[1]!.model).toBeUndefined()
  expect(sends[1]!.budget).toEqual({ calls: 0, tokens: 0, concurrency: 1, seconds: 30 })
  expect(sends[1]!.materials[0]!.text).toBe(text + '7')
  expect(JSON.stringify(sends[1])).not.toContain('private')
  expect(downloadTextFile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'New study' }))
  const recent = screen.getByLabelText('Recent runs in this session')
  expect(within(recent).getAllByRole('option').map(row => row.getAttribute('value'))).toEqual(['', 'revised', 'job'])
  fireEvent.change(recent, { target: { value: 'job' } })
  expect(await screen.findByText('No score')).toBeVisible()
})

it.each(['revision', 'reference', 'bytes'] as const)('never opens a stale sample copy after a %s change', async reason => {
  const { fetch, sends } = await localFixture({ swap: reason === 'bytes', change(fresh) {
    if (reason === 'revision') fresh.revision++
    if (reason === 'reference') fresh.report!.evidence[0]!.ref.revision = 'r2'
  } })
  fireEvent.click(reviseButton())
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByDisplayValue(/end_time,amount_mm/)).toBeNull()
  expect(sends).toHaveLength(1)
  if (reason !== 'bytes') expect(fetch.mock.calls.some(([url]) => String(url).includes('/verify'))).toBe(false)
})

it('keeps edited rows on a temporary 503 and rechecks only on explicit retry', async () => {
  const { fetch, sends, text } = await localFixture({ missing: true })
  const editor = await reviseSample()
  const data = editor.getByLabelText(/Sample data/)
  fireEvent.change(data, { target: { value: text + '8' } })
  const calculate = editor.getByRole('button', { name: 'Calculate locally' })
  const before = fetch.mock.calls.length
  fetch.mockResolvedValueOnce(Response.json({ message: 'private details' }, { status: 503 }))
  fireEvent.click(calculate)
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private details')
  expect(data).toBeVisible()
  expect(data).toHaveValue(text + '8')
  expect(calculate).toBeEnabled()
  expect(fetch).toHaveBeenCalledTimes(before + 1)
  expect(sends).toHaveLength(1)
  fireEvent.click(calculate)
  expect(await screen.findByText('Threshold met')).toBeVisible()
  expect(fetch.mock.calls.slice(before).map(([url]) => new URL(String(url)).pathname))
    .toEqual([runs + '/job', runs + '/job', runs])
  expect(sends).toHaveLength(2)
  expect(sends[1]!.materials[0]!.text).toBe(text + '8')
})

it('clears the retained copy when a manual retry encounters a stale revision', async () => {
  const { fetch, sends } = await localFixture()
  const editor = await reviseSample()
  const calculate = editor.getByRole('button', { name: 'Calculate locally' })
  fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  fireEvent.click(calculate)
  await screen.findByRole('alert')
  expect(calculate).toBeVisible()
  fetch.mockResolvedValueOnce(Response.json({}, { status: 409 }))
  fireEvent.click(calculate)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(sends).toHaveLength(1)
})

it('drops a sample revision when the original run changes while editing', async () => {
  let changed = false
  const { sends } = await localFixture({ change(fresh) { if (changed) fresh.revision++ } })
  const editor = await reviseSample()
  changed = true
  fireEvent.change(editor.getByLabelText(/Threshold \(mm\)/), { target: { value: '35' } })
  fireEvent.click(editor.getByRole('button', { name: 'Calculate locally' }))
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sends).toHaveLength(1)
})

it('discards a late sample read when the user switches sessions', async () => {
  const { fetch, sends, release } = await localFixture({ deferVerification: true })
  fireEvent.click(reviseButton())
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes('/verify'))).toBe(true))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.change(screen.getByLabelText('Research session'), { target: { value: 'second' } })
  await act(async () => release())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(sends).toHaveLength(1)
})

it('clears an editable sample immediately on revocation without starting a run', async () => {
  const { sends, notify } = await localFixture()
  const editor = await reviseSample()
  expect(editor.getByLabelText(/Sample data/)).toBeVisible()
  await act(async () => notify({ type: 'source-revoked', kind: 'run', runs: ['job'] }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Revise sample' })).toBeNull()
  expect(sends).toHaveLength(1)
})

it('retains a verified local result when session prewarm fills in the same default provider', async () => {
  useProviderStore.setState({ activeId: 'fixture-provider' })
  const { fetch, button, release } = await localFixture({ deferVerification: true })
  fireEvent.click(button)
  const request = fetch.mock.calls.find(([url]) => String(url).includes('/verify'))!
  act(() => useSessionStore.setState(state => ({
    sessions: state.sessions.map(item => item.id === 'first' ? { ...item, runtimeProviderId: 'fixture-provider' } : item),
  })))
  expect(screen.getByRole('switch')).toBeChecked()
  expect(button).toBeInTheDocument()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1)
  expect(request[1]!.signal?.aborted).toBe(false)
  await act(async () => release())
  expect(await screen.findByRole('dialog')).toBeVisible()
})

it.each([
  { runtimeProviderId: 'different' }, { runtimeProviderId: null },
  { runtimeProviderId: 'fixture-provider', runtimeModelId: 'new-model' }, { projectPath: '/other' },
])('still clears a private sample on a genuine session change %o', async update => {
  useProviderStore.setState({ activeId: 'fixture-provider' })
  const { fetch, button, release } = await localFixture({ deferVerification: true })
  fireEvent.click(button)
  const request = fetch.mock.calls.find(([url]) => String(url).includes('/verify'))!
  act(() => useSessionStore.setState(state => ({
    sessions: state.sessions.map(item => item.id === 'first' ? { ...item, ...update } : item),
  })))
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(button).not.toBeInTheDocument()
  expect(request[1]!.signal?.aborted).toBe(true)
  await act(async () => release())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(2)
  expect(downloadTextFile).not.toHaveBeenCalled()
})

it('puts the local verdict before usage while keeping the zero counts and export reminder visible', async () => {
  await localFixture()
  const verdict = screen.getByText('Threshold met')
  const usage = screen.getByText('Calls 0/0 · Tokens 0/0 · Reserved 0 · Online checks 0')
  const hint = screen.getByText(/Export before closing/)
  expect(usage).toBeVisible()
  expect(hint).toBeVisible()
  expect(verdict.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(verdict.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByRole('button', { name: 'New study' })).toBeEnabled()
  expect(screen.queryByText(/Original hypothesis/)).toBeNull()
})

it('opens a full local sample only after digest verification and exports the refreshed numerical record', async () => {
  const { fetch, button, text } = await localFixture()
  expect(screen.getByText(t('research.brainstorm.trialResult.saveHint'))).toBeVisible()
  expect(screen.queryByText(t('research.brainstorm.saveHint'))).toBeNull()
  expect(screen.queryByText(/end_time,amount_mm/)).toBeNull()
  fireEvent.click(button)
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent('The full sample matches the fingerprint recorded for this calculation.')
  expect(dialog).not.toHaveTextContent(/UTF-16 span/)
  const sample = dialog.querySelector('pre')
  expect(sample?.textContent).toBe(text)
  expect(sample).toHaveAttribute('tabindex', '0')
  expect(sample?.scrollTop).toBe(0)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Export result' }))
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledTimes(1))
  const [body, filename] = vi.mocked(downloadTextFile).mock.calls[0]!
  expect(filename).toBe('local-trial.md')
  expect(body).toContain('"totalMm": 30')
  expect(body).not.toMatch(/private|end_time|amount_mm|sourceId|workflowRunId/)
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('/runs/job?'))).toHaveLength(1)
})

it('discards an original with matching reference metadata but a different local sample fingerprint', async () => {
  const { button } = await localFixture({ swap: true })
  fireEvent.click(button)
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(downloadTextFile).not.toHaveBeenCalled()
})

it.each(['downgrade', 'digest', 'criteria', 'reference', 'status'])(
  'refuses local export after a same-revision %s change',
  async change => {
    await localFixture({ change(fresh) {
      const result = fresh.report!
      if (change === 'downgrade') delete result.localTrial
      if (change === 'digest') result.localTrial!.sourceDigest = 'a'.repeat(64)
      if (change === 'criteria') result.localTrial!.spec.threshold = 1
      if (change === 'reference') result.evidence[0]!.ref.digest = 'b'.repeat(64)
      if (change === 'status') fresh.status = 'stopped'
    } })
    fireEvent.click(screen.getByRole('button', { name: 'Export result' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(downloadTextFile).not.toHaveBeenCalled()
  },
)

async function start(grantModel = false) {
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.change(await screen.findByLabelText(/Research question/), { target: { value: report.question } })
  fireEvent.change(screen.getByLabelText('Source 1 · Title and version'), { target: { value: 'Observation A' } })
  fireEvent.change(screen.getByLabelText('Source 1 · Original text'), { target: { value: source.original } })
  if (grantModel) {
    fireEvent.change(screen.getByLabelText('Max model calls'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Total token limit'), { target: { value: '24000' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Local material' }))
  }
  fireEvent.click(screen.getByRole('button', { name: grantModel ? /Start · up to 2 calls/ : 'Confirm and compare' }))
}

const pairedDraft = {
  version: 1, method: 'paired-mae', threshold: 0.5, unit: 'K', count: 2, stepHours: 3,
  endTime: '2024-07-02T08:00+08:00',
} as const
const pairedRows = [
  'issue_time,valid_time,unit,obs,baseline,candidate',
  '2024-07-01T18:00Z,2024-07-01T21:00Z,K,280,282,281',
  '2024-07-01T21:00Z,2024-07-02T00:00Z,K,281,283,282',
].join('\n')
const proposal: RunView = {
  ...view, report: { ...report, candidates: [{ ...report.candidates[0]!, trialDraft: pairedDraft }] },
}

async function studyWithDraft(
  submit: (input: RunInput) => Response | Promise<Response>,
  current: RunView = proposal, enabled = true, getTrial?: () => RunView,
) {
  const sends: RunInput[] = []
  const server = mockServer((path, init) => {
    if (path === runs && init.method === 'POST') {
      const input = runInput.parse(JSON.parse(String(init.body)))
      sends.push(input)
      return sends.length === 1 ? Response.json(current) : submit(input)
    }
    if (getTrial && path === runs + '/trial') return Response.json(getTrial())
    if (getTrial && path === runs + '/trial/verify') {
      const original = sends[1]!.materials[0]!.text
      return Response.json({ original, quote: original, ref: getTrial().report!.evidence[0]!.ref, title: 'Private' })
    }
    throw new Error('An editor must not verify, resume, or re-read the source run')
  }, {
    ...selection, ...(enabled && { localTrialVersion: 1 }), model: { id: 'm1', label: 'Original provider' },
  })
  render(<Brainstorm initialSessionId="first" />)
  await start(true)
  fireEvent.click(await screen.findByRole('tab', { name: /Hypotheses/ }))
  return { ...server, sends }
}

const draftButton = () => screen.getByRole('button', { name: 'Review local draft' })
function openDraft() {
  const button = draftButton()
  button.focus()
  fireEvent.click(button)
  return within(screen.getByRole('dialog'))
}

it.each(['0.5', '0.75'])('retains the original hypothesis through a sample revision after a %s K first run', async first => {
  let trial: RunView
  const { sends, notify } = await studyWithDraft(input => {
    const next = trialRun(trial ? 'revised' : 'trial', input)
    trial ??= next
    return Response.json(next)
  }, proposal, true, () => trial)
  const fromCandidate = openDraft()
  fireEvent.change(fromCandidate.getByLabelText(/Threshold \(K\)/), { target: { value: first } })
  fireEvent.change(fromCandidate.getByLabelText(/Sample data/), { target: { value: pairedRows } })
  fireEvent.click(fromCandidate.getByRole('button', { name: 'Calculate locally' }))
  expect(await screen.findByText('Threshold met')).toBeVisible()
  const revised = await reviseSample()
  expect(revised.getByLabelText(/Threshold \(K\)/)).toHaveValue(first)
  const changed = 'Original hypothesis ≥ 0.5 K · This run ≥ 1.25 K'
  fireEvent.change(revised.getByLabelText(/Threshold \(K\)/), { target: { value: '1.25' } })
  expect(revised.getByText(changed)).toBeVisible()
  fireEvent.click(revised.getByRole('button', { name: 'Calculate locally' }))
  expect(await screen.findByText('Below threshold')).toBeVisible()
  expect(screen.getByText(changed)).toBeVisible()
  expect(sends).toHaveLength(3)
  expect(sends[2]!.model).toBeUndefined()
  expect(sends[2]!.chosen).toEqual({ online: false })
  expect(sends[2]!.materials[0]!.text).toBe(pairedRows)
  await act(async () => notify({ type: 'source-revoked', kind: 'run', runs: ['job'] }))
  expect(screen.queryByText(changed)).toBeNull()
  expect(screen.getByText('Below threshold')).toBeVisible()
})

it('opens a parameter-only trial draft, returns to the same candidate without fetching and creates an independent run', async () => {
  const { fetch, sends } = await studyWithDraft(input => {
    const ref = createEvidenceRef({
      kind: 'artifact', scopeId: 'scope', sourceId: 'observations', revision: 'r1', unitId: 'text', text: pairedRows,
    }, 0, pairedRows.length)
    return Response.json({
      ...view, runId: 'trial', workflowRunId: 'trial', budget: input.budget, usage: local.usage,
      report: {
        question: input.question, evidence: [{ ref, title: '', upstream: '', quote: '' }],
        localTrial: evaluateLocalTrial(input.materials[0]!.localTrial!, pairedRows),
        works: [], queries: [], conflicts: [], subquestions: [], gaps: [], combinations: [], candidates: [],
      },
    }, { status: 202 })
  })
  const before = fetch.mock.calls.length
  expect(draftButton()).toHaveAccessibleDescription(/MAE reduction ≥ 0\.5 K.*2 pairs.*3 h.*2024-07-02 00:00 UTC/)
  const dialog = openDraft()
  const data = dialog.getByLabelText(/Sample data/)
  expect(data).toHaveValue('')
  expect(dialog.getByLabelText('Method')).toHaveValue('paired-mae')
  expect(dialog.getByLabelText(/Window end/)).toHaveValue(pairedDraft.endTime)
  expect(dialog.getByLabelText(/Expected pairs/)).toHaveValue('2')
  expect(dialog.getByLabelText('Interval (hours)')).toHaveValue('3')
  expect(dialog.getByLabelText('Unit')).toHaveValue('K')
  expect(dialog.getByRole('button', { name: 'Import file' })).toBeEnabled()
  expect(dialog.queryByRole('button', { name: 'Use synthetic sample' })).toBeNull()
  expect(dialog.queryByLabelText(/Max model calls/)).toBeNull()
  expect(dialog.getByRole('button', { name: 'Calculate locally' })).toBeDisabled()
  fireEvent.change(data, { target: { value: pairedRows } })
  fireEvent.keyDown(data, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(draftButton()).toHaveFocus()
  expect(screen.getByText('Delay decreases')).toBeVisible()
  const reopened = openDraft()
  expect(reopened.getByLabelText(/Sample data/)).toHaveValue('')
  fireEvent.click(reopened.getByRole('button', { name: 'Cancel' }))
  const edited = openDraft()
  expect(fetch).toHaveBeenCalledTimes(before)
  fireEvent.change(edited.getByLabelText(/Threshold \(K\)/), { target: { value: '0.75' } })
  fireEvent.change(edited.getByLabelText(/Sample data/), { target: { value: pairedRows } })
  fireEvent.click(edited.getByRole('button', { name: 'Calculate locally' }))
  expect(await screen.findByRole('button', { name: 'Verify input' })).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(before + 1)
  expect(sends[0]!.model).toEqual({ id: 'm1', kinds: ['artifact'], allowPrivate: false })
  expect(sends[1]!.requestId).not.toBe(sends[0]!.requestId)
  expect(sends[1]!.materials).toEqual([{
    title: 'Paired MAE', text: pairedRows, localTrial: { ...pairedDraft, threshold: 0.75 },
  }])
  expect(sends[1]!.chosen).toEqual({ online: false })
  expect(sends[1]!.model).toBeUndefined()
  expect(sends[1]!.budget).toEqual({ calls: 0, tokens: 0, concurrency: 1, seconds: 30 })
  expect(JSON.stringify(sends[1])).not.toContain('Delay decreases')
  fireEvent.click(screen.getByRole('button', { name: 'New study' }))
  const options = within(screen.getByLabelText('Recent runs in this session')).getAllByRole('option')
  expect(options.map(row => row.getAttribute('value'))).toEqual(['', 'trial', 'job'])
})

it.each([[35, 30, 'Threshold met'], [30, 35, 'Below threshold']] as const)(
  'shows changed draft conditions from %i to %i beside the actual verdict and keeps them out of exports', async (from, to, verdict) => {
    const trialDraft = { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: from } as const
    const initial = { ...view, report: { ...report, candidates: [{ ...report.candidates[0]!, trialDraft }] } }
    const sample = ['end_time,amount_mm', ...Array.from({ length: 24 }, (_, i) =>
      new Date(Date.UTC(2024, 6, 1, i + 1)).toISOString().slice(0, 16) + 'Z,1.25')].join('\n')
    let result: RunView
    const { notify } = await studyWithDraft(input => {
      const ref = createEvidenceRef({
        kind: 'artifact', scopeId: 'scope', sourceId: 'rain', revision: 'r1', unitId: 'text', text: sample,
      }, 0, sample.length)
      result = {
        ...view, runId: 'trial', workflowRunId: 'trial', budget: input.budget, usage: local.usage,
        report: {
          ...local.report, evidence: [{ ref, title: '', upstream: '', quote: '' }],
          localTrial: evaluateLocalTrial(input.materials[0]!.localTrial!, sample),
        },
      }
      return Response.json(from === 35 ? { ...result, status: 'running', report: undefined } : result, { status: 202 })
    }, initial, true, () => result)
    const dialog = openDraft()
    const changed = 'Original hypothesis ≥ ' + from + ' mm · This run ≥ ' + to + ' mm'
    expect(dialog.queryByText(/Original hypothesis/)).toBeNull()
    fireEvent.change(dialog.getByLabelText(/Threshold \(mm\)/), { target: { value: String(to) } })
    expect(dialog.getByText(changed)).toBeVisible()
    fireEvent.change(dialog.getByLabelText(/Sample data/), { target: { value: sample } })
    fireEvent.click(dialog.getByRole('button', { name: 'Calculate locally' }))
    expect(await screen.findByText(verdict, {}, { timeout: 2000 })).toBeVisible()
    expect(screen.getByText(changed)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Export result' }))
    await waitFor(() => expect(downloadTextFile).toHaveBeenCalledTimes(1))
    const [body] = vi.mocked(downloadTextFile).mock.calls[0]!
    expect(body).toContain('"threshold": ' + to)
    expect(body).not.toContain('"threshold": ' + from)
    expect(body).not.toContain('Original hypothesis')
    expect(screen.getByText(changed)).toBeVisible()
    if (from === 35) {
      await act(async () => { notify({ type: 'source-revoked', kind: 'run', runs: ['job'] }) })
      expect(screen.queryByText(changed)).toBeNull()
      expect(screen.getByText(verdict)).toBeVisible()
    }
    fireEvent.click(screen.getByRole('button', { name: 'New study' }))
    fireEvent.change(screen.getByLabelText('Recent runs in this session'), { target: { value: 'trial' } })
    expect(await screen.findByText(verdict)).toBeVisible()
    expect(screen.queryByText(changed)).toBeNull()
  },
)

it('compares draft UTC instants and paired settings, forgetting changes when the user restores them', async () => {
  const { fetch } = await studyWithDraft(() => Response.error())
  const before = fetch.mock.calls.length
  const dialog = openDraft()
  const date = dialog.getByLabelText(/Window end/)
  const step = dialog.getByLabelText('Interval (hours)')
  const sample = dialog.getByLabelText(/Sample data/)
  expect(step.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.change(date, { target: { value: '2024-07-02T00:00Z' } })
  expect(dialog.queryByText(/Original hypothesis/)).toBeNull()
  fireEvent.change(date, { target: { value: '2024-07-02T06:00Z' } })
  expect(dialog.getByText(/Original hypothesis.*00:00 UTC.*This run.*06:00 UTC/)).toBeVisible()
  fireEvent.change(step, { target: { value: '6' } })
  expect(dialog.getByText(/Original hypothesis.*3 h interval.*This run.*6 h interval/)).toBeVisible()
  fireEvent.change(step, { target: { value: '3' } })
  fireEvent.change(date, { target: { value: pairedDraft.endTime } })
  expect(dialog.queryByText(/Original hypothesis/)).toBeNull()
  fireEvent.change(dialog.getByLabelText('Unit'), { target: { value: 'degC' } })
  expect(dialog.getByText('Original hypothesis ≥ 0.5 K · This run ≥ 0.5 °C')).toBeVisible()
  fireEvent.change(dialog.getByLabelText('Method'), { target: { value: 'rain-24h' } })
  expect(dialog.queryByText(/Original hypothesis/)).toBeNull()
  fireEvent.change(dialog.getByLabelText(/Window end/), { target: { value: pairedDraft.endTime } })
  fireEvent.change(dialog.getByLabelText(/Threshold \(mm\)/), { target: { value: '30' } })
  expect(dialog.getByText(/Original hypothesis MAE reduction ≥ 0.5 K.*This run 24-hour rainfall ≥ 30 mm/)).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(before)
})

it('opens a kept rainfall draft and discards the unsent sample on a session change', async () => {
  const trialDraft = { version: 1, method: 'rain-24h', endTime: '2024-07-01T20:00-04:00', threshold: 16.5 } as const
  const { sends, fetch } = await studyWithDraft(() => Response.error(), {
    ...view, report: { ...report, candidates: [{ ...report.candidates[0]!, decision: 'keep', trialDraft }] },
  })
  expect(draftButton()).toHaveAccessibleDescription(/24-hour rainfall ≥ 16\.5 mm.*2024-07-02 00:00 UTC/)
  const dialog = openDraft()
  expect(dialog.getByLabelText('Method')).toHaveValue('rain-24h')
  expect(dialog.getByLabelText(/Threshold \(mm\)/)).toHaveValue('16.5')
  expect(dialog.queryByLabelText(/Expected pairs/)).toBeNull()
  fireEvent.change(dialog.getByLabelText(/Sample data/), { target: { value: 'end_time,amount_mm\nprivate' } })
  fireEvent.change(screen.getByLabelText('Research session'), { target: { value: 'second' } })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Delay decreases')).toBeNull()
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(sends).toHaveLength(1)
  expect(fetch.mock.calls.some(([, init]) => String(init?.body).includes('private'))).toBe(false)
})

it('blocks a draft during review and removes the old offer when the report revision changes', async () => {
  let finish!: (response: Response) => void
  mockServer(path => path === runs ? Response.json(proposal)
    : new Promise(resolve => { finish = resolve }), { ...selection, localTrialVersion: 1 })
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByRole('tab', { name: /Hypotheses/ }))
  const offer = draftButton()
  fireEvent.click(screen.getByRole('button', { name: 'Edit and decide' }))
  fireEvent.change(screen.getByLabelText('Falsifiable statement'), { target: { value: 'Changed prediction' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  fireEvent.click(offer)
  expect(screen.queryByRole('dialog')).toBeNull()
  const updated = { ...proposal.report!.candidates[0]!, edited: true, statement: 'Changed prediction' }
  await act(async () => { finish(Response.json({ ...view, revision: 3, report: { ...report, candidates: [updated] } })) })
  expect(screen.getByText('Changed prediction')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Review local draft' })).toBeNull()
})

it('rejects edited, rejected, malformed and unsupported draft offers without suppressing the hypothesis', async () => {
  const original = proposal.report!.candidates[0]!
  const candidates = [
    { ...original, edited: true },
    { ...original, statement: 'Mismatched text' },
    { ...original, decision: 'reject' as const },
    { ...original, trialDraft: { ...pairedDraft, count: 90 } },
    { ...original, trialDraft: { ...pairedDraft, sample: 'hidden rows' } },
  ].map((candidate, i) => ({ ...candidate, id: 'h' + i }))
  await studyWithDraft(() => Response.error(), { ...view, report: { ...report, candidates } })
  expect(screen.getByText('Mismatched text')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Review local draft' })).toBeNull()
  expect(screen.queryByText('hidden rows')).toBeNull()
})

it.each(['unsupported', 'failed'] as const)('does not offer a draft on an %s study', async condition => {
  await studyWithDraft(() => Response.error(), { ...proposal, status: condition === 'failed' ? 'failed' : 'completed' },
    condition !== 'unsupported')
  expect(screen.getByText('Delay decreases')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Review local draft' })).toBeNull()
})

it('keeps an unchanged draft on a failed create, rejects a reused source ID and ignores late success after revocation', async () => {
  let finish!: (value: Response) => void
  let attempts = 0
  const { sends, notify } = await studyWithDraft(() => ++attempts === 1 ? Response.json(proposal)
    : new Promise(resolve => { finish = resolve }))
  const dialog = openDraft()
  fireEvent.change(dialog.getByLabelText(/Sample data/), { target: { value: pairedRows } })
  const submit = dialog.getByRole('button', { name: 'Calculate locally' })
  fireEvent.click(submit)
  expect(await dialog.findByRole('alert')).toBeVisible()
  expect(dialog.getByLabelText(/Sample data/)).toHaveValue(pairedRows)
  fireEvent.click(submit)
  expect(submit).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  expect(sends[2]!.requestId).toBe(sends[1]!.requestId)
  await act(async () => { notify({ type: 'source-revoked', kind: 'run', runs: ['job'] }) })
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { finish(Response.json({ ...local, runId: 'late' })) })
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.getByLabelText(/Research question/)).toBeVisible()
})

it('does nothing while closed, polls only a running task and re-reads before verification and export', async () => {
  const { fetch, end } = mockServer((path, init) => {
    if (path === runs) return Response.json(running, { status: 202 })
    if (path === runs + '/job/verify') {
      expect(JSON.parse(String(init.body)).digest).toBe(source.ref.digest)
      return Response.json(source)
    }
    return Response.json(local)
  })
  render(<Brainstorm initialSessionId="first" />)
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(fetch).not.toHaveBeenCalled()
  await start()
  expect(await screen.findByRole('progressbar')).toBeInTheDocument()
  expect(await screen.findByText('Measured delay', {}, { timeout: 2500 })).toBeInTheDocument()
  expect(screen.getByText(/No model was used/)).toBeVisible()
  expect(screen.getByText(t('research.brainstorm.saveHint'))).toBeVisible()
  expect(screen.queryByText(t('research.brainstorm.trialResult.saveHint'))).toBeNull()
  fireEvent.click(screen.getByText('Support [1]'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.querySelector('mark')?.textContent).toBe(source.quote)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  fireEvent.click(screen.getByText('Export cited record'))
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledWith(expect.stringContaining(source.ref.digest), 'brainstorm-job.md'))
  // A study with zero model calls still exports the cited material and its origin.
  const [markdown] = vi.mocked(downloadTextFile).mock.calls[0]!
  for (const field of [report.question, source.title, source.upstream, source.quote.split('\n')[0]!]) {
    expect(markdown).toContain(field)
  }
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('/runs/job?'))).toHaveLength(2)
  await act(async () => { end() })
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.getByRole('alert')).toHaveTextContent(/Access ended/)
  expect(screen.getByRole('switch')).not.toBeChecked()
})

it('rejects a different evidence anchor even when its excerpt matches the requested one', async () => {
  mockServer(path => path === runs ? Response.json(local) : Response.json({
    ...source, ref: { ...source.ref, unitId: 'unexpected-page' },
  }))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByText('Support [1]'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/Access ended/)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Measured delay')).toBeNull()
})

it('does not claim a session or start a watch when workflows are unavailable', async () => {
  const { fetch } = mockServer(() => Response.error(), { ...selection, available: [] })
  render(<Brainstorm initialSessionId="first" />)
  fireEvent.click(screen.getByRole('switch'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/unavailable/)
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it.each(['completed', 'stopped'] as const)('keeps a %s receipt read-only after completion or expiry', async status => {
  const receipt = { runId: 'job', stage: 'report' as const, status, restoreRequired: false }
  const { fetch } = mockServer(() => Response.json({
    ...local, ...receipt, report: undefined, reasons: status === 'stopped' ? ['deadline'] : [],
  }), { ...selection, localTrialVersion: 1, recent: [receipt] })
  render(<Brainstorm initialSessionId="first" />)
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.change(await screen.findByLabelText('Recent runs in this session'), { target: { value: 'job' } })
  expect(await screen.findByText(status === 'completed' ? /Only the run receipt/ : /Time limit reached/)).toBeVisible()
  expect(screen.queryByText('Resume study')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Revise sample' })).toBeNull()
  expect(screen.queryByText('Export cited record')).toBeNull()
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/resume'))).toBe(false)
})

it('does not issue an automatic resume or grant a fresh budget', async () => {
  const { fetch } = mockServer(path => Response.json(path.endsWith('/stop') ? stopped : path.endsWith('/resume') ? local : running))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByText('Stop'))
  fireEvent.click(await screen.findByText('Resume study'))
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/resume'))).toBe(false)
  fireEvent.click(screen.getByText('Authorize and resume'))
  expect(await screen.findByText('Measured delay')).toBeInTheDocument()
  const resume = fetch.mock.calls.find(([url]) => String(url).includes('/resume'))!
  expect(JSON.parse(String(resume[1]?.body))).toEqual({ requestId: expect.any(String), confirm: true, online: false })
})

it('discards late responses on session change and aborts all pending reads', async () => {
  let finish!: (value: Response) => void
  let pending!: RequestInit
  const { fetch } = mockServer((_, init) => new Promise(resolve => { pending = init; finish = resolve }))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  expect(pending.signal?.aborted).toBe(false)
  const session = screen.getByLabelText('Research session')
  expect(session).toHaveAccessibleDescription(/Research Brainstorm in chat.*automatically/i)
  expect(screen.getByRole('option', { name: 'fixture · first · first' })).toHaveValue('first')
  fireEvent.change(session, { target: { value: 'second' } })
  expect(pending.signal?.aborted).toBe(true)
  await act(async () => { finish(Response.json(local)) })
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.queryByDisplayValue(source.original)).toBeNull()
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/second'))).toBe(false)
  expect(fetch.mock.calls[fetch.mock.calls.length - 1]?.[1]).toMatchObject({ method: 'PATCH', keepalive: true })
})

it('clears sensitive results if access changes between reading and exporting', async () => {
  const { fetch } = mockServer(path => path === runs ? Response.json(local) : Response.json({ error: 'denied' }, { status: 403 }))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByText('Export cited record'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/Access ended/)
  expect(downloadTextFile).not.toHaveBeenCalled()
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(fetch.mock.calls.some(([url]) => String(url).includes('diagnostics'))).toBe(false)
})

it('revokes the first grant immediately when switching servers and blocks remote requests', async () => {
  const { fetch } = mockServer(() => Response.json(local))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  expect(await screen.findByText('Measured delay')).toBeInTheDocument()
  act(() => useServerConnectionStore.setState({ switching: true }))
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(fetch.mock.calls[fetch.mock.calls.length - 1]?.[1]).toMatchObject({ method: 'PATCH', keepalive: true })
  act(() => useServerConnectionStore.setState({ activeMode: 'remote', switching: false }))
  expect(screen.queryByRole('switch')).toBeNull()
})

it('discards only affected reports and aborts an in-flight export on a source notice', async () => {
  let finish!: (value: Response) => void
  let pending!: RequestInit
  const { notify } = mockServer((path, init) => path === runs ? Response.json(local) :
    new Promise(resolve => { pending = init; finish = resolve }))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  expect(await screen.findByText('Measured delay')).toBeVisible()
  await act(async () => { notify({ type: 'source-revoked', kind: 'github', sourceId: 'another', runs: [] }) })
  expect(screen.getByText('Measured delay')).toBeVisible()
  fireEvent.click(screen.getByText('Export cited record'))
  expect(pending.signal?.aborted).toBe(false)
  await act(async () => { notify({ type: 'source-revoked', kind: 'run', runs: ['job'] }) })
  expect(pending.signal?.aborted).toBe(true)
  await act(async () => { finish(Response.json(local)) })
  expect(downloadTextFile).not.toHaveBeenCalled()
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.getByRole('switch')).toBeChecked()
  expect(screen.getByLabelText(/Research question/)).toBeVisible()
})

function example(kind: 'github' | 'paper') {
  const original = { ...source, ref: { ...source.ref, kind } }
  const evidence = [original, ...report.evidence.slice(1)]
  const works = report.works.map(work => ({
    ...work, links: work.links.map((link, i) => i ? link : { ...link, ref: original.ref }),
  }))
  return { original, result: { ...local, report: { ...local.report, evidence, works } } }
}

it('resolves the verified page using the paper revision and closes it on revocation', async () => {
  const { original, result } = example('paper')
  const { notify } = mockServer((path, init) => {
    if (path === runs) return Response.json(result)
    if (path.endsWith('/verify')) return Response.json(original)
    if (path.endsWith('/locate')) {
      expect(JSON.parse(String(init.body))).toEqual({ ref: original.ref })
      return Response.json({ ...original, status: 'verified', anchor: { page: 2, paragraph: 3, method: 'text' } })
    }
    expect(path).toBe('/api/research/papers/file/a')
    return new Response('%PDF-1.4', { headers: { 'Content-Type': 'application/pdf' } })
  }, {
    ...selection, available: [...selection.available, 'papers'], selection: { ...selection.selection, papers: true },
    papers: { revision: 'paper-grant', expectedPicks: [{ id: 'paper', revision: 'v', sourceId: 'a', sourceRevision: 'r' }] },
  })
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByText('Support [1]'))
  expect(await screen.findByText('Fixture page 2')).toBeVisible()
  await act(async () => { notify({ type: 'source-revoked', kind: 'paper', runs: ['job'] }) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.getByRole('switch')).toBeChecked()
})

it('checks the GitHub event and pinned SHA again before opening an external link', async () => {
  const open = vi.spyOn(window.desktopHost!.shell, 'open').mockResolvedValue(undefined)
  const { original, result } = example('github')
  const github = {
    repo: 'owner/repo', host: 'github.com', url: 'https://github.com/owner/repo/issues/44', sha: 'a'.repeat(40),
  }
  let requests = 0
  mockServer(path => {
    if (path === runs) return Response.json(result)
    requests++
    return Response.json({ ...original, github: requests > 2 ? { ...github, sha: 'b'.repeat(40) } : github })
  })
  render(<Brainstorm initialSessionId="first" />)
  await start()
  fireEvent.click(await screen.findByText('Support [1]'))
  const jump = await screen.findByText('Open on GitHub')
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(jump)
  await waitFor(() => expect(open).toHaveBeenCalledWith(github.url))
  expect(requests).toBe(2)
  fireEvent.click(jump)
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(open).toHaveBeenCalledTimes(1)
})

it('releases a late activation receipt if the user closes before the watch starts', async () => {
  let finish!: () => void
  const enabling = new Promise<void>(resolve => { finish = resolve })
  const { fetch } = mockServer(() => Response.error(), selection, enabling)
  const tab = render(<Brainstorm initialSessionId="first" />)
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  tab.unmount()
  await act(async () => { finish() })
  expect(fetch).toHaveBeenCalledTimes(3)
  const [url, init] = fetch.mock.calls[2]!
  expect(String(url)).toContain(access)
  expect(init).toMatchObject({ method: 'PATCH', keepalive: true })
  expect(JSON.parse(String(init?.body))).toMatchObject({ module: 'brainstorm', expectedRevision: 'global2', value: false })
})

it('does not redisplay a result if a source notice wins a create response race', async () => {
  let finish!: (value: Response) => void
  const { notify } = mockServer(() => new Promise(resolve => { finish = resolve }))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  await act(async () => {
    notify({ type: 'source-revoked', kind: 'github', runs: ['job'] })
    finish(Response.json(local))
  })
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.getByRole('switch')).toBeChecked()
  expect(screen.getByLabelText(/Research question/)).toBeVisible()
})

it('keeps limits, gaps and actions readable while the detailed receipt is collapsed', async () => {
  mockServer(() => Response.json(local))
  render(<Brainstorm initialSessionId="first" />)
  await start()
  await screen.findByText('Measured delay')
  const details = screen.getByText('Coverage and usage').closest('details')!
  expect(details).not.toHaveAttribute('open')
  expect(screen.getByText('Partial coverage')).toBeVisible()
  expect(screen.getByText(/No model was used/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Export cited record' })).toBeEnabled()
  expect(screen.getByText('job')).not.toBeVisible()
  fireEvent.click(details.querySelector('summary')!)
  expect(screen.getByText('job')).toBeVisible()
  expect(screen.getByText(/Reported in/)).toBeVisible()
})
