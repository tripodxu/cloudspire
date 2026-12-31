import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { copyTextToClipboard } from '@/lib/clipboard'
import { useSettingsStore } from '@/stores/settingsStore'
import { CommitHistory, tracksCommits } from '@/pages/research/github/CommitHistory'
import type { GitHubClient, HistoryCommit, Subscription } from '@/pages/research/github/client'

vi.mock('@/lib/clipboard', () => ({ copyTextToClipboard: vi.fn(async () => true) }))

const sub: Subscription = {
  id: 'tracked', repoId: 'R1', repo: 'lab/data', target: { kind: 'repository', value: 'lab/data' },
  active: true, frozen: false, generation: 5, gaps: [], head: 'a'.repeat(40), lastSuccess: 100, lastAttempt: 100,
}
function commit(id: string, title: string, parents?: string, login?: string): HistoryCommit {
  return {
    sha: id.repeat(40), title, message: title + '\nFull message', repo: sub.repo!, at: 100,
    truncated: false, login, parents: parents?.split('').map(letter => letter.repeat(40)),
  }
}
const commits = [
  commit('a', 'Merge station checks', 'bc', 'reviewer'),
  commit('b', 'Read metadata', 'd', 'lab-author'),
  commit('c', 'Check units', 'd', 'lab-bot[bot]'),
  commit('d', 'Initial reader', '', 'lab-author'),
]
const result = { commits, more: false, incomplete: false }

function props() {
  const request = vi.fn().mockResolvedValue(result)
  const commitUrl = vi.fn()
  const client = { request, commitUrl } as unknown as GitHubClient
  const choose = vi.fn()
  return { request, commitUrl, view: { client, sub, subscriptions: [sub], connected: false, choose } }
}

beforeEach(() => useSettingsStore.setState({ locale: 'en' }))
afterEach(() => {
  Reflect.deleteProperty(window, 'desktopHost')
  vi.clearAllMocks()
})

it('renders a local graph, copies the full SHA, navigates to a parent and filters the page without a network request', async () => {
  const { request, view } = props()
  render(<CommitHistory {...view} />)
  const list = await screen.findByRole('list', { name: 'Commit history' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  expect(within(list).getByText('Merge')).toBeTruthy()
  expect(within(list).getByText('@lab-bot[bot]')).toBeTruthy()
  expect(screen.queryByRole('radio', { name: 'Browse GitHub' })).toBeNull()
  expect(request).toHaveBeenCalledWith('history', { subscriptionId: sub.id, generation: 5, page: 1, online: false }, expect.anything())
  fireEvent.click(within(list).getByRole('button', { name: 'Copy full SHA aaaaaaaa' }))
  expect(copyTextToClipboard).toHaveBeenCalledWith(sub.head)
  fireEvent.click(within(list).getByText('Merge station checks'))
  const dialog = await screen.findByRole('dialog', { name: 'Commit details' })
  expect(within(dialog).getByText(/Full message/)).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'bbbbbbbb' }))
  expect(within(screen.getByRole('dialog')).getByText(/Read metadata Full message/)).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  const filter = screen.getByRole('searchbox')
  fireEvent.change(filter, { target: { value: '@lab-bot' } })
  expect(within(list).getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByText(/Dashed lines/)).toBeTruthy()
  fireEvent.change(filter, { target: { value: 'dddddd' } })
  fireEvent.click(screen.getByText('Initial reader'))
  expect(screen.getByText('Initial commit')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.change(filter, { target: { value: 'absent' } })
  expect(screen.getByText(/No matching commits/)).toBeTruthy()
  expect(request).toHaveBeenCalledTimes(1)
})

