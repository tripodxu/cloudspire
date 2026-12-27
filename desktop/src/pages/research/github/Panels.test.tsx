import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { Briefs, Compare, Discover, Overview } from '@/pages/research/github/Panels'
import type { GitHubClient, Subscription } from '@/pages/research/github/client'

const sub = { id: 'sub', active: true, generation: 1, target: { kind: 'repository', value: 'a/b' } } as Subscription
function setup() {
  const request = vi.fn()
  return { request, client: { request } as unknown as GitHubClient }
}
beforeEach(() => useSettingsStore.setState({ locale: 'en' }))

it('compares two identified releases and reports a truncated comparison', async () => {
  const { client, request } = setup()
  const row = { title: 'Test', kind: 'release', at: 101, labels: [] }
  const left = { ...row, id: 'A', revision: 'v1' }
  const right = { ...row, id: 'B', revision: 'v2' }
  request.mockResolvedValueOnce({ events: [right, left], more: false })
    .mockResolvedValueOnce({ left, right, lines: [{ kind: 'added', text: 'feature' }], truncated: true })
  render(<Compare client={client} sub={sub} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Compare' }))
  expect(await screen.findByText('+ feature')).toBeTruthy()
  expect(screen.getByText(/binary data/)).toBeTruthy()
  expect(request).toHaveBeenLastCalledWith('compare', { subscriptionId: 'sub', left: 'A', right: 'B' }, expect.anything())
})

it('offers only compatible paths and formats for the second side of a file comparison', async () => {
  const { client, request } = setup()
  const row = { title: 'src/a.ts', path: 'src/a.ts', kind: 'file', fileFormat: 'file', at: 101, labels: [], repoId: 'R' }
  const right = { ...row, id: 'B', revision: 'v2' }
  const left = { ...row, id: 'A', revision: 'v1' }
  request.mockResolvedValueOnce({ events: [
    { ...right, id: 'C', path: 'src/b.ts' }, { ...right, id: 'P', fileFormat: 'patch' }, right, left,
  ] }).mockResolvedValueOnce({ left, right, lines: [], truncated: false })
  render(<Compare client={client} sub={{ ...sub, target: { kind: 'directory', value: 'a/b', detail: 'src' } }} />)
  const compare = await screen.findByRole('button', { name: 'Compare' })
  const earlier = screen.getByLabelText('Earlier snapshot') as HTMLSelectElement
  expect([...earlier.options].map(item => item.value)).toEqual(['A'])
  fireEvent.click(compare)
  expect(await screen.findByText('v2')).toBeTruthy()
  expect(request).toHaveBeenLastCalledWith('compare', { subscriptionId: 'sub', left: 'A', right: 'B' }, expect.anything())
})

it('labels missing baselines and preserves previous activity counts', async () => {
  const { client, request } = setup()
  request.mockResolvedValue({ trend: {
    stats: null, incomplete: true, stars: null, forks: null, previous: { commits: 17 }, commits: 3, baseline: null,
  } })
  render(<Overview client={client} sub={sub} />)
  expect(await screen.findByText('17')).toBeTruthy()
  expect(screen.getAllByText('Unknown')).toHaveLength(2)
  expect(screen.getByRole('status').textContent).toMatch(/incomplete/)
})

it('sends only active source IDs and the explicitly entered work to the local ranking', async () => {
  const { client, request } = setup()
  request.mockResolvedValue({ results: [], sampled: 14, incomplete: false })
  render(<Discover client={client} sub={sub} subscriptions={[sub, { ...sub, id: 'no', frozen: true }]} />)
  expect(request).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Selected work ID or DOI'), { target: { value: 'work-1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Find related projects' }))
  expect(await screen.findByText('14 sampled events')).toBeTruthy()
  expect(request).toHaveBeenCalledWith('recommend', { sourceIds: ['sub'], paper: 'work-1' }, expect.anything())
})

it('shows unconfirmed delivery and drills down into the selected week', async () => {
  const { client, request } = setup()
  const period = '2026-11-16/7'
  request.mockResolvedValueOnce({ briefs: [{ id: period, period, count: 3, important: 1, delivery: 'unconfirmed' }] })
    .mockResolvedValueOnce({ events: [], incomplete: true, more: false })
  render(<Briefs client={client} sub={sub} />)
  fireEvent.click(await screen.findByText('Unconfirmed'))
  expect(await screen.findByText(/Coverage is incomplete/)).toBeTruthy()
  expect(request).toHaveBeenLastCalledWith('brief', { subscriptionId: 'sub', period, offset: 0 }, expect.anything())
})
