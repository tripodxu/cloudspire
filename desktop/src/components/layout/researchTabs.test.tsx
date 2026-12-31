import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import '@/components/research/library/abortSignalAny.testHelpers'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { GITHUB_TAB_ID, PAPERS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { clearResearch, setResearchEnabled, useResearchChannel } from '@/pages/research/assistant/channel'
import { useResearchComposer } from '@/pages/research/assistant/useResearchComposer'
import Brainstorm from '@/pages/research/brainstorm/Brainstorm'
import { ContentRouter } from './ContentRouter'

// Exercise the actual composer and both source panels. Stop at planning the
// next question so the test never sends it to a model or reads a document.
const planned = vi.fn()
vi.mock('@/components/chat/MessageList', () => ({ MessageList: () => null }))
vi.mock('@/pages/ActiveSession', () => ({
  ActiveSession({ sessionId, active }: { sessionId: string; active: boolean }) {
    const chat = useResearchComposer({
      sessionId, visible: active, eligible: true, workDir: '/synthetic', generation: '1',
    })
    return <>
      {chat.toggle}
      {chat.notice}
      <input key={sessionId} aria-label="Research question" data-session={sessionId}
        onChange={event => planned(sessionId, chat.plan(event.target.value, []))} />
    </>
  },
}))
vi.mock('@/pages/EmptySession', () => ({ EmptySession: () => null }))

const base = 'http://127.0.0.1:35493'
const session = {
  id: 'parent', title: 'Project', projectPath: '/synthetic', workDir: '/synthetic', workDirExists: true,
  createdAt: '2026-01-01', modifiedAt: '2026-01-01', messageCount: 1,
}

afterEach(async () => {
  cleanup()
  const owner = useResearchChannel.getState().active
  if (owner) {
    clearResearch(owner.sessionId)
    await owner.workspace?.close()
  }
  planned.mockReset()
  vi.unstubAllGlobals()
  useTabStore.setState({ tabs: [], activeTabId: null })
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
  Reflect.deleteProperty(window, 'desktopHost')
})

function setup({ repository = false, failFirst = '' } = {}) {
  window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
  setBaseUrl(base)
  setAuthToken('test-only')
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  useSettingsStore.setState({ locale: 'en' })
  useSessionStore.setState({ sessions: [session], activeSessionId: session.id })
  const tabs = useTabStore.getState()
  tabs.openTab(session.id, session.title)
  const opened = new Set<string>()
  const watches = new Map<string, AbortSignal>()
  const starts: string[] = []
  const watching: string[] = []
  const picks = [{ id: 'paper', revision: 'v1', sourceId: 'same-id', sourceRevision: 'pdf-1' }]
  const paperCard = {
    id: 'paper', revision: 'v1', citation: { title: 'Selected paper' },
    attachments: [{ sourceId: 'same-id', revision: 'pdf-1', name: 'study.pdf', quality: 'text', revoked: false }],
    labels: { tags: [], status: 'unread', favorite: false }, noteCount: 0, conflicts: 0,
  }
  let revision = 'global0'
  let changes = 0
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.origin !== base) throw new Error('Unexpected origin')
    if (url.pathname === '/api/research/selection/parent') {
      if (init?.method === 'PATCH') {
        const command = JSON.parse(String(init.body))
        if (command.expectedRevision !== revision) return Response.json({}, { status: 409 })
        if (command.value) {
          starts.push(command.module)
          if (command.module === failFirst) {
            failFirst = ''
            return Response.json({}, { status: 503 })
          }
          opened.add(command.module)
        } else opened.delete(command.module)
        revision = 'global' + ++changes
      }
      const papers = opened.has('papers')
      const github = opened.has('github')
      const brainstorm = opened.has('brainstorm')
      return Response.json({
        version: 1, sessionId: session.id, revision, available: ['papers', 'github', 'brainstorm'],
        selection: { version: 1, memory: 'standard', insights: false, papers, github, brainstorm },
        moduleRevisions: {
          memory: 'off', insights: 'off', papers: papers ? 'p1' : 'off', github: github ? 'g1' : 'off', brainstorm: brainstorm ? 'b1' : 'off',
        },
        picks: papers ? picks : [],
        access: github ? { epoch: 'e1', mode: 'offline', host: 'github.com', preferences: { auto: 'off', notify: 'off' } } : undefined,
        recent: [], papers: brainstorm && papers ? { revision: 'p1', expectedPicks: picks } : undefined,
        github: brainstorm && github ? {
          revision: 'g1', epoch: 'e1', subscriptions: [{ id: 'same-id', label: 'Selected repo', private: false }],
        } : undefined,
      })
    }
    if (url.pathname === '/api/research/selection/parent/watch') {
      const module = url.searchParams.get('module')!
      watches.set(module, init!.signal!)
      watching.push(module)
      const ack = module === 'papers' ? new Uint8Array([1]) : new TextEncoder().encode('{"type":"ready"}\n')
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(ack) } }))
    }
    if (url.pathname === '/api/research/papers/catalog') return Response.json({ records: [paperCard], total: 1, indexed: true, incomplete: false })
    if (url.pathname === '/api/research/papers/review') {
      const { expectedPicks } = JSON.parse(String(init?.body))
      if (JSON.stringify(expectedPicks) !== JSON.stringify(picks)) return Response.json({}, { status: 409 })
      return Response.json([{ sourceId: 'same-id', title: 'Selected paper', file: 'study.pdf' }])
    }
    if (url.pathname === '/api/research/github/subscriptions' && !init?.body) return Response.json({
      subscriptions: repository ? [{
        id: 'same-id', active: true, frozen: false, generation: 2, gaps: [],
        target: { kind: 'repository', value: 'lab/rain' }, repo: 'Lab/Rain', repoId: 'R1', lastSuccess: 1_700_000_000_000,
      }] : [],
    })
    if (url.pathname === '/api/research/github/events') return Response.json({ events: [], incomplete: false, more: false })
    throw new Error('Unexpected API call')
  })
  vi.stubGlobal('fetch', transport)
  return { tabs, picks, transport, opened, watches, starts, watching }
}

