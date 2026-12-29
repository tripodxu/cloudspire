import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { RunInput, SelectionView } from '@/pages/research/brainstorm/client'
import { resolveResearchSelection } from '../../../../../src/shared/research'
import { clearResearch, confirmFollow, setResearchEnabled, startResearch, useResearchChannel } from './channel'
import type { ResearchRequest } from './intent'
import { ResearchSession } from './run'

const pick = { id: 'selected', revision: 'record', sourceId: 'pdf', sourceRevision: 'file' }
const path = 'D:\\Papers\\study.pdf'
const target = { provider: 'Active', model: 'selected' }
const library = vi.fn()
const repositories = vi.fn()
const list = vi.fn()
const read = vi.fn()
const poll = vi.fn()
const create = vi.fn()
const close = vi.fn()
const events: string[] = []
let lose: () => void
let selection: SelectionView

vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/lib/desktopHost', () => ({
  getDesktopHost: () => ({ files: { listResearchPapers: list, readResearchFile: read } }),
}))
vi.mock('./sources', () => ({
  openAssistantPapers: (...args: unknown[]) => library(...args),
  openAssistantGitHub: (...args: unknown[]) => repositories(...args),
  AssistantSourceError: class extends Error {
    constructor(readonly key: string) { super(key) }
  },
}))
vi.mock('@/pages/research/brainstorm/client', () => ({
  BrainstormClient: class {
    async enable() { events.push('selection'); return selection }
    onSourceLoss(callback: () => void) { lose = callback }
    current() { return true }
    create(input: RunInput) { return create(input) }
    get(id: string) { return poll(id) }
    close() { return close() }
  },
  messageFor: () => 'research.brainstorm.failed',
}))

function turn(fields: Partial<ResearchRequest> = {}) {
  const request: ResearchRequest = {
    type: 'local', papers: [{ path }], repositories: [], question: '', folders: [], materials: [], samples: [],
    innovate: true, confirmFollow: false, localOnly: false, sync: false, reuse: false, ...fields,
  }
  return { request, target, language: 'zh' as const }
}
const active = () => useResearchChannel.getState().active
const done = () => vi.waitFor(() => expect(active()?.busy).toBe(false))

beforeEach(() => {
  events.length = 0
  selection = {
    version: 1, sessionId: 'chat', revision: 'grant', available: [], recent: [],
    selection: resolveResearchSelection({ version: 1, papers: true, github: true, brainstorm: true }),
    papers: { revision: 'chosen', expectedPicks: [{ ...pick }] },
    github: { revision: 'repos', epoch: 'now', subscriptions: [
      { id: 'chosen', label: 'org/x', private: false }, { id: 'other', label: 'org/y', private: true },
    ] },
    model: { id: 'bound', label: 'Active · selected · localhost' },
  }
  library.mockImplementation(async () => {
    events.push('papers')
    return { picks: [pick], titles: ['Paper'], readable: 1, close: async () => { events.push('release papers') } }
  })
  repositories.mockImplementation(async () => {
    events.push('github')
    return { ids: ['chosen'], names: ['org/x'], inserted: 1, publicOnly: true, incomplete: false, close: async () => { events.push('release github') } }
  })
  create.mockImplementation(async () => {
    events.push('create')
    return { status: 'completed', runId: 'result' }
  })
  close.mockImplementation(async () => { events.push('release study') })
})
afterEach(async () => {
  const worker = active()?.worker
  if (active()) clearResearch(active()!.sessionId)
  await worker?.close()
  vi.resetAllMocks()
})

test('a folder and a repository are resolved before selection, then a question reuses only the selected versions', async () => {
  list.mockResolvedValue([path, 'D:\\Papers\\other.pdf'])
  const first = turn({ folders: ['D:\\Papers'], repositories: ['org/x'], sync: true, confirmFollow: true })
  expect(startResearch('chat', first)).toBe(true)
  expect(active()?.busy).toBe(false)
  expect(list).not.toHaveBeenCalled()
  confirmFollow('chat')
  expect(startResearch('chat', first)).toBe(false)
  await done()
  expect(events).toEqual(['papers', 'github', 'selection', 'create'])
  expect(library.mock.calls[0]![1]).toEqual([{ path }, { path: 'D:\\Papers\\other.pdf' }])
  expect(create.mock.calls[0]![0]).toMatchObject({
    question: 'research.assistant.mixedQuestion', paperOverview: true, githubOverview: true, materials: [],
    chosen: { papers: selection.papers, github: { sourceIds: ['chosen'] }, online: false },
    budget: { calls: 2, concurrency: 1 }, model: { id: 'bound', allowPrivate: false, kinds: ['paper', 'github'] },
  })
  expect(JSON.stringify(create.mock.calls[0]![0])).not.toContain('study.pdf')
  expect(startResearch('chat', turn({ papers: [], reuse: true, question: 'Which controls?' }))).toBe(true)
  await done()
  expect(create.mock.calls[1]![0].question).toBe('Which controls?')
  expect(library).toHaveBeenCalledTimes(1)
  expect(repositories).toHaveBeenCalledTimes(1)
  const worker = active()!.worker!
  lose()
  await worker.close()
  expect(active()?.enabled).toBe(false)
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(events.slice(-3)).toEqual(['release study', 'release github', 'release papers'])
  expect(startResearch('chat', turn({ reuse: true }))).toBe(false)
})

