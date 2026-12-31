import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { GITHUB_TAB_ID, useTabStore } from '@/stores/tabStore'
import { isSessionTabId } from '@/stores/tabClose'
import GitHubIntelligence from '@/pages/research/github/GitHubIntelligence'
import { GitHubClient, type ControlState, type HistoryCommit, type Subscription } from '@/pages/research/github/client'
import type { SelectionState } from '@/api/researchSelection'
import * as notifications from '@/lib/desktopNotifications'

vi.mock('@/components/chat/MessageList', () => ({ MessageList: () => null }))

const mode = useServerConnectionStore.getState().activeMode
const base = 'http://127.0.0.1:4556'
let watch: ReadableStreamDefaultController<Uint8Array>
let signal: AbortSignal

function control(enabled: boolean): ControlState & Pick<SelectionState, 'moduleRevisions'> {
  return {
    moduleRevisions: { memory: 'm1', insights: 'off', papers: 'off', github: enabled ? 'gh-open' : 'gh-off', brainstorm: 'off' },
    version: 1, sessionId: 'parent', revision: enabled ? 'open' : 'off', available: ['github'],
    selection: { version: 1, memory: 'standard', insights: false, papers: false, github: enabled, brainstorm: false },
    access: enabled ? {
      epoch: 'initial', mode: 'offline', host: 'github.com',
      preferences: { auto: 'off', digest: 'daily', notify: 'off', zone: 'UTC', hour: 9, quietStart: 22, quietEnd: 8 },
    } : undefined,
  }
}

function send(row: object) { watch.enqueue(new TextEncoder().encode(JSON.stringify(row) + '\n')) }

function respond(input: URL | RequestInfo, options?: RequestInit) {
  const url = new URL(String(input))
  const path = url.pathname
  if (path.endsWith('/watch')) {
    signal = options!.signal!
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        watch = controller
        watch.enqueue(new TextEncoder().encode('{"ty'))
        watch.enqueue(new TextEncoder().encode('pe":"ready"}\n'))
      },
    })))
  }
  if (path.endsWith('/parent')) {
    const patch = options?.body && JSON.parse(String(options.body))
    return Promise.resolve(Response.json(control(patch?.value === true)))
  }
  if (path.endsWith('/preferences')) return Promise.resolve(Response.json({
    ...control(true).access, preferences: JSON.parse(String(options?.body)).preferences,
  }))
  if (path.endsWith('/ack')) return Promise.resolve(Response.json({ ok: true }))
  if (path.endsWith('/subscriptions')) return Promise.resolve(Response.json({ subscriptions: [] }))
  throw new Error('Unexpected API call')
}

beforeEach(() => {
  Object.defineProperty(window, 'desktopHost', { configurable: true, value: { ...browserHost, isDesktop: true } })
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  useSettingsStore.setState({ locale: 'en' })
  setBaseUrl(base)
  setAuthToken('fake-desktop')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
  Reflect.deleteProperty(window, 'desktopHost')
  act(() => useServerConnectionStore.setState({ activeMode: mode }))
  useTabStore.setState({ tabs: [], activeTabId: null })
})

it('is transient and never restores a tracking grant as an ordinary session', () => {
  const tabs = useTabStore.getState()
  tabs.openTab(GITHUB_TAB_ID, 'GitHub', 'github')
  expect(isSessionTabId(GITHUB_TAB_ID)).toBe(false)
  tabs.saveTabs()
  expect(localStorage.getItem('cloudspire-open-tabs')).not.toContain(GITHUB_TAB_ID)
  expect(useTabStore.getState().activeTabId).toBe(GITHUB_TAB_ID)
  tabs.closeTab(GITHUB_TAB_ID)
  expect(useTabStore.getState().tabs.some(t => t.type === 'github')).toBe(false)
})

