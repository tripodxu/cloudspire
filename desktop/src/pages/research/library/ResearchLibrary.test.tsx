import '@testing-library/jest-dom/vitest'
import '@/components/research/library/abortSignalAny.testHelpers'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectionSignal } from '@/api/connectionScope'
import type { Selection, LibraryGrant } from '@/components/research/library/libraryApi'
import { translate } from '@/i18n/catalog'
import { getSelectionScope } from '@/stores/selectionScope'
import ResearchLibrary from './ResearchLibrary'

type Session = { id: string; workDir: string; title: string; workDirExists?: boolean; archived?: boolean }
const host = vi.hoisted(() => ({
  desktop: true, mode: 'local', switching: false, sessions: [] as Session[],
  base: vi.fn(), create: vi.fn(), openTab: vi.fn(), open: vi.fn(), close: vi.fn(), watch: vi.fn(),
  bind: vi.fn(), requestId: vi.fn(), fetch: vi.fn(),
}))

vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (select: (state: { locale: string }) => unknown) => select({ locale: 'en' }),
}))
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ isDesktop: host.desktop }) }))
vi.mock('@/api/client', () => ({ getBaseUrl: host.base }))
vi.mock('@/api/sessions', () => ({ sessionsApi: { create: host.create } }))
vi.mock('@/stores/chatStore', () => ({ useChatStore: { subscribe: vi.fn() } }))
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign((select: (state: { sessions: Session[] }) => unknown) =>
    select({ sessions: host.sessions }), { getState: () => ({ createSession: () => { throw new Error('Do not activate a staging session') } }) }),
}))
vi.mock('@/stores/serverConnectionStore', () => ({
  useServerConnectionStore: (select: (state: { activeMode: string; switching: boolean }) => unknown) =>
    select({ activeMode: host.mode, switching: host.switching }),
}))
vi.mock('@/stores/tabStore', () => ({ useTabStore: { getState: () => ({ openTab: host.openTab }) } }))
vi.mock('@/components/research/library/libraryApi', () => ({
  openLibrary: host.open, closeLibrary: host.close, watchLibrary: host.watch, libraryApi: host.bind,
  requestId: host.requestId, libraryError: () => 'research.library.error',
  localLibraryAvailable: (url: string) => url === host.base() && (url === base || url === replacement),
}))
vi.mock('@/components/composite/DirectoryPicker', () => ({
  DirectoryPicker: ({ value, onChange }: { value: string; onChange(path: string): void }) =>
    <input aria-label="Local directory" value={value} onChange={e => onChange(e.target.value)} />,
}))
vi.mock('@/pages/research/library/LibraryWorkspace', () => ({
  LibraryWorkspace: ({ workDir, onDisable, onChat, onSelection, onBack, onUseSelection }: {
    workDir: string; onDisable?(): void; onChat?(selection: Selection): void; onSelection?(state: Selection): void
    onBack?(): void; onUseSelection?(selection: Selection): void
  }) => (
    <div data-testid="workspace">
      {workDir}
      {onDisable && <button onClick={onDisable}>Disable reader</button>}
      {onBack && <button onClick={onBack}>Back to composer</button>}
      {onUseSelection && <button onClick={() => onUseSelection(selection('beta'))}>Stage selection</button>}
      <button onClick={() => onSelection?.(selection('alpha'))}>Clear sharing</button>
      {onChat && <button onClick={() => onChat({ ...selection('alpha'), chatId: 'paired-chat', paperScope: crypto.randomUUID(),
        picks: [{ id: 'p', sourceId: 'p', revision: 'rev' }] })}>Pair chat</button>}
    </div>
  ),
}))

const base = 'http://127.0.0.1:3456'
const replacement = 'http://127.0.0.1:3457'
const enable = translate('en', 'research.library.enable')
const disabled = translate('en', 'research.library.closed')
const button = (name: string) => screen.getByRole('button', { name })
const project = () => screen.getByRole('combobox', { name: translate('en', 'research.library.project') })
const choose = (id: string) => fireEvent.change(project(), { target: { value: id } })
const enter = (path: string) => fireEvent.change(screen.getByLabelText('Local directory'), { target: { value: path } })
const page = (active = true, sessionId: string | null = 'alpha') =>
  <ResearchLibrary active={active} sessionId={sessionId} />