it('keeps both source watches in the retained session until the corresponding tab closes', async () => {
  const { tabs, transport, opened, watches } = setup()
  render(<ContentRouter />)
  act(() => tabs.openTab(PAPERS_TAB_ID, 'Papers', 'papers'))
  const button = await screen.findByRole('button', { name: 'Open project library' }, { timeout: 5_000 })
  expect(transport).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByRole('checkbox', { name: 'Select Selected paper' })).toBeChecked()
  expect(screen.getByTitle('parent · /synthetic')).toBeVisible()
  act(() => tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github'))
  fireEvent.click(await screen.findByRole('button', { name: 'Enable for this session' }, { timeout: 5_000 }))
  await screen.findByText('Your watchlist is empty')
  expect(watches.get('papers')?.aborted).toBe(false)
  const modal = render(<Brainstorm initialSessionId={session.id} />)
  expect(opened.has('brainstorm')).toBe(false)
  fireEvent.click(screen.getByRole('switch', { name: 'Enable for this session' }))
  const paper = await screen.findByRole('checkbox', { name: 'Paper library' })
  const repo = screen.getByRole('checkbox', { name: 'Selected repo' })
  expect(paper).toBeEnabled()
  expect(paper).not.toBeChecked()
  expect(repo).not.toBeChecked()
  fireEvent.click(paper)
  expect(paper).toBeChecked()
  expect(repo).not.toBeChecked()
  modal.unmount()
  await waitFor(() => expect(opened).toEqual(new Set(['papers', 'github'])))
  expect(watches.get('brainstorm')?.aborted).toBe(true)
  expect(watches.get('github')?.aborted).toBe(false)
  act(() => tabs.closeTab(PAPERS_TAB_ID))
  await waitFor(() => expect(opened).toEqual(new Set(['github'])))
  expect(watches.get('papers')?.aborted).toBe(true)
  expect(watches.get('github')?.aborted).toBe(false)
  act(() => tabs.closeTab(GITHUB_TAB_ID))
  await waitFor(() => expect(opened.size).toBe(0))
  expect(watches.get('github')?.aborted).toBe(true)
})