test('switch off imports only, local-only intent survives subsequent study questions', async () => {
  startResearch('chat', turn({ innovate: false, localOnly: true }))
  await done()
  expect(events).toEqual(['papers'])
  expect(active()?.progress?.loaded?.readable).toBe(1)
  setResearchEnabled('chat', true)
  startResearch('chat', turn({ reuse: true, papers: [], question: 'What is uncertain?' }))
  await done()
  expect(create.mock.calls[0]![0].model).toBeUndefined()
  expect(create.mock.calls[0]![0].budget.calls).toBe(0)
  setResearchEnabled('chat', false)
  expect(active()).toBeUndefined()
})

test('a local-only follow-up also protects the rest of that selection', async () => {
  startResearch('chat', turn())
  await done()
  expect(create.mock.calls[0]![0].model.id).toBe('bound')
  for (const localOnly of [true, false]) {
    startResearch('chat', turn({ reuse: true, papers: [], localOnly, question: 'Recheck the source' }))
    await done()
    expect(create.mock.calls.at(-1)![0].budget.calls).toBe(0)
  }
})

test.each(['paper', 'private', 'target', 'session'] as const)('stops on a changed %s before a study is created', async kind => {
  if (kind === 'paper') selection.papers!.expectedPicks[0]!.sourceRevision = 'replacement'
  if (kind === 'private') selection.github!.subscriptions[0]!.private = true
  if (kind === 'target') selection.model!.label = 'Active · selected-somewhere-else · localhost'
  if (kind === 'session') selection.sessionId = 'foreign'
  startResearch('chat', turn({ repositories: ['org/x'] }))
  await done()
  expect(active()?.progress?.error).toBe(kind === 'target' ? 'research.assistant.modelChanged' : 'research.brainstorm.changed')
  expect(active()?.worker).toBeUndefined()
  expect(create).not.toHaveBeenCalled()
})

test('clearing a running session cannot resurrect an old answer or forward it to a new tab', async () => {
  let finish!: (value: unknown) => void
  create.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  startResearch('chat', turn())
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  const worker = active()?.worker
  setResearchEnabled('next', true)
  expect(worker?.closed).toBe(true)
  finish({ status: 'completed', runId: 'stale' })
  await worker?.close()
  expect(active()).toEqual({ sessionId: 'next', enabled: true })
  expect(startResearch('next', turn({ reuse: true }))).toBe(false)
})

test('two samples keep their own results while a local job is pending, even with an active model', async () => {
  const samples = ['D:\\data\\alpha.csv', 'D:\\data\\beta.csv']
  selection.localTrialVersion = 1
  read.mockImplementation(async (file: string) => ({
    name: file.split('\\').pop(),
    data: btoa('end_time,amount_mm\n2021-07-20T12:00Z,2'),
  }))
  create.mockResolvedValueOnce({ status: 'running', runId: 'first' })
    .mockResolvedValueOnce({ status: 'completed', runId: 'second' })
  poll.mockResolvedValueOnce({ status: 'completed', runId: 'first' })
  startResearch('chat', turn({ papers: [], samples, question: '按 50 mm 比较，截至 2021-07-20T12:00Z' }))
  await vi.waitFor(() => expect(active()?.busy).toBe(false), { timeout: 3000 })
  expect(poll.mock.calls).toEqual([['first']])
  expect(create.mock.calls.map(([input]) => input.budget.calls)).toEqual([0, 0])
  expect(create.mock.calls.every(([input]) => !input.model && input.chosen.online === false)).toBe(true)
  expect(active()?.progress).toMatchObject({
    stage: 'ready',
    runs: [
      { label: 'alpha.csv', view: { runId: 'first', status: 'completed' } },
      { label: 'beta.csv', view: { runId: 'second', status: 'completed' } },
    ],
  })
  expect(active()?.worker?.reusable).toBe(false)
  expect(library).not.toHaveBeenCalled()
})

test('stopping a pending study releases the selection and prevents later polls', async () => {
  create.mockResolvedValueOnce({ status: 'running', runId: 'waiting' })
  const worker = new ResearchSession('chat', vi.fn())
  const pending = worker.run(turn().request, 'zh', target, value => {
    if (value.runs[0]?.view.status === 'running') void worker.close()
  })
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await worker.close()
  expect(poll).not.toHaveBeenCalled()
  expect(events.slice(-2)).toEqual(['release study', 'release papers'])
})

test('an empty folder or a scan without searchable text never triggers a proposal', async () => {
  list.mockResolvedValueOnce([])
  startResearch('chat', turn({ papers: [], folders: ['D:\\Papers'] }))
  await done()
  expect(active()?.progress?.error).toBe('research.assistant.emptyFolder')
  expect(library).not.toHaveBeenCalled()

  library.mockResolvedValueOnce({ readable: 0, titles: ['Scan'], picks: [], close: vi.fn() })
  startResearch('chat', turn())
  await done()
  expect(active()?.progress).toMatchObject({
    error: 'research.assistant.noText', loaded: { titles: ['Scan'], readable: 0 },
  })
  expect(create).not.toHaveBeenCalled()
})

test('stopping while resolving a folder prevents any late file import', async () => {
  let finish!: (paths: string[]) => void
  list.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const worker = new ResearchSession('chat', vi.fn())
  const pending = worker.run(turn({ folders: ['D:\\Papers'] }).request, 'zh', target, vi.fn())
  await worker.close()
  finish([path])
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(library).not.toHaveBeenCalled()
})
