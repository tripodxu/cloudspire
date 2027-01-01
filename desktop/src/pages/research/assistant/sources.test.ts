import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import '@/components/research/library/abortSignalAny.testHelpers'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { setActiveServerMode } from '@/lib/serverModeState'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { openAssistantGitHub, openAssistantPapers } from './sources'
import { GitHubClient } from '@/pages/research/github/client'

const base = 'http://127.0.0.1:20164'
const localMode = useServerConnectionStore.getState().activeMode
const input = { path: 'C:\\Studies\\same.pdf' }
const data = btoa('%PDF-1.4\nResearch attachment')
const fingerprint = createHash('sha256').update(atob(data)).digest('hex')
const readResearchFile = vi.fn(async (_path: string) => ({ name: 'same.pdf', data }))
const readResearchPaper = vi.fn()
const access = {
  epoch: 'anonymous', mode: 'offline', host: 'github.com',
  preferences: { auto: 'off', notify: 'off' },
}
const sub = {
  id: 'tracked', active: true, frozen: false, target: { kind: 'repository', value: 'org/rain' },
  repo: 'org/rain', gaps: [], lastSuccess: 100,
}
const file = {
  sourceId: 'pdf', revision: 'pages', name: 'same.pdf', fingerprint,
  storage: 'managed', quality: 'text', count: 8, revoked: false,
}
const edition = {
  id: 'paper', revision: 'edition', citation: { title: 'Paper' },
  attachments: [{ ...file, fingerprint: 'other', sourceId: 'older' }, file],
}
const receipt = { id: 'paper', revision: 'edition', sourceId: 'pdf', outcome: 'unchanged' }
const imported = {
  id: 'parse', total: 1, status: 'completed', results: [{ index: 0, items: [receipt] }],
}
const pick = { id: 'paper', revision: 'edition', sourceId: 'pdf', sourceRevision: 'pages' }

function selection(module: 'papers' | 'github', enabled: boolean) {
  return {
    version: 1, sessionId: 'chat', revision: enabled ? 'all-open' : 'all-off',
    moduleRevisions: {
      memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: 'off',
      [module]: enabled ? 'grant' : 'off',
    },
    available: [module], picks: [], access: enabled && module === 'github' ? access : undefined,
    selection: {
      version: 1, memory: 'standard', insights: false, papers: false, github: false, brainstorm: false,
      [module]: enabled,
    },
  }
}

type Call = { route: string; body: Record<string, unknown> | undefined; epoch: string | null }
function serve(module: 'papers' | 'github', reply: (call: Call) => unknown, release?: Promise<void>) {
  let watch!: ReadableStreamDefaultController<Uint8Array>
  const calls: Call[] = []
  const releases: unknown[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(base)
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer local-test')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (url.pathname.endsWith('/selection/chat')) {
      const enabled = body?.value === true
      if (body?.value === false) {
        releases.push(body)
        await release
      }
      return Response.json(selection(module, enabled))
    }
    expect(url.searchParams.get('revision')).toBe('grant')
    if (url.pathname.endsWith('/watch')) {
      expect(url.searchParams.get('module')).toBe(module)
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          watch = controller
          watch.enqueue(module === 'papers' ? new Uint8Array([1]) : new TextEncoder().encode('{"type":"ready"}\n'))
        },
      }))
    }
    expect(url.searchParams.get('sessionId')).toBe('chat')
    const route = url.pathname.replace('/api/research/' + module + '/', '')
    const call = { route, body, epoch: url.searchParams.get('epoch') }
    calls.push(call)
    const result = await reply(call)
    if (result === undefined) throw new Error('Unexpected route ' + route)
    return Response.json(result)
  })
  return { calls, releases, fetch, disconnect: () => watch.close() }
}

