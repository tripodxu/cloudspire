import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import '@/components/research/library/abortSignalAny.testHelpers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { t } from '@/i18n'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { ScopeForm, TrialDraftDialog } from '@/pages/research/brainstorm/ScopeForm'
import { BrainstormClient, type RunInput, type SelectionView } from '@/pages/research/brainstorm/client'
import { runInput } from '../../../../../src/server/services/research/brainstorm/contracts'
import { evaluateLocalTrial } from '../../../../../src/server/services/research/brainstorm/localTrial'

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

const selection: SelectionView = {
  version: 1, sessionId: 'first', revision: 'r1', recent: [], available: ['brainstorm'],
  selection: { version: 1, memory: 'standard', insights: false, papers: false, github: false, brainstorm: true },
  model: { id: 'm1', label: 'Example model' },
}
const enabled = { ...selection, localTrialVersion: 1 as const }
const enter = () => fireEvent.click(screen.getByRole('radio', { name: 'Local calculation' }))
const fill = () => fireEvent.click(screen.getByRole('button', { name: 'Use synthetic sample' }))
const submit = () => screen.getByRole('button', { name: 'Calculate locally' })
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } })
const sampleData = () => screen.getByLabelText(/Sample data/) as HTMLTextAreaElement
const picker = () => screen.getByLabelText('Import file') as HTMLInputElement
const importButton = () => screen.getByRole('button', { name: 'Import file' })

function choose(content: string | number[], name = 'private.csv', read?: () => Promise<ArrayBuffer>) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : Uint8Array.from(content)
  const file = new File([bytes], name)
  const arrayBuffer = vi.fn(read ?? (async () => bytes.buffer))
  // jsdom does not implement File.arrayBuffer. Simulate the bytes and the
  // extra local metadata that a desktop host might attach to a selected file.
  Object.defineProperties(file, { arrayBuffer: { value: arrayBuffer }, path: { value: '/secret/data.csv' } })
  fireEvent.change(picker(), { target: { files: [file] } })
  return arrayBuffer
}

function startRead(text: string) {
  let finish!: (data: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>(resolve => { finish = resolve })
  choose(text, 'pending.txt', () => pending)
  return () => act(async () => { finish(new TextEncoder().encode(text).buffer); await pending })
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  vi.mocked(downloadTextFile).mockClear()
})
afterEach(cleanup)

it('fills only missing parameters and keeps the planned threshold in both the export and verdict', () => {
  const send = vi.fn<(input: RunInput) => void>()
  render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  enter()
  const end = '2024-07-02T08:00+08:00'
  change('Window end', end)
  change('Threshold (mm)', '35')
  fill()
  expect(screen.getByLabelText(/Threshold \(mm\)/)).toHaveValue('35')
  expect(screen.getByLabelText(/Window end/)).toHaveValue(end)
  fireEvent.click(screen.getByRole('button', { name: 'Export parameters' }))
  const exported = JSON.parse(String(vi.mocked(downloadTextFile).mock.calls[0]![0]))
  expect(exported).toEqual({ version: 1, method: 'rain-24h', endTime: end, threshold: 35 })
  fireEvent.click(submit())
  const { localTrial, text } = send.mock.calls[0]![0].materials[0]!
  expect(localTrial).toEqual(exported)
  expect(evaluateLocalTrial(localTrial!, text)).toMatchObject({ status: 'not-met', rain: { totalMm: 30 } })
})

it('explains an incompatible synthetic sample without replacing any planned values', () => {
  render(<ScopeForm busy={false} selection={enabled} onSubmit={vi.fn()} />)
  enter()
  const synthetic = screen.getByRole('button', { name: 'Use synthetic sample' })
  change('Window end', '2025-07-02T00:00Z')
  fill()
  expect(sampleData()).toHaveValue('')
  expect(synthetic).toHaveAccessibleDescription(/2024-07-02 00:00 UTC/)
  change('Method', 'paired-mae')
  change('Threshold (K)', '1.25')
  for (const [field, different, compatible] of [
    ['Expected pairs', '8', '4'], ['Interval (hours)', '12', '6'], ['Unit', 'mm', 'K'],
  ] as const) {
    change(field, different)
    fill()
    expect(screen.getByLabelText(field, { exact: false })).toHaveValue(different)
    expect(sampleData()).toHaveValue('')
    expect(synthetic).toHaveAccessibleDescription(/4 pairs.*6 h interval.*K/)
    change(field, compatible)
  }
  fill()
  expect(sampleData().value).toContain('issue_time,valid_time')
  expect(screen.getByLabelText(/Threshold \(K\)/)).toHaveValue('1.25')
  expect(screen.getByLabelText(/Window end/)).toHaveValue('2024-07-02T00:00Z')
})

