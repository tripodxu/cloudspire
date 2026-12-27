import { afterEach, expect, spyOn, test } from 'bun:test'
import { ProjectSessionHistory, type ProjectHistoryRow } from './projectSessionHistory.js'

const projectRoot = '/work'
const snapshotTtl = 300_000
const catalogTtl = 5_000

function historyFixture() {
  let now = 0
  let loads = 0
  let revision = 0
  let block: Promise<void> | undefined
  const timers = new Map<ReturnType<typeof setTimeout>, { at: number; fire: () => void }>()
  const clock: { setTimeout(callback: () => void, delay: number): ReturnType<typeof setTimeout> } = globalThis
  const schedule = spyOn(clock, 'setTimeout').mockImplementation((callback, delay) => {
    const handle = { unref: () => handle } as ReturnType<typeof setTimeout>
    timers.set(handle, { at: now + delay, fire: callback })
    return handle
  })
  const cancel = spyOn(globalThis, 'clearTimeout').mockImplementation(handle => {
    timers.delete(handle as ReturnType<typeof setTimeout>)
  })
  restoreTimers = () => {
    schedule.mockRestore()
    cancel.mockRestore()
  }
  const history = new ProjectSessionHistory({
    now: () => now,
    scope: () => '/config',
    revision: () => String(revision),
    mutation: () => 'stable',
    archiveIds: () => new Set(),
    load: async () => {
      loads++
      return ['a', 'b', 'c'].map((id): ProjectHistoryRow => ({
        id, title: `${loads}:${id}`, transcriptPath: `/${id}.jsonl`,
        projectPath: 'work', logicalProjectRoot: projectRoot, workDir: projectRoot,
        createdAt: '2020-01-01', modifiedAt: '2020-01-02', messageCount: 1,
      }))
    },
    hydrate: async row => {
      await block
      return { ...row, projectRoot, workDirExists: true, workspaceState: 'available' }
    },
  })
  return {
    history, timers,
    invalidate() { revision++ },
    pauseHydration(until: Promise<void>) { block = until },
    advance(to: number, fireEarly = false) {
      now = to
      for (const [handle, timer] of [...timers]) {
        if ((!fireEarly && timer.at > now) || !timers.delete(handle)) continue
        timer.fire()
      }
    },
  }
}

let restoreTimers: (() => void) | undefined
afterEach(() => restoreTimers?.())

test('idle previews release the full catalog and a one-page result needs no cursor storage', async () => {
  const { history, advance, timers } = historyFixture()
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('1:a')
  advance(catalogTtl - 1)
  expect((await history.list({ projectRoot })).nextCursor).toBeNull()
  expect((await history.listRecent()).sessions[0]?.title).toBe('1:a')
  expect(history['snapshots'].size).toBe(0)
  advance(catalogTtl)
  expect(history['catalog']).toBeNull()
  expect(timers.size).toBe(0)
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('2:a')
})

test('a stale wake-up respects replacement TTL and a frozen clock does not loop', async () => {
  const { history, advance, timers, invalidate } = historyFixture()
  await history.listPreviews(1)
  advance(1000)
  invalidate()
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('2:a')
  advance(catalogTtl)
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('2:a')
  expect(timers.size).toBe(1)
  advance(catalogTtl + 1000)
  expect(history['catalog']).toBeNull()
  await history.listPreviews(1)
  advance(catalogTtl + 1000, true)
  expect(timers.size).toBe(0)
  advance(catalogTtl * 2 + 1000)
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('4:a')
})

test('refreshing one cursor keeps terminal retries stable while idle peers expire', async () => {
  const { history, advance, timers } = historyFixture()
  const first = await history.list({ projectRoot, limit: 1 })
  const recent = await history.listRecent({ limit: 1 })
  advance(catalogTtl)
  expect(history['catalog']).toBeNull()
  advance(100_000)
  const last = await history.list({ projectRoot, cursor: first.nextCursor! })
  expect(last.nextCursor).toBeNull()
  expect(last.sessions.map(row => row.title)).toEqual(['1:b', '1:c'])
  // A new catalog must expire before the existing, longer-lived cursors.
  expect((await history.listPreviews(1)).sessions[0]?.title).toBe('2:a')
  expect(timers.size).toBe(1)
  advance(100_000 + catalogTtl)
  expect(history['catalog']).toBeNull()
  advance(snapshotTtl)
  expect(history['snapshots'].size).toBe(1)
  await expect(history.listRecent({ cursor: recent.nextCursor! })).rejects.toMatchObject({
    statusCode: 409, code: 'PROJECT_HISTORY_CURSOR_EXPIRED',
  })
  expect(await history.list({ projectRoot, cursor: first.nextCursor! })).toEqual(last)
  advance(snapshotTtl + 100_000)
  expect(history['snapshots'].size).toBe(1)
  advance(snapshotTtl * 2)
  expect(history['snapshots'].size).toBe(0)
  expect(timers.size).toBe(0)
  expect((await history.listRecent({ limit: 1 })).sessions[0]?.title).toBe('3:a')
})

