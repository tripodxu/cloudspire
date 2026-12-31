import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import '@/components/research/library/abortSignalAny.testHelpers'
import type { Selection } from '@/components/research/library/libraryApi'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { setActiveServerMode } from '@/lib/serverModeState'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { clearResearch, setResearchEnabled, stagePapers, stageRepository, useResearchChannel } from './channel'
import { ResearchWorkspace, type ResearchModules } from './workspace'

const base = 'http://127.0.0.1:20176'
const endpoint = '/api/research/selection/chat'
const modules = ['papers', 'github', 'brainstorm'] as const
type Module = typeof modules[number]
const ready = { papers: 'ready', github: 'ready', brainstorm: 'ready' }
const { activeMode, switching } = useServerConnectionStore.getState()
const active = () => useResearchChannel.getState().active
const live: ResearchWorkspace[] = []
const signal = () => new AbortController().signal
const readFile = vi.fn()
const listFiles = vi.fn()

function gate() {
  let resume!: () => void
  const wait = new Promise<void>(resolve => { resume = resolve })
  return { wait, resume }
}

// Keep the three real clients and their lease/stream implementations. Simulate
// a server that observes the explicit PATCH ahead of the watch disconnect:
// cancelling a local read alone does not guarantee remote retirement yet.
function selectionServer() {
  const local = vi.fn<(path: string, input?: { query: string; limit: number }) => Response | Promise<Response>>()
  let mode: 'offline' | 'private' = 'offline'
  const revision = { memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: 'off' }
  const watches = new Map<Module, () => void>()
  const attempts: Module[] = []
  const events: string[] = []
  const unexpected: string[] = []
  const fail = new Set<Module>()
  const pending = new Map<string, ReturnType<typeof gate>>()
  let generation = 0
  const current = () => 'state-' + generation
  const enabled = (name: Module) => revision[name] !== 'off'
  const view = () => ({
    sessionId: 'chat', version: 1, available: modules, revision: current(), moduleRevisions: { ...revision },
    selection: {
      version: 1 as const, memory: 'standard' as const, insights: false,
      papers: enabled('papers'), github: enabled('github'), brainstorm: enabled('brainstorm'),
    },
    picks: [], recent: [],
    access: enabled('github') ? {
      mode, epoch: revision.github, host: 'github.com', preferences: { auto: 'off', notify: 'off' },
    } : undefined,
    papers: enabled('papers') ? { revision: revision.papers, expectedPicks: [] } : undefined,
    github: enabled('github') ? { revision: revision.github, epoch: revision.github, subscriptions: [] } : undefined,
  })
  function reject(reason: string) {
    unexpected.push(reason)
    return Response.json({}, { status: 403 })
  }
  function pause(name: Module, value = true) {
    const held = gate()
    pending.set(name + value, held)
    return held.resume
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.origin !== base || new Headers(init?.headers).get('Authorization') !== 'Bearer test-only') {
      return reject('Unexpected origin or authentication')
    }
    const source = url.pathname.startsWith('/api/research/papers/') ? 'papers' : 'github'
    if (local.getMockImplementation() && url.searchParams.get('sessionId') === 'chat' &&
        url.searchParams.get('revision') === revision[source] && enabled(source) &&
        (source === 'papers' || url.searchParams.get('epoch') === revision.github)) {
      if (method === 'GET' && url.pathname === '/api/research/github/subscriptions') return local('subscriptions')
      if (method === 'POST' && ['/api/research/papers/catalog', '/api/research/github/events'].includes(url.pathname)) {
        return local(url.pathname.split('/').at(-1)!, JSON.parse(String(init?.body)))
      }
    }
    if (url.pathname === endpoint && !url.search && method === 'GET' && !init?.body) return Response.json(view())
    if (url.pathname === endpoint && !url.search && method === 'PATCH') {
      const body = JSON.parse(String(init?.body))
      const { module: name, value, expectedRevision } = body as { module: Module; value: boolean; expectedRevision: string }
      if (!modules.includes(name) || typeof value !== 'boolean' || !body.requestId ||
          Object.keys(body).sort().join() !== 'expectedRevision,module,requestId,value') return reject('Unexpected selection')
      if (value) attempts.push(name)
      if (expectedRevision !== current()) return Response.json({}, { status: 409 })
      if (value && fail.delete(name)) return Response.json({}, { status: 503 })
      if (value && enabled(name)) return reject('Duplicate owner for ' + name)
      generation++
      revision[name] = value ? name + '-' + generation : 'off'
      events.push((value ? 'open ' : 'close ') + name)
      const receipt = view()
      const held = pending.get(name + value)
      if (held) {
        await held.wait
        pending.delete(name + value)
      }
      return Response.json(receipt)
    }
    if (url.pathname !== endpoint + '/watch' || method !== 'GET') return reject(method + ' ' + url.pathname)
    const name = url.searchParams.get('module') as Module
    if ([...url.searchParams.keys()].sort().join() !== 'module,revision' ||
        !modules.includes(name) || !enabled(name) || watches.has(name) ||
        url.searchParams.get('revision') !== revision[name]) return reject('Unexpected watch for ' + name)
    events.push('watch ' + name)
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const stop = () => {
          if (watches.get(name) !== stop) return
          watches.delete(name)
          controller.close()
        }
        watches.set(name, stop)
        init?.signal?.addEventListener('abort', stop, { once: true })
        controller.enqueue(name === 'papers' ? new Uint8Array([1]) : new TextEncoder().encode('{"type":"ready"}\n'))
      },
      cancel() { watches.delete(name) },
    }))
  })
  return {
    revision, attempts, events, unexpected, fail, pause, view, watches, local,
    privateMode() { mode = 'private' },
    replace(name: Module) { revision[name] = 'other-window-' + ++generation },
    revoke(name: Module) {
      generation++
      revision[name] = 'off'
      watches.get(name)!()
    },
    resume() { for (const entry of pending.values()) entry.resume() },
  }
}