function selection(sessionId: string): LibraryGrant {
  return {
    version: 1, sessionId, revision: 'r-' + sessionId, available: ['papers'], picks: [],
    owner: connectionSignal(), selectionRevision: 'all-' + sessionId,
    selection: { version: 1, memory: 'standard', papers: true, github: false, insights: false, brainstorm: false },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

async function activate() {
  fireEvent.click(button(enable))
  await screen.findByTestId('workspace')
  return host.open.mock.calls[host.open.mock.calls.length - 1]![1] as AbortSignal
}

function expectNoLibraryWork() {
  for (const action of [host.open, host.bind, host.watch, host.close, host.create, host.requestId, host.openTab]) {
    expect(action).not.toHaveBeenCalled()
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  host.desktop = true
  host.mode = 'local'
  host.switching = false
  host.sessions = [
    { id: 'removed', workDir: '/removed', title: 'Removed', workDirExists: false },
    { id: 'empty', workDir: '', title: 'Empty' },
    { id: 'alpha', workDir: '/alpha', title: 'Alpha' },
    { id: 'beta', workDir: '/beta', title: 'Beta' },
  ]
  host.base.mockReturnValue(base)
  host.create.mockResolvedValue({ sessionId: 'fresh' })
  host.open.mockImplementation(async (id: string) => ({ state: selection(id), base: host.base() }))
  host.close.mockResolvedValue(undefined)
  host.watch.mockResolvedValue({ closed: new Promise<void>(() => {}) })
  host.bind.mockImplementation((_id, _revision, _base, signal) => ({ signal }))
  let serial = 0
  host.requestId.mockImplementation(() => 'close-' + ++serial)
  vi.stubGlobal('fetch', host.fetch.mockImplementation(() => { throw new Error('Unexpected network request') }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  expect(host.fetch).not.toHaveBeenCalled()
})

describe('ResearchLibrary activation', () => {
  it('opens the originating research chat directly, never offers another switch and detaches its own reader on exit', async () => {
    const onBack = vi.fn()
    const onUseSelection = vi.fn()
    const onSelection = vi.fn()
    const { rerender } = render(<StrictMode><ResearchLibrary active sessionId="beta" autoEnable
      onBack={onBack} onUseSelection={onUseSelection} onSelection={onSelection} /></StrictMode>)
    expect(await screen.findByTestId('workspace')).toHaveTextContent('/beta')
    expect(host.open).toHaveBeenCalledExactlyOnceWith('beta', expect.anything())
    expect(host.watch).toHaveBeenCalledOnce()
    expect(host.create).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByText('Disable reader')).toBeNull()
    expect(button('Pair chat')).toBeEnabled()
    fireEvent.click(button('Stage selection'))
    expect(onUseSelection).toHaveBeenCalledWith(selection('beta'))
    fireEvent.click(button('Back to composer'))
    expect(onBack).toHaveBeenCalledOnce()
    rerender(page())
    expect(screen.getByText(disabled)).toBeVisible()
    expect(host.close).toHaveBeenCalledOnce()
  })

  it('waits for the exact local chat without opening another project and rejects late results from it', async () => {
    const activation = deferred<{ base: string; state: Selection }>()
    host.open.mockReturnValueOnce(activation.promise)
    const auto = (sessionId: string) => <ResearchLibrary active sessionId={sessionId} autoEnable />
    const { rerender } = render(auto('removed'))
    expect(screen.getByRole('alert')).toHaveTextContent(translate('en', 'research.library.unavailable'))
    expectNoLibraryWork()
    rerender(auto('alpha'))
    await waitFor(() => expect(host.open).toHaveBeenCalledOnce())
    rerender(auto('beta'))
    expect(await screen.findByTestId('workspace')).toHaveTextContent('/beta')
    await act(async () => activation.resolve({ base, state: selection('alpha') }))
    expect(screen.getByTestId('workspace')).toHaveTextContent('/beta')
    expect(host.watch).toHaveBeenCalledExactlyOnceWith(selection('beta'), base, expect.anything())
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, expect.anything())
  })

  it('keeps a failed automatic activation in the same session and retries only on request', async () => {
    host.open.mockRejectedValueOnce(new Error('private details'))
    const onBack = vi.fn()
    render(<ResearchLibrary active sessionId="alpha" autoEnable onBack={onBack} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.error'))
    expect(host.open).toHaveBeenCalledOnce()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(document.body.textContent).not.toContain('private details')
    fireEvent.click(button(translate('en', 'common.retry')))
    expect(await screen.findByTestId('workspace')).toHaveTextContent('/alpha')
    expect(host.open.mock.calls.map(args => args[0])).toEqual(['alpha', 'alpha'])
  })

  it('does no library work on mount, project selection, tab switches or page exit while off', () => {
    const { rerender, unmount } = render(<StrictMode>{page(true, 'beta')}</StrictMode>)
    expect(screen.getByText(disabled)).toBeVisible()
    expect(project()).toHaveValue('beta')
    expect(screen.getAllByRole('option').map(option => option.getAttribute('value'))).toEqual(['alpha', 'beta', ''])
    choose('alpha')
    expect(project()).toHaveValue('alpha')
    choose('')
    enter('/not-opened')
    rerender(<StrictMode>{page(false, null)}</StrictMode>)
    fireEvent(window, new Event('pagehide'))
    unmount()
    expectNoLibraryWork()
  })

  it('distinguishes two same-title sessions without offering archived or side chats', () => {
    host.sessions = ['11111111-a', '22222222-b', 'side-github-a', 'archived'].map(id => ({
      id, title: 'Notes', workDir: 'C:\\projects\\notes', archived: id === 'archived',
    }))
    render(page(true, '22222222-b'))
    expect(screen.getAllByRole('option')).toHaveLength(3)
    expect(screen.getByRole('option', { name: 'notes · 22222222 · Notes' })).toHaveProperty('selected', true)
    expect(project()).toHaveAccessibleDescription('C:\\projects\\notes')
    expectNoLibraryWork()
  })

  it.each(['browser', 'remote', 'switching', 'inactive'])('keeps the closed page hidden in %s mode', mode => {
    host.desktop = mode !== 'browser'
    host.mode = mode === 'remote' ? 'remote' : 'local'
    host.switching = mode === 'switching'
    const { container } = render(page(mode !== 'inactive'))
    expect(container).toBeEmptyDOMElement()
    expectNoLibraryWork()
  })

  it('binds the API and liveness stream to the chosen existing session only after enable', async () => {
    render(page())
    choose('beta')
    expectNoLibraryWork()
    const signal = await activate()
    expect(screen.getByTestId('workspace')).toHaveTextContent('/beta')
    expect(host.create).not.toHaveBeenCalled()
    expect(host.open).toHaveBeenCalledExactlyOnceWith('beta', signal)
    expect(host.bind).toHaveBeenCalledExactlyOnceWith('beta', 'r-beta', base, expect.any(AbortSignal))
    expect(host.watch).toHaveBeenCalledExactlyOnceWith(selection('beta'), base, signal)
    expect(signal.aborted).toBe(false)
    fireEvent.click(button('Disable reader'))
    expect(signal.aborted).toBe(true)
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('beta'), base, 'close-1')
    await screen.findByText(disabled)
  })

  it('keeps an explicitly picked directory when the session list arrives late', async () => {
    const loaded = host.sessions
    host.sessions = []
    const { rerender } = render(page())
    enter('/chosen')
    host.sessions = loaded
    rerender(page())
    expect(project()).toHaveValue('')
    expect(screen.getByLabelText('Local directory')).toHaveValue('/chosen')
    const created = deferred<{ sessionId: string }>()
    host.create.mockReturnValueOnce(created.promise)
    fireEvent.click(button(enable))
    expect(screen.getByLabelText('Local directory')).toBeDisabled()
    await act(async () => created.resolve({ sessionId: 'fresh' }))
    expect(host.create).toHaveBeenCalledWith(expect.objectContaining({ workDir: '/chosen' }), { signal: expect.anything(), pinServer: true })
    expect(host.open).toHaveBeenCalledExactlyOnceWith('fresh', expect.anything())
    expect(screen.getByTestId('workspace')).toHaveTextContent('/chosen')
  })

  it('does not reuse a previous directory if the user-selected session goes away', () => {
    const { rerender } = render(page())
    choose('')
    enter('/old')
    choose('beta')
    host.sessions = host.sessions.filter(s => s.id !== 'beta')
    rerender(page())
    expect(button(enable)).toBeDisabled()
    expect(screen.getByLabelText('Local directory')).toHaveValue('')
    expectNoLibraryWork()
  })

  it('creates an empty local standard session for an explicitly chosen directory', async () => {
    host.sessions = []
    render(page(true, null))
    expect(button(enable)).toBeDisabled()
    enter('/papers')
    expectNoLibraryWork()
    await activate()
    expect(host.create).toHaveBeenCalledExactlyOnceWith({ workDir: '/papers', agentProfile: 'standard', permissionMode: 'default' }, { signal: expect.anything(), pinServer: true })
    expect(host.open).toHaveBeenCalledExactlyOnceWith('fresh', expect.anything())
    expect(screen.getByTestId('workspace')).toHaveTextContent('/papers')
    expect(host.openTab).not.toHaveBeenCalled()
  })

  it.each(['create', 'open'] as const)('keeps the reader closed on %s errors without showing private diagnostics', async operation => {
    host[operation].mockRejectedValueOnce(new Error('private failure text'))
    render(page())
    if (operation === 'create') { choose(''); enter('/papers') }
    fireEvent.click(button(enable))
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.error'))
    expect(document.body.textContent).not.toContain('private failure text')
    expect(button(enable)).toBeEnabled()
    expect(screen.queryByTestId('workspace')).toBeNull()
    expect(host.bind).not.toHaveBeenCalled()
    expect(host.watch).not.toHaveBeenCalled()
    if (operation === 'create') expect(host.open).not.toHaveBeenCalled()
  })

  it('does not create a second empty session when retrying activation of a new project', async () => {
    host.open.mockRejectedValueOnce(new Error('Offline'))
    render(page())
    choose('')
    enter('/new')
    fireEvent.click(button(enable))
    await screen.findByRole('alert')
    await activate()
    expect(host.create).toHaveBeenCalledOnce()
    expect(host.open.mock.calls.map(call => call[0])).toEqual(['fresh', 'fresh'])
  })

  it('does not send a directory to a nonlocal API even when the UI has not caught up with a server change', async () => {
    host.sessions = []
    render(page())
    enter('/local')
    host.base.mockReturnValue('https://remote.invalid')
    fireEvent.click(button(enable))
    await screen.findByRole('alert')
    expectNoLibraryWork()
  })

  it('never opens on a different server if the base changes while the session is being created', async () => {
    const created = deferred<{ sessionId: string }>()
    host.create.mockReturnValueOnce(created.promise)
    render(page())
    choose('')
    enter('/papers')
    fireEvent.click(button(enable))
    expect(button(enable)).toBeDisabled()
    host.base.mockReturnValue('http://127.0.0.1:3457')
    await act(async () => created.resolve({ sessionId: 'fresh' }))
    expect(host.open).not.toHaveBeenCalled()
    expect(host.watch).not.toHaveBeenCalled()
    expect(button(enable)).toBeEnabled()
  })

  it('aborts pending activation when leaving the tab and ignores the late receipt', async () => {
    const activation = deferred<{ base: string; state: Selection }>()
    host.open.mockReturnValueOnce(activation.promise)
    const { rerender } = render(page())
    fireEvent.click(button(enable))
    expect(project()).toBeDisabled()
    rerender(page(false, 'beta'))
    expect(host.open.mock.calls[0]![1].aborted).toBe(true)
    await act(async () => activation.resolve({ base, state: selection('alpha') }))
    rerender(page())
    expect(screen.getByText(disabled)).toBeVisible()
    expect(host.bind).not.toHaveBeenCalled()
    expect(host.watch).not.toHaveBeenCalled()
  })
})

describe('ResearchLibrary lifetime', () => {
  it('waits for the ownership handshake and revokes a rejected reader before showing any catalog', async () => {
    const watching = deferred<{ closed: Promise<void> }>()
    host.watch.mockReturnValueOnce(watching.promise)
    render(page())
    fireEvent.click(button(enable))
    await waitFor(() => expect(host.watch).toHaveBeenCalledOnce())
    expect(host.bind).not.toHaveBeenCalled()
    expect(screen.queryByTestId('workspace')).toBeNull()
    await act(async () => watching.reject(new Error('denied')))
    await screen.findByRole('alert')
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1')
    expect(host.bind).not.toHaveBeenCalled()
  })

  it('keeps papers available on the same session’s GitHub tab and closes on owner change', async () => {
    const { rerender } = render(page())
    const signal = await activate()
    rerender(<ResearchLibrary active={false} sessionId="alpha" withGitHub />)
    expect(signal.aborted).toBe(false)
    expect(host.close).not.toHaveBeenCalled()
    rerender(<ResearchLibrary active={false} sessionId="beta" withGitHub />)
    await waitFor(() => expect(host.close).toHaveBeenCalledOnce())
    expect(signal.aborted).toBe(true)
  })

  it('does not send a second close while shutdown is already in flight', async () => {
    const pending = deferred<void>()
    host.close.mockReturnValueOnce(pending.promise)
    const { unmount } = render(page())
    await activate()
    fireEvent(window, new Event('pagehide'))
    unmount()
    expect(host.close).toHaveBeenCalledOnce()
    await act(async () => pending.resolve())
  })

  it('keeps only a paired chat alive off-tab and tears down the grant on another session', async () => {
    const { rerender } = render(page())
    const signal = await activate()
    fireEvent.click(button('Pair chat'))
    expect(host.openTab).toHaveBeenCalledExactlyOnceWith('paired-chat', translate('en', 'research.library.chat'), 'session')
    expect(getSelectionScope('paired-chat')).toMatchObject({ ownerId: 'alpha', active: true, count: 1 })
    rerender(page(false, 'paired-chat'))
    expect(screen.queryByTestId('workspace')).toBeNull()
    expect(host.close).not.toHaveBeenCalled()
    expect(signal.aborted).toBe(false)
    rerender(page(true, 'paired-chat'))
    expect(screen.getByTestId('workspace')).toHaveTextContent('/alpha')
    expect(host.open).toHaveBeenCalledOnce()
    expect(host.watch).toHaveBeenCalledOnce()
    rerender(page(false, 'beta'))
    expect(signal.aborted).toBe(true)
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1')
    rerender(page(true, 'beta'))
    await screen.findByText(disabled)
    expect(project()).toHaveValue('beta')
  })

  it('stops retaining the old chat after the workspace clears its selection', async () => {
    const { rerender } = render(page())
    const signal = await activate()
    fireEvent.click(button('Pair chat'))
    rerender(page(false, 'paired-chat'))
    rerender(page(true, 'paired-chat'))
    fireEvent.click(button('Clear sharing'))
    expect(getSelectionScope('paired-chat')?.active).toBe(false)
    rerender(page(false, 'paired-chat'))
    await waitFor(() => expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1'))
    expect(signal.aborted).toBe(true)
    expect(host.openTab).toHaveBeenCalledOnce()
  })

  it('surfaces an unconfirmed shutdown when the stream drops in the paired chat', async () => {
    const watch = deferred<void>()
    host.watch.mockResolvedValueOnce({ closed: watch.promise })
    host.close.mockRejectedValueOnce(new Error('No acknowledgement'))
    const { rerender } = render(page())
    const signal = await activate()
    fireEvent.click(button('Pair chat'))
    rerender(page(false, 'paired-chat'))
    await act(async () => watch.resolve())
    expect(signal.aborted).toBe(true)
    rerender(page(true, 'paired-chat'))
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.closeFailed'))
    expect(screen.queryByRole('button', { name: enable })).toBeNull()
    fireEvent.click(button(translate('en', 'research.library.disable')))
    await screen.findByText(disabled)
    expect(host.close.mock.calls[0]).toEqual(host.close.mock.calls[1])
    expect(host.close.mock.calls[0]![0]).toEqual(selection('alpha'))
  })

  it.each(['pagehide', 'unmount', 'remote', 'non-session', 'unpaired owner'])('ends the active grant on %s', async event => {
    const { rerender, unmount } = render(page())
    const signal = await activate()
    if (event === 'unmount') unmount()
    else if (event === 'pagehide') fireEvent(window, new Event('pagehide'))
    else if (event === 'remote') {
      host.mode = 'remote'
      rerender(page())
    } else rerender(page(false, event === 'non-session' ? null : 'alpha'))
    await waitFor(() => expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1'))
    expect(screen.queryByTestId('workspace')).toBeNull()
    expect(signal.aborted).toBe(true)
    if (event === 'remote') {
      expect(screen.queryByText(disabled)).toBeNull()
      host.mode = 'local'
      rerender(page())
      await screen.findByText(disabled)
      expect(host.open).toHaveBeenCalledOnce()
    }
  })

  it.each(['resolved', 'rejected'])('returns to the disabled screen when the liveness stream is %s', async outcome => {
    const watch = deferred<void>()
    host.watch.mockResolvedValueOnce({ closed: watch.promise })
    render(page())
    const signal = await activate()
    await act(async () => {
      if (outcome === 'resolved') watch.resolve()
      else watch.reject(new Error('private disconnect details'))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.changed'))
    expect(document.body.textContent).not.toContain('private disconnect details')
    expect(screen.getByText(disabled)).toBeVisible()
    expect(signal.aborted).toBe(true)
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1')
    expect(host.open).toHaveBeenCalledOnce()
  })

  it('retries an unconfirmed close with the same command ID before allowing a fresh grant', async () => {
    host.close.mockRejectedValueOnce(new Error('private close error'))
    render(page())
    const first = await activate()
    fireEvent.click(button('Disable reader'))
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.closeFailed'))
    expect(first.aborted).toBe(true)
    expect(document.body.textContent).not.toContain('private close error')
    expect(screen.queryByRole('button', { name: enable })).toBeNull()
    expect(screen.queryByTestId('workspace')).toBeNull()
    fireEvent.click(button(translate('en', 'research.library.disable')))
    await screen.findByText(disabled)
    expect(host.close.mock.calls).toEqual([
      [selection('alpha'), base, 'close-1'], [selection('alpha'), base, 'close-1'],
    ])
    const second = await activate()
    expect(second.aborted).toBe(false)
    fireEvent.click(button('Disable reader'))
    await screen.findByText(disabled)
    expect(host.close).toHaveBeenLastCalledWith(selection('alpha'), base, 'close-2')
  })

  it('alerts on a sidecar port change and requires a fresh project choice without forwarding the old grant', async () => {
    const watch = deferred<void>()
    host.watch.mockResolvedValueOnce({ closed: watch.promise })
    render(page())
    const signal = await activate()
    host.base.mockReturnValue(replacement)
    await act(async () => watch.resolve())
    expect(signal.aborted).toBe(true)
    expect(host.close).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(translate('en', 'research.library.serverChanged'))
    expect(screen.queryByRole('button', { name: enable })).toBeNull()
    fireEvent.click(button(translate('en', 'research.library.chooseAgain')))
    expect(project()).toHaveValue('')
    expect(button(enable)).toBeDisabled()
    expect(host.open).toHaveBeenCalledOnce()
    choose('beta')
    const next = await activate()
    expect(host.watch).toHaveBeenLastCalledWith(selection('beta'), replacement, next)
    expect(host.bind).toHaveBeenLastCalledWith('beta', 'r-beta', replacement, expect.any(AbortSignal))
    expect(host.close).not.toHaveBeenCalled()
  })

  it('discards a failed close receipt on retry if ordinary API recovery changed the server', async () => {
    host.close.mockRejectedValueOnce(new Error('Server offline'))
    render(page())
    choose('')
    enter('/previous-workspace')
    await activate()
    fireEvent.click(button('Disable reader'))
    expect(await screen.findByRole('alert')).toHaveTextContent(translate('en', 'research.library.closeFailed'))
    host.base.mockReturnValue(replacement)
    fireEvent.click(button(translate('en', 'research.library.disable')))
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('fresh'), base, 'close-1')
    expect(screen.getByRole('alert')).toHaveTextContent(translate('en', 'research.library.serverChanged'))
    fireEvent(window, new Event('pagehide'))
    fireEvent.click(button(translate('en', 'research.library.chooseAgain')))
    expect(screen.getByLabelText('Local directory')).toHaveValue('')
    expect(button(enable)).toBeDisabled()
    expect(host.close).toHaveBeenCalledOnce()
    expect(host.create).toHaveBeenCalledOnce()
  })

  it('ignores a late close failure after switching servers during shutdown', async () => {
    const pending = deferred<void>()
    host.close.mockReturnValueOnce(pending.promise)
    const { rerender } = render(page())
    await activate()
    fireEvent.click(button('Disable reader'))
    host.base.mockReturnValue(replacement)
    rerender(page())
    fireEvent.click(button(translate('en', 'research.library.chooseAgain')))
    choose('beta')
    const next = await activate()
    await act(async () => pending.reject(new Error('Old server offline')))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('workspace')).toHaveTextContent('/beta')
    expect(host.close).toHaveBeenCalledExactlyOnceWith(selection('alpha'), base, 'close-1')
    expect(next.aborted).toBe(false)
  })

  it('does not close a replacement reader when an old stream settles', async () => {
    const old = deferred<void>()
    host.watch.mockResolvedValueOnce({ closed: old.promise })
    render(page())
    await activate()
    fireEvent.click(button('Disable reader'))
    await screen.findByText(disabled)
    choose('beta')
    const next = await activate()
    await act(async () => old.reject(new Error('Previous watch ended')))
    expect(screen.getByTestId('workspace')).toHaveTextContent('/beta')
    expect(host.close).toHaveBeenCalledOnce()
    expect(next.aborted).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