it('does not start work until enabled and sends only local, pinned requests; switching parents cancels the grant', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  const view = render(<GitHubIntelligence sessionId={null} active />)
  expect(screen.queryByText('Enable for this session')).toBeNull()
  view.rerender(<GitHubIntelligence sessionId="parent" active />)
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Enable for this session'))
  expect(await screen.findByText('Your watchlist is empty')).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(fetch.mock.calls[2]![0]).toBe(base + '/api/research/selection/parent/watch?module=github&revision=gh-open')
  expect(fetch.mock.calls[3]![0]).toBe(base + '/api/research/github/subscriptions?sessionId=parent&revision=gh-open&epoch=initial')
  expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toMatchObject({ module: 'github', value: true, expectedRevision: 'off' })
  for (const [url, options] of fetch.mock.calls) {
    expect(String(url).startsWith(base + '/api/research/')).toBe(true)
    expect(options?.redirect).toBe('error')
    expect(options?.cache).toBe('no-store')
    expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fake-desktop')
    expect(String(url)).not.toContain('fake-desktop')
  }
  view.rerender(<GitHubIntelligence sessionId="parent" active={false} />)
  expect(signal.aborted).toBe(false)
  view.rerender(<GitHubIntelligence sessionId="next" active />)
  expect(signal.aborted).toBe(true)
  expect(screen.getByText('Enable for this session')).toBeTruthy()
  expect(JSON.parse(String(fetch.mock.calls[4]![1]!.body))).toMatchObject({ value: false, expectedRevision: 'open' })
})

it('shows the correct session, offers one local first step and allows immediate revocation', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  useTabStore.getState().openTab('parent', 'Early design notes')
  render(<GitHubIntelligence sessionId="parent" active />)
  expect(screen.getByText(/parent · Early design notes/)).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Enable for this session' }))
  await screen.findByText('Your watchlist is empty')
  expect(screen.queryByRole('button', { name: 'Refresh all' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add subscription' }))
  expect(screen.getByRole('dialog', { name: 'Add subscription' })).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(4)
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
  expect(signal.aborted).toBe(true)
  expect(screen.getByRole('button', { name: 'Enable for this session' })).toBeTruthy()
})

it('requires a separate notification opt-in, sends counts only and acknowledges accepted notices in the current epoch', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  const notify = vi.spyOn(notifications, 'notifyDesktop').mockResolvedValue(true)
  const client = new GitHubClient('parent', vi.fn())
  const access = await client.enable()
  const configure = (notify: 'all' | 'off') =>
    client.configure('preferences', { preferences: { ...access.preferences, notify } })
  const ack = () => fetch.mock.calls.filter(([url]) => String(url).includes('/ack?'))
  const notice = (id: string) => send({ type: 'notify', count: 3, ids: [id], text: 'sensitive repository content' })
  await act(async () => notice('a'.repeat(64)))
  expect(notify).not.toHaveBeenCalled()
  await configure('all')
  await act(async () => notice('sensitive repository content'))
  expect(notify).not.toHaveBeenCalled()
  const id = 'b'.repeat(64)
  await act(async () => notice(id))
  await waitFor(() => expect(ack()).toHaveLength(1))
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String), body: '3 new events in your watchlist', dedupeKey: 'github-' + id, cooldownMs: 0,
  })
  expect(JSON.stringify(notify.mock.calls)).not.toContain('sensitive')
  expect(ack()[0]![0]).toBe(base + '/api/research/github/ack?sessionId=parent&revision=gh-open&epoch=initial')
  expect(JSON.parse(String(ack()[0]![1]!.body))).toEqual({ ids: [id] })
  notify.mockResolvedValueOnce(false)
  await act(async () => notice('c'.repeat(64)))
  expect(notify).toHaveBeenCalledTimes(2)
  expect(ack()).toHaveLength(1)
  let accept!: () => void
  notify.mockReturnValueOnce(new Promise(resolve => { accept = () => resolve(true) }))
  await act(async () => notice('d'.repeat(64)))
  await configure('off')
  await act(async () => { accept(); notice('e'.repeat(64)) })
  expect(notify).toHaveBeenCalledTimes(3)
  expect(ack()).toHaveLength(1)
  client.close()
})