it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('labels unitless MAE without changing its wire value in %s', locale => {
  useSettingsStore.setState({ locale })
  const spec = {
    version: 1, method: 'paired-mae', endTime: '2024-07-02T00:00Z', threshold: 0.5, stepHours: 6, count: 2, unit: '1',
  } as const
  const send = vi.fn<(input: RunInput) => void>()
  render(<TrialDraftDialog spec={spec} busy={false} onSubmit={send} onCancel={vi.fn()} />)
  const unitless = t('research.brainstorm.trialResult.unitless')
  expect(screen.getByRole('option', { name: '1 ' + unitless, selected: true })).toHaveValue('1')
  const threshold = screen.getByLabelText(unitless, { exact: false })
  expect(threshold).toHaveValue('0.5')
  expect(threshold).not.toHaveAccessibleName(/[(（][(（]/)
  const question = t('research.brainstorm.trialInput.pairedQuestion', { threshold: 0.5, unit: unitless })
  expect(screen.getByText(question)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: t('research.brainstorm.trialInput.exportPlan') }))
  expect(JSON.parse(String(vi.mocked(downloadTextFile).mock.calls[0]![0]))).toEqual(spec)
  const data = 'issue_time,valid_time,unit,obs,baseline,candidate\n2024-07-01T12:00Z,2024-07-02T00:00Z,1,1,3,2'
  change(t('research.brainstorm.trialInput.data'), data)
  fireEvent.click(screen.getByRole('button', { name: t('research.brainstorm.trialInput.submit') }))
  expect(send.mock.calls[0]![0]).toMatchObject({ question, materials: [{ text: data, localTrial: spec }] })
})

it('exports parameters for offline use with no sample, calculation, file picker or network request', () => {
  const send = vi.fn()
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'))
  try {
    render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
    change('Research question', 'Private question')
    expect(screen.queryByRole('button', { name: 'Export parameters' })).toBeNull()
    enter()
    const open = vi.spyOn(picker(), 'click')
    const plan = screen.getByRole('button', { name: 'Export parameters' })
    expect(plan).toBeDisabled()
    change('Window end', '2024-07-02T08:00+08:00')
    change('Threshold (mm)', '35.1234')
    fireEvent.click(plan)
    expect(downloadTextFile).not.toHaveBeenCalled()
    change('Threshold (mm)', '35.125')
    expect(plan).toBeEnabled()
    expect(plan).toHaveAccessibleDescription(/JSON.*sample/i)
    expect(submit()).toBeDisabled()
    plan.focus()
    fireEvent.click(plan)
    expect(plan).toHaveFocus()
    expect(downloadTextFile).toHaveBeenCalledExactlyOnceWith(expect.any(String),
      'local-trial-plan.json', 'application/json;charset=utf-8')
    const [text] = vi.mocked(downloadTextFile).mock.calls[0]!
    const parsed = JSON.parse(String(text))
    expect(parsed).toEqual({ version: 1, method: 'rain-24h', threshold: 35.125, endTime: '2024-07-02T08:00+08:00' })
    expect(text).toBe(JSON.stringify(parsed, null, 2) + '\n')
    expect(sampleData()).toHaveValue('')
    expect(open).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  } finally { fetch.mockRestore() }
})

