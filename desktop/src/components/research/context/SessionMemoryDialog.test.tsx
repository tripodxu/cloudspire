import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, getDefaultBaseUrl, setBaseUrl } from '@/api/client'
import { rotateConnectionScope } from '@/api/connectionScope'
import { wsManager } from '@/api/websocket'
import { Button } from '@/components/ui/Button'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionMemoryDialog } from './SessionMemoryDialog'

const session = {
  id: 'session-alpha',
  title: 'Alpha',
  createdAt: '2026-05-01T00:00:00.000Z',
  modifiedAt: '2026-05-01T00:00:00.000Z',
  messageCount: 1,
  projectPath: '/test/cloudspire',
  workDir: '/test/cloudspire',
  workDirExists: true,
}

const ordinary = {
  version: 1,
  sessionId: session.id,
  revision: 'r1',
  moduleRevisions: { memory: 'm1', insights: 'i1', papers: 'off', github: 'off', brainstorm: 'off' },
  available: ['memory'],
  pending: false,
  authorized: false,
  authorizedUntil: null,
  selection: {
    version: 1,
    memory: 'standard',
    insights: true,
    papers: false,
    github: false,
    brainstorm: false,
  },
}
const active = {
  ...ordinary,
  revision: 'r2',
  moduleRevisions: { ...ordinary.moduleRevisions, memory: 'm2' },
  selection: { ...ordinary.selection, memory: 'billion-context' },
}

function Host() {
  const memory = useSessionMemoryDialog()
  return memory.visible ? (
    <>
      <Button onClick={() => memory.open(session.id)}>Manage</Button>
      {memory.dialog}
    </>
  ) : null
}

function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }))
}