it('cancels the watch when credentials change without closing the old grant on a replacement profile', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  const onMessage = vi.fn()
  const client = new GitHubClient('parent', onMessage)
  await client.enable()
  setAuthToken('fake-replacement')
  setAuthToken('fake-desktop')
  await expect(client.request('subscriptions')).rejects.toMatchObject({ name: 'AbortError' })
  expect(signal.aborted).toBe(true)
  expect(onMessage).toHaveBeenCalledExactlyOnceWith({ type: 'revoked' })
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('does not attach a second watch to another window’s grant', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(control(true)))
  const client = new GitHubClient('parent', vi.fn())
  await expect(client.enable()).rejects.toMatchObject({ name: 'AbortError' })
  client.close()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('opens from the innovation switch and shares a single connection with the chat until both release it', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  const primary = new GitHubClient('parent', vi.fn())
  const ready = primary.enable()
  const back = vi.fn()
  const page = render(<GitHubIntelligence sessionId="parent" active autoEnable onBack={back} />)
  expect(screen.queryByRole('button', { name: 'Enable for this session' })).toBeNull()
  expect(await ready).toMatchObject({ mode: 'offline' })
  expect(await screen.findByText('Your watchlist is empty')).toBeTruthy()
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('/watch?'))).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
  expect(back).toHaveBeenCalledOnce()
  page.rerender(<GitHubIntelligence sessionId="parent" active={false} autoEnable />)
  page.rerender(<GitHubIntelligence sessionId="parent" active autoEnable />)
  await screen.findByText('Your watchlist is empty')
  await primary.close()
  expect(signal.aborted).toBe(false)
  page.rerender(<GitHubIntelligence sessionId="parent" active autoEnable={false} />)
  expect(signal.aborted).toBe(true)
  expect(screen.getByRole('button', { name: 'Enable for this session' })).toBeTruthy()
})

it('cancels one consumer independently, then renews after the final release without inheriting an old stream', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  const first = vi.fn()
  const second = vi.fn()
  const a = new GitHubClient('parent', first)
  const b = new GitHubClient('parent', second)
  await Promise.all([a.enable(), b.enable()])
  expect(fetch.mock.calls.filter(([url]) => String(url).includes('/watch?'))).toHaveLength(1)
  await a.close()
  expect(signal.aborted).toBe(false)
  await expect(a.request('subscriptions')).rejects.toMatchObject({ name: 'AbortError' })
  send({ type: 'changed' })
  await waitFor(() => expect(second).toHaveBeenCalledWith({ type: 'changed' }))
  expect(first).not.toHaveBeenCalled()
  const before = signal
  const release = b.close()
  const fresh = new GitHubClient('parent', first)
  await fresh.enable()
  await release
  expect(before.aborted).toBe(true)
  expect(signal.aborted).toBe(false)
  await fresh.close()
  expect(signal.aborted).toBe(true)
})

