import '@/components/research/library/abortSignalAny.testHelpers'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getSelectionScope } from '@/stores/selectionScope'
import { getBaseUrl } from '@/api/client'
import { connectionSignal } from '@/api/connectionScope'
import { sessionsApi } from '@/api/sessions'
import { wsManager } from '@/api/websocket'
import { attachment, button, deferred, label, pick, record } from '@/components/research/library/catalog.testHelpers'
import * as library from '@/components/research/library/libraryApi'
import { acquireLibrary } from '@/components/research/library/libraryLease'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { PAPERS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { openPairedChat } from './pairedChat'
import ResearchLibrary from './ResearchLibrary'

const session = {
  id: 'owner', title: 'Project', projectPath: '/synthetic', workDir: '/synthetic', workDirExists: true,
  createdAt: '2026-01-01', modifiedAt: '2026-01-01', messageCount: 1,
}
const paired: library.Selection = {
  sessionId: session.id, chatId: 'paired', revision: 'r1', version: 1,
  picks: [pick('alpha')], available: ['papers'],
  selection: { version: 1, papers: true, memory: 'standard', github: false, insights: false, brainstorm: false },
}
const target = { ...session, id: 'paired', messageCount: 0 }
const tabs = () => useTabStore.getState()

let sequence = 0
function setup() {
  paired.paperScope = 'round-' + ++sequence
  window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
  useSessionStore.setState({ sessions: [session, target] })
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  vi.spyOn(tabs(), 'saveTabs').mockImplementation(() => {})
  tabs().openTab('owner', session.title)
  const watch = deferred<void>()
  const state = vi.fn().mockResolvedValue(paired)
  const chat = vi.fn().mockResolvedValue(paired)
  const initial = { ...paired, chatId: undefined, paperScope: undefined }
  const open = vi.spyOn(library, 'openLibrary').mockResolvedValue({
    base: getBaseUrl(), state: { ...initial, owner: connectionSignal(), selectionRevision: 'global' },
  })
  vi.spyOn(library, 'watchLibrary').mockResolvedValue({ closed: watch.promise })
  const close = vi.spyOn(library, 'closeLibrary').mockResolvedValue(undefined)
  vi.spyOn(library, 'libraryApi').mockImplementation((_id, _revision, _base, signal) => ({
    state, chat, signal, choose: vi.fn(), get: vi.fn(), update: vi.fn(), remove: vi.fn(), file: vi.fn(), locate: vi.fn(),
    post: vi.fn().mockImplementation(async (route: string) => route === 'review'
      ? [{ sourceId: 'pdf-alpha', title: 'Study alpha', file: 'paper.pdf' }]
      : { records: [record('alpha', [attachment('pdf-alpha')])], total: 1, indexed: true, incomplete: false }),
  }))
  return { state, chat, open, close, watch, initial }
}

afterEach(() => {
  useTabStore.setState({ tabs: [], activeTabId: null, closedSessionTabs: [] })
  useChatStore.setState({ sessions: {} })
  useSessionStore.setState({ sessions: [], activeSessionId: null, historicalSessionIds: new Set() })
  useServerConnectionStore.setState({ switching: false })
  Reflect.deleteProperty(window, 'desktopHost')
})

it.each(['lost socket', 'target revoked'])('drops the reader on %s even if the owner watch remains open', async action => {
  const { close } = setup()
  const owner = new AbortController()
  const lease = await acquireLibrary('owner', owner.signal)
  const detach = vi.fn()
  const listen = vi.spyOn(wsManager, 'onMessage').mockReturnValue(detach)
  await openPairedChat(paired, lease.api.signal, 'Reader')
  owner.abort()
  expect(getSelectionScope('paired')).toEqual({
    active: true, ownerId: 'owner', count: 1, paperScope: paired.paperScope,
  })
  useChatStore.getState().queueComposerPrefill('paired', { text: 'Check the legend', mode: 'replace' },
    { restoreMissingSession: true })
  expect(useChatStore.getState().sessions.paired?.composerPrefill?.text).toBe('Check the legend')
  expect(close).not.toHaveBeenCalled()
  const fresh = createDefaultSessionState()
  useChatStore.setState({ sessions: { paired: { ...fresh, connectionState: 'connected' } } })
  expect(listen).toHaveBeenCalledWith('paired', expect.any(Function))
  const receive = listen.mock.calls[0]![1]
  receive({ type: 'system_notification', subtype: 'unrelated' })
  receive({ type: 'system_notification', subtype: 'paper_library_revoked', paperScope: 'older' })
  expect(close).not.toHaveBeenCalled()
  if (action === 'lost socket') {
    useChatStore.setState({ sessions: { paired: { ...fresh, connectionState: 'reconnecting' } } })
  } else {
    receive({ type: 'system_notification', subtype: 'paper_library_revoked' })
  }
  expect(close).toHaveBeenCalledOnce()
  expect(detach).toHaveBeenCalledOnce()
  expect(getSelectionScope('paired')?.active).toBe(false)
})

it('keeps the reviewed automatic library live across the tab handoff only after explicit consent', async () => {
  const { open, state, chat, close, initial } = setup()
  useSessionStore.setState({ sessions: [session] })
  state.mockResolvedValue(initial)
  const create = vi.spyOn(sessionsApi, 'create').mockResolvedValue({ sessionId: 'paired' })
  const pending = deferred<library.Selection>()
  chat.mockImplementation(async () => {
    state.mockReturnValueOnce(pending.promise)
    return paired
  })
  tabs().openTab(PAPERS_TAB_ID, 'Papers', 'papers')
  const { unmount } = render(<ResearchLibrary active autoEnable sessionId="owner" onUseSelection={vi.fn()} />)
  await screen.findByText('Study alpha')
  expect(button('useSelection')).toBeEnabled()
  fireEvent.click(button('chat'))
  const consent = await screen.findByRole('dialog', { name: label('chat') })
  expect(consent).toHaveTextContent('paper.pdf')
  expect(create).not.toHaveBeenCalled()
  expect(chat).not.toHaveBeenCalled()
  fireEvent.click(within(consent).getByRole('button', { name: label('newChat') }))
  await waitFor(() => expect(chat).toHaveBeenCalledExactlyOnceWith('paired', paired.picks))
  expect(tabs().activeTabId).toBe(PAPERS_TAB_ID)
  pending.resolve(paired)
  await waitFor(() => expect(tabs().activeTabId).toBe('paired'))
  unmount()
  expect(open).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  tabs().closeTab(PAPERS_TAB_ID)
  expect(close).toHaveBeenCalledOnce()
})

it.each(['switch', 'close owner', 'close chat', 'archive', 'disconnect', 'revoke'])(
  'releases the independent composer reader on %s without renewing the grant', async action => {
    const { open, close, watch } = setup()
    const owner = new AbortController()
    const lease = await acquireLibrary('owner', owner.signal)
    await openPairedChat(paired, lease.api.signal, 'Reader')
    owner.abort()
    expect(tabs().activeTabId).toBe('paired')
    expect(close).not.toHaveBeenCalled()
    if (action === 'switch') tabs().setActiveTab('owner')
    if (action === 'close owner') tabs().closeTab('owner')
    if (action === 'close chat') tabs().closeTab('paired')
    if (action === 'archive') useSessionStore.setState({ sessions: [session, { ...target, archived: true }] })
    if (action === 'disconnect') useServerConnectionStore.setState({ switching: true })
    if (action === 'revoke') watch.resolve()
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(getSelectionScope('paired')?.active).toBe(false)
    expect(open).toHaveBeenCalledOnce()
  },
)

it.each(['chat', 'binding', 'revision', 'edition', 'focus', 'owner', 'workspace'])(
  'never opens from a stale %s and releases the extra reader', async change => {
    const { state, close } = setup()
    const owner = new AbortController()
    const lease = await acquireLibrary('owner', owner.signal)
    const pending = deferred<library.Selection>()
    state.mockReturnValueOnce(pending.promise)
    const transfer = openPairedChat(paired, lease.api.signal, 'Reader')
    await waitFor(() => expect(state).toHaveBeenCalledOnce())
    if (change === 'focus') {
      tabs().openTab('other', 'Other')
      tabs().setActiveTab('owner')
    }
    if (change === 'owner') owner.abort()
    if (change === 'workspace') useSessionStore.setState({ sessions: [session, { ...target, workDir: '/another' }] })
    pending.resolve({
      ...paired,
      ...(change === 'chat' && { chatId: 'other' }),
      ...(change === 'binding' && { paperScope: 'another' }),
      ...(change === 'revision' && { revision: 'r2' }),
      ...(change === 'edition' && { picks: [{ ...pick('alpha'), sourceRevision: 'other' }] }),
    })
    await expect(transfer).rejects.toBeDefined()
    expect(tabs().activeTabId).toBe('owner')
    expect(tabs().tabs.some(tab => tab.sessionId === 'paired')).toBe(false)
    owner.abort()
    expect(close).toHaveBeenCalledOnce()
  },
)
