import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import '@/components/research/library/abortSignalAny.testHelpers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import Brainstorm from '@/pages/research/brainstorm/Brainstorm'
import { report, source, view } from '@/pages/research/brainstorm/report.fixture'
import type { SelectionView } from '@/pages/research/brainstorm/client'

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
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useSessionStore.setState({ sessions: [] })
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
  Reflect.deleteProperty(window, 'desktopHost')
})

async function start() {
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.change(await screen.findByLabelText(/Research question/), { target: { value: report.question } })
  fireEvent.change(screen.getByLabelText('Source 1 · Title and version'), { target: { value: 'Observation A' } })
  fireEvent.change(screen.getByLabelText('Source 1 · Original text'), { target: { value: source.original } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and compare' }))
}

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
  fireEvent.click(screen.getByText('Support [1]'))
  const dialog = await screen.findByRole('dialog')
  expect(dialog.querySelector('mark')?.textContent).toBe(source.quote)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  fireEvent.click(screen.getByText('Export cited record'))
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledWith(expect.stringContaining(source.ref.digest), 'brainstorm-job.md'))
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
  }), { ...selection, recent: [receipt] })
  render(<Brainstorm initialSessionId="first" />)
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.change(await screen.findByLabelText('Recent runs in this session'), { target: { value: 'job' } })
  expect(await screen.findByText(status === 'completed' ? /Only the run receipt/ : /Time limit reached/)).toBeVisible()
  expect(screen.queryByText('Resume study')).toBeNull()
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
  expect(session).toHaveAccessibleDescription(/open both in this session/i)
  expect(screen.getByRole('option', { name: 'fixture · first · first' })).toHaveValue('first')
  fireEvent.change(session, { target: { value: 'second' } })
  expect(pending.signal?.aborted).toBe(true)
  await act(async () => { finish(Response.json(local)) })
  expect(screen.queryByText('Measured delay')).toBeNull()
  expect(screen.queryByDisplayValue(source.original)).toBeNull()
  expect(screen.getByRole('switch')).not.toBeChecked()
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/second'))).toBe(false)
  expect(fetch.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'PATCH', keepalive: true })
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
  expect(fetch.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'PATCH', keepalive: true })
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
