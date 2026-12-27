import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import '@/components/research/library/abortSignalAny.testHelpers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { ScopeForm } from '@/pages/research/brainstorm/ScopeForm'
import { BrainstormClient, type RunInput, type SelectionView } from '@/pages/research/brainstorm/client'
import { runInput } from '../../../../../src/server/services/research/brainstorm/contracts'
import { evaluateLocalTrial } from '../../../../../src/server/services/research/brainstorm/localTrial'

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

beforeEach(() => useSettingsStore.setState({ locale: 'en' }))
afterEach(cleanup)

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
