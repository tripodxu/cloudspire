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
import Brainstorm from '@/pages/research/brainstorm/Brainstorm'
import { ContentRouter } from './ContentRouter'

vi.mock('@/pages/ActiveSession', () => ({ ActiveSession: () => null }))
vi.mock('@/pages/EmptySession', () => ({ EmptySession: () => null }))

const base = 'http://127.0.0.1:35493'
const session = {
  id: 'parent', title: 'Project', projectPath: '/synthetic', workDir: '/synthetic', workDirExists: true,
  createdAt: '2026-01-01', modifiedAt: '2026-01-01', messageCount: 1,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useTabStore.setState({ tabs: [], activeTabId: null })
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
  Reflect.deleteProperty(window, 'desktopHost')
})

it('keeps both source watches in the retained session until the corresponding tab closes', async () => {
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
        if (command.value) opened.add(command.module)
        else opened.delete(command.module)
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
      const ack = module === 'papers' ? new Uint8Array([1]) : new TextEncoder().encode('{"type":"ready"}\n')
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(ack) } }))
    }
    if (url.pathname === '/api/research/papers/catalog') return Response.json({ records: [paperCard], total: 1, indexed: true, incomplete: false })
    if (url.pathname === '/api/research/github/subscriptions') return Response.json({ subscriptions: [] })
    throw new Error('Unexpected API call')
  })
  vi.stubGlobal('fetch', transport)
  render(<ContentRouter />)
  act(() => tabs.openTab(PAPERS_TAB_ID, 'Papers', 'papers'))
  const enable = () => screen.findByRole('button', { name: 'Enable for this session' }, { timeout: 5_000 })
  const button = await enable()
  expect(transport).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByRole('checkbox', { name: 'Select Selected paper' })).toBeChecked()
  expect(screen.getByTitle('parent · /synthetic')).toBeVisible()
  act(() => tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github'))
  fireEvent.click(await enable())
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