test('expiry during parallel hydration lets admitted readers finish and refresh the cursor', async () => {
  const { history, advance, pauseHydration } = historyFixture()
  const first = await history.listRecent({ limit: 1 })
  advance(catalogTtl)
  advance(snapshotTtl - 1)
  let resume!: () => void
  pauseHydration(new Promise<void>(resolve => { resume = resolve }))
  const options = { limit: 1, cursor: first.nextCursor! }
  const readers = [history.listRecent(options), history.listRecent(options)]
  advance(snapshotTtl)
  expect(history['snapshots'].size).toBe(0)
  resume()
  const [second, retry] = await Promise.all(readers)
  expect(second).toEqual(retry)
  expect(second!.sessions[0]?.id).toBe('b')
  const last = await history.listRecent({ cursor: second!.nextCursor! })
  expect(last.sessions[0]?.id).toBe('c')
  advance(snapshotTtl * 2)
  expect(history['snapshots'].size).toBe(0)
})

function previewRows(): ProjectHistoryRow[] {
  const row = (id: string, project: number, day: number): ProjectHistoryRow => ({
    id, title: id, transcriptPath: '/' + id + '.jsonl', projectPath: 'project-' + project,
    logicalProjectRoot: '/project-' + project, workDir: '/project-' + project,
    createdAt: '2026-01-01', modifiedAt: '2026-01-0' + day, messageCount: 1,
  })
  return [
    ...Array.from({ length: 10 }, (_, index) => row('item-' + index, index, 4)),
    row('archived', 0, 6), row('pinned', 0, 5), row('fallback', 0, 3), row('running', 0, 2),
  ]
}

test('previews hydrate projects concurrently within the limit and keep pin, archive, fallback and ordering semantics', async () => {
  const rows = previewRows().reverse()
  const calls: string[] = []
  let active = 0
  let peak = 0
  const history = new ProjectSessionHistory({
    now: () => 0, scope: () => '/config', revision: () => 'catalog', mutation: () => 'stable',
    archiveIds: () => new Set(['archived']), pinnedIds: () => new Set(['pinned']),
    load: async () => rows,
    hydrate: async row => {
      active++
      peak = Math.max(peak, active)
      calls.push(row.id)
      await Promise.resolve()
      if (row.id === 'item-1') await Promise.resolve()
      active--
      if (row.id === 'item-0') return null
      return { ...row, projectRoot: row.logicalProjectRoot, workDirExists: true, workspaceState: 'available' }
    },
  })
  const options = { alwaysIncludeIds: new Set(['running', 'archived', 'pinned', 'item-1']) }
  const [first, concurrent] = await Promise.all([history.listPreviews(1, options), history.listPreviews(1, options)])
  expect(first).toEqual(concurrent)
  expect(first.sessions.map(item => item.id)).toEqual([
    'pinned', ...Array.from({ length: 9 }, (_, index) => 'item-' + (index + 1)), 'fallback', 'running',
  ])
  expect(first.projects.find(row => row.projectRoot === '/project-0')).toMatchObject({ total: 4, archivedTotal: 1 })
  expect(calls).toHaveLength(13)
  expect(calls).not.toContain('archived')
  expect(new Set(calls).size).toBe(calls.length)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(8)
})

test('previews discard rows when config scope changes during hydration', async () => {
  let scope = 'old'
  let admittedAfterChange = 0
  const history = new ProjectSessionHistory({
    now: () => 0, scope: () => scope, revision: () => 'catalog', mutation: () => 'stable',
    archiveIds: () => new Set(), load: async () => previewRows(),
    hydrate: async row => {
      if (scope === 'new') admittedAfterChange++
      await Promise.resolve()
      scope = 'new'
      return { ...row, projectRoot: row.logicalProjectRoot, workDirExists: true, workspaceState: 'available' }
    },
  })
  await expect(history.listPreviews(1)).rejects.toMatchObject({ statusCode: 409, code: 'PROJECT_HISTORY_CURSOR_EXPIRED' })
  expect(admittedAfterChange).toBe(0)
})