it('preserves the verified BOM and CRLF for parameter-only changes and isolates each method', () => {
  const send = vi.fn<(input: RunInput) => void>()
  const spec = { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 } as const
  const raw = '\uFEFFend_time,amount_mm\r\n2024-07-02T00:00Z,7\r\n'
  render(<TrialDraftDialog spec={spec} revision={{ text: raw }} busy={false} onSubmit={send} onCancel={vi.fn()} />)
  expect(sampleData()).toHaveValue(raw.replaceAll('\r\n', '\n'))
  change('Threshold (mm)', '20')
  fireEvent.click(submit())
  expect(send.mock.calls[0]![0].materials[0]!.text).toBe(raw)
  change('Sample data', sampleData().value.replace(',7', ',8'))
  fireEvent.click(submit())
  expect(send.mock.calls[1]![0].materials[0]!.text).toBe(raw.replace(',7', ',8').replaceAll('\r\n', '\n'))
  change('Method', 'paired-mae')
  expect(sampleData()).toHaveValue('')
  expect(submit()).toBeDisabled()
})

it('exports only edited paired draft parameters and leaves the imported sample and dialog untouched', async () => {
  const send = vi.fn()
  const cancel = vi.fn()
  const spec = {
    version: 1, method: 'paired-mae', endTime: '2024-07-02T00:00Z', threshold: 1, stepHours: 6, count: 4, unit: 'K',
  } as const
  render(<TrialDraftDialog spec={spec} busy={false} onSubmit={send} onCancel={cancel} />)
  change('Threshold (K)', '0.625')
  change('Interval (hours)', '3')
  change('Expected pairs', '2')
  const raw = 'issue_time,valid_time,unit,obs,baseline,candidate\nprivate-row'
  choose(raw)
  await waitFor(() => expect(sampleData()).toHaveValue(raw))
  const plan = screen.getByRole('button', { name: 'Export parameters' })
  fireEvent.click(plan)
  expect(downloadTextFile).toHaveBeenCalledOnce()
  const [text] = vi.mocked(downloadTextFile).mock.calls[0]!
  expect(JSON.parse(String(text))).toEqual({ ...spec, threshold: 0.625, stepHours: 3, count: 2 })
  change('Expected pairs', '49')
  expect(plan).toBeDisabled()
  expect(sampleData()).toHaveValue(raw)
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(send).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
})

it.each(['CSV', 'tsv', 'txt'])('imports %s only on demand and preserves the exact UTF-8 sample through calculation', async extension => {
  const send = vi.fn<(input: RunInput) => void>()
  const { container } = render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  enter()
  const open = vi.spyOn(picker(), 'click')
  expect(open).not.toHaveBeenCalled()
  expect(picker().accept).toBe('.csv,.tsv,.txt')
  expect(sampleData()).toHaveAccessibleDescription(/UTF-8.*CSV.*TSV.*TXT/)
  fireEvent.click(importButton())
  expect(open).toHaveBeenCalledOnce()
  fill()
  const raw = '\uFEFF' + sampleData().value.replaceAll(',', extension === 'tsv' ? '\t' : ',').replaceAll('\n', '\r\n') + '\r\n'
  choose(raw, 'private.' + extension)
  await waitFor(() => expect(submit()).toBeEnabled())
  expect(screen.getByRole('status')).toHaveTextContent(/line endings/i)
  expect(container.innerHTML).not.toMatch(/private\.|secret\/data/)
  expect(send).not.toHaveBeenCalled()
  change('Threshold (mm)', '29')
  change('Method', 'paired-mae')
  fill()
  change('Method', 'rain-24h')
  fireEvent.click(submit())
  const input = runInput.parse(send.mock.calls[0]![0])
  expect(JSON.stringify(input)).not.toMatch(/private\.|secret\/data/)
  expect(input).toMatchObject({ chosen: { online: false }, budget: { calls: 0, tokens: 0 } })
  expect(input.model).toBeUndefined()
  const material = input.materials[0]!
  expect(material.text).toBe(raw)
  expect(evaluateLocalTrial(material.localTrial!, material.text)).toMatchObject({ status: 'met', rain: { totalMm: 30 } })
  change('Sample data', sampleData().value.replace(',7', ',9') + '\n')
  expect(screen.queryByText(/line endings/i)).toBeNull()
})