it('follows a pasted repository, refreshes only that target and keeps an existing paused row paused', async () => {
  let followed = false
  const useRepository = vi.fn()
  const sub = {
    id: 'item', active: true, frozen: false, generation: 1, gaps: [],
    repo: '', repoId: '', lastSuccess: 0,
    target: { kind: 'repository', value: 'lab/rain' },
  }
  const actions: object[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const url = new URL(String(input))
    const route = url.pathname.split('/').pop()
    const body = options?.body && JSON.parse(String(options.body))
    if (route === 'subscriptions') {
      if (!body) return Response.json({ subscriptions: followed ? [sub] : [] })
      actions.push(body.change)
      followed = true
      send({ type: 'changed' })
      return Response.json({ id: sub.id })
    }
    if (route === 'access') {
      actions.push({ mode: body.mode, host: body.host })
      return Response.json({ ...control(true).access, mode: 'public', epoch: 'connected' })
    }
    if (route === 'sync') {
      actions.push({ subscriptionId: body.subscriptionId, epoch: url.searchParams.get('epoch') })
      return Response.json({ id: body.requestId, status: 'done', reports: [], total: 1 })
    }
    if (route === 'events') return Response.json({ events: [], incomplete: true, more: false })
    return respond(input, options)
  })
  render(<GitHubIntelligence sessionId="parent" active autoEnable onUseRepository={useRepository} />)
  await screen.findByText('Your watchlist is empty')
  const follow = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add subscription' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://github.com/lab/rain' } })
    fireEvent.click(screen.getByRole('button', { name: 'Follow and refresh' }))
  }
  follow()
  await screen.findByRole('heading', { name: 'lab/rain' })
  expect(actions).toEqual([
    { action: 'follow', target: sub.target }, { mode: 'public', host: 'github.com' },
    { subscriptionId: 'item', epoch: 'connected' },
  ])
  const chat = () => screen.queryByRole('button', { name: 'Use in chat' })
  expect(chat()).toBeNull()
  sub.repo = 'Lab/Rain'
  sub.repoId = 'R1'
  sub.lastSuccess = 1_700_000_000_000
  await act(async () => send({ type: 'changed' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Use in chat' }))
  expect(useRepository).toHaveBeenCalledExactlyOnceWith('lab/rain', 'item')
  sub.target.kind = 'branch'
  await act(async () => send({ type: 'changed' }))
  await waitFor(() => expect(chat()).toBeNull())
  sub.target.kind = 'repository'
  sub.active = false
  await act(async () => send({ type: 'changed' }))
  await screen.findByRole('button', { name: 'Resume' })
  expect(chat()).toBeNull()
  follow()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(actions.slice(3)).toEqual([{ action: 'follow', target: sub.target }])
})

it('releases a persisted limit and a finished job together without an automatic network retry', async () => {
  const sub = {
    id: 'item', active: true, frozen: false, generation: 1, gaps: ['rate'],
    target: { kind: 'repository', value: 'lab/observations' }, nextAt: Date.now() + 90_000,
  }
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const route = new URL(String(input)).pathname.split('/').pop()
    if (route === 'subscriptions') return Response.json({ subscriptions: [sub], retryAt: sub.nextAt })
    if (route === 'events') return Response.json({ events: [], incomplete: true, more: false })
    return respond(input, options)
  })
  render(<GitHubIntelligence sessionId="parent" active autoEnable />)
  await screen.findByRole('heading', { name: 'lab/observations' })
  vi.useFakeTimers()
  try {
    const report = { subscriptionId: sub.id, gaps: sub.gaps, nextAt: sub.nextAt, complete: false,
      requests: 1, inserted: 0, unchanged: 0, bytes: 0, durationMs: 10 }
    await act(async () => send({ type: 'changed', job: { id: 'paused', status: 'done', total: 1, reports: [report] } }))
    const refresh = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh anonymously' })
    expect(refresh().disabled).toBe(true)
    expect(screen.getAllByText(/GitHub rate limit/).length).toBeGreaterThan(0)
    const calls = fetch.mock.calls.length
    act(() => vi.advanceTimersByTime(90_000))
    expect(screen.queryByText(/GitHub rate limit|Retry after/)).toBeNull()
    expect(refresh().disabled).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(calls)
  } finally { vi.useRealTimers() }
})

it('revokes peers without sharing a mismatched account when access changes', async () => {
  const updates = vi.fn()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    if (new URL(String(input)).pathname.endsWith('/access')) {
      return Response.json({ ...control(true).access, mode: 'private', epoch: 'wrong', login: 'other-user' })
    }
    return respond(input, options)
  })
  const primary = new GitHubClient('parent', updates)
  const panel = new GitHubClient('parent', vi.fn())
  await Promise.all([primary.enable(), panel.enable()])
  await expect(panel.configure('access', { host: 'github.com', mode: 'public' })).rejects.toMatchObject({ status: 403 })
  expect(updates).toHaveBeenCalledExactlyOnceWith({ type: 'revoked' })
  expect(primary.closed && panel.closed && signal.aborted).toBe(true)
})