beforeEach(() => {
  setBaseUrl(base)
  setAuthToken('local-test')
  setActiveServerMode('local')
  useServerConnectionStore.setState({ activeMode: 'local', switching: false })
  vi.stubGlobal('crypto', webcrypto)
  window.desktopHost = {
    ...browserHost, isDesktop: true, kind: 'electron',
    files: { ...browserHost.files, readResearchFile, readResearchPaper },
  }
})
afterEach(() => {
  setBaseUrl(getDefaultBaseUrl())
  setAuthToken(null)
  useServerConnectionStore.setState({ activeMode: localMode })
  setActiveServerMode('local')
  Reflect.deleteProperty(window, 'desktopHost')
  readResearchFile.mockClear()
  readResearchPaper.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('uses the scanned version when reading or rechecking a folder paper and never opens a new file by name', async () => {
  const version = 'd'.repeat(64)
  const scoped = { ...input, resource: { directory: 'C:\\Studies', name: 'same.pdf', version } }
  readResearchPaper.mockResolvedValueOnce({ name: 'same.pdf', data }).mockResolvedValue(null)
  const { calls } = serve('papers', ({ route, body }) => {
    if (route === 'import') return { items: [receipt] }
    if (route === 'paper') return edition
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
  })
  const result = await openAssistantPapers('chat', [scoped], new AbortController().signal, vi.fn())
  expect(readResearchPaper).toHaveBeenCalledExactlyOnceWith('C:\\Studies', 'same.pdf', version)
  expect(JSON.stringify(calls)).not.toContain(version)
  await expect(result.verifyOriginals()).rejects.toMatchObject({ key: 'research.brainstorm.changed' })
  await result.close()
  expect(readResearchFile).not.toHaveBeenCalled()
})

it('withdraws a figure lookup if the local PDF changed while its managed copy stayed readable', async () => {
  const { calls } = serve('papers', ({ route, body }) => {
    if (route === 'import') return { items: [receipt] }
    if (route === 'paper') return edition
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
    if (route === 'figures') {
      expect(body).toEqual({ expectedPicks: [pick], sourceIds: ['pdf'], queries: ['Table 2'], limit: 20 })
      readResearchFile.mockResolvedValueOnce({ name: 'same.pdf', data: btoa('different file') })
      return {
        figures: [], coverage: [{ sourceId: 'pdf', matched: 0, status: 'text' }],
        incomplete: false, imageRead: false, rawDataRead: false,
      }
    }
  })
  const source = await openAssistantPapers('chat', [input], new AbortController().signal, vi.fn())
  try {
    await expect(source.readFigures(['Table 2'])).rejects.toMatchObject({ key: 'research.brainstorm.changed' })
    expect(calls.some(c => c.route === 'chat')).toBe(false)
  } finally {
    await source.close()
  }
})

it('reads the staged edition without importing, reselecting or opening another attachment', async () => {
  const { calls } = serve('papers', ({ route, body }) => {
    if (route === 'review') {
      expect(body).toEqual({ expectedPicks: [pick] })
      return { ok: true }
    }
    if (route === 'paper') return edition
  })
  const source = await openAssistantPapers('chat', [], new AbortController().signal, vi.fn(), [pick])
  expect(source.versions).toEqual([fingerprint])
  expect(source.picks).toEqual([pick])
  expect(calls.map(call => call.route)).toEqual(['review', 'paper', 'review'])
  expect(readResearchFile).not.toHaveBeenCalled()
  await source.close()
})

it('rejects a staged file that was replaced or revoked after leaving the library', async () => {
  const { calls } = serve('papers', ({ route }) => route === 'paper'
    ? { ...edition, attachments: [{ ...file, revoked: true }] } : { ok: true })
  await expect(openAssistantPapers('chat', [], new AbortController().signal, vi.fn(), [pick])).rejects.toThrow()
  expect(calls.map(call => call.route)).toEqual(['review', 'paper'])
})

it('imports sequentially, chooses the exact PDF and keeps an identifier-only edition metadata-only', async () => {
  const details = { ...edition, id: 'doi', citation: { doi: '10.5194/example' } }
  const { calls, releases } = serve('papers', ({ route, body }) => {
    if (route === 'import' && body?.pdf) return { ...imported, status: 'running', results: [] }
    if (route === 'jobs/parse') return imported
    if (route === 'import') return { items: [{ id: 'doi', revision: 'edition', outcome: 'unchanged' }] }
    if (route === 'paper') return edition
    if (route === 'doi') return details
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
  })
  const lost = vi.fn()
  const result = await openAssistantPapers('chat', [input, { identifier: 'https://doi.org/10.5194/EXAMPLE' }],
    new AbortController().signal, lost)
  expect(calls.map(c => c.route)).toEqual(['import', 'jobs/parse', 'import', 'paper', 'doi', 'choose'])
  expect(calls[0]!.body).toEqual({
    requestId: expect.any(String), pdf: { name: 'same.pdf', data, storage: 'managed' },
  })
  expect(calls[2]!.body).toEqual({ requestId: expect.any(String), format: 'identifier', input: '10.5194/example' })
  expect(result.picks).toEqual([pick, { id: 'doi', revision: 'edition', sourceId: 'doi' }])
  expect(result.versions).toEqual([fingerprint, undefined])
  expect(result.readable).toBe(1)
  expect(result.titles).toEqual(['Paper', '10.5194/example'])
  expect(calls.at(-1)?.body?.picks).toEqual(result.picks)
  await Promise.all([result.close(), result.close()])
  expect(releases).toEqual([{ requestId: expect.any(String), module: 'papers', expectedRevision: 'all-open', value: false }])
  expect(lost).not.toHaveBeenCalled()
})

it('searches only selected original text, resolves the passage once and refuses stale or unavailable searches', async () => {
  const ref = { kind: 'paper', version: 1, sourceId: 'pdf', revision: 'pages', scopeId: 'local',
    unitId: 'para', start: 0, end: 10, digest: 'c'.repeat(64) }
  let refs = [ref], status = 'ok', section = 'results'
  const { calls } = serve('papers', ({ route, body }) => {
    if (route === 'import') return { items: [receipt] }
    if (route === 'paper') return edition
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
    if (route === 'review') return [{ sourceId: 'pdf' }]
    if (route === 'search') {
      expect(body?.sourceIds).toEqual(['pdf'])
      return { status, page: { refs, incomplete: false } }
    }
    if (route === 'locate') {
      expect(body).toEqual({ refs })
      return { status: 'verified', records: [{ status: 'verified', ref, quote: 'Dry spells',
        anchor: { page: 14, paragraph: 3, section, method: 'text' } }] }
    }
  })
  const result = await openAssistantPapers('chat', [input], new AbortController().signal, vi.fn())
  const terms = ['dry spells', 'spells']
  const reading = await result.readEvidence(terms)
  expect(calls.slice(-5).map(c => c.route)).toEqual(['review', 'search', 'search', 'locate', 'review'])
  expect(reading.papers[0]?.items).toMatchObject([{ text: 'Dry spells', page: 14, paragraph: 3 }])
  expect(reading.queries).toEqual(terms)
  section = 'references'
  expect(await result.readEvidence(terms)).toMatchObject({ incomplete: false, papers: [{ items: [] }] })
  refs = []
  expect(await result.readEvidence(terms)).toMatchObject({ queries: terms, incomplete: false, papers: [{ items: [] }] })
  expect(await result.readEvidence([])).toMatchObject({ queries: [], incomplete: true })
  const missing = await result.readEvidence([...terms, 'observations', 'pressure', 'not searched'])
  expect(missing.queries).toEqual([...terms, 'observations', 'pressure'])
  expect(missing.incomplete).toBe(true)
  expect(missing.papers[0]?.items).toEqual([])
  refs = [{ ...ref, revision: 'stale' }]
  await expect(result.readEvidence(terms)).rejects.toThrow()
  refs = [ref]
  status = 'unavailable'
  await expect(result.readEvidence(terms)).rejects.toThrow()
  expect(calls.some(c => c.route === 'overview' || c.route === 'chat')).toBe(false)
  await result.close()
})

it('reads only original passages in the selected revision and suppresses stale or reordered evidence', async () => {
  const ref = { kind: 'paper', version: 1, sourceId: 'pdf', revision: 'pages', scopeId: 'local',
    unitId: 'para', start: 0, end: 10, digest: 'c'.repeat(64) }
  const hit = { status: 'verified', ref, quote: 'Dry spells', anchor: { page: 8, paragraph: 3, section: 'results', method: 'text' } }
  let refs = [ref], records = [hit]
  const { calls } = serve('papers', ({ route, body }) => {
    if (route === 'import') return { items: [receipt] }
    if (route === 'paper') return edition
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
    if (route === 'overview') {
      expect(body).toEqual({ expectedPicks: [pick] })
      return { refs, incomplete: false }
    }
    if (route === 'locate') {
      expect(body).toEqual({ refs })
      return { status: 'verified', records }
    }
    if (route === 'review') return [{ sourceId: 'pdf' }]
  })
  const result = await openAssistantPapers('chat', [input], new AbortController().signal, vi.fn())
  const reading = await result.readEvidence()
  expect(reading).toEqual({ incomplete: false, papers: [{ title: 'Paper', items: [{
    text: 'Dry spells', section: 'results', page: 8, paragraph: 3, ocr: false,
  }] }] })
  expect(JSON.stringify(reading)).not.toContain(ref.digest)
  expect(calls.some(c => c.route === 'chat')).toBe(false)
  const count = calls.length
  expect(result.versions).toEqual([fingerprint])
  await result.verifyOriginals()
  readResearchFile.mockResolvedValueOnce({ name: 'same.pdf', data: btoa('different file') })
  await expect(result.verifyOriginals()).rejects.toMatchObject({ key: 'research.brainstorm.changed' })
  expect(calls).toHaveLength(count)
  for (const change of [{ sourceId: 'other' }, { revision: 'newer' }, { kind: 'github' }]) {
    refs = [{ ...ref, ...change }]
    await expect(result.readEvidence()).rejects.toThrow()
    expect(calls.at(-1)?.route).toBe('overview')
  }
  refs = [ref, { ...ref, unitId: 'later', digest: 'b'.repeat(64) }]
  await expect(result.readEvidence()).rejects.toThrow()
  records = [{ ...hit, ref: refs[1]! }, hit]
  await expect(result.readEvidence()).rejects.toThrow()
  records = [hit, { ...hit, ref: refs[1]!, quote: 'Short' }]
  await expect(result.readEvidence()).rejects.toThrow()
  await result.close()
  await expect(result.readEvidence()).rejects.toThrow()
})

it.each([
  ['changed fingerprint', { ...file, fingerprint: 'other' }],
  ['revoked source', { ...file, revoked: true }],
  ['same name, different source', { ...file, sourceId: 'something-else' }],
])('refuses %s before sharing a local file', async (_label, changed) => {
  const { calls, releases } = serve('papers', ({ route }) => route === 'import'
    ? imported : { ...edition, attachments: [changed] })
  await expect(openAssistantPapers('chat', [input], new AbortController().signal, vi.fn()))
    .rejects.toMatchObject({ key: 'research.library.changed' })
  expect(calls.map(c => c.route)).toEqual(['import', 'paper'])
  expect(releases).toHaveLength(1)
})

it('does not authorize text from a scan and notifies its owner on watch loss', async () => {
  const { disconnect, releases } = serve('papers', ({ route, body }) => {
    if (route === 'import') return imported
    if (route === 'paper') return { ...edition, attachments: [{ ...file, count: 0, quality: 'scan' }] }
    if (route === 'choose') return { ...selection('papers', true), revision: 'grant', picks: body?.picks }
  })
  const lost = vi.fn()
  const result = await openAssistantPapers('chat', [input], new AbortController().signal, lost)
  expect(result.readable).toBe(0)
  expect(result.picks).toEqual([{ id: 'paper', revision: 'edition', sourceId: 'paper' }])
  disconnect()
  await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce())
  await result.close()
  expect(releases).toHaveLength(1)
})

it('stops before an import if the user cancels while the native file chooser is reading', async () => {
  const { calls, releases } = serve('papers', () => undefined)
  const controller = new AbortController()
  readResearchFile.mockImplementationOnce(async () => {
    controller.abort()
    return { name: 'same.pdf', data }
  })
  const lost = vi.fn()
  await expect(openAssistantPapers('chat', [input], controller.signal, lost)).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toEqual([])
  expect(releases).toHaveLength(1)
  expect(lost).not.toHaveBeenCalled()
})

it.each([true, false])('an explicitly local question only queries existing cached repositories (present=%s)', async present => {
  const { calls } = serve('github', () => ({ subscriptions: [
    { ...sub, id: 'paused', active: false },
    { ...sub, id: 'other', target: { kind: 'branch', value: 'org/rain' } },
    ...(present ? [sub] : []),
  ] }))
  const open = openAssistantGitHub('chat', ['Org/Rain'], false, new AbortController().signal, vi.fn(), { cacheOnly: true })
  if (present) {
    const result = await open
    expect(result.ids).toEqual([sub.id])
    await result.close()
  } else await expect(open).rejects.toMatchObject({ key: 'research.workspace.noCache' })
  expect(calls.map(call => [call.route, call.body])).toEqual([['subscriptions', undefined]])
})

it('uses only the active public subscription passed from the watchlist, with no follow or sync mutation', async () => {
  const { calls } = serve('github', () => ({ subscriptions: [{ ...sub, id: 'other' }, sub] }))
  const result = await openAssistantGitHub('chat', ['Org/Rain'], false, new AbortController().signal, vi.fn(), { subscriptionId: sub.id })
  expect(result.ids).toEqual([sub.id])
  expect(calls.map(call => [call.route, call.body])).toEqual([['subscriptions', undefined]])
  await result.close()
})

it.each([{ active: false }, { frozen: true }, { lastSuccess: null }, { repo: 'org/changed' }, { id: 'new' }])(
  'rejects a changed watchlist item %j instead of silently following it again', async fields => {
    const { calls } = serve('github', () => ({ subscriptions: [{ ...sub, ...fields }] }))
    await expect(openAssistantGitHub('chat', ['org/rain'], false, new AbortController().signal, vi.fn(), { subscriptionId: sub.id }))
      .rejects.toThrow()
    expect(calls.map(call => [call.route, call.body])).toEqual([['subscriptions', undefined]])
  },
)

it('keeps following offline, ignores unrelated subscriptions and awaits the exact grant release', async () => {
  let confirm!: () => void
  const pending = new Promise<void>(resolve => { confirm = resolve })
  const { calls, releases } = serve('github', ({ body }) => body
    ? { id: sub.id } : { subscriptions: [{ ...sub, id: 'other' }, { ...sub, lastSuccess: null }] }, pending)
  const lost = vi.fn()
  const result = await openAssistantGitHub('chat', ['Org/Rain', 'org/rain'], false, new AbortController().signal, lost)
  expect(result).toMatchObject({ ids: ['tracked'], incomplete: true, publicOnly: true })
  expect(calls.map(c => c.route)).toEqual(['subscriptions', 'subscriptions'])
  expect(calls[0]?.body).toEqual({ requestId: expect.any(String), change: { action: 'follow', target: sub.target } })
  let closed = false
  const first = result.close()
  expect(result.close()).toBe(first)
  void first.then(() => { closed = true })
  await Promise.resolve()
  expect(closed).toBe(false)
  confirm()
  await first
  expect(closed).toBe(true)
  expect(releases).toHaveLength(1)
  expect(lost).not.toHaveBeenCalled()
})

it('syncs only confirmed public targets, checks the job and refreshes the scoped view after the epoch changes', async () => {
  const frozen = { ...sub, id: 'blocked', frozen: true, target: { kind: 'repository', value: 'org/blocked' } }
  let id: unknown
  const { calls, disconnect, releases } = serve('github', ({ route, body }) => {
    if (route === 'subscriptions' && body) return { id: id ? frozen.id : (id = sub.id) }
    if (route === 'subscriptions') return { subscriptions: [sub, frozen, { ...sub, id: 'unrelated' }] }
    if (route === 'access') return { ...access, mode: 'public', epoch: 'live' }
    if (route === 'sync') {
      id = body?.requestId
      return { id, status: 'running', total: 0, reports: [] }
    }
    if (route === 'jobs/' + id) {
      return { id, status: 'done', total: 1, reports: [{ subscriptionId: sub.id, inserted: 7, complete: false, gaps: ['rate'] }] }
    }
  })
  const lost = vi.fn()
  const result = await openAssistantGitHub('chat', ['org/rain', 'org/blocked'], true, new AbortController().signal, lost)
  expect(result).toMatchObject({ ids: ['tracked'], incomplete: true, publicOnly: true })
  expect(result).toMatchObject({ names: ['org/rain'], inserted: 7 })
  expect(calls.filter(c => c.route === 'access').map(c => c.body))
    .toEqual([{ requestId: expect.any(String), mode: 'public', host: 'github.com' }])
  expect(calls.filter(c => c.route === 'sync')).toEqual([
    { route: 'sync', epoch: 'live', body: { requestId: id, subscriptionId: sub.id } },
  ])
  expect(calls.at(-1)).toEqual({ route: 'subscriptions', epoch: 'live', body: undefined })
  disconnect()
  await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce())
  await result.close()
  expect(releases).toHaveLength(1)
})