it('stages a paper edition and a public repository from both real panels for the same retained input', async () => {
  const { tabs, picks, watching, watches, transport, opened } = setup({ repository: true })
  render(<ContentRouter />)
  const input = await screen.findByRole('textbox', { name: 'Research question' })
  fireEvent.change(input, { target: { value: 'Draft' } })
  fireEvent.click(screen.getByRole('switch', { name: 'Research Brainstorm' }))
  await act(async () => { await useResearchChannel.getState().active?.workspace?.ready })
  expect(watching).toEqual(['papers', 'github', 'brainstorm'])
  act(() => tabs.openTab(PAPERS_TAB_ID, 'Papers', 'papers'))
  const add = await screen.findByRole('button', { name: 'Use selection in chat' }, { timeout: 5_000 })
  expect(screen.queryByRole('button', { name: 'Open project library' })).not.toBeInTheDocument()
  fireEvent.click(add)
  expect(await screen.findByRole('button', { name: 'Remove selection from this turn' })).toBeVisible()
  expect(useTabStore.getState().activeTabId).toBe(session.id)
  act(() => tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github'))
  fireEvent.click(await screen.findByRole('button', { name: 'Use in chat' }, { timeout: 5_000 }))
  expect(useTabStore.getState().activeTabId).toBe(session.id)
  expect(screen.getByRole('button', { name: 'Remove repository from this question' })).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Research question' })).toBe(input)
  expect(input).toHaveValue('Draft')
  fireEvent.change(input, { target: { value: 'Compare the methods and propose a falsifiable hypothesis' } })
  expect(planned).toHaveBeenLastCalledWith(session.id, expect.objectContaining({
    type: 'local', selectedPapers: picks, selectedRepository: { name: 'lab/rain', subscriptionId: 'same-id' },
    repositories: ['lab/rain'], innovate: true, reuse: false, sync: false, confirmFollow: false,
  }))
  expect(transport.mock.calls.filter(([url, init]) =>
    String(url).includes('/api/research/github/sync') || String(url).includes('/github/subscriptions') && init?.body)).toEqual([])
  act(() => { tabs.closeTab(PAPERS_TAB_ID); tabs.closeTab(GITHUB_TAB_ID) })
  expect(watching).toEqual(['papers', 'github', 'brainstorm'])
  expect([...watches.values()].every(value => !value.aborted)).toBe(true)
  act(() => tabs.openTab('other', 'Another project'))
  expect(useResearchChannel.getState().active).toBeUndefined()
  expect(screen.getByRole('switch', { name: 'Research Brainstorm' })).not.toBeChecked()
  expect(screen.getByRole('textbox', { name: 'Research question' })).toHaveValue('')
  await waitFor(() => expect([...watches.values()].every(value => value.aborted)).toBe(true))
  await waitFor(() => expect(opened.size).toBe(0))
})

it.each(['github', 'papers'] as const)('retries only the unavailable %s panel and keeps the other watches', async module => {
  const { tabs, starts, watching, watches } = setup({ failFirst: module })
  render(<ContentRouter />)
  fireEvent.click(await screen.findByRole('switch', { name: 'Research Brainstorm' }))
  await act(async () => { await useResearchChannel.getState().active?.workspace?.ready })
  const available = ['papers', 'github', 'brainstorm'].filter(name => name !== module)
  expect(watching).toEqual(available)
  const github = module === 'github'
  act(() => tabs.openTab(github ? GITHUB_TAB_ID : PAPERS_TAB_ID, github ? 'GitHub' : 'Papers', module))
  expect(screen.getByRole('alert')).toHaveTextContent('Unavailable')
  expect(screen.queryByText(github ? 'Enable for this session' : 'Open project library')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const restored = github ? 'Your watchlist is empty' : 'Use selection in chat'
  expect(await screen.findByText(restored, {}, { timeout: 5_000 })).toBeVisible()
  expect(starts).toEqual(['papers', 'github', 'brainstorm', module])
  expect(watching).toEqual([...available, module])
  fireEvent.click(screen.getByRole('button', { name: github ? 'Back to chat' : 'Back to research' }))
  expect(useTabStore.getState().activeTabId).toBe(session.id)
  expect(screen.getByRole('switch', { name: 'Research Brainstorm' })).toBeChecked()
  expect([...watches.values()].every(value => !value.aborted)).toBe(true)
})

it('binds a source opened with a newly created owner in one render, then releases it if the owner tab closes', async () => {
  const { tabs, watches, opened } = setup()
  tabs.closeTab(session.id)
  tabs.openTab('previous', 'Previous project')
  render(<ContentRouter />)
  expect(await screen.findByRole('textbox', { name: 'Research question' })).toHaveAttribute('data-session', 'previous')
  act(() => {
    tabs.openTab(session.id, session.title)
    setResearchEnabled(session.id, true)
    tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github')
  })
  await screen.findByText('Your watchlist is empty', {}, { timeout: 5_000 })
  await act(async () => { await useResearchChannel.getState().active?.workspace?.ready })
  expect(screen.getByLabelText('Research question')).toHaveAttribute('data-session', session.id)
  expect(useResearchChannel.getState().active?.sessionId).toBe(session.id)
  act(() => tabs.closeTab(session.id))
  expect(useResearchChannel.getState().active).toBeUndefined()
  await waitFor(() => expect([...watches.values()].every(value => value.aborted)).toBe(true))
  await waitFor(() => expect(opened.size).toBe(0))
  expect(screen.queryByText('Your watchlist is empty')).not.toBeInTheDocument()
})