let server: ReturnType<typeof selectionServer>
function start(previous = Promise.resolve()) {
  const updates = vi.fn<(status: ResearchModules) => void>()
  const invalidate = vi.fn((): void => { void workspace.close() })
  const workspace = new ResearchWorkspace('chat', previous, updates, invalidate)
  live.push(workspace)
  return { workspace, updates, invalidate }
}

beforeEach(() => {
  setBaseUrl(base)
  setAuthToken('test-only')
  setActiveServerMode('local')
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  readFile.mockClear()
  listFiles.mockClear()
  vi.stubGlobal('crypto', webcrypto)
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    files: { ...browserHost.files, readResearchFile: readFile, listResearchPapers: listFiles },
  }
  server = selectionServer()
})

afterEach(async () => {
  server.resume()
  clearResearch('chat')
  await Promise.all(live.splice(0).map(workspace => workspace.close()))
  setBaseUrl(getDefaultBaseUrl())
  setAuthToken(null)
  setActiveServerMode('local')
  useServerConnectionStore.setState({ activeMode, switching })
  Reflect.deleteProperty(window, 'desktopHost')
  vi.unstubAllGlobals()
  const fileCalls = readFile.mock.calls.length + listFiles.mock.calls.length
  vi.restoreAllMocks()
  expect(server.unexpected).toEqual([])
  expect(server.watches.size).toBe(0)
  expect(fileCalls).toBe(0)
})

it('waits for the prior workspace and acquires three local watches in order without starting any research', async () => {
  const previous = gate()
  const { workspace } = start(previous.wait)
  await Promise.resolve()
  previous.resume()
  expect(server.attempts).toEqual([])
  await workspace.ready
  expect(workspace.status).toEqual(ready)
  expect(server.events).toEqual(modules.flatMap(name => ['open ' + name, 'watch ' + name]))
  expect(workspace.study?.selection).toMatchObject({
    sessionId: 'chat', revision: server.revision.brainstorm, papers: { revision: workspace.paperRevision },
    github: { epoch: server.revision.github },
  })
  expect(globalThis.fetch).toHaveBeenCalledTimes(9)
})