it('restricts branch switching to active subscriptions in the same repository and keeps remote pagination pinned', async () => {
  const { request, view } = props()
  const branch: Subscription = { ...sub, id: 'topic', target: { kind: 'branch', value: sub.target.value, detail: 'analysis' } }
  const subscriptions = [
    sub, branch, { ...branch, id: 'paused', active: false }, { ...branch, id: 'frozen', frozen: true },
    { ...branch, id: 'other', repoId: 'R2' },
  ]
  request.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, head: sub.head, more: true })
    .mockResolvedValueOnce({ commits: [commit('e', 'Earlier sample', 'f')], head: sub.head, more: false, incomplete: false })
  render(<CommitHistory {...view} subscriptions={subscriptions} connected />)
  await screen.findByText('Merge station checks')
  const scope = screen.getByRole('combobox', { name: 'Watched branch' })
  expect(within(scope).getAllByRole('option')).toHaveLength(2)
  fireEvent.change(scope, { target: { value: 'topic' } })
  expect(view.choose).toHaveBeenCalledWith('topic')
  fireEvent.click(screen.getByRole('radio', { name: 'Browse GitHub' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  expect(await screen.findByText('Earlier sample')).toBeTruthy()
  expect(request).toHaveBeenLastCalledWith('history', {
    subscriptionId: sub.id, page: 2, online: true, generation: sub.generation, head: sub.head,
  }, expect.anything())
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }))
  await screen.findByText('Read metadata')
  expect(request).toHaveBeenLastCalledWith('history', {
    subscriptionId: sub.id, page: 1, online: true, generation: sub.generation,
  }, expect.anything())
  expect(tracksCommits(branch)).toBe(true)
  expect(tracksCommits({ ...sub, target: { kind: 'topic', value: 'rain' } })).toBe(false)
})

it('labels legacy commits honestly, escapes remote text and refuses to open a late link after a subscription change', async () => {
  const { request, view, commitUrl } = props()
  const legacy = commit('e', '<img src="x">')
  request.mockResolvedValueOnce({ commits: [legacy], more: false, incomplete: true })
  const open = vi.fn()
  Object.defineProperty(window, 'desktopHost', { configurable: true, value: { ...browserHost, shell: { open } } })
  let send!: (value: string) => void
  commitUrl.mockReturnValueOnce(new Promise<string>(resolve => { send = resolve }))
  const page = render(<CommitHistory {...view} />)
  fireEvent.click(await screen.findByText(legacy.title))
  expect(screen.getByText('Parent information unavailable')).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open on GitHub' }))
  expect(commitUrl).toHaveBeenCalledWith(sub, legacy)
  page.rerender(<CommitHistory {...view} sub={{ ...sub, generation: 6 }} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => send('https://github.com/lab/data/commit/' + legacy.sha))
  expect(open).not.toHaveBeenCalled()
  expect(request.mock.calls[0]![2].aborted).toBe(true)
  await waitFor(() => expect(screen.getByText('Check units')).toBeTruthy())
})

it('offers a retry after a failed read and does not draw a corrupted graph', async () => {
  const { request, view } = props()
  request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ ...result, commits: [commit('a', 'Invalid', 'a')] })
  render(<CommitHistory {...view} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Reload' }))
  expect(await screen.findByText(/Commit relationships are inconsistent/)).toBeTruthy()
  expect(screen.queryByText('Invalid')).toBeNull()
})

it('respects a history cooldown without fetching on expiry and explains a missing source on explicit retry', async () => {
  const { request, view } = props()
  render(<CommitHistory {...view} connected />)
  await screen.findByText('Merge station checks')
  vi.useFakeTimers()
  try {
    request.mockRejectedValueOnce(new ApiError(429, { error: 'RATE_LIMIT', retryAt: Date.now() + 45_000 }))
      .mockRejectedValueOnce(new ApiError(503, { error: 'GITHUB_MISSING', message: 'sensitive' }))
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Browse GitHub' })) })
    expect(screen.getByText(/Retry after/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
    act(() => vi.advanceTimersByTime(45_000))
    expect(request).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/GitHub rate limit|Retry after/)).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload' })) })
    expect(screen.getByText('Source unavailable')).toBeTruthy()
    expect(screen.queryByText(/sensitive/)).toBeNull()
  } finally { vi.useRealTimers() }
})