it('rejects an unexpected private connection before any sync', async () => {
  const { calls, releases } = serve('github', ({ route, body }) => {
    if (route === 'access') return { ...access, mode: 'private', epoch: 'wrong' }
    return body ? { id: sub.id } : { subscriptions: [sub] }
  })
  await expect(openAssistantGitHub('chat', ['org/rain'], true, new AbortController().signal, vi.fn()))
    .rejects.toMatchObject({ key: 'research.github.revoked' })
  expect(calls.map(c => c.route)).not.toContain('sync')
  expect(releases).toHaveLength(1)
})

it('uses the already authorized public partition without changing its preferences or following private targets', async () => {
  const { calls, releases } = serve('github', ({ route, body }) => {
    if (route === 'access') return { ...access, mode: body?.mode, epoch: String(body?.mode) }
    if (route === 'subscriptions') return body ? { id: sub.id } : { subscriptions: [sub] }
    if (route === 'sync') return { id: body?.requestId, status: 'done', total: 1,
      reports: [{ subscriptionId: sub.id, inserted: 2, complete: true, gaps: [] }] }
  })
  const existing = new GitHubClient('chat', vi.fn())
  await existing.enable()
  await existing.configure('access', { mode: 'public', host: 'github.com' })
  const lost = vi.fn()
  const user = await openAssistantGitHub('chat', ['org/rain'], true, new AbortController().signal, lost)
  expect(calls.filter(c => c.route === 'access')).toHaveLength(1)
  expect(calls.find(c => c.route === 'sync')?.epoch).toBe('public')
  expect(user.inserted).toBe(2)
  await existing.configure('access', { mode: 'private', host: 'github.com' })
  expect(lost).toHaveBeenCalledOnce()
  await user.close()
  const count = calls.length
  await expect(openAssistantGitHub('chat', ['org/rain'], false, new AbortController().signal, lost))
    .rejects.toMatchObject({ key: 'research.github.revoked' })
  expect(calls).toHaveLength(count)
  expect(releases).toHaveLength(0)
  await existing.close()
  expect(releases).toHaveLength(1)
})

it('does not start a local source grant or read a file against a remote profile', async () => {
  const { fetch } = serve('papers', () => undefined)
  setActiveServerMode('remote')
  useServerConnectionStore.setState({ activeMode: 'remote' })
  const signal = new AbortController().signal
  await expect(openAssistantPapers('chat', [input], signal, vi.fn())).rejects.toMatchObject({ key: 'research.library.unauthorized' })
  await expect(openAssistantGitHub('chat', ['org/rain'], true, signal, vi.fn())).rejects.toMatchObject({ name: 'AssistantSourceError' })
  expect(readResearchFile).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})