it.each(['access', 'preferences'] as const)('closes the private watch if a %s change loses its acknowledgement', async action => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/preferences')) throw new TypeError('Lost reply')
    if (path.endsWith('/access')) {
      if (JSON.parse(String(options?.body)).mode === 'offline') throw new TypeError('Lost reply')
      return Response.json({ ...control(true).access, mode: 'private', login: 'researcher', epoch: 'private' })
    }
    if (path.endsWith('/subscriptions')) return Response.json({ subscriptions: [{
      id: 'private-item', active: false, frozen: false, generation: 1, gaps: [],
      target: { kind: 'repository', value: 'lab/private-study' },
    }] })
    return respond(input, options)
  })
  const primary = new GitHubClient('parent', vi.fn())
  try {
    await primary.enable()
    const access = await primary.configure('access', { host: 'github.com', mode: 'private' })
    render(<GitHubIntelligence sessionId="parent" active autoEnable />)
    await screen.findByRole('heading', { name: 'lab/private-study' })
    await act(async () => {
      const change = action === 'access'
        ? { host: 'github.com', mode: 'offline' }
        : { preferences: { ...access.preferences, auto: 'hourly' } }
      await expect(primary.configure(action, change)).rejects.toThrow('Lost reply')
    })
    expect(screen.queryAllByText(/lab\/private-study/)).toHaveLength(0)
    expect(primary.closed && signal.aborted).toBe(true)
  } finally { await primary.close() }
})

it('cancels a refresh with a lost start reply by its own id without cancelling a busy peer', async () => {
  const stops: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/sync')) {
      if (JSON.parse(String(options?.body)).requestId === 'busy') return new Response(null, { status: 409 })
      throw new TypeError('Lost reply')
    }
    if (path.endsWith('/cancel')) {
      stops.push(JSON.parse(String(options?.body)))
      return Response.json({ status: 'cancelled' })
    }
    if (path.endsWith('/access')) return Response.json({ ...control(true).access, mode: 'public', epoch: 'public' })
    return respond(input, options)
  })
  const primary = new GitHubClient('parent', vi.fn())
  const panel = new GitHubClient('parent', vi.fn())
  try {
    await Promise.all([primary.enable(), panel.enable()])
    await panel.configure('access', { host: 'github.com', mode: 'public' })
    await expect(panel.request('sync', { requestId: 'unsent', subscriptionId: 's1' }, AbortSignal.abort()))
      .rejects.toMatchObject({ name: 'AbortError' })
    await expect(panel.request('sync', { requestId: 'busy', subscriptionId: 's1' })).rejects.toMatchObject({ status: 409 })
    await expect(panel.request('sync', { requestId: 'lost', subscriptionId: 's1' })).rejects.toThrow('Lost reply')
    await panel.close()
    expect(stops).toEqual([{ jobId: 'lost' }])
    expect(primary.closed || signal.aborted).toBe(false)
  } finally { await Promise.all([primary.close(), panel.close()]) }
})

it('releases only the departing consumer’s in-progress job and budgeted review, even with a retained chat', async () => {
  const stops: object[] = []
  const updates = vi.fn()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    const route = new URL(String(input)).pathname.split('/').pop()
    const body = options?.body && JSON.parse(String(options.body))
    if (route === 'sync') return Response.json({ id: body.requestId, status: 'running', reports: [], total: 1 })
    if (route === 'agent' && body.action === 'open') return Response.json({ sessionId: 'closable-review' })
    if (route === 'agent' || route === 'cancel') {
      stops.push(body)
      return Response.json({ closed: true })
    }
    return respond(input, options)
  })
  const primary = new GitHubClient('parent', updates)
  const panel = new GitHubClient('parent', vi.fn())
  await Promise.all([primary.enable(), panel.enable()])
  await panel.request('sync', { requestId: 'finished', subscriptionId: 's1' })
  send({ type: 'changed', job: { id: 'finished', status: 'done', total: 1, reports: [] } })
  await waitFor(() => expect(updates).toHaveBeenCalledTimes(2))
  await panel.request('sync', { requestId: 'pending', subscriptionId: 's2' })
  const observer = vi.fn()
  const peer = new GitHubClient('parent', observer)
  await peer.enable()
  expect(observer).toHaveBeenCalledWith({ type: 'changed', job: expect.objectContaining({ id: 'pending', status: 'running' }) })
  await panel.request('agent', { action: 'open' })
  send({ type: 'agentClosed', sessionId: 'old-review' })
  send({ type: 'changed' })
  await waitFor(() => expect(observer).toHaveBeenCalledWith({ type: 'changed' }))
  await peer.close()
  expect(stops).toEqual([])
  await panel.close()
  expect(stops).toEqual([{ jobId: 'pending' }, { action: 'close', expectedSessionId: 'closable-review' }])
  expect(signal.aborted).toBe(false)
  await primary.close()
  expect(signal.aborted).toBe(true)
})

