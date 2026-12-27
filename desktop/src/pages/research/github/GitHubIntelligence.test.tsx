import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { GITHUB_TAB_ID, useTabStore } from '@/stores/tabStore'
import { isSessionTabId } from '@/stores/tabClose'
import GitHubIntelligence from '@/pages/research/github/GitHubIntelligence'
import { GitHubClient, type ControlState } from '@/pages/research/github/client'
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