it('bounds the decoded sample by UTF-16 units even when a character needs two units', async () => {
  const send = vi.fn<(input: RunInput) => void>()
  render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  enter()
  fill()
  const boundary = sampleData().value.padEnd(4094, ' ') + '🌧'
  choose(boundary)
  await waitFor(() => expect(submit()).toBeEnabled())
  fireEvent.click(submit())
  expect(send.mock.calls[0]![0].materials[0]!.text).toBe(boundary)
  choose(boundary + 'x')
  expect(await screen.findByRole('alert')).toHaveTextContent('4,096 UTF-16')
  expect(sampleData()).toHaveValue('')
  expect(submit()).toBeDisabled()
})

it('rejects oversized, malformed and unreadable files without reusing a previous sample', async () => {
  const send = vi.fn()
  const { container } = render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  enter()
  for (const invalid of [
    () => expect(choose('x'.repeat(12 * 1024 + 1))).not.toHaveBeenCalled(),
    () => expect(choose('x'.repeat(4097))).toHaveBeenCalledOnce(),
    () => expect(choose('ignored', 'private.pdf')).not.toHaveBeenCalled(),
    () => choose([0xc3, 0x28]),
    () => choose('failed', 'private.csv', async () => { throw Error('/secret/data.csv') }),
  ]) {
    fill()
    expect(submit()).toBeEnabled()
    invalid()
    await screen.findByRole('alert')
    expect(sampleData()).toHaveValue('')
    expect(submit()).toBeDisabled()
    expect(container.innerHTML).not.toMatch(/private\.|secret\/data/)
    fireEvent.click(submit())
  }
  expect(send).not.toHaveBeenCalled()
})

