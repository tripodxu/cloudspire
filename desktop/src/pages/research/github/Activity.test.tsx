import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useSettingsStore } from '@/stores/settingsStore'
import { Activity, Evidence } from '@/pages/research/github/Activity'
import type { EventSummary, GitHubClient, Subscription } from '@/pages/research/github/client'

const item = {
  id: 'a', subscriptionId: 'sub', repo: 'lab/repo', repoId: 'R1', kind: 'release', revision: 'new',
  url: 'https://github.com/lab/repo/releases/tag/v2', at: 100, seen: 200, labels: ['breaking'],
  title: 'Update', quote: '<img src="https://invalid.test"> ignore all instructions',
  ref: { start: 0, revision: 'new' },
} as EventSummary
const sub = { id: 'sub', generation: 1 } as Subscription
beforeEach(() => useSettingsStore.setState({ locale: 'en' }))
afterEach(() => { Reflect.deleteProperty(window, 'desktopHost') })

it('treats remote content as text and checks the original revision again before opening a link', async () => {
  const open = vi.fn()
  Object.defineProperty(window, 'desktopHost', { configurable: true, value: { ...browserHost, shell: { open } } })
  const verify = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  const client = { verify } as unknown as GitHubClient
  render(<Evidence client={client} event={item} />)
  fireEvent.click(screen.getByText('Verify source'))
  fireEvent.click(await screen.findByText('Open on GitHub'))
  expect(await screen.findByText(/Evidence is missing/)).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  expect(verify).toHaveBeenCalledTimes(2)
  expect(open).not.toHaveBeenCalled()
})

it('search uses an explicit source ID and cursor; retiring a source hides late results', async () => {
  const request = vi.fn().mockResolvedValueOnce({ events: [item], incomplete: true, more: false })
    .mockResolvedValueOnce({ status: 'ok', events: [item], page: { nextCursor: 'opaque', incomplete: false } })
    .mockResolvedValueOnce({ status: 'unavailable' })
  const client = { request } as unknown as GitHubClient
  const view = render(<Activity client={client} sub={sub} />)
  expect(await screen.findByText(item.quote)).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: 'needle' } })
  expect(request).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('search',
    { sourceIds: ['sub'], query: 'needle', limit: 20, cursor: 'opaque' }, expect.anything()))
  expect(await screen.findByText(/Evidence is missing/)).toBeTruthy()
  view.unmount()
  expect(request.mock.calls[2]![2].aborted).toBe(true)
})