it('looks up local catalog entries and cached repository activity without staging papers or starting a run', async () => {
  const { workspace } = start()
  const subscription = { id: 's1', repoId: 'r1', repo: 'science/grid', active: true, frozen: false,
    target: { kind: 'repository', value: 'science/grid' }, gaps: [], generation: 1, lastSuccess: 42 }
  server.local.mockImplementation((action, input) => {
    if (action === 'subscriptions') return Response.json({ subscriptions: [subscription] })
    if (action === 'catalog') return Response.json({ records: input?.query === 'rainfall' ? [
      { id: 'p1', citation: { title: 'Rainfall trends' }, attachments: [{ name: 'private.pdf' }] },
    ] : [], incomplete: false })
    return Response.json({ events: input?.query === 'rainfall' ? [
      { subscriptionId: 's1', repoId: 'r1', repo: 'science/grid', title: 'Validate rainfall totals', quote: 'private code' },
    ] : [], more: false, incomplete: false })
  })
  const result = await workspace.discoverLocal('降水变化', signal(), 'rainfall')
  expect(result.papers).toMatchObject({ status: 'ok', items: [{ id: 'p1', title: 'Rainfall trends' }] })
  expect(result.repositories).toMatchObject({ status: 'ok', items: [{ id: 's1', name: 'science/grid' }] })
  expect(JSON.stringify(result)).not.toContain('private')
  expect(server.attempts).toEqual(modules)
  expect(server.view().picks).toEqual([])
})