it('invalidates slow imports after another file, any edit, a method switch, a busy transition or leaving local mode', async () => {
  const send = vi.fn()
  const form = render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  enter()
  fill()
  const raw = sampleData().value
  const finish = startRead(raw)
  expect(submit()).toBeDisabled()
  fireEvent.click(submit())
  const second = raw.replace(',7', ',8')
  choose(second)
  await waitFor(() => expect(sampleData()).toHaveValue(second))
  await finish()
  expect(sampleData()).toHaveValue(second)
  for (const interrupt of [
    () => change('Threshold (mm)', '10'),
    () => { change('Method', 'paired-mae'); change('Method', 'rain-24h') },
    () => {
      form.rerender(<ScopeForm busy selection={enabled} onSubmit={send} />)
      form.rerender(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
    },
    () => {
      form.rerender(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
      form.rerender(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
    },
    () => { fireEvent.click(screen.getByRole('radio', { name: 'Compare sources' })); enter() },
  ]) {
    const done = startRead(raw)
    interrupt()
    await done()
    expect(sampleData()).toHaveValue('')
    expect(submit()).toBeDisabled()
  }
  const done = startRead(raw)
  change('Sample data', 'edited locally')
  await done()
  expect(sampleData()).toHaveValue('edited locally')
  expect(send).not.toHaveBeenCalled()
})

it('keeps an old server on the existing workflow and opts in to one local sample on a capable server', () => {
  const send = vi.fn<(input: RunInput) => void>()
  const form = render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  expect(screen.queryByRole('radio', { name: 'Local calculation' })).toBeNull()
  form.rerender(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  expect(screen.getByLabelText(/Research question/)).toBeInTheDocument()
  enter()
  expect(submit()).toBeDisabled()
  fill()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(submit())
  fireEvent.click(submit())
  const first = runInput.parse(send.mock.calls[0]![0])
  expect(first).toMatchObject({
    language: 'en', strategy: 'batch',
    budget: { calls: 0, tokens: 0, concurrency: 1, seconds: 30 },
    materials: [{ localTrial: { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 } }],
  })
  expect(first.materials).toHaveLength(1)
  expect(first.chosen).toEqual({ online: false })
  expect(first).not.toHaveProperty('model')
  const { localTrial, text } = first.materials[0]!
  expect(evaluateLocalTrial(localTrial!, text)).toMatchObject({ status: 'met', validRows: 24, rain: { totalMm: 30 } })
  expect(send.mock.calls[1]![0].requestId).toBe(first.requestId)
  change('Threshold (mm)', '30.001')
  fireEvent.click(submit())
  expect(send.mock.calls[2]![0].requestId).not.toBe(first.requestId)
})

it('preserves tab-separated paired observations and requires a complete, valid spec before submission', () => {
  const send = vi.fn<(input: RunInput) => void>()
  const form = render(<ScopeForm busy={false} selection={enabled} onSubmit={send} />)
  const normal = screen.getByRole('radio', { name: 'Compare sources' })
  normal.focus()
  fireEvent.keyDown(normal, { key: 'ArrowRight' })
  expect(screen.getByRole('radio', { name: 'Local calculation' })).toHaveFocus()
  change('Method', 'paired-mae')
  expect(screen.getByLabelText(/Sample data/)).toHaveValue('')
  fill()
  const text = (screen.getByLabelText(/Sample data/) as HTMLTextAreaElement).value
  expect(text.split('\n')).toHaveLength(5)
  expect(text.split('\n')[0]).toBe('issue_time,valid_time,unit,obs,baseline,candidate')
  const tsv = '\uFEFF' + text.replaceAll(',', '\t') + '\n'
  change('Sample data', tsv)
  change('Window end', '2024-07-02T08:00+08:00')
  fireEvent.click(submit())
  const first = runInput.parse(send.mock.calls[0]![0])
  expect(first.materials[0]).toMatchObject({ text: tsv, localTrial: {
    version: 1, method: 'paired-mae', endTime: '2024-07-02T08:00+08:00',
    threshold: 1, count: 4, unit: 'K', stepHours: 6,
  } })
  expect(first.question).toContain('1 K')
  expect(evaluateLocalTrial(first.materials[0]!.localTrial!, tsv)).toMatchObject({
    status: 'met', validRows: 4, paired: { baselineMae: 2, candidateMae: 1, reduction: 1, leadHours: 12 },
  })
  for (const [label, invalid, valid] of [
    ['Window end', '2024-07-02T08:30+08:00', '2024-07-02T00:00Z'],
    ['Expected pairs', '49', '48'], ['Expected pairs', '1', '2'],
    ['Threshold (K)', '0.0001', '0.001'], ['Threshold (K)', '100001', '100000'],
    ['Sample data', 'C:\\fixture\\data.csv', tsv], ['Sample data', text + '0'.repeat(4096), tsv],
  ] as const) {
    change(label, invalid)
    expect(submit()).toBeDisabled()
    change(label, valid)
    expect(submit()).toBeEnabled()
  }
  form.rerender(<ScopeForm busy selection={enabled} onSubmit={send} />)
  expect(submit()).toBeDisabled()
  expect(screen.getByRole('radio', { name: 'Compare sources' })).toBeDisabled()
  expect(send).toHaveBeenCalledTimes(1)
})

it('requires the original local budget and explicit re-entry on restore', () => {
  const send = vi.fn<(input: RunInput) => void>()
  const budget = { calls: 0, tokens: 0, concurrency: 1, seconds: 30 }
  const form = render(<ScopeForm busy={false} restore={{ ...budget, seconds: 90 }} selection={enabled} onSubmit={send} />)
  expect(screen.queryByRole('radio', { name: 'Local calculation' })).toBeNull()
  form.rerender(<ScopeForm busy={false} restore={budget} selection={enabled} onSubmit={send} />)
  enter()
  const resume = screen.getByRole('button', { name: 'Authorize and resume' })
  expect(resume).toBeDisabled()
  fill()
  fireEvent.click(resume)
  expect(send.mock.calls[0]![0]).toMatchObject({ budget, chosen: { online: false } })
})

it('isolates drafts and revokes both model sharing and online checks when changing modes', () => {
  const send = vi.fn<(input: RunInput) => void>()
  const source: SelectionView = {
    ...enabled, available: ['brainstorm', 'github'], selection: { ...enabled.selection, github: true },
    github: { revision: 'g1', epoch: 'e1', subscriptions: [{ id: 's1', label: 'Private repo', private: true }] },
  }
  const click = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
  const online = 'Allow online access checks for selected private repositories'
  const paste = vi.fn()
  render(<div onPaste={paste}><ScopeForm busy={false} selection={source} onSubmit={send} /></div>)
  change('Research question', 'Ordinary question')
  change('Source 1 · Title and version', 'Ordinary title')
  change('Source 1 · Original text', 'Ordinary text')
  click('Private repo')
  click(online)
  change('Max model calls', '3')
  change('Total token limit', '24000')
  click('Local material')
  click('GitHub subscriptions')
  click('Also share selected private GitHub evidence for this run')
  expect(screen.getByRole('button', { name: /Start ·/ })).toBeEnabled()
  enter()
  const data = screen.getByLabelText(/Sample data/)
  expect(data).toHaveValue('')
  expect(fireEvent.paste(data, { clipboardData: { files: [new File(['fixture'], 'fixture.csv')] } })).toBe(false)
  expect(paste).not.toHaveBeenCalled()
  expect(fireEvent.drop(data)).toBe(false)
  fill()
  fireEvent.click(submit())
  const local = send.mock.calls[0]![0]
  expect(JSON.stringify(local)).not.toMatch(/Ordinary|fixture|Private repo/)
  expect(local.chosen).toEqual({ online: false })
  expect(local.model).toBeUndefined()
  fireEvent.click(screen.getByRole('radio', { name: 'Compare sources' }))
  expect(screen.getByLabelText(/Source 1 · Original text/)).toHaveValue('Ordinary text')
  expect(screen.getByRole('checkbox', { name: online })).not.toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Local material' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: /Start ·/ })).toBeDisabled()
  click('Local material')
  fireEvent.click(screen.getByRole('button', { name: /Start ·/ }))
  expect(send.mock.calls[1]![0].materials).toEqual([{ title: 'Ordinary title', text: 'Ordinary text' }])
  expect(send.mock.calls[1]![0].model).toEqual({ id: 'm1', kinds: ['artifact'], allowPrivate: false })
  enter()
  expect(screen.getByLabelText(/Sample data/)).toHaveValue('')
})

it.each([1, 2, undefined])('only forwards a known local capability (%s) and stops on a server switch', async version => {
  const origin = 'http://127.0.0.1:31415'
  window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
  setBaseUrl(origin)
  setAuthToken('test-only')
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const { pathname } = new URL(String(url))
    if (pathname.endsWith('/watch')) return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"ready"}\n'))
        init?.signal?.addEventListener('abort', () => controller.close())
      },
    }))
    if (pathname.endsWith('/runs')) return Response.json({ version: 1, runId: 'run', status: 'running' })
    const active = init?.method === 'PATCH'
    return Response.json({
      ...selection, localTrialVersion: version, unrelated: 'omit', revision: active ? 'g2' : 'g1',
      selection: { ...selection.selection, brainstorm: active },
      moduleRevisions: { memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: active ? 'r1' : 'off' },
    })
  })
  const client = new BrainstormClient('first', vi.fn())
  try {
    const result: SelectionView = await client.enable()
    expect(result.localTrialVersion).toBe(version === 1 ? 1 : undefined)
    expect(result).not.toHaveProperty('unrelated')
    if (version !== 1) return
    const send = vi.fn<(input: RunInput) => void>()
    render(<ScopeForm busy={false} selection={result} onSubmit={send} />)
    enter()
    fill()
    fireEvent.click(submit())
    const input = send.mock.calls[0]![0]
    await client.create(input)
    const [url, init] = fetch.mock.calls[fetch.mock.calls.length - 1]!
    expect(String(url)).toBe(origin + '/api/research/brainstorm/runs?sessionId=first&revision=r1')
    expect(JSON.parse(String(init!.body))).toEqual(input)
    setBaseUrl('https://remote.invalid')
    await expect(client.create(input)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(4)
  } finally {
    client.close()
    vi.restoreAllMocks()
    setAuthToken(null)
    setBaseUrl(getDefaultBaseUrl())
    Reflect.deleteProperty(window, 'desktopHost')
  }
})