beforeEach(() => {
  setBaseUrl(window.location.origin)
  useServerConnectionStore.setState({ activeMode: 'local', switchGeneration: 1, switching: false })
  useSettingsStore.setState({ locale: 'en' })
  useSessionStore.setState({ activeSessionId: session.id, sessions: [session] })
  vi.spyOn(api, 'get').mockResolvedValue(ordinary)
  vi.spyOn(api, 'patch').mockResolvedValue(active)
  vi.spyOn(api, 'post').mockResolvedValue({ version: 1, sessionId: session.id, authorized: true, authorizedUntil: Date.now() + 300_000, revision: 'r3' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setBaseUrl(getDefaultBaseUrl())
  useServerConnectionStore.setState({ activeMode: 'local', switchGeneration: 0, switching: false })
  useSessionStore.setState({ activeSessionId: null, sessions: [] })
  useChatStore.setState({ sessions: {} })
  window.history.replaceState({}, '', '/')
  document.documentElement.removeAttribute('data-touch-h5')
})

describe('session memory selection', () => {
  it('requires separate user actions for mode and next-turn disclosure, and revokes on standard', async () => {
    render(<Host />)
    expect(api.get).not.toHaveBeenCalled()
    open()
    expect(screen.getByRole('status')).toHaveTextContent('Checking session memory')
    const standard = await screen.findByRole('radio', { name: 'Standard', checked: true })
    expect(screen.getByText(/Archive earlier exchanges locally/)).toBeVisible()
    standard.focus()
    fireEvent.keyDown(standard, { key: 'ArrowRight' })
    expect(await screen.findByRole('radio', { name: 'Billion Context', checked: true })).toHaveFocus()
    const cost = screen.getByText(/Tool descriptions can raise costs/)
    expect(cost).toHaveTextContent('cache reuse')
    expect(cost).toHaveTextContent('History retrieval and tool descriptions are enabled only with separate permission')
    expect(cost).toHaveTextContent('skips requests that include images')
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: 'Billion Context' }))
    expect(api.patch).toHaveBeenCalledTimes(1)
    const allow = await screen.findByRole('button', { name: 'Allow for next message' })
    expect(allow).toHaveAccessibleDescription(/send relevant excerpts/)
    expect(api.patch).toHaveBeenCalledWith('/api/research/selection/session-alpha', {
      expectedRevision: 'r1', module: 'memory', value: 'billion-context', requestId: expect.any(String),
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(api.post).not.toHaveBeenCalled()
    const authorizedUntil = Date.now() + 300_000
    vi.mocked(api.post).mockResolvedValueOnce({ version: 1, sessionId: session.id, authorized: true, authorizedUntil, revision: 'm3' })
    vi.mocked(api.get).mockResolvedValueOnce({
      ...active, revision: 'r3', moduleRevisions: { ...active.moduleRevisions, memory: 'm3' },
      authorized: true, authorizedUntil,
    })
    fireEvent.click(allow)
    const grant = await screen.findByRole('status')
    expect(grant).toHaveTextContent('authorized for your next message only')
    expect(grant).toHaveTextContent('within five minutes')
    expect(grant).toHaveTextContent('tool calls')
    expect(grant).toHaveTextContent('slash command')
    expect(api.post).toHaveBeenCalledWith('/api/research/context/session-alpha/authorize', {
      expectedRevision: 'm2', requestId: expect.any(String),
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(screen.queryByRole('button', { name: 'Allow for next message' })).not.toBeInTheDocument()
    vi.mocked(api.patch).mockResolvedValueOnce({ ...ordinary, revision: 'r4' })
    fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeInTheDocument()
    expect(api.patch).toHaveBeenLastCalledWith('/api/research/selection/session-alpha', {
      expectedRevision: 'r3', module: 'memory', value: 'standard', requestId: expect.any(String),
    }, expect.any(Object))
    expect(screen.queryByText(/authorized for your next message/)).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each(['Escape', 'Close dialog', 'Close'])('finishes revoking before honoring %s without another request', async exit => {
    let finish!: (value: unknown) => void
    vi.mocked(api.get).mockResolvedValueOnce({ ...active, authorized: true, authorizedUntil: Date.now() + 60_000 })
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Standard' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(api.patch).mock.calls[0]?.[2]?.signal
    if (exit === 'Escape') fireEvent.keyDown(document, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: exit }))
    expect(signal?.aborted).toBe(false)
    expect(screen.getByRole('dialog')).toHaveTextContent('Switching to standard')
    expect(screen.queryByText(/authorized for your next message/)).not.toBeInTheDocument()
    await act(async () => finish({ ...ordinary, revision: 'r3' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each(['retry', 'close'])('keeps an unconfirmed revocation visible and allows %s', async next => {
    let fail!: (error: Error) => void
    vi.mocked(api.get).mockResolvedValueOnce(active)
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Standard' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => fail(new ApiError(503, null)))
    expect(screen.getByRole('alert')).toHaveTextContent('Could not confirm')
    if (next === 'retry') {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeEnabled()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(next === 'retry' ? 2 : 1)
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('reserves consent for an idle session with no queued messages and leaves Standard available', async () => {
    const idle = createDefaultSessionState()
    const queued = { id: 'q1', content: 'queued', displayContent: 'queued', createdAt: 1 }
    const processing = { ...idle, chatState: 'thinking' as const }
    useChatStore.setState({ sessions: { other: processing } })
    vi.mocked(api.get).mockResolvedValue(active)
    render(<Host />)
    open()
    const allow = await screen.findByRole('button', { name: 'Allow for next message' })
    expect(allow).toBeEnabled()
    for (const chat of [
      processing,
      { ...idle, isPreparingTurn: true },
      { ...idle, cliRunState: 'running' as const },
      { ...idle, awaitingStopIdle: true },
      { ...idle, awaitingReconnectSync: true },
      { ...idle, queuedUserMessages: [queued] },
    ]) {
      act(() => useChatStore.setState({ sessions: { [session.id]: chat } }))
      expect(allow).toBeDisabled()
      expect(allow).toHaveAccessibleDescription(/queued messages/)
      expect(screen.getByRole('radio', { name: 'Standard' })).toBeEnabled()
      fireEvent.click(allow)
    }
    expect(api.post).not.toHaveBeenCalled()
    act(() => useChatStore.setState({ sessions: { [session.id]: idle } }))
    // A canceled turn may have revoked the active mode. Wait for the host
    // before offering a fresh grant even when the mode was not pending.
    expect(allow).not.toBeInTheDocument()
    const confirmed = await screen.findByRole('button', { name: 'Allow for next message' })
    expect(confirmed).toBeEnabled()
    expect(confirmed).toHaveAccessibleDescription(/send relevant excerpts/)
    expect(api.get).toHaveBeenCalledTimes(2)
    fireEvent.click(confirmed)
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  })

  it('rechecks a turn that started while the authorization action was loading', async () => {
    vi.mocked(api.get).mockResolvedValueOnce(active)
    render(<Host />)
    open()
    const allow = await screen.findByRole('button', { name: 'Allow for next message' })
    await act(async () => {
      fireEvent.click(allow)
      useChatStore.setState({ sessions: { [session.id]: { ...createDefaultSessionState(), isPreparingTurn: true } } })
      await vi.dynamicImportSettled()
    })
    expect(allow).toBeDisabled()
    expect(api.post).not.toHaveBeenCalled()
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  it('clears expired authorization locally without polling or silently renewing', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(api.get).mockResolvedValueOnce({ ...active, authorized: true, authorizedUntil: Date.now() + 30_000 })
      render(<Host />)
      await act(async () => {
        open()
        await vi.dynamicImportSettled()
      })
      expect(screen.getByText(/authorized for your next message only/)).toBeInTheDocument()
      act(() => vi.advanceTimersByTime(30_001))
      expect(screen.getByRole('button', { name: 'Allow for next message' })).toBeEnabled()
      expect(api.get).toHaveBeenCalledTimes(1)
      expect(api.post).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([{ agentProfile: 'lean' as const }, { runtimeProviderId: 'antigravity-acp' }])(
    'does not propose an unsupported runtime %#',
    fields => {
      useSessionStore.setState({ sessions: [{ ...session, ...fields }] })
      render(<Host />)
      open()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(api.get).not.toHaveBeenCalled()
    },
  )

  it('keeps unauthenticated cross-port loopback clients out of the selector', () => {
    setBaseUrl('http://127.0.0.1:3456')
    render(<Host />)
    expect(screen.queryByRole('button', { name: 'Manage' })).not.toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('commits a single choice across a quick close and rechecks the session on every open', async () => {
    let finish!: (value: unknown) => void
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('radio', { name: 'Standard', checked: true })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Enabling Billion Context')
    await act(async () => finish(active))
    expect(screen.queryByRole('dialog')).toBeNull()
    vi.mocked(api.get).mockResolvedValueOnce(active)
    open()
    await screen.findByRole('radio', { name: 'Billion Context', checked: true })
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.post).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    open()
    await screen.findByRole('radio', { name: 'Standard', checked: true })
    expect(api.get).toHaveBeenCalledTimes(3)
  })

  it('keeps one explicit mode change across a same-session page switch and waits for its receipt before re-reading', async () => {
    let finish!: (value: unknown) => void
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const page = render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(api.patch).mock.calls[0]?.[2]?.signal
    page.unmount()
    expect(signal?.aborted).toBe(false)
    render(<Host />)
    open()
    await act(() => vi.dynamicImportSettled())
    expect(api.get).toHaveBeenCalledTimes(1)
    vi.mocked(api.get).mockResolvedValueOnce({ ...active, pending: true })
    await act(async () => finish({ ...active, pending: true }))
    await screen.findByRole('radio', { name: 'Billion Context', checked: true })
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each(['idle', 'streaming'] as const)('keeps a %s queue intact across a detached mode write, without replaying sends', async chatState => {
    const send = vi.spyOn(wsManager, 'send').mockImplementation(() => {})
    const store = useChatStore.getState()
    useChatStore.setState({ sessions: { [session.id]: { ...createDefaultSessionState(), chatState } } })
    const queued = store.queueUserMessage(session.id, { content: 'existing draft', displayContent: 'existing draft' })
    let finish!: (value: unknown) => void
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const page = render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    page.unmount()
    expect(store.sendMessage(session.id, 'new draft')).toBe(false)
    store.sendQueuedUserMessage(session.id, queued)
    expect(useChatStore.getState().sessions[session.id]?.queuedUserMessages).toMatchObject([{ id: queued }])
    expect(useChatStore.getState().sessions[session.id]?.messages).toHaveLength(0)
    await act(async () => finish(active))
    expect(send).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    store.sendQueuedUserMessage(session.id, queued)
    expect(send).toHaveBeenCalledExactlyOnceWith(session.id, expect.objectContaining({ type: 'user_message', content: 'existing draft' }))
  })

  it.each(['project', 'credential', 'server', 'session'])('cancels a detached choice on a %s change', async change => {
    let finish!: (value: unknown) => void
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const page = render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    const signal = vi.mocked(api.patch).mock.calls[0]?.[2]?.signal
    page.unmount()
    expect(signal?.aborted).toBe(false)
    if (change === 'project') useSessionStore.setState({ sessions: [{ ...session, workDir: '/replaced' }] })
    if (change === 'session') useSessionStore.setState({ activeSessionId: 'other' })
    if (change === 'server') useServerConnectionStore.setState({ switchGeneration: 2 })
    if (change === 'credential') rotateConnectionScope('credential')
    expect(signal?.aborted).toBe(true)
    await act(async () => finish(active))
    expect(api.post).not.toHaveBeenCalled()
  })

  it('does not allow disclosure while waiting for a CLI acknowledgement', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...active, pending: true }).mockResolvedValueOnce(active)
    render(<Host />)
    open()
    expect(await screen.findByText(/Billion Context selected/)).toHaveTextContent('next regular message')
    expect(screen.queryByRole('button', { name: 'Manage history' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow for next message' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Allow for next message' })).toBeEnabled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each([false, true])('discards a confirmed mode if the turn was canceled while reading the receipt (in flight: %s)', async delayed => {
    const idle = createDefaultSessionState()
    let finish!: (value: unknown) => void
    if (delayed) vi.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    else vi.mocked(api.get).mockResolvedValueOnce(active)
    render(<Host />)
    open()
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1))
    if (!delayed) await screen.findByRole('radio', { name: 'Billion Context', checked: true })
    act(() => useChatStore.setState({ sessions: { [session.id]: { ...idle, chatState: 'thinking' } } }))
    act(() => useChatStore.setState({ sessions: { [session.id]: idle } }))
    if (delayed) await act(async () => finish(active))
    await screen.findByRole('radio', { name: 'Standard', checked: true })
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.post).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it.each(['pending', 'authorized'])('rechecks a visible %s receipt when the active turn finishes', async status => {
    const idle = createDefaultSessionState()
    vi.mocked(api.get).mockResolvedValueOnce(status === 'pending'
      ? { ...active, pending: true }
      : { ...active, authorized: true, authorizedUntil: Date.now() + 300_000 })
      .mockResolvedValueOnce(active)
    render(<Host />)
    open()
    await screen.findByRole('radio', { name: 'Billion Context', checked: true })
    act(() => useChatStore.setState({ sessions: { [session.id]: { ...idle, chatState: 'thinking' } } }))
    expect(screen.queryByText(/authorized for your next message only/)).toBeNull()
    expect(api.get).toHaveBeenCalledTimes(1)
    act(() => useChatStore.setState({ sessions: { [session.id]: idle } }))
    expect(await screen.findByRole('button', { name: 'Allow for next message' })).toBeEnabled()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.patch).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each(['collapse', 'standard', 'dismiss'])('only reads history after opt-in and clears it on %s', async exit => {
    let release!: (response: unknown) => void
    vi.mocked(api.get).mockResolvedValueOnce(active)
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    vi.mocked(api.patch).mockResolvedValueOnce(ordinary)
    render(<Host />)
    open()
    const manage = await screen.findByRole('button', { name: 'Manage history', expanded: false })
    expect(api.get).toHaveBeenCalledTimes(1)
    fireEvent.click(manage)
    expect(screen.getByText('Checking local history…')).toBeInTheDocument()
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
    expect(api.get).toHaveBeenLastCalledWith('/api/research/context/session-alpha/state?after=0&limit=1', expect.any(Object))
    const signal = vi.mocked(api.get).mock.calls[1]?.[1]?.signal
    expect(screen.getByRole('button', { name: 'Allow for next message' })).toBeDisabled()
    if (exit === 'collapse') fireEvent.click(manage)
    if (exit === 'standard') fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    if (exit === 'dismiss') fireEvent.keyDown(document, { key: 'Escape' })
    expect(signal?.aborted).toBe(true)
    await act(async () => release({ ...active, version: 0 }))
    expect(screen.queryByText('Plan for the next turn')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
    expect(api.get).toHaveBeenCalledTimes(2)
    if (exit === 'collapse') {
      expect(screen.getByRole('status')).toHaveTextContent('The history request was canceled')
      expect(screen.queryByRole('radio')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Allow for next message' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeEnabled()
      expect(api.get).toHaveBeenLastCalledWith('/api/research/selection/session-alpha', expect.any(Object))
      expect(api.patch).not.toHaveBeenCalled()
    }
  })

  it('forgets both the mode and its authorization after a management outage, until a user rechecks', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...active, authorized: true, authorizedUntil: Date.now() + 60_000 })
      .mockRejectedValueOnce(new ApiError(503, { message: '/private/path' }))
    render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Manage history' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the memory mode')
    expect(screen.queryByText(/private|authorized for your next message/)).not.toBeInTheDocument()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeEnabled()
    expect(api.get).toHaveBeenLastCalledWith('/api/research/selection/session-alpha', expect.any(Object))
    expect(api.patch).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('shows errors without leaking details, and retries by reading rather than repeating the write', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ ...ordinary, available: [] })
    vi.mocked(api.patch).mockRejectedValueOnce(new ApiError(409, { message: '/private/path' }))
    render(<Host />)
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm')
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This session changed')
    expect(screen.queryByText(/private/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('radio', { name: 'Standard', checked: true })).toBeEnabled()
    expect(api.patch).toHaveBeenCalledTimes(1)
  })

  it.each(['session', 'server', 'credential', 'delete'])('cancels pending work on %s and ignores a late success', async action => {
    let reply!: (value: unknown) => void
    vi.mocked(api.patch).mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
    render(<Host />)
    open()
    fireEvent.click(await screen.findByRole('radio', { name: 'Billion Context' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('radio', { name: 'Billion Context' })).toBeDisabled()
    const signal = vi.mocked(api.patch).mock.calls[0]?.[2]?.signal
    act(() => {
      if (action === 'server') useServerConnectionStore.setState({ switchGeneration: 2 })
      else if (action === 'credential') rotateConnectionScope('credential')
      else if (action === 'session') useSessionStore.setState({ activeSessionId: 'other' })
      else if (action === 'delete') useSessionStore.setState({ sessions: [] })
    })
    expect(signal?.aborted).toBe(true)
    await act(async () => reply(active))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each(['remote', 'public', 'touch', 'external'])('omits the controls for %s access', access => {
    if (access === 'remote') useServerConnectionStore.setState({ activeMode: 'remote' })
    if (access === 'public') window.history.replaceState({}, '', '/remote')
    if (access === 'touch') document.documentElement.setAttribute('data-touch-h5', '')
    if (access === 'external') setBaseUrl('https://fixture.invalid')
    render(<Host />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalled()
  })
})
