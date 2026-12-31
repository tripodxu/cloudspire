import { expect, test } from 'bun:test'
import { commit, example, head, installCommitGraphFixture, syncFixture } from './github.fixture.js'
import { commitHistory } from './history.js'
import { githubPage } from './normalize.js'
import type { View } from './operations.js'
import type { Target } from './types.js'

function historyFixture(target: Target = { ...example, kind: 'repository' }) {
  const fixture = syncFixture(target)
  const { store, id, state, connection, control } = fixture
  const view = (): View => ({
    store, guard: () => control.signal.throwIfAborted(), selected: [store.get(id, true)], grantId: 'test',
    now: state.time, selection: { version: 1, github: true }, signal: control.signal,
  })
  const history = (online = false, page = 1, head?: string) => commitHistory(view(), {
    online, page, head, subscriptionId: id, generation: store.get(id).generation,
  }, online ? connection : undefined)
  return { ...fixture, history, view }
}

test('the desktop graph fixture goes through the actual sync, store and live history reader', async () => {
  const { store, state, sync, history } = historyFixture()
  try {
    installCommitGraphFixture(state)
    expect((await sync()).complete).toBeTrue()
    const cached = await history()
    expect(cached.commits).toHaveLength(9)
    expect(cached.commits.filter(row => row.parents?.length === 2)).toHaveLength(2)
    expect(cached.commits[0]).toMatchObject({ sha: head, title: 'Merge metadata checks', login: 'lab-bot' })
    expect(cached.commits.at(-1)?.parents).toEqual([])
    expect(await history(true)).toEqual({ ...cached, head })
    expect((await sync()).inserted).toBe(0)
  } finally { store.close() }
})

test('file and directory history remain path-scoped and never accept a different repository identity or head', async () => {
  const { store, state, sync, history } = historyFixture({ ...example, kind: 'file', detail: 'src/api.ts' })
  try {
    await sync()
    expect((await history(true)).commits[0]?.parents).toBeUndefined()
    const last = new URL(state.requests.at(-1)!.path, 'https://api.github.com')
    expect(last.searchParams.get('path')).toBe('src/api.ts')
    expect(last.searchParams.get('sha')).toBe(head)
    state.head = 'e'.repeat(40)
    await expect(history(true)).rejects.toMatchObject({ gap: 'drift' })
    state.repository.node_id = 'R-other'
    await expect(history(true)).rejects.toMatchObject({ gap: 'revoked' })
    expect(state.requests.at(-1)?.path).toBe('/repos/lab/example')
  } finally { store.close() }
})

test('a partial branch sync rechecks the actual tip before every online page and refuses changed history', async () => {
  const { store, id, state, sync, history } = historyFixture({ ...example, kind: 'branch', detail: 'feature/ice' })
  try {
    await sync(1)
    expect(store.get(id).head).toBeNull()
    expect((await history(true)).head).toBe(head)
    expect(state.requests.at(-2)?.path).toContain('sha=feature%2Fice')
    state.head = 'e'.repeat(40)
    await expect(history(true, 2, head)).rejects.toMatchObject({ statusCode: 409 })
    expect(state.requests.at(-1)?.path).toContain('sha=feature%2Fice')
    expect((await history()).commits).toHaveLength(0)
  } finally { store.close() }
})

test('rejects malformed parent data and redacts unsafe identities and messages', async () => {
  const page = githubPage('github.com', example, { start: 10, page: 1, gaps: [] })
  const project = page.project('Lab/Example', 'R1')
  const parent = { sha: 'b'.repeat(40) }
  for (const parents of [[{ sha: head }], [parent, parent], [{ sha: 'bad' }], [{ sha: 'b'.repeat(64) }]]) {
    expect(() => project.commit({ ...commit, parents })).toThrow('malformed')
  }
  project.commit({ ...commit, parents: [], author: { node_id: 'ok', login: 'ghp_hidden_login' } })
  expect(page.links.get(head)).toEqual({ parents: [], login: undefined })
  const { store, state, sync, history } = historyFixture()
  try {
    await sync()
    state.override = url => url.pathname.endsWith('/commits') ? Response.json([{
      ...commit, parents: [parent], commit: { ...commit.commit, message: 'Bearer forbidden' },
    }]) : undefined
    expect(await history(true)).toEqual({ head, commits: [], incomplete: true, more: false })
  } finally { store.close() }
})

test('history refuses non-commit subscriptions, stale scopes, and already cancelled requests', async () => {
  const { store, id, control, view, history } = historyFixture(example)
  try {
    await expect(history()).rejects.toMatchObject({ statusCode: 400 })
    await expect(commitHistory(view(), { online: false, page: 1, subscriptionId: 'other', generation: 0 }))
      .rejects.toMatchObject({ statusCode: 400 })
    control.abort()
    await expect(commitHistory(view(), { online: false, page: 1, subscriptionId: id, generation: 0 }))
      .rejects.toMatchObject({ name: 'AbortError' })
  } finally { store.close() }
})
