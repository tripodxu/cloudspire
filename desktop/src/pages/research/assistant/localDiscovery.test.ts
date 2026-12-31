import { expect, it, vi } from 'vitest'
import { discoverLocal } from './localDiscovery'

const signal = () => new AbortController().signal

it('limits each index, ranks multiple matched terms higher and returns no attachment or label metadata', async () => {
  const records = Array.from({ length: 7 }, (_, i) => ({
    id: 'id-' + i, citation: { title: 'Rainfall ' + i, authors: ['Some author'] }, attachments: [{ name: 'secret.pdf' }],
  }))
  records[6]!.citation.title = 'Rainfall and evaporation'
  const lookup = vi.fn(() => ({ records, incomplete: false, next: 7 }))
  const post = async <T>() => lookup() as T
  const result = await discoverLocal({
    papers: { post, signal: signal() }, currentGitHub: () => false,
  }, 'rainfall evaporation snowpack pressure humidity radiation', signal())
  expect(lookup).toHaveBeenCalledTimes(4)
  expect(result.papers.incomplete).toBe(true)
  expect(result.papers.items).toHaveLength(5)
  expect(result.papers.items[0]).toEqual({ id: 'id-6', title: 'Rainfall and evaporation' })
  expect(JSON.stringify(result)).not.toMatch(/secret|Some author/)
  expect(result.repositories.status).toBe('unavailable')
})

it('discards stale GitHub matches when the subscription changes while reading cached events', async () => {
  const sub = { id: 's', active: true, frozen: false, target: { kind: 'repository', value: 'lab/wind-model' },
    repo: 'lab/wind-model', repoId: 'r', lastSuccess: 1, gaps: [] }
  let generation = 0
  const request = async <T>(action: string) => (action === 'subscriptions'
    ? { subscriptions: [{ ...sub, generation: generation++ }] }
    : { events: [], more: false, incomplete: false }) as T
  const result = await discoverLocal({ github: { request }, currentGitHub: () => true }, 'wind model', signal())
  expect(result.repositories).toEqual({ status: 'unavailable', items: [], incomplete: true })
})

it('never switches a local lookup into a private credential check, even mid-turn', async () => {
  let allowed = true
  const lookup = vi.fn(() => {
    allowed = false
    return { subscriptions: [{ id: 's', active: true, frozen: false, target: { kind: 'repository', value: 'lab/wind' },
      repoId: 'r', generation: 1, lastSuccess: 1, gaps: [] }] }
  })
  const request = async <T>() => lookup() as T
  const result = await discoverLocal({ github: { request }, currentGitHub: () => allowed }, 'wind', signal())
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(result.repositories.status).toBe('unavailable')
})