it('disposes a budgeted review whose response arrives after the panel has left', async () => {
  let finish!: (result: Response) => void
  const stops: object[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    if (!new URL(String(input)).pathname.endsWith('/agent')) return respond(input, options)
    const body = JSON.parse(String(options?.body))
    if (body.action === 'open') return new Promise<Response>(resolve => { finish = resolve })
    stops.push(body)
    return Response.json({ closed: true })
  })
  const primary = new GitHubClient('parent', vi.fn())
  const panel = new GitHubClient('parent', vi.fn())
  await Promise.all([primary.enable(), panel.enable()])
  const opening = panel.request('agent', { action: 'open' })
  await waitFor(() => expect(finish).toBeDefined())
  await panel.close()
  finish(Response.json({ sessionId: 'late-review' }))
  await expect(opening).rejects.toMatchObject({ name: 'AbortError' })
  expect(stops).toEqual([{ action: 'close', expectedSessionId: 'late-review' }])
  expect(signal.aborted).toBe(false)
  await primary.close()
})

it('rechecks membership and derives the commit URL from authorized metadata, not the change text', async () => {
  const subscription = { id: 's1', generation: 2, repoId: 'R1', repo: 'lab/now', active: true, frozen: false } as Subscription
  const item = { sha: 'a'.repeat(40), repo: 'https://other.invalid' } as HistoryCommit
  let saved = { ...subscription }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
    if (new URL(String(input)).pathname.endsWith('/detail')) return Response.json({ subscription: saved })
    return respond(input, options)
  })
  const client = new GitHubClient('parent', vi.fn())
  await client.enable()
  await expect(client.commitUrl(subscription, item)).resolves.toBe('https://github.com/lab/now/commit/' + item.sha)
  await expect(client.commitUrl(subscription, { ...item, sha: item.sha + '/files' })).rejects.toThrow()
  for (const invalid of [{ repoId: 'R2' }, { generation: 3 }, { frozen: true }, { active: false }, { repo: 'lab/..' }]) {
    saved = { ...subscription, ...invalid }
    await expect(client.commitUrl(subscription, item)).rejects.toMatchObject({ name: 'AbortError' })
  }
  await client.close()
})

it('shows connection totals only for the current scope without fetching another page', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
  render(<GitHubIntelligence sessionId="parent" active />)
  fireEvent.click(screen.getByText('Enable for this session'))
  await screen.findByText('Your watchlist is empty')
  const before = fetch.mock.calls.length
  await act(async () => {
    send({ type: 'network', epoch: 'initial', usage: { requests: 4, bytes: 735, unchanged: 1 } })
    send({ type: 'network', epoch: 'old', usage: { requests: 99, bytes: 837, unchanged: 7 } })
  })
  expect(await screen.findByText(/4 requests · 735 B read · 1 unchanged/)).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(before)
  expect(signal.aborted).toBe(false)
})

it('fails closed on an invalid selection, stream revocation, and remote mode', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(respond)
    .mockResolvedValueOnce(Response.json({ ...control(false), selection: { version: 0 } }))
  render(<GitHubIntelligence sessionId="parent" active />)
  fireEvent.click(screen.getByText('Enable for this session'))
  await screen.findByText(/Access ended/)
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Enable for this session'))
  await screen.findByText('Your watchlist is empty')
  await act(async () => { send({ type: 'revoked' }) })
  await screen.findByText('Enable for this session')
  expect(signal.aborted).toBe(true)
  act(() => useServerConnectionStore.setState({ activeMode: 'remote' }))
  expect(screen.queryByText('Enable for this session')).toBeNull()
})

it('does not recover or upload diagnostics after a pinned request fails', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fixture'))
  render(<GitHubIntelligence sessionId="parent" active />)
  fireEvent.click(screen.getByText('Enable for this session'))
  await waitFor(() => expect(screen.getByText(/Access ended/)).toBeTruthy())
  expect(fetch).toHaveBeenCalledTimes(1)
})