it('never issues a GitHub read that would trigger private visibility checks and respects cancellation', async () => {
  server.privateMode()
  const { workspace } = start()
  server.local.mockImplementation(() => Response.json({ records: [], incomplete: false }))
  const result = await workspace.discoverLocal('winter precipitation', signal())
  expect(result.papers.status).toBe('empty')
  expect(result.repositories.status).toBe('unavailable')
  const reads = server.local.mock.calls.map(row => row[0])
  expect(reads.length).toBeGreaterThanOrEqual(2)
  expect(reads.length).toBeLessThanOrEqual(4)
  expect(reads.every(action => action === 'catalog')).toBe(true)
  await expect(workspace.discoverLocal('winter precipitation', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(server.local).toHaveBeenCalledTimes(reads.length)
})

it('uses the active local grants selectively without sending questions to excluded sources', async () => {
  const { workspace } = start()
  await workspace.ready
  server.local.mockImplementation((action, input) => {
    if (action === 'subscriptions') return Response.json({ subscriptions: [
      { id: 's1', active: true, frozen: false, target: { kind: 'repository', value: 'lab/sst_rainfall' },
        gaps: [], generation: 1, lastSuccess: 42 },
    ] })
    return Response.json({ records: input?.query === 'rainfall' ? [
      { id: 'p1', citation: { title: 'Rainfall trends' } },
    ] : [], incomplete: false })
  })
  const paper = await workspace.discoverLocal('只用论文研究降水', signal())
  expect(paper.papers.items).toEqual([{ id: 'p1', title: 'Rainfall trends' }])
  expect(paper.repositories.status).toBe('excluded')
  expect(server.local.mock.calls.every(([action]) => action === 'catalog')).toBe(true)
  server.local.mockClear()
  const repo = await workspace.discoverLocal('只要仓库，研究海温与降水', signal())
  expect(repo.papers.status).toBe('excluded')
  expect(repo.repositories.items).toEqual([{ id: 's1', name: 'lab/sst_rainfall' }])
  expect(server.local.mock.calls.map(([action]) => action)).toEqual(['subscriptions'])
  server.local.mockClear()
  const neither = await workspace.discoverLocal('不查论文，也不查 GitHub，只分析海温', signal())
  expect(neither).toMatchObject({ papers: { status: 'excluded' }, repositories: { status: 'excluded' } })
  expect(server.local).not.toHaveBeenCalled()
  expect(server.view().picks).toEqual([])
  expect(server.attempts).toEqual(modules)
})

it.each(modules)('keeps the other grants live when %s fails and serializes competing retries', async name => {
  server.fail.add(name)
  const { workspace } = start()
  await workspace.ready
  expect(workspace.status).toEqual({ ...ready, [name]: 'unavailable' })
  expect([...server.watches.keys()]).toEqual(modules.filter(item => item !== name))
  await Promise.all([workspace.retry(), workspace.retry()])
  expect(server.attempts).toEqual([...modules, name])
  expect(workspace.status).toEqual(ready)
})

it('invalidates only the lost staged source and rejects old paper generations even after reopening', async () => {
  setResearchEnabled('chat', true)
  const workspace = active()!.workspace!
  live.push(workspace)
  await workspace.ready
  const selection: Selection = {
    version: 1, sessionId: 'chat', revision: workspace.paperRevision!, selection: server.view().selection,
    available: [...modules], picks: [{ id: 'study', sourceId: 'study', revision: 'edition' }],
  }
  const repository = { name: 'team/project', subscriptionId: 'sub' }
  expect(stagePapers('chat', selection, true)).toBe(true)
  expect(stageRepository('chat', repository)).toBe(true)
  server.revoke('papers')
  await vi.waitFor(() => expect(active()?.modules?.papers).toBe('unavailable'))
  expect(active()?.picks).toBeUndefined()
  expect(active()?.repository).toEqual(repository)
  await workspace.retry()
  expect(workspace.paperRevision).not.toBe(selection.revision)
  expect(stagePapers('chat', selection, true)).toBe(false)
  expect(stagePapers('chat', { ...selection, revision: workspace.paperRevision! }, true)).toBe(true)
  server.revoke('github')
  await vi.waitFor(() => expect(active()?.modules?.github).toBe('unavailable'))
  expect(active()?.repository).toBeUndefined()
  expect(active()?.picks).toEqual(selection.picks)
  await workspace.retry()
  expect(server.attempts).toEqual([...modules, 'papers', 'github'])
})

it('rebinds only brainstorm after source changes and ignores stale detach requests', async () => {
  const { workspace } = start()
  const first = await workspace.connect(false, vi.fn(), signal())
  expect(first).toBe(workspace.study)
  server.revoke('papers')
  await vi.waitFor(() => expect(workspace.paperRevision).toBeUndefined())
  await workspace.retry()
  const current = await workspace.connect(true, vi.fn(), signal())
  expect(first.client.closed).toBe(true)
  expect(current.selection.papers?.revision).toBe(workspace.paperRevision)
  expect(current.selection.papers?.revision).not.toBe(first.selection.papers?.revision)
  await workspace.detach(first.client, true)
  expect(workspace.study).toBe(current)
  await workspace.detach(current.client, true)
  expect(current.client.closed).toBe(true)
  expect(workspace.study?.client.closed).toBe(false)
  expect(server.attempts).toEqual([...modules, 'papers', 'brainstorm', 'brainstorm'])
})

it('notifies only the owner of the revoked brainstorm generation, never a prior turn after retry', async () => {
  const lost = vi.fn()
  const { workspace } = start()
  await workspace.connect(false, lost, signal())
  server.revoke('brainstorm')
  await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce())
  expect(workspace.study).toBeUndefined()
  await workspace.retry()
  expect(workspace.status).toEqual(ready)
  server.revoke('brainstorm')
  await vi.waitFor(() => expect(workspace.status.brainstorm).toBe('unavailable'))
  expect(lost).toHaveBeenCalledOnce()
})

it('keeps a cancelled refresh recoverable when the old grant was already released', async () => {
  const { workspace } = start()
  const lost = vi.fn()
  await workspace.connect(false, lost, signal())
  const resume = server.pause('brainstorm', false)
  const turn = new AbortController()
  const refresh = workspace.connect(true, vi.fn(), turn.signal)
  await vi.waitFor(() => expect(server.revision.brainstorm).toBe('off'))
  turn.abort()
  resume()
  await expect(refresh).rejects.toMatchObject({ name: 'AbortError' })
  expect(workspace.status).toEqual(ready)
  expect(workspace.study?.client.closed).toBe(false)
  server.revoke('brainstorm')
  await vi.waitFor(() => expect(workspace.status.brainstorm).toBe('unavailable'))
  expect(lost).not.toHaveBeenCalled()
})

it('retires all ready grants before the next workspace for the same chat starts', async () => {
  const { workspace } = start()
  await workspace.ready
  const old = { ...server.revision }
  const next = start(workspace.close()).workspace
  await next.ready
  expect(next.status).toEqual(ready)
  for (const name of modules) expect(server.revision[name]).not.toBe(old[name])
  expect(server.attempts).toEqual([...modules, ...modules])
})

it('neither disables nor borrows another window’s replacement grant during same-chat reactivation', async () => {
  const { workspace } = start()
  await workspace.ready
  server.replace('papers')
  const other = server.revision.papers
  const next = start(workspace.close()).workspace
  await next.ready
  await next.retry()
  expect(server.revision.papers).toBe(other)
  expect(next.paperRevision).toBeUndefined()
  expect(next.status).toEqual({ ...ready, papers: 'unavailable' })
  expect(server.attempts).toEqual([...modules, 'github', 'brainstorm'])
})

it('skips a queued turn cancelled before startup without replacing the default study', async () => {
  const previous = gate()
  const { workspace } = start(previous.wait)
  const turn = new AbortController()
  const result = workspace.connect(true, vi.fn(), turn.signal)
  turn.abort()
  previous.resume()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  const initial = workspace.study
  expect(initial?.client.closed).toBe(false)
  expect(await workspace.connect(false, vi.fn(), signal())).toBe(initial)
  expect(server.attempts).toEqual(modules)
})

it('invalidates immediately on local server replacement without forwarding a chat or retry to the new host', async () => {
  const { workspace, invalidate } = start()
  await workspace.ready
  const calls = vi.mocked(globalThis.fetch).mock.calls.length
  setBaseUrl('http://127.0.0.1:20276')
  expect(invalidate).toHaveBeenCalledOnce()
  expect(workspace.closed).toBe(true)
  await workspace.close()
  await workspace.retry()
  expect(globalThis.fetch).toHaveBeenCalledTimes(calls)
  expect(workspace.study).toBeUndefined()
})

it('does not replay queued shutdown requests on a replacement connection', async () => {
  const { workspace } = start()
  await workspace.ready
  for (const name of modules) server.pause(name, false)
  const closing = workspace.close()
  await vi.waitFor(() => expect(server.events.filter(event => event.startsWith('close '))).toHaveLength(1))
  const calls = vi.mocked(globalThis.fetch).mock.calls.length
  setBaseUrl('http://127.0.0.1:20276')
  server.resume()
  await closing
  expect(globalThis.fetch).toHaveBeenCalledTimes(calls)
})

it.each(modules)('prevents a late %s activation from reviving a closed workspace before the same chat reopens', async name => {
  const resume = server.pause(name)
  const { workspace, updates } = start()
  await vi.waitFor(() => expect(server.events).toContain('open ' + name))
  const before = updates.mock.calls.length
  const closing = workspace.close()
  expect(workspace.close()).toBe(closing)
  const next = start(closing).workspace
  resume()
  await next.ready
  expect(workspace.closed).toBe(true)
  expect(workspace.study).toBeUndefined()
  expect(updates).toHaveBeenCalledTimes(before)
  expect(next.status).toEqual(ready)
  expect(server.attempts).toEqual([...modules.slice(0, modules.indexOf(name) + 1), ...modules])
  await expect(workspace.connect(true, vi.fn(), signal())).rejects.toMatchObject({ name: 'AbortError' })
})
