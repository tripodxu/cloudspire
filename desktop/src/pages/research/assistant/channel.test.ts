import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { RunInput, SelectionView } from '@/pages/research/brainstorm/client'
import { resolveResearchSelection } from '../../../../../src/shared/research'
import { clearResearch, confirmFollow, rememberTree, setResearchEnabled, startResearch, updateResearchReview, useResearchChannel } from './channel'
import { planResearch, type ResearchRequest } from './intent'
import { ResearchSession } from './run'

const pick = { id: 'selected', revision: 'record', sourceId: 'pdf', sourceRevision: 'file' }
const path = 'D:\\Papers\\study.pdf'
const target = { provider: 'Active', model: 'selected' }
const library = vi.fn()
const repositories = vi.fn()
const list = vi.fn()
const listData = vi.fn()
const discover = vi.fn()
const preview = vi.fn()
const read = vi.fn()
const readHeader = vi.fn()
const inspect = vi.fn()
const poll = vi.fn()
const create = vi.fn()
const close = vi.fn()
const open = vi.fn()
const events: string[] = []
let lose: (event?: { kind: 'github' | 'paper' | 'run'; sourceId?: string; runs: string[] }) => void
let selection: SelectionView

vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/lib/desktopHost', () => ({
  getDesktopHost: () => ({ files: {
    listResearchResources: discover.getMockImplementation() ? discover : undefined,
    readResearchResource: preview,
    listResearchPapers: list, listResearchData: listData, readResearchFile: read, readResearchTableHeader: readHeader, inspectResearchDataset: inspect,
  }, shell: { open } }),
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
  vi.stubGlobal('crypto', webcrypto)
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
    return { status: 'completed', runId: 'result', revision: 1 }
  })
  close.mockImplementation(async () => { events.push('release study') })
})
afterEach(async () => {
  const worker = active()?.worker
  if (active()) clearResearch(active()!.sessionId)
  await worker?.close()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function scopedFolder(question: string) {
  discover.mockResolvedValue({
    resources: [
      { name: 'src/data.py', kind: 'code', title: 'rainfall', size: 91, version: 'a'.repeat(64) },
      { name: 'docs/paper.pdf', kind: 'paper', title: 'Rainfall bias', size: 205, version: 'b'.repeat(64) },
      { name: 'drafts/Memo.md', kind: 'note', title: 'Schedules', size: 42, version: 'c'.repeat(64) },
    ],
    coverage: { directories: 4, candidates: 3, scanned: 6, skipped: 0, truncated: false },
  })
  return turn({ question, folderScope: 'auto', folders: ['D:\\Papers'], papers: [], localOnly: true })
}

test('the same input reads cited figures locally and never hands ambiguous images to a generic study', async () => {
  const figures = { items: [], files: 1, checked: 1, incomplete: false }
  const readFigures = vi.fn().mockResolvedValue(figures)
  const verifyOriginals = vi.fn().mockResolvedValue(undefined)
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readFigures, verifyOriginals, close: vi.fn() })
  const first = turn({ question: '请核对论文的图 3（b）和表 2 中的单位', localOnly: true })
  expect(startResearch('chat', first)).toBe(true)
  await done()
  expect(readFigures).toHaveBeenCalledWith(['Figure 3b', 'Table 2'])
  expect(active()?.progress?.figures).toEqual(figures)
  expect(active()?.worker?.restricted).toBe(true)
  expect(startResearch('chat', turn({ reuse: true, papers: [], question: 'Now check Figure B1.' }))).toBe(true)
  await done()
  expect(readFigures).toHaveBeenLastCalledWith(['Figure B1'])
  expect(library).toHaveBeenCalledTimes(1)
  expect(active()?.worker?.restricted).toBe(true)
  expect(create).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
})

function figureTurn(question: string) {
  const request = planResearch({ text: question + '\n"' + path + '"', enabled: true, workDir: '', attachments: [], reuse: false })
  if (request?.type !== 'local') throw Error('Lost the selected paper')
  const figures = { items: [], files: 1, checked: 1, incomplete: false }
  const readFigures = vi.fn().mockResolvedValue(figures)
  const passages = { papers: [{ title: 'Paper', items: [{ text: 'storm surge', page: 4, paragraph: 2 }] }], incomplete: false }
  const readEvidence = vi.fn().mockResolvedValue(passages)
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readFigures, readEvidence, close: vi.fn() })
  expect(startResearch('chat', turn(request))).toBe(true)
  return { figures, readFigures, passages, readEvidence }
}

test.each([
  ['根据论文图 2 分析原因，提出替代解释并给出检验方案。', 'Figure 2'],
  ['Please verify Table 2, then generate an evidence-based research report.', 'Table 2'],
  ['请基于表 3 复现论文中的统计检验。', 'Table 3'],
  ['Read Figure 1, then propose a testable hypothesis.', 'Figure 1'],
  ['Read Table 4 and verify the authors’ hypothesis.', 'Table 4'],
  ['先读图 2，再比较三个情景的差异，给我一个统计检验。', 'Figure 2'],
  ['读取图 2 并识别需要验证的假设。', 'Figure 2'],
  ['Read Figure 2, then validate the hypothesis.', 'Figure 2'],
])('a compound figure question preserves the additional study and its budget (%s)', async (question, label) => {
  const { figures, readFigures } = figureTurn(question)
  await done()
  expect(readFigures).toHaveBeenCalledExactlyOnceWith([label])
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]![0]).toMatchObject({
    question, paperOverview: true, chosen: { online: false, papers: selection.papers },
    budget: { calls: 2, tokens: 65536 }, model: { id: 'bound', kinds: ['paper'] },
  })
  expect(active()?.progress).toMatchObject({ stage: 'ready', figures, runs: [{ view: { runId: 'result' } }] })
})

test('a directed local passage lookup and a figure request both survive without model traffic', async () => {
  const { figures, readFigures, passages, readEvidence } = figureTurn('仅本机，检索论文中“storm surge”的证据，再看图 2。')
  await done()
  expect(readFigures).toHaveBeenCalledExactlyOnceWith(['Figure 2'])
  expect(readEvidence).toHaveBeenCalledExactlyOnceWith(['storm surge'])
  expect(active()?.progress).toMatchObject({ stage: 'ready', figures, paperReading: passages })
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]![0]).toMatchObject({ budget: { calls: 0, tokens: 0 }, chosen: { online: false } })
  expect(create.mock.calls[0]![0]).not.toHaveProperty('model')
})

test.each([
  '请复核图 2 中实验组和对照组的单位。', '只看表 2，不需要提出假设。',
  'Check Figure 2 in the research report.', 'Please verify the units in Table 1 of this study.',
  '请验证图 2 的坐标轴。', '请给出图 3 在研究报告中的原始单位。', 'Find Figure 2 in this study.',
  '请核查图 2 中的假设检验结果。',
])('a pure figure lookup does not start a study for a caption subject or a declined task (%s)', async question => {
  const { figures, readFigures } = figureTurn(question)
  await done()
  expect(readFigures).toHaveBeenCalledOnce()
  expect(active()?.progress).toMatchObject({ stage: 'ready', figures, runs: [] })
  expect(create).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
})

test('a figure-only follow-up does not silently rerun a prior joint study', async () => {
  const readFigures = vi.fn().mockResolvedValue({ items: [], files: 1, checked: 1, incomplete: false })
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readFigures, close: vi.fn() })
  expect(startResearch('chat', turn({ question: 'Compare the paper and repository', repositories: ['org/x'] }))).toBe(true)
  await done()
  expect(create).toHaveBeenCalledOnce()
  expect(startResearch('chat', turn({ reuse: true, papers: [], question: 'Now check Figure 2.' }))).toBe(true)
  await done()
  expect(readFigures).toHaveBeenCalledExactlyOnceWith(['Figure 2'])
  expect(active()?.progress?.runs).toEqual([])
  expect(create).toHaveBeenCalledOnce()
})

test('an explicit folder question follows the selected paper into local reading and innovation only', async () => {
  const evidence = { papers: [{ title: 'Paper', items: [{ text: 'Located rainfall', page: 5, paragraph: 4 }] }], incomplete: false }
  const readEvidence = vi.fn(async () => evidence)
  library.mockResolvedValue({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence, close: vi.fn() })
  const request = scopedFolder('查找与降水相关的论文并核查证据')
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(library).toHaveBeenCalledOnce()
  expect(library.mock.calls[0]![1]).toEqual([{ path: 'D:\\Papers\\docs\\paper.pdf', resource: {
    directory: 'D:\\Papers', name: 'docs/paper.pdf', version: 'b'.repeat(64),
  } }])
  expect(active()?.progress).toMatchObject({ stage: 'ready', paperReading: evidence, runs: [{ view: { runId: 'result' } }] })
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]![0]).toMatchObject({ chosen: { online: false }, budget: { calls: 0, tokens: 0 } })
  expect(create.mock.calls[0]![0].model).toBeUndefined()
  expect(JSON.stringify(create.mock.calls)).not.toMatch(/Papers|data\.py|drafts\/|paper\.pdf|bbbbbbbb/)
  expect(preview).not.toHaveBeenCalled()
  expect(repositories).not.toHaveBeenCalled()
})

test('an inventory permits a targeted read on a later turn, with no re-scan or general chat fallback', async () => {
  expect(startResearch('chat', scopedFolder('找与降水相关的资料'))).toBe(true)
  await done()
  const worker = active()!.worker
  expect(preview).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  preview.mockResolvedValue({ version: 'a'.repeat(64), text: '# example\n\nrainfall = obs * 2\n', truncated: true })
  const follow = turn({ question: '读取刚才的脚本，判断它如何计算降水', localOnly: true, resourceFollowUp: true, papers: [] })
  expect(startResearch('other', follow)).toBe(false)
  expect(startResearch('chat', { ...follow, request: { ...follow.request, localOnly: false } })).toBe(false)
  expect(startResearch('chat', { ...follow, request: { ...follow.request, folders: ['D:\\Other'] } })).toBe(false)
  expect(startResearch('chat', follow)).toBe(true)
  await done()
  expect(active()?.worker).toBe(worker)
  expect(preview).toHaveBeenCalledExactlyOnceWith('D:\\Papers', 'src/data.py', 'a'.repeat(64))
  expect(active()?.progress).toMatchObject({ folder: { reading: {
    items: [{ name: 'src/data.py', line: 3, text: 'rainfall = obs * 2', truncated: true }],
  } } })
  expect(JSON.stringify(active()?.progress)).not.toMatch(/D:|aaaaaaaa|example/)
  expect(create).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(discover).toHaveBeenCalledOnce()
  preview.mockResolvedValue({ version: 'd'.repeat(64), text: 'rainfall = 99', truncated: false })
  expect(startResearch('chat', follow)).toBe(true)
  await done()
  expect(active()?.progress?.folder?.reading).toMatchObject({ items: [], unavailable: 1 })
  expect(JSON.stringify(active()?.progress)).not.toMatch(/rainfall =/)
  expect(discover).toHaveBeenCalledOnce()
})

test.each([
  '查找与降水有关的脚本和已有分析', '仅列出分析报告和论文', '只查找降水相关论文，列出文件名',
])('an inventory stays at filenames even when a requested resource is called an analysis (%s)', async question => {
  const request = scopedFolder(question)
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(active()?.progress?.folder?.resources?.length).toBeGreaterThan(0)
  expect(active()?.progress?.folder?.reading).toBeUndefined()
  expect(preview).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('a folder resource lookup never opens unrelated data headers or unrequested objects', async () => {
  const request = scopedFolder('查找并阅读与降水有关的脚本')
  discover.mockResolvedValue({
    resources: [
      { name: 'scripts/rainfall.py', kind: 'code', size: 128, version: 'a'.repeat(64) },
      { name: 'old/budget.csv', kind: 'table', size: 123, version: 'b'.repeat(64) },
      { name: 'other/forests.nc', kind: 'dataset', size: 413, version: 'c'.repeat(64) },
    ],
    coverage: { directories: 4, candidates: 3, scanned: 6, skipped: 0, truncated: false },
  })
  preview.mockResolvedValue({ version: 'a'.repeat(64), text: 'rainfall = water / area', truncated: false })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(readHeader).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(active()?.progress?.folder?.reading?.items).toEqual([
    { name: 'scripts/rainfall.py', line: 1, text: 'rainfall = water / area', truncated: false },
  ])
})

test('a topic never grants access to unrelated headers or zero-score papers even outside the topic dictionary', async () => {
  const request = scopedFolder('查找并核查与 aerosolization 相关的资料')
  discover.mockResolvedValue({
    resources: [
      { name: 'other/paper.pdf', kind: 'paper', title: 'Ocean tides', size: 355, version: 'a'.repeat(64) },
      { name: 'old/budget.csv', kind: 'table', size: 123, version: 'b'.repeat(64) },
      { name: 'other/forests.nc', kind: 'dataset', size: 413, version: 'c'.repeat(64) },
    ],
    coverage: { directories: 4, candidates: 3, scanned: 6, skipped: 0, truncated: false },
  })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(readHeader).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(active()?.progress?.folder?.reading).toMatchObject({ unmatched: true })
})

test('a narrower folder follow-up selects a script and its new passage by topic without opening its siblings', async () => {
  const request = scopedFolder('请找出相关脚本')
  discover.mockResolvedValue({
    resources: [
      { name: 'src/temp.py', kind: 'code', title: 'Air temperature', size: 91, version: 'a'.repeat(64) },
      { name: 'src/rainfall.py', kind: 'code', size: 91, version: 'b'.repeat(64) },
    ],
    coverage: { directories: 2, candidates: 2, scanned: 3, skipped: 0, truncated: false },
  })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  preview.mockResolvedValue({ version: 'b'.repeat(64), text: '# start\nrainfall = acc - base', truncated: false })
  const follow = (question: string) => turn({ question, localOnly: true, resourceFollowUp: true, papers: [] })
  expect(startResearch('chat', follow('阅读刚才找到的降水脚本'))).toBe(true)
  await done()
  expect(preview).toHaveBeenCalledExactlyOnceWith('D:\\Papers', 'src/rainfall.py', 'b'.repeat(64))
  expect(active()?.progress?.folder?.reading?.items).toEqual([
    { name: 'src/rainfall.py', line: 2, text: 'rainfall = acc - base', truncated: false },
  ])
  expect(startResearch('chat', follow('再读刚才找到的“jellyfish”相关脚本'))).toBe(true)
  await done()
  expect(active()?.progress?.folder?.reading).toMatchObject({ unmatched: true, items: [] })
  expect(preview).toHaveBeenCalledOnce()
  expect(discover).toHaveBeenCalledOnce()
})

test.each(['降水', '冰雹'])('reading after filtering a local list respects the visible results including an empty list (%s)', async topic => {
  const request = scopedFolder('查找脚本和论文')
  discover.mockResolvedValue({
    resources: [
      { name: 'src/temperature.py', kind: 'code', size: 91, version: 'a'.repeat(64) },
      { name: 'src/rainfall.py', kind: 'code', size: 91, version: 'b'.repeat(64) },
      { name: 'rainfall.pdf', kind: 'paper', size: 130, version: 'c'.repeat(64) },
    ],
    coverage: { directories: 2, candidates: 3, scanned: 4, skipped: 0, truncated: false },
  })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  const list = turn({ question: '只列出刚才找到的' + topic + '脚本', localOnly: true, inventoryFollowUp: true, papers: [] })
  expect(startResearch('chat', list)).toBe(true)
  expect(preview).not.toHaveBeenCalled()
  preview.mockResolvedValue({ version: 'b'.repeat(64), text: '# start\nrainfall = acc - base', truncated: false })
  const follow = turn({ question: '阅读刚才找到的资料', localOnly: true, resourceFollowUp: true, papers: [] })
  expect(startResearch('chat', follow)).toBe(true)
  await done()
  expect(library).not.toHaveBeenCalled()
  expect(discover).toHaveBeenCalledOnce()
  if (topic === '降水') {
    expect(preview).toHaveBeenCalledExactlyOnceWith('D:\\Papers', 'src/rainfall.py', 'b'.repeat(64))
    expect(active()?.progress?.folder?.reading?.items[0]?.line).toBe(2)
  } else {
    expect(preview).not.toHaveBeenCalled()
    expect(active()?.progress?.folder?.reading?.unmatched).toBe(true)
  }

  // A second implicit read must not restore unrelated siblings or reopen an empty selection.
  const expected = topic === '降水' ? ['src/rainfall.py'] : []
  const visible = () => active()?.progress?.folder?.resources?.map(item => item.name)
  expect(visible()).toEqual(expected)
  preview.mockClear()
  expect(startResearch('chat', turn({ ...follow.request, question: '再读刚才找到的资料' }))).toBe(true)
  await done()
  expect(visible()).toEqual(expected)
  expect(preview.mock.calls.map(args => args[1])).toEqual(expected)
  expect(library).not.toHaveBeenCalled()
  expect(discover).toHaveBeenCalledOnce()
})

test('changing the paper focus within one listing releases the old selection before opening a different original', async () => {
  const request = scopedFolder('找出目录中的论文')
  discover.mockResolvedValue({
    resources: [
      { name: 'snow.pdf', kind: 'paper', title: 'Snow rate', size: 91, version: 'a'.repeat(64) },
      { name: 'haze.pdf', kind: 'paper', title: 'Haze', size: 91, version: 'b'.repeat(64) },
    ],
    coverage: { directories: 1, candidates: 2, scanned: 2, skipped: 0, truncated: false },
  })
  const closeFirst = vi.fn()
  const readEvidence = vi.fn(async () => ({ papers: [], incomplete: true }))
  const pendingTitles: string[] = []
  library.mockResolvedValueOnce({ titles: ['Snow'], readable: 1, picks: [pick], close: closeFirst, readEvidence })
    .mockImplementationOnce(async () => {
      pendingTitles.push(...(active()?.progress?.loaded?.titles ?? []))
      return { titles: ['Haze'], readable: 1, picks: [pick], close: vi.fn(), readEvidence }
    })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  for (const [term, title] of [['snow', 'Snow'], ['haze', 'Haze']]) {
    expect(startResearch('chat', turn({ question: '请阅读刚才找到的“' + term + '”论文', localOnly: true,
      resourceFollowUp: true, papers: [] }))).toBe(true)
    await done()
    expect(library.mock.calls.at(-1)?.[1]).toEqual([
      expect.objectContaining({ resource: expect.objectContaining({ name: term + '.pdf' }) }),
    ])
    expect(active()?.progress?.loaded?.titles).toEqual([title])
    expect(readEvidence).toHaveBeenLastCalledWith([term])
  }
  expect(closeFirst).toHaveBeenCalledOnce()
  expect(pendingTitles).toEqual([])
  expect(discover).toHaveBeenCalledOnce()
})

test('a local research question with a directory can start a matching paper study without a module keyword', async () => {
  const request = scopedFolder('为什么近期降水偏少？')
  const evidence = { papers: [{ title: 'Paper', items: [{ text: 'Late rainfall' }] }], incomplete: false }
  library.mockResolvedValue({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence: async () => evidence, close: vi.fn() })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({ paperReading: evidence, runs: [{ view: { runId: 'result' } }] })
  expect(create.mock.calls[0]![0]).toMatchObject({ chosen: { online: false }, budget: { calls: 0 } })
  expect(preview).not.toHaveBeenCalled()
  expect(repositories).not.toHaveBeenCalled()
})

test('a topic with no metadata match does not open an unrelated folder paper or script', async () => {
  expect(startResearch('chat', scopedFolder('查找和核查与海面气压有关的论文和脚本'))).toBe(true)
  await done()
  expect(active()?.progress?.folder?.reading).toMatchObject({ items: [], unmatched: true })
  expect(preview).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('a local folder containing only scripts and analyses returns related resources without opening an external workflow', async () => {
  discover.mockResolvedValue({
    resources: [
      { kind: 'code', name: 'src/calc.py', size: 90, title: 'Station bias' },
      { kind: 'analysis', name: 'failed/results.md', size: 1024, title: 'Bias test failed' },
    ],
    coverage: { directories: 3, candidates: 2, scanned: 4, skipped: 0, truncated: false },
  })
  expect(startResearch('chat', turn({ question: 'Find station bias resources', folderScope: 'auto',
    folders: ['D:\\Private Root'], papers: [], localOnly: true }))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({
    stage: 'ready', runs: [], folder: { entries: [], more: false, resources: [
      { name: 'src/calc.py', matched: ['station', 'bias'] }, { name: 'failed/results.md', matched: ['bias'] },
    ] },
  })
  expect(discover).toHaveBeenCalledExactlyOnceWith('D:\\Private Root')
  expect(active()?.worker?.restricted).toBe(true)
  expect(active()?.worker?.folderTables).toBeUndefined()
  expect(JSON.stringify(active()?.progress)).not.toContain('Private Root')
  for (const fn of [list, listData, read, readHeader, inspect, library, repositories, create, open]) expect(fn).not.toHaveBeenCalled()
})

test('a truncated data-only scan keeps only bounded headers and does not authorize a calculation', async () => {
  discover.mockResolvedValue({
    resources: ['east/obs.csv', 'west/obs.csv'].map(name => ({ kind: 'table', name, size: 240 })),
    coverage: { directories: 3, candidates: 2, scanned: 7, skipped: 2, truncated: true },
  })
  readHeader.mockResolvedValue('time,rain')
  expect(startResearch('chat', turn({ question: '统计均值', folderScope: 'data',
    folders: ['/private'], papers: [], localOnly: true }))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({
    stage: 'ready', runs: [], folder: { more: true, entries: [{ name: 'east/obs.csv' }, { name: 'west/obs.csv' }] },
  })
  expect(discover).toHaveBeenCalledExactlyOnceWith('/private', 'data')
  expect(readHeader.mock.calls).toEqual([['/private/east/obs.csv'], ['/private/west/obs.csv']])
  expect(active()?.worker?.folderTables).toBeUndefined()
  for (const fn of [read, library, create, repositories]) expect(fn).not.toHaveBeenCalled()
})

test.each([false, true])('inventories a data directory locally and follows up only on the current headers (%s)', async innovate => {
  const root = 'D:\\private'
  const req = turn({ folders: [root], folderScope: 'data', localOnly: true, papers: [], innovate })
  listData.mockResolvedValue([root + '\\a.tsv', root + '\\b.nc', root + '\\c.csv'])
  readHeader.mockResolvedValueOnce('time\tobs').mockResolvedValueOnce(null)
  inspect.mockResolvedValue({ format: 'CDF-1', status: 'ok', dimensions: [], variables: [] })
  expect(startResearch('chat', req)).toBe(true)
  await done()
  const progress = active()?.progress
  expect(progress).toMatchObject({ stage: 'ready', runs: [], folder: {
    more: false,
    entries: [
      { name: 'a.tsv', kind: 'table', fields: ['time', 'obs'] },
      { name: 'b.nc', kind: 'dataset', metadata: { format: 'CDF-1' } },
      { name: 'c.csv', kind: 'unavailable' },
    ],
  } })
  expect(JSON.stringify(progress)).not.toContain('private')
  expect(startResearch('chat', turn({
    question: '有 obs 列吗？', inventoryFollowUp: true, papers: [], localOnly: true,
  }))).toBe(true)
  expect(active()?.progress).toBe(progress)
  expect(listData).toHaveBeenCalledExactlyOnceWith(root)
  expect(readHeader).toHaveBeenCalledTimes(2)
  expect(inspect).toHaveBeenCalledOnce()
  expect(active()?.worker?.folderTables).toBeUndefined()
  for (const fn of [list, read, library, create, repositories]) expect(fn).not.toHaveBeenCalled()
})

test('a bare mixed directory exposes only file names and table headings until a test is requested', async () => {
  list.mockResolvedValue([path])
  listData.mockResolvedValue(['D:\\Papers\\private.csv'])
  readHeader.mockResolvedValue('time,station_secret')
  expect(startResearch('chat', turn({ folderScope: 'auto', folders: ['D:\\Papers'], papers: [] }))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({ stage: 'ready', runs: [],
    folder: { paperNames: ['study.pdf'], entries: [{ kind: 'table', name: 'private.csv', fields: ['time', 'station_secret'] }] },
  })
  expect(active()?.progress?.loaded).toBeUndefined()
  expect(JSON.stringify(active()?.progress)).not.toContain('D:')
  for (const fn of [library, read, create]) expect(fn).not.toHaveBeenCalled()
})

test.each([false, true])('a field lookup in a mixed folder never opens the paper or the rows (%s)', async innovate => {
  list.mockResolvedValue([path])
  listData.mockResolvedValue(['D:\\Papers\\local.csv'])
  readHeader.mockResolvedValue('ts,signal')
  expect(startResearch('chat', turn({ innovate, folderScope: 'auto', folders: ['D:\\Papers'], papers: [] }))).toBe(true)
  await done()
  const snapshot = active()?.progress
  expect(snapshot).toMatchObject({ stage: 'ready', runs: [],
    folder: { paperNames: ['study.pdf'], entries: [{ kind: 'table', name: 'local.csv', fields: ['ts', 'signal'] }] },
  })
  expect(snapshot?.error).toBeUndefined()
  expect(startResearch('chat', turn({
    innovate, question: '有 signal 吗？', inventoryFollowUp: true, papers: [], localOnly: true,
  }))).toBe(true)
  expect(active()?.progress).toBe(snapshot)
  expect(active()?.worker?.folderTables).toEqual(['D:\\Papers\\local.csv'])
  expect(readHeader).toHaveBeenCalledOnce()
  expect(library).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
})

test.each([false, true])('a folder study keeps the paper and exact table selection local through verification (%s)', async innovate => {
  const folder = 'D:\\Papers'
  const file = folder + '\\obs.csv'
  const hit = { text: 'Mean bias of sim against obs was positive.', page: 5, paragraph: 2, section: 'results', ocr: false }
  const readEvidence = vi.fn(async () => ({ papers: [{ title: 'Paper', items: [hit] }], incomplete: false }))
  const verifyOriginals = vi.fn(async () => {})
  library.mockResolvedValueOnce({
    picks: [pick], titles: ['Paper'], versions: ['a'.repeat(64)], readable: 1, readEvidence, verifyOriginals, close: vi.fn(),
  })
  list.mockResolvedValue([path])
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('time,obs,sim')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('time,obs,sim\nslot-one,2,4\nslot-two,4,1') })
  expect(startResearch('chat', turn({
    papers: [], folders: [folder], folderScope: 'auto', localOnly: true, innovate, question: '提出可检验的假设',
  }))).toBe(true)
  await done()
  expect(read).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  const worker = active()?.worker
  expect(worker?.restricted).toBe(true)
  expect(worker?.folderTables).toEqual([file])
  const proposal = worker?.folderHypothesis
  expect(proposal).toMatchObject({ reference: 'obs', estimate: 'sim', headerVersion: expect.stringMatching(/^[a-f0-9]{64}$/) })
  expect(proposal?.source).toBe(active()?.progress?.folder?.entries[0])
  const check = (sample: string) => turn({
    samples: [sample], tableFollowUp: true, papers: [], localOnly: true, innovate, question: '提出并检验假设',
  })
  expect(startResearch('chat', check(folder + '\\other.csv'))).toBe(false)
  expect(startResearch('chat', check(file))).toBe(true)
  await done()
  expect(active()?.worker).toBe(worker)
  expect(active()?.progress).toMatchObject({
    stage: 'ready', loaded: { readable: 1 }, tables: [{ pair: {
      automatic: true, review: { verified: true, pairedRows: 2 }, reference: 'obs', estimate: 'sim',
    } }],
    folderStudy: { proposal, tableVersion: expect.stringMatching(/^[a-f0-9]{64}$/) },
    paperReading: { papers: [{ version: 'a'.repeat(64), items: [hit] }] },
  })
  expect(active()?.progress?.folderStudy?.proposal).toBe(proposal)
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  for (const fn of [library, list, listData]) expect(fn).toHaveBeenCalledOnce()
  expect(readEvidence).toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(JSON.stringify(active()?.progress)).not.toMatch(/slot-one|D:\\|slot-two/)
  expect(verifyOriginals).not.toHaveBeenCalled()
  const version = active()?.progress?.folderStudy?.tableVersion
  expect(startResearch('chat', check(file))).toBe(true)
  await done()
  expect(active()?.progress?.folderStudy).toMatchObject({ proposal, tableVersion: version })
  expect(verifyOriginals).toHaveBeenCalledOnce()
  expect(readEvidence).toHaveBeenCalledTimes(2)
  expect(library).toHaveBeenCalledOnce()
  verifyOriginals.mockRejectedValueOnce(new Error('replaced original'))
  expect(startResearch('chat', check(file))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({ error: 'research.brainstorm.changed', runs: [] })
  expect(active()?.progress?.paperReading).toBeUndefined()
  expect(active()?.progress?.tables).toBeUndefined()
  expect(readEvidence).toHaveBeenCalledTimes(2)
})

test('a metric inside a proposed hypothesis is not permission for a mixed-folder calculation', async () => {
  const file = 'D:\\Papers\\obs.csv'
  list.mockResolvedValue([path])
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('obs,sim')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,sim\n1,3\n3,1') })
  expect(startResearch('chat', turn({
    folders: ['D:\\Papers'], folderScope: 'auto', papers: [], localOnly: true, question: '结合论文和表格，提出一个关于均值的可检验假设',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.folder?.paperNames).toEqual(['study.pdf'])
  expect(startResearch('chat', turn({
    samples: [file], tableFollowUp: true, papers: [], localOnly: true, question: 'Propose a testable hypothesis about the mean of obs',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.folder?.paperNames).toEqual(['study.pdf'])
  expect(read).not.toHaveBeenCalled()
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('a table-only calculation in a mixed folder does not authorize reading the PDF', async () => {
  const file = 'D:\\Papers\\obs.csv'
  list.mockResolvedValue([path])
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('obs,sim')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,sim\n1,3\n3,1') })
  expect(startResearch('chat', turn({
    folders: ['D:\\Papers'], folderScope: 'auto', papers: [], localOnly: true, question: '统计 obs 的均值',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.tables?.[0]?.columns[0]).toMatchObject({ name: 'obs', mean: 2 })
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test.each([false, true])('an explicit folder study checks a complete table locally even when the PDF is a scan (versioned %s)', async versioned => {
  const file = 'D:\\Papers\\obs.csv'
  list.mockResolvedValue([path])
  listData.mockResolvedValue([file])
  if (versioned) discover.mockResolvedValue({
    resources: [
      { name: 'study.pdf', kind: 'paper', size: 333, version: 'a'.repeat(64) },
      { name: 'obs.csv', kind: 'table', size: 111, version: 'b'.repeat(64) },
    ],
    coverage: { directories: 1, candidates: 2, scanned: 2, skipped: 0, truncated: false },
  })
  readHeader.mockResolvedValue('obs,sim')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,sim\n1,3\n3,1') })
  library.mockResolvedValueOnce({ readable: 0, titles: ['Scan'], picks: [], close: vi.fn() })
  expect(startResearch('chat', turn({
    papers: [], folders: ['D:\\Papers'], folderScope: 'auto', localOnly: true, question: '提出并检验假设',
  }))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({
    stage: 'ready', loaded: { readable: 0 }, tables: [{ pair: { review: { verified: true, pairedRows: 2 } } }],
  })
  if (versioned) expect(library.mock.calls[0]?.[1]).toEqual([{ path, resource: {
    directory: 'D:\\Papers', name: 'study.pdf', version: 'a'.repeat(64),
  } }])
  expect(active()?.worker?.restricted).toBe(true)
  expect(create).not.toHaveBeenCalled()
  expect(readHeader).toHaveBeenCalledExactlyOnceWith(file)
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
})

test('a mixed study never treats headings, separate passages, lookalike identifiers or OCR as evidence', async () => {
  const file = 'D:\\Papers\\obs.csv'
  const fragment = { paragraph: 1, section: 'results', page: 4, ocr: false }
  const items = ['Mean bias of observers in a simulation.', 'Mean bias of sim.', 'Mean bias of obs.', 'obs and sim were inputs.']
    .map(text => ({ ...fragment, text }))
  items.push({ ...fragment, text: 'Mean bias of sim against obs.', ocr: true })
  const title = 'The mean bias of sim vs obs'
  const readEvidence = vi.fn(async () => ({ incomplete: true, papers: [{ title, items }] }))
  list.mockResolvedValue([path])
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('obs,sim')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,sim\n1,4\n2,3') })
  library.mockResolvedValueOnce({ picks: [pick], titles: [title], readable: 1, versions: ['c'.repeat(64)], readEvidence, close: vi.fn() })
  expect(startResearch('chat', turn({
    papers: [], folders: ['D:\\Papers'], folderScope: 'auto', localOnly: true, question: '结合论文和表格，先提假设再检验',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.paperReading).toMatchObject({ papers: [{ title, version: 'c'.repeat(64), items: [] }] })
  expect(active()?.worker?.reusable).toBe(false)
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,sim\n1,2\n2,1') })
  expect(startResearch('chat', turn({ papers: [], samples: [file], tableFollowUp: true, localOnly: true, question: '复核结果' }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(active()?.progress?.tables).toBeUndefined()
  expect(active()?.progress?.paperReading).toBeUndefined()
  expect(readEvidence).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
})

test('checks the table header before opening any PDF and never reads a paper outside the selected folder', async () => {
  const file = 'D:\\Papers\\obs.csv'
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('obs,sim')
  list.mockResolvedValueOnce(['D:\\Other\\study.pdf']).mockResolvedValueOnce([path])
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('obs,forecast\n1,3\n2,1') })
  for (const error of ['research.assistant.pathError', 'research.brainstorm.changed']) {
    expect(startResearch('chat', turn({
      papers: [], folders: ['D:\\Papers'], folderScope: 'auto', localOnly: true, question: '提出并检验假设',
    }))).toBe(true)
    await done()
    expect(active()?.progress?.error).toBe(error)
    expect(active()?.progress?.tables).toBeUndefined()
  }
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(library).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('a directory containing only tables enters the existing local calculation on explicit request', async () => {
  const paths = ['D:\\private\\data.csv']
  listData.mockResolvedValue(paths)
  read.mockResolvedValue({ name: 'data.csv', data: btoa('time,obs\na,10\nb,14') })
  expect(startResearch('chat', turn({
    folderScope: 'data', folders: ['D:\\private'], papers: [], question: '统计均值', localOnly: true,
  }))).toBe(true)
  await done()
  expect(active()?.progress?.tables).toHaveLength(1)
  expect(active()?.worker?.folderTables).toEqual(paths)
  expect(read).toHaveBeenCalledOnce()
  for (const fn of [list, readHeader, library, create, repositories]) expect(fn).not.toHaveBeenCalled()
})

test('never derives statistics from a truncated selection, traverses subdirectories or reads after closure', async () => {
  const request = () => turn({ folders: ['/private'], folderScope: 'data', localOnly: true, papers: [] })
  listData.mockResolvedValue([1, 2, 3, 4, 5].map(i => '/private/' + i + '.csv'))
  readHeader.mockResolvedValue('station,temp')
  expect(startResearch('chat', request())).toBe(true)
  await done()
  expect(active()?.progress?.folder?.more).toBe(true)
  expect(active()?.worker?.folderTables).toBeUndefined()
  expect(readHeader).toHaveBeenCalledTimes(4)
  listData.mockResolvedValueOnce(['/private/other/x.csv'])
  expect(startResearch('chat', request())).toBe(true)
  await done()
  expect(active()?.progress?.error).toBeTruthy()
  listData.mockImplementationOnce(async () => {
    clearResearch('chat')
    return ['/private/x.csv']
  })
  expect(startResearch('chat', request())).toBe(true)
  await vi.waitFor(() => expect(active()).toBeUndefined())
  expect(readHeader).toHaveBeenCalledTimes(4)
  for (const fn of [list, read, library, create, repositories]) expect(fn).not.toHaveBeenCalled()
})

test.each([false, true])('rechecks three series only on the selected local bytes with the original masks (%s)', async innovate => {
  const file = '/private/readings.csv'
  const header = 'time,obs,baseline,candidate,QC'
  const content = header + '\na,1,3,1,01\nb,0,7,-9999,01\nc,2,NA,3,01\nd,1,3,7,1\ne,0,1,2,01'
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue(header)
  read.mockResolvedValue({ name: 'readings.csv', data: btoa(content) })
  expect(startResearch('chat', turn({
    folders: ['/private'], folderScope: 'data', papers: [], localOnly: true, innovate,
  }))).toBe(true)
  await done()
  expect(read).not.toHaveBeenCalled()
  const paths = active()?.worker?.folderTables
  expect(paths).toEqual([file])
  const request = planResearch({
    text: '只保留 QC 为 01，排除 -9999，以 obs 为参考，比较 candidate 和 baseline 的 MAE',
    enabled: innovate, workDir: '/project', attachments: paths!.map(path => ({ path })), reuse: false,
  })
  if (request?.type !== 'local' || !request.localOnly) throw Error('Expected local table comparison')
  const check = (question: string) => startResearch('chat', {
    request: { ...request, question, tableFollowUp: true }, language: 'zh',
  })
  expect(check(request.question)).toBe(true)
  await done()
  const first = active()?.progress?.tables?.[0]?.triple
  expect(first).toMatchObject({
    statistics: { valid: 2, missing: 2, qualityRejected: 1 }, review: { verified: true, skillSign: 'positive' },
  })
  expect(check('复核结果')).toBe(true)
  await done()
  expect(active()?.progress?.tables?.[0]?.triple).toEqual(first)
  expect(read).toHaveBeenCalledTimes(2)
  read.mockResolvedValue({ name: 'readings.csv', data: btoa(content.replace('a,1,3', 'a,2,3')) })
  expect(check('复核结果')).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(active()?.progress?.tables).toBeUndefined()
  expect(readHeader).toHaveBeenCalledExactlyOnceWith(file)
  expect(listData).toHaveBeenCalledOnce()
  for (const fn of [list, library, create, repositories]) expect(fn).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
})

test.each([false, true])('proposes a paired check on a live header and reads rows only for an explicit test (%s)', async innovate => {
  const file = '/private/wind.tsv'
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('time\tforecast\tobs')
  read.mockResolvedValue({ name: 'wind.tsv', data: btoa('time\tforecast\tobs\na\t4\t2\nb\t1\t2') })
  expect(startResearch('chat', turn({
    folders: ['/private'], folderScope: 'data', papers: [], localOnly: true, innovate,
  }))).toBe(true)
  await done()
  const { worker, progress } = active()!
  const prompt = planResearch({
    text: '提出假设', pendingFolder: true, pendingInventory: ['time', 'forecast', 'obs'],
    workDir: '/project', enabled: innovate, attachments: [], reuse: false,
  })
  if (prompt?.type !== 'local' || !prompt.inventoryFollowUp) throw new Error('Expected a local header question')
  expect(startResearch('chat', { request: prompt, language: 'zh' })).toBe(true)
  expect(active()?.progress).toBe(progress)
  expect(worker?.folderHypothesis?.source).toBe(progress?.folder?.entries[0])
  expect(worker?.folderHypothesis).toMatchObject({ reference: 'obs', estimate: 'forecast' })
  expect(readHeader).toHaveBeenCalledExactlyOnceWith(file)
  expect(read).not.toHaveBeenCalled()
  expect(startResearch('chat', turn({
    samples: [file], papers: [], tableFollowUp: true, localOnly: true, innovate, question: '检验假设',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.tables?.[0]?.pair).toMatchObject({
    automatic: true, reference: 'obs', estimate: 'forecast', review: { verified: true, signRobustness: 'sensitive' },
  })
  expect(worker?.folderHypothesis).toBeUndefined()
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(listData).toHaveBeenCalledOnce()
  for (const fn of [create, library, list, inspect, repositories]) expect(fn).not.toHaveBeenCalled()
})

test.each([
  ['time,obs,forecast', 2], ['time,obs,forecast', 5], ['obs,forecast,qc', 1], ['obs,forecast,predicted', 1],
  ['time,valid_time,obs,forecast', 1], ['observed,reference', 1], ['temperature,humidity', 1],
  ['"obs","forecast"', 1], ['obs,forecast,station,STATION', 1], ['', 1],
] as const)('keeps ambiguous or unsupported inventory %s with %i files descriptive', async (header, count) => {
  listData.mockResolvedValue(Array.from({ length: count }, (_, i) => '/private/data' + i + '.csv'))
  readHeader.mockResolvedValue(header)
  expect(startResearch('chat', turn({
    folders: ['/private'], folderScope: 'data', papers: [], localOnly: true, question: '提出假设',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.folder).toBeDefined()
  expect(active()?.worker?.folderHypothesis).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('refuses to test a different header substituted at the same path after a proposal', async () => {
  const file = '/private/data.csv'
  listData.mockResolvedValue([file])
  readHeader.mockResolvedValue('time,obs,sim')
  read.mockResolvedValue({ name: 'data.csv', data: btoa('time,observed,estimated\na,1,2\nb,2,4') })
  expect(startResearch('chat', turn({
    folders: ['/private'], folderScope: 'data', papers: [], localOnly: true, question: '提出假设',
  }))).toBe(true)
  await done()
  expect(active()?.worker?.folderHypothesis).toMatchObject({ reference: 'obs', estimate: 'sim' })
  expect(startResearch('chat', turn({
    samples: [file], papers: [], tableFollowUp: true, localOnly: true, question: '检验假设',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(active()?.progress?.tables).toBeUndefined()
  expect(create).not.toHaveBeenCalled()
})

test('calculates only on the same complete table selection after the inventory', async () => {
  const file = '/private/obs.csv'
  listData.mockResolvedValueOnce([file])
  readHeader.mockResolvedValue('time,obs')
  read.mockResolvedValue({ name: 'obs.csv', data: btoa('time,obs\na,4\nb,6') })
  expect(startResearch('chat', turn({
    folderScope: 'data', localOnly: true, folders: ['/private'], papers: [],
  }))).toBe(true)
  await done()
  expect(active()?.worker?.folderTables).toEqual([file])
  expect(active()?.worker?.restricted).toBe(true)
  expect(read).not.toHaveBeenCalled()
  const calculate = (sample: string) => turn({
    samples: [sample], tableFollowUp: true, papers: [], localOnly: true, question: '统计 obs 的均值',
  })
  expect(startResearch('chat', calculate('/private/other.csv'))).toBe(false)
  expect(startResearch('chat', calculate(file))).toBe(true)
  await done()
  expect(active()?.progress?.tables).toHaveLength(1)
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(listData).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
})

test.each([false, true])('an older desktop cannot turn an inventory into a paper import or a model grant (%s)', async localOnly => {
  listData.mockResolvedValue([])
  list.mockResolvedValue([path])
  const request = turn({ folderScope: 'auto', papers: [], folders: ['D:\\Papers'], localOnly, question: '只列出论文清单' })
  expect(startResearch('chat', request)).toBe(true)
  await done()
  expect(library).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(active()?.worker?.restricted).toBe(true)
  expect(active()?.progress?.folder?.paperNames).toEqual(['study.pdf'])
})

test('an empty implicit location distinguishes no supported files from an explicit paper or data folder', async () => {
  listData.mockResolvedValue([])
  list.mockResolvedValue([])
  for (const [folderScope, issue] of [[undefined, 'emptyFolder'], ['data', 'emptyDataFolder'], ['auto', 'emptySourceFolder']] as const) {
    expect(startResearch('chat', turn({ folderScope, papers: [], folders: ['/private'], localOnly: true }))).toBe(true)
    await done()
    expect(active()?.progress?.error).toBe('research.assistant.' + issue)
  }
  expect(listData).toHaveBeenCalledTimes(2)
  expect(list).toHaveBeenCalledTimes(2)
  expect(create).not.toHaveBeenCalled()
})

test.each([true, false])('only reads literal column names, without statistics, a trial or a model (%s)', async enabled => {
  const file = 'D:\\private\\records.tsv'
  const request = planResearch({ text: '只看列名，不要计算', attachments: [{ path: file }], workDir: '', enabled, reuse: false })
  if (request?.type !== 'local') throw new Error('Unresolved local header')
  readHeader.mockResolvedValue('\ufeff first \t时刻\tlast')
  expect(startResearch('chat', { request, language: 'zh', target })).toBe(true)
  await done()
  expect(readHeader).toHaveBeenCalledExactlyOnceWith(file)
  expect(active()?.progress).toEqual({ stage: 'ready', runs: [], tableHeader: {
    name: 'records.tsv', fields: ['first', '时刻', 'last'],
  } })
  expect(read).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test.each([
  ['csv', '\ufeff"Station","Temp, °C","Sensor ""A""",hour', ['Station', 'Temp, °C', 'Sensor "A"', 'hour']],
  ['CSV', '"a",b', ['a', 'b']],
  ['tsv', '"Site, city"\t"Height ""m"""\t时刻', ['Site, city', 'Height "m"', '时刻']],
] as const)('decodes a single quoted %s heading without reading records or using a model', async (ext, header, fields) => {
  const name = 'measurements.' + ext
  const file = 'D:\\private\\' + name
  readHeader.mockResolvedValue(header)
  expect(startResearch('chat', turn({ papers: [], localOnly: true, tableHeader: file }))).toBe(true)
  await done()
  expect(readHeader).toHaveBeenCalledExactlyOnceWith(file)
  expect(active()?.progress).toEqual({ stage: 'ready', runs: [], tableHeader: { name, fields } })
  expect(read).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test('keeps quoted fields out of full-table analysis even when the heading alone would be valid', async () => {
  read.mockResolvedValueOnce({ name: 'data.csv', data: btoa('"obs","sim"\n1,2') })
  expect(startResearch('chat', turn({ papers: [], samples: ['D:\\data.csv'], question: '比较 obs 和 sim' }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.brainstorm.trialInput.fileFailed')
  expect(active()?.progress?.tables).toBeUndefined()
  expect(read).toHaveBeenCalledExactlyOnceWith('D:\\data.csv')
  expect(readHeader).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test('does not retry a malformed or unavailable heading as a normal table or model request', async () => {
  const invalid = [
    'a,a', 'a, ', 'a,b\n1,2', 'a\tb', 'a,b\tc', '"a,b"', '"a","a "', 'x,"",z', 'a,"b",',
    '"a,b', 'a,"b""', 'a,b"c', '"a"x,b', 'a, "b"', 'a,"b\nc"', 'a,"b\rc"', 'a,"b\0c"',
    'a,b,"c', 'a,b,"   "', 'a,b,\ufeffc', 'a,b,"c\u2028d"', null, new Error('private details'),
  ]
  for (const header of invalid) {
    if (header instanceof Error) readHeader.mockRejectedValueOnce(header)
    else readHeader.mockResolvedValueOnce(header)
    expect(startResearch('chat', turn({ papers: [], localOnly: true, tableHeader: 'D:\\private\\data.csv' }))).toBe(true)
    await done()
    expect(active()?.progress?.error).toBe(typeof header === 'string'
      ? 'research.assistant.tableHeaderFormat' : 'research.assistant.datasetError')
    expect(JSON.stringify(active()?.progress)).not.toContain('private')
  }
  readHeader.mockResolvedValueOnce('a,b\tc')
  expect(startResearch('chat', turn({ papers: [], localOnly: true, tableHeader: 'D:\\private\\data.tsv' }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBeDefined()
  expect(readHeader).toHaveBeenCalledTimes(invalid.length + 1)
  expect(read).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test.each([true, false])('inventories only the local dataset header without a model or library (%s)', async innovate => {
  const metadata = {
    format: 'CDF-1', status: 'partial', dimensions: [{ name: 'x', size: 2, unlimited: false }],
    variables: [{ name: 'v', type: 'float', dimensions: ['x'] }], time: { source: 'unknown', reason: 'absent' },
  }
  inspect.mockResolvedValue(metadata)
  const dataset = 'D:\\private\\observations.nc'
  const request = planResearch({ text: '请盘点 ' + dataset + ' 的变量', attachments: [], workDir: '', enabled: innovate, reuse: false })
  expect(request?.type).toBe('local')
  if (request?.type !== 'local') throw new Error('Unresolved dataset')
  expect(startResearch('chat', { request, language: 'zh' })).toBe(true)
  await done()
  expect(inspect).toHaveBeenCalledExactlyOnceWith(dataset)
  expect(active()?.progress).toEqual({ stage: 'ready', runs: [], dataset: { name: 'observations.nc', metadata } })
  expect(read).not.toHaveBeenCalled()
  expect(list).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test.each([true, false])('reuses only the open inventory snapshot with no further file or model reads (%s)', async innovate => {
  const fields = ['time', 'reading_x17']
  readHeader.mockResolvedValueOnce(fields.join(','))
  expect(startResearch('chat', turn({ papers: [], innovate, localOnly: true, tableHeader: '/private/header.csv' }))).toBe(true)
  await done()
  const snapshot = active()!.progress
  const worker = active()!.worker
  const follow = turn({ papers: [], innovate, localOnly: true, inventoryFollowUp: true, question: 'reading_x17 的均值？' })
  expect(startResearch('other', follow)).toBe(false)
  expect(startResearch('chat', { ...follow, request: { ...follow.request, samples: ['other.csv'] } })).toBe(false)
  expect(startResearch('chat', { ...follow, request: { ...follow.request, localOnly: false } })).toBe(false)
  expect(startResearch('chat', follow)).toBe(true)
  expect(active()?.progress).toBe(snapshot)
  expect(active()?.worker).toBe(worker)
  expect(active()?.turn?.request.question).toBe(follow.request.question)
  expect(active()?.busy).toBe(false)
  clearResearch('chat')
  expect(startResearch('chat', follow)).toBe(false)
  expect(readHeader).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test('a failed inventory stays local and a closed session discards late headers', async () => {
  const run = () => startResearch('chat', turn({
    papers: [], localOnly: true, dataset: 'D:\\private\\observations.nc',
  }))
  inspect.mockRejectedValueOnce(new Error('private path'))
  expect(run()).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({ error: 'research.assistant.datasetError' })
  expect(JSON.stringify(active()?.progress)).not.toContain('private')
  let resolve!: (value: object) => void
  inspect.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  expect(run()).toBe(true)
  await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2))
  clearResearch('chat')
  resolve({ status: 'unsupported' })
  await Promise.resolve()
  expect(active()).toBeUndefined()
  expect(events).toEqual([])
})

test('a tree starts without reading local files, creating a model run or persisting an implicit grant', async () => {
  selection.treeVersion = 1
  expect(startResearch('chat', turn({ tree: true, question: 'Why?', localOnly: true, papers: [] }))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({ stage: 'ready', runs: [] })
  expect(events).toEqual(['selection'])
  expect(active()?.worker?.reusable).toBe(false)
  lose()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(active()?.worker).toBeUndefined()
})

test('never accepts a source operation disguised as a tree or a stale node after a source change', async () => {
  selection.treeVersion = 1
  const open = turn({ tree: true, papers: [], localOnly: true })
  for (const extra of [{ dataset: '/private/data.nc' }, { samples: ['/private/data.csv'] },
    { inventoryFollowUp: true as const }, { innovate: false }, { localOnly: false }]) {
    expect(startResearch('chat', turn({ ...open.request, ...extra }))).toBe(false)
  }
  expect(active()).toBeUndefined()
  expect(events).toEqual([])
  expect(startResearch('chat', open)).toBe(true)
  await done()
  const old = active()!.worker!
  const index = { id: 'project', nodeIds: ['root'] }
  rememberTree(old, index)
  readHeader.mockResolvedValueOnce('station,temp')
  expect(startResearch('chat', turn({ tableHeader: '/private/other.csv', papers: [], localOnly: true }))).toBe(true)
  await done()
  rememberTree(old, index)
  expect(active()?.index).toBeUndefined()
  expect(startResearch('chat', turn({ ...open.request, atNode: { id: 'project', nodeId: 'root' } }))).toBe(false)
  expect(active()?.progress?.tableHeader?.fields).toEqual(['station', 'temp'])
  expect(create).not.toHaveBeenCalled()
})

test('a bare tree route reopens an indexed plan in this chat without requiring a previous materials run', async () => {
  selection.treeVersion = 1
  const index = { id: 'project', nodeIds: ['root', 'trial'] }
  useResearchChannel.setState({ active: {
    sessionId: 'chat', enabled: true, index, agent: { id: 'recent', lifetime: new AbortController() },
  } })
  expect(startResearch('chat', turn({ tree: true, localOnly: true, papers: [] }))).toBe(true)
  await done()
  expect(active()?.index).toEqual(index)
  expect(events).toEqual(['selection'])
  expect(startResearch('chat', turn({ tree: true, localOnly: true, papers: [], question: 'Other project' }))).toBe(true)
  await done()
  expect(active()?.index).toBeUndefined()
})

test('a numbered follow-up keeps a question-only worker alive and rejects a stale tab or a switched project', async () => {
  selection.treeVersion = 1
  const first = turn({ tree: true, papers: [], localOnly: true })
  const atNode = { id: 'project', nodeId: 'wetland' }
  const next = turn({ ...first.request, atNode, question: 'Which population?' })
  expect(startResearch('chat', next)).toBe(false)
  startResearch('chat', first)
  await done()
  const worker = active()!.worker!
  const index = { id: 'project', nodeIds: ['root', 'wetland'] }
  rememberTree(worker, index)
  expect(startResearch('other', next)).toBe(false)
  expect(startResearch('chat', turn({ ...next.request, atNode: { ...atNode, id: 'other' } }))).toBe(false)
  expect(startResearch('chat', next)).toBe(true)
  await done()
  expect(active()?.worker).toBe(worker)
  expect(events).toEqual(['selection'])
  clearResearch('chat', true)
  rememberTree(worker, index)
  expect(active()?.index).toBeUndefined()
  expect(startResearch('chat', next)).toBe(false)
})

test('reopening the tree keeps the current material selection and never broadens a local-only study', async () => {
  selection.treeVersion = 1
  startResearch('chat', turn({ localOnly: true }))
  await done()
  startResearch('chat', turn({ tree: true, papers: [], reuse: true, localOnly: true }))
  await done()
  expect(events).toEqual(['papers', 'selection', 'create'])
  expect(active()?.worker?.restricted).toBe(true)
  expect(active()?.progress?.runs.map(r => r.view.runId)).toEqual(['result'])
  expect(create.mock.calls[0]?.[0].model).toBeUndefined()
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

test('only a live public repository without any local or pasted sources permits a separate search', async () => {
  expect(startResearch('chat', turn({ papers: [], repositories: ['org/x'], sync: true }))).toBe(true)
  await done()
  const worker = active()!.worker!
  expect(worker.publicRepositoriesOnly).toBe(true)
  expect(startResearch('chat', turn({ papers: [], reuse: true, question: 'Which controls?' }))).toBe(true)
  await done()
  expect(worker.publicRepositoriesOnly).toBe(true)
  clearResearch('chat')
  expect(worker.publicRepositoriesOnly).toBe(false)
  for (const extra of [
    { papers: [{ path }] }, { materials: [{ title: 'Extract', text: 'Local observer note.' }] }, { localOnly: true },
  ]) {
    expect(startResearch('chat', turn({ papers: [], repositories: ['org/x'], ...extra }))).toBe(true)
    await done()
    expect(active()!.worker?.publicRepositoriesOnly).toBe(false)
    clearResearch('chat')
  }
  repositories.mockResolvedValueOnce({ ids: ['chosen'], names: ['org/x'], publicOnly: false, incomplete: false, close: vi.fn() })
  expect(startResearch('chat', turn({ papers: [], repositories: ['org/x'] }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(active()?.worker).toBeUndefined()
})

test('a paper-only follow-up uses only the selected papers in a mixed session', async () => {
  expect(startResearch('chat', turn({ repositories: ['org/x'] }))).toBe(true)
  await done()
  expect(active()!.worker?.publicRepositoriesOnly).toBe(false)
  const question = '仅查文献，比较降水观测偏差'
  expect(startResearch('chat', turn({ papers: [], reuse: true, question }))).toBe(true)
  await done()
  const request = create.mock.calls[1]![0]
  expect(request).toMatchObject({ question, chosen: { papers: selection.papers, online: false }, model: { kinds: ['paper'] } })
  expect(request.chosen.github).toBeUndefined()
  expect(request.githubOverview).not.toBe(true)
})

test('a directory question resolves its local PDFs and displays the original reading without another turn', async () => {
  const folder = 'D:\\Papers'
  const route = planResearch({ text: '论文都在 ' + folder + '，请比较方法', enabled: false, workDir: '', attachments: [], reuse: false })
  if (route?.type !== 'local') throw Error('A paper directory reached ordinary chat')
  const passages = { incomplete: true, papers: [{ title: 'Paper', items: [] }] }
  list.mockResolvedValueOnce([path])
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence: async () => passages, close: vi.fn() })
  expect(startResearch('chat', turn(route))).toBe(true)
  await done()
  expect(list).toHaveBeenCalledWith(folder)
  expect(library.mock.calls[0]![1]).toEqual([{ path }])
  expect(active()?.progress?.paperReading).toEqual(passages)
  expect(repositories).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('unrelated repository and manual-run revocations do not discard a separate active report', async () => {
  startResearch('chat', turn({ repositories: ['org/x'], papers: [] }))
  await done()
  const original = active()?.progress
  expect(original?.runs.length).toBe(1)
  lose({ kind: 'github', sourceId: 'unrelated', runs: [] })
  lose({ kind: 'run', runs: ['manual'] })
  expect(active()?.progress).toBe(original)
  lose({ kind: 'github', sourceId: 'chosen', runs: [] })
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
})

test('an explicit local-only repository request cannot schedule new network work', async () => {
  const route = planResearch({ text: '仅本机 https://github.com/org/x 有哪些更新？',
    enabled: true, workDir: '', attachments: [], reuse: false })
  if (route?.type !== 'local') throw new Error('Expected the local GitHub cache')
  repositories.mockResolvedValueOnce({ ids: ['chosen'], names: ['org/x'], incomplete: false,
    readEvidence: async () => [], close: vi.fn(async () => {}) })
  expect(startResearch('chat', turn(route))).toBe(true)
  await done()
  expect(repositories.mock.calls[0]![5]).toMatchObject({ cacheOnly: true })
  expect(create).not.toHaveBeenCalled()
})

test.each([false, true])('repository updates use the research switch or await confirmation in ordinary chat (%s)', async enabled => {
  const route = planResearch({
    text: 'https://github.com/org/x What changed?', enabled, workDir: '', attachments: [], reuse: false,
  })
  if (route?.type !== 'local') throw Error('A repository question reached ordinary chat')
  const rows = [{ name: 'org/x', incomplete: true, items: [] }]
  const readEvidence = vi.fn(async () => rows)
  repositories.mockResolvedValueOnce({ ids: ['chosen'], names: ['org/x'], readEvidence, close: vi.fn() })
  expect(startResearch('chat', turn(route))).toBe(true)
  expect(active()?.enabled).toBe(enabled)
  expect(active()?.turn?.request.confirmFollow).toBe(!enabled)
  if (!enabled) {
    expect(repositories).not.toHaveBeenCalled()
    confirmFollow('chat')
  }
  await done()
  expect(repositories).toHaveBeenCalledTimes(1)
  expect(repositories.mock.calls[0]!.slice(0, 3)).toEqual(['chat', ['org/x'], enabled])
  expect(readEvidence).toHaveBeenCalledTimes(1)
  expect(active()?.progress?.repositoryReading).toEqual(rows)
  expect(create).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
})

test('an explicit reading request uses the active local evidence without a model or a second import', async () => {
  const papers = { incomplete: false, papers: [{ title: 'Paper', items: [
    { text: 'Precipitation was recorded daily.', section: 'methods', page: 2, paragraph: 3, ocr: false },
  ] }] }
  const repos = [{ name: 'org/x', incomplete: true, items: [] }]
  const readPapers = vi.fn(async () => papers)
  const readRepo = vi.fn(async () => repos)
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence: readPapers, close: vi.fn() })
  repositories.mockResolvedValueOnce({ ids: ['chosen'], names: ['org/x'], readEvidence: readRepo, close: vi.fn() })
  startResearch('chat', turn({ innovate: false, question: '请总结这篇论文的研究方法', repositories: ['org/x'] }))
  await done()
  expect(active()?.progress?.paperReading).toEqual(papers)
  expect(readRepo).not.toHaveBeenCalled()
  startResearch('chat', turn({ reuse: true, innovate: false, papers: [], question: '这个仓库最近有什么更新？' }))
  await done()
  expect(active()?.progress?.repositoryReading).toEqual(repos)
  expect(active()?.progress?.paperReading).toBeUndefined()
  expect(readPapers).toHaveBeenCalledTimes(1)
  expect(library).toHaveBeenCalledTimes(1)
  expect(repositories).toHaveBeenCalledTimes(1)
  expect(create).not.toHaveBeenCalled()
  expect(events).not.toContain('selection')
  clearResearch('chat')
  expect(active()).toBeUndefined()
})

test('a directed lookup in the current library searches the selected terms without sending the question to a model', async () => {
  const readEvidence = vi.fn(async () => ({ papers: [], incomplete: false }))
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence, close: vi.fn() })
  startResearch('chat', turn({ innovate: false, question: '' }))
  await done()
  const route = planResearch({ text: '只查本地文献库，检索“Dry spells”和“water balance”的相反证据',
    enabled: false, attachments: [], workDir: '', reuse: true, loaded: { readable: 1, repositories: [] } })
  if (route?.type !== 'local') throw Error('An offline search left the paper grant')
  startResearch('chat', turn(route))
  await done()
  expect(readEvidence).toHaveBeenCalledWith(['dry spells', 'water balance'])
  expect(library).toHaveBeenCalledTimes(1)
  expect(create).not.toHaveBeenCalled()
  expect(repositories).not.toHaveBeenCalled()
})

test.each([true, false])('local paper lookup keeps the matching passages and never sends a model request (%s)', async enabled => {
  const evidence = { incomplete: false, papers: [{ title: 'Paper', items: [{
    text: 'storm surge', section: 'results', page: 4, paragraph: 2, ocr: false,
  }] }] }
  const readEvidence = vi.fn(async () => evidence)
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence, close: vi.fn() })
  const request = planResearch({ text: '只查本地文献库，检索“storm surge”', attachments: [{ path }],
    workDir: '', reuse: false, enabled })
  if (request?.type !== 'local') throw Error('Lost local lookup')
  startResearch('chat', turn(request))
  await done()
  expect(readEvidence).toHaveBeenCalledWith(['storm surge'])
  expect(active()?.progress?.paperReading).toEqual(evidence)
  if (enabled) {
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0]).toMatchObject({ budget: { calls: 0, tokens: 0 }, chosen: { online: false } })
    expect(create.mock.calls[0]![0]).not.toHaveProperty('model')
  } else expect(create).not.toHaveBeenCalled()
})

test('an empty local lookup cannot substitute a paper overview or a repository for a missing match', async () => {
  const evidence = { incomplete: true, papers: [{ title: 'Paper', items: [] }] }
  const readEvidence = vi.fn(async () => evidence)
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence, close: vi.fn() })
  const request = planResearch({ text: 'Search my local PDFs for "observations"', attachments: [{ path }],
    workDir: '', reuse: false, enabled: true })
  if (request?.type !== 'local') throw Error('Lost local lookup')
  startResearch('chat', turn(request))
  await done()
  expect(readEvidence).toHaveBeenCalledWith(['observations'])
  expect(active()?.progress?.paperReading).toEqual(evidence)
  expect(create).not.toHaveBeenCalled()
  expect(repositories).not.toHaveBeenCalled()
})

test('opening a repository event requires an exact fresh match even after it was shown', async () => {
  const item = { url: 'https://github.com/org/x/issues/12', date: '2024-05-01', text: 'New measurements' }
  const evidence = [{ name: 'org/x', incomplete: false, items: [item] }]
  const readEvidence = vi.fn().mockResolvedValueOnce(evidence).mockResolvedValueOnce(evidence)
    .mockResolvedValueOnce([{ ...evidence[0], items: [{ ...item, text: 'Edited' }] }])
  repositories.mockResolvedValueOnce({ ids: ['chosen'], names: ['org/x'], readEvidence, close: vi.fn() })
  const worker = new ResearchSession('chat', vi.fn())
  const req = turn({ innovate: false, papers: [], question: '这个仓库最近有什么更新？', repositories: ['org/x'] })
  await worker.run(req.request, 'zh', target, vi.fn())
  expect(open).not.toHaveBeenCalled()
  await worker.openEvent(item)
  expect(open).toHaveBeenCalledWith(item.url)
  await expect(worker.openEvent(item)).rejects.toThrow()
  await worker.close()
  await expect(worker.openEvent(item)).rejects.toThrow()
  expect(open).toHaveBeenCalledTimes(1)
  expect(readEvidence).toHaveBeenCalledTimes(3)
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

test('a general table is summarized before any model or server connection, with no rows in the visible state', async () => {
  const samples = ['D:\\data\\private.csv']
  read.mockResolvedValueOnce({ name: 'private.csv', data: btoa('time,obs,sim\nsecret-a,10,11\nsecret-b,NA,12\nsecret-c,9,12') })
  startResearch('chat', turn({ papers: [], samples, question: 'Compare obs and sim, RMSE' }))
  await done()
  expect(active()?.progress).toMatchObject({ stage: 'ready', runs: [], tables: [{
    name: 'private.csv', rows: 3, pair: { reference: 'obs', estimate: 'sim',
      statistics: { valid: 2, missing: 1, paired: { mae: 2, rmse: Math.sqrt(5) } } },
  }] })
  expect(JSON.stringify(active()?.progress)).not.toMatch(/secret-|D:\\\\data/)
  expect(events).toEqual([])
  expect(active()?.worker?.client).toBeUndefined()
  clearResearch('chat')
  expect(active()).toBeUndefined()
})

const tablePath = 'D:\\one\\private.csv'
const privateRows = 'time,obs,sim\nsecret-a,10,12\nsecret-b,-999,2\nsecret-c,0,3'

test.each([false, true])('keeps a paper and a table together through local rechecks (innovation %s)', async innovate => {
  const paperReading = { incomplete: false, papers: [{ title: 'Paper', items: [{ text: 'A passage', page: 2 }] }] }
  const readEvidence = vi.fn(async () => paperReading)
  const release = vi.fn()
  library.mockResolvedValueOnce({ picks: [pick], titles: ['Paper'], readable: 1, readEvidence, close: release })
  const csv = 'obs,sim,QC,station\n1,2,01,secret-a\n4,0,1,secret-b'
  read.mockResolvedValue({ name: 'private.csv', data: btoa(csv) })
  const options = { enabled: innovate, workDir: '', attachments: [] }
  const begin = planResearch({ ...options, reuse: false, text: [path, tablePath, 'QC=01，比较 obs 和 sim'].join('\n') })
  if (begin?.type !== 'local') throw Error('The paper and table selection was not local')
  expect(startResearch('chat', turn(begin))).toBe(true)
  await done()
  expect(active()?.progress).toMatchObject({
    loaded: { readable: 1 }, paperReading, tables: [{ qualityRejected: 1, pair: { statistics: { valid: 1 } } }],
  })
  const worker = active()?.worker
  const follow = async (question: string) => {
    const route = planResearch({ ...options, text: question, reuse: true, loaded: active()?.progress?.loaded,
      pendingTable: active()?.turn?.request.samples,
      pendingColumns: active()?.progress?.tables?.map(t => t.columns.map(c => c.name)) })
    if (route?.type !== 'local' || !route.tableFollowUp) throw Error('The table lost its local selection')
    expect(startResearch('chat', turn(route))).toBe(true)
    await done()
    return active()?.progress
  }
  expect(await follow('复核结果')).toMatchObject({ paperReading, tables: [{ pair: { statistics: { valid: 1 } } }] })
  expect(await follow('按 250 mm 比较')).toMatchObject({ paperReading, tables: [{ issue: 'unsupported' }] })
  const final = await follow('清除质量筛选，比较 obs 和 sim')
  expect(final).toMatchObject({ paperReading, tables: [{ pair: { statistics: { valid: 2 } } }] })
  expect(final?.runs).toHaveLength(innovate ? 1 : 0)
  expect(library).toHaveBeenCalledTimes(1)
  expect(readEvidence).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenCalledTimes(4)
  expect(create).toHaveBeenCalledTimes(innovate ? 1 : 0)
  if (innovate) {
    const request = create.mock.calls[0]![0]
    expect(request).toMatchObject({ chosen: { online: false, papers: selection.papers },
      question: 'research.assistant.paperQuestion', materials: [], budget: { calls: 0, tokens: 0 } })
    expect(request.model).toBeUndefined()
  }
  expect(JSON.stringify(create.mock.calls)).not.toMatch(/secret-|private\.csv|QC|250 mm|obs|sim/)
  expect(JSON.stringify(active()?.progress)).not.toContain('secret-')
  expect(active()?.worker).toBe(worker)
  read.mockResolvedValue({ name: 'private.csv', data: btoa(csv.replace('4,0', '4,3')) })
  const lost = await follow('复核结果')
  expect(lost?.error).toBe('research.brainstorm.changed')
  expect(lost?.paperReading).toBeUndefined()
  expect(lost?.tables).toBeUndefined()
  expect(lost?.runs).toEqual([])
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
})

test('invalid joint inputs fail before paper import, lookup or any model call', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa('invalid') })
  for (const extra of [{ localOnly: false }, { repositories: ['org/x'] }, { sync: true },
    { papers: [{ identifier: 'doi:10.1234/example' }] }, {}]) {
    startResearch('chat', turn({ samples: [tablePath], localOnly: true, ...extra }))
    await done()
    expect(active()?.progress?.error).toBeDefined()
    expect(active()?.progress?.tables).toBeUndefined()
  }
  expect(read).toHaveBeenCalledTimes(1)
  expect(library).not.toHaveBeenCalled()
  expect(repositories).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

async function localTurn(text: string, session = 'chat') {
  const prior = active()
  const tables = prior?.sessionId === session ? prior.progress?.tables : undefined
  const route = planResearch({
    text, workDir: 'D:\\one', enabled: false, reuse: false, attachments: [],
    pendingTable: tables ? prior?.turn?.request.samples : undefined,
    pendingColumns: tables?.map(t => t.columns.map(c => c.name)),
  })
  if (route?.type !== 'local' || !route.localOnly) throw Error('local table question reached ordinary chat')
  expect(startResearch(session, { request: route, language: 'zh', target })).toBe(true)
  await done()
  expect(events).toEqual([])
  expect(JSON.stringify(active())).not.toContain('secret-')
  return active()?.progress?.tables?.[0]
}

test('a local follow-up keeps explicit missing codes, replaces them and clears them on request', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa(privateRows) })
  expect((await localTurn(tablePath + '\n缺测码为 -999，盘点字段'))?.missingValues).toEqual([-999])
  expect((await localTurn('sim - obs'))?.pair?.statistics).toMatchObject({ valid: 2, paired: { biasCompareMinusColumn: 2.5 } })
  expect((await localTurn('缺测码改为 0'))?.missingValues).toEqual([0])
  expect((await localTurn('obs,sim'))?.pair?.statistics).toMatchObject({ valid: 2, paired: { biasCompareMinusColumn: 501.5 } })
  expect((await localTurn('取消缺测码'))?.missingValues).toBeUndefined()
  expect((await localTurn('obs sim'))?.pair?.statistics.valid).toBe(3)
  expect(read).toHaveBeenCalledTimes(6)
})

test('rechecks the chosen direction and exclusions only after re-reading the original selection', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa(privateRows) })
  await localTurn(tablePath + '\n-999 表示缺测')
  await localTurn('obs - sim')
  const checked = await localTurn('复核上面的结果')
  expect(checked?.pair).toMatchObject({ reference: 'sim', estimate: 'obs',
    review: { verified: true, signRobustness: 'negative', pairedRows: 2, excludedRows: 1 } })
  expect(read).toHaveBeenCalledTimes(3)
  expect(events).toEqual([])
  expect(JSON.stringify(active()?.progress)).not.toContain('secret-')
  read.mockResolvedValueOnce({ name: 'private.csv', data: btoa(privateRows.replace('10,12', '10,11')) })
  expect(await localTurn('Review the results above')).toBeUndefined()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(events).toEqual([])
})

test('a changed file cannot use cached rules, even if the row count and headers match', async () => {
  read.mockResolvedValueOnce({ name: 'private.csv', data: btoa(privateRows) })
    .mockResolvedValue({ name: 'private.csv', data: btoa(privateRows.replace('secret-a', 'secret-d')) })
  await localTurn(tablePath + '\n-999 表示缺测')
  expect(await localTurn('sim minus obs')).toBeUndefined()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect((await localTurn(tablePath + '\n比较 obs 和 sim'))?.pair?.statistics.valid).toBe(3)
})

test('a new selection or tab never inherits codes by filename or identical content', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa(privateRows) })
  await localTurn(tablePath + '\n-999 表示缺测')
  expect((await localTurn('D:\\two\\private.csv\n比较 obs 和 sim'))?.pair?.statistics.valid).toBe(3)
  await localTurn(tablePath + '\n-999 表示缺测')
  expect((await localTurn(tablePath + '\n比较 obs 和 sim', 'other'))?.pair?.statistics.valid).toBe(3)
})

test('ordinary comparisons mentioning measurement limits and unspecific local recalculation stay on the table', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa(privateRows) })
  expect((await localTurn(tablePath + '\n本机复算'))?.rows).toBe(3)
  expect((await localTurn('比较 obs 和 sim 的 RMSE 是否低于 1 mm'))?.issue).toBe('unsupported')
  expect((await localTurn('低于 1mm'))?.issue).toBe('unsupported')
  expect((await localTurn('复算 obs sim'))?.pair?.statistics.valid).toBe(3)
  expect((await localTurn('本机复算'))?.rows).toBe(3)
})

test('a local table keeps quality rules across a change and blocks an incompatible threshold until reset', async () => {
  const text = 'time,obs,sim,QC,station_id\n2022-03-01T00:00Z,1,2,01,secret-x\n2022-03-01T01:00Z,4,1,1,secret-x'
  read.mockResolvedValue({ name: 'private.csv', data: btoa(text) })
  const ask = 'obs 从 2022-03-01T00:00Z 到 2022-03-01T01:00Z 的变化'
  const summary = await localTurn(tablePath + '\n比较 obs 和 sim\nQC="01"')
  expect(summary?.pair?.statistics).toMatchObject({ valid: 1, qualityRejected: 1 })
  expect((await localTurn(ask))?.change?.result.change).toMatchObject({
    status: 'unavailable', from: { value: 1 }, to: { status: 'qualityRejected' },
  })
  expect((await localTurn('按 250 mm 比较'))).toMatchObject({ issue: 'unsupported', qualityRejected: 1 })
  await localTurn('清除质量筛选')
  expect((await localTurn(ask))?.change?.result.change).toMatchObject({ status: 'computed', delta: 3 })
  expect((await localTurn('复核结果'))?.change?.result.change).toMatchObject({ status: 'computed', delta: 3 })
  expect(create).not.toHaveBeenCalled()
  expect(active()?.worker?.client).toBeUndefined()
})

test('rechecks a point against the same digest and preserves quality and missing codes', async () => {
  const text = 'time,x,y,QC\n2024-01-01T00:00Z,12,4,01\n2024-01-01T00:15Z,8,1,1\n2024-01-01T00:30Z,7,-999,01'
  read.mockResolvedValue({ name: 'private.csv', data: btoa(text) })
  const first = await localTurn(tablePath + '\n只保留 QC 为 01，缺测码为 -999，求 2024-01-01T00:00Z 时 x 除以 y')
  expect(first?.point?.result).toMatchObject({ status: 'computed', row: 1, value: 3 })
  expect((await localTurn('复核上面的结果'))?.point).toEqual(first?.point)
  expect((await localTurn('x minus y at 2024-01-01T00:15Z'))?.point?.result.status).toBe('qualityRejected')
  expect((await localTurn('x plus y at 2024-01-01T00:30Z'))?.point?.result.status).toBe('missing')
  expect((await localTurn('Review the results above'))?.point?.result.status).toBe('missing')
  read.mockResolvedValue({ name: 'private.csv', data: btoa(text + '\n') })
  expect(await localTurn('复核结果')).toBeUndefined()
  expect(active()?.progress?.error).toBe('research.brainstorm.changed')
  expect(create).not.toHaveBeenCalled()
})

test('never reads multiple files in a folder to resolve a single point expression', async () => {
  listData.mockResolvedValue(['/private/x.csv', '/private/y.csv'])
  expect(startResearch('chat', turn({
    papers: [], localOnly: true, folders: ['/private'], folderScope: 'data', question: 'x minus y at 2024-01-01T00:15Z',
  }))).toBe(true)
  await done()
  expect(active()?.progress?.error).toBe('research.assistant.pointIssue')
  expect(read).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

test('repeating an incomplete point request does not switch to whole-table bias', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa('time,obs,sim\n2024-01-01T00:00Z,1,2\n2024-01-01T01:00Z,3,4') })
  expect((await localTurn(tablePath + '\nsim minus obs at 2024-01-01T00:00'))?.issue).toBe('point')
  const repeated = await localTurn('复核结果')
  expect(repeated?.issue).toBe('point')
  expect(repeated?.pair).toBeUndefined()
  expect(create).not.toHaveBeenCalled()
})

test('a combined threshold and quality request cannot start a trial or bypass the active mask', async () => {
  const text = 'time,obs,sim,QC\n2022-03-01T00:00Z,1,2,01\n2022-03-01T01:00Z,4,1,1'
  read.mockResolvedValue({ name: 'private.csv', data: btoa(text) })
  const table = await localTurn(tablePath + '\n只保留 QC 为 01，按 250 mm 比较')
  expect(table).toMatchObject({ issue: 'unsupported', qualityRejected: 1 })
  expect(table?.pair).toBeUndefined()
  expect((await localTurn('比较 obs 和 sim'))?.pair?.statistics.valid).toBe(1)
  expect(create).not.toHaveBeenCalled()
})

test('a trial cannot silently bypass an active table missing code', async () => {
  read.mockResolvedValue({ name: 'private.csv', data: btoa(privateRows) })
  await localTurn(tablePath + '\n缺测值为 -999')
  expect(await localTurn('按 250 mm 比较')).toMatchObject({ issue: 'unsupported', missingValues: [-999] })
  expect((await localTurn('obs sim'))?.pair?.statistics.valid).toBe(2)
  expect(create).not.toHaveBeenCalled()
})

test('a malformed local table cannot fall through to the provider or return part of a mixed selection', async () => {
  read.mockResolvedValueOnce({ name: 'a.csv', data: btoa('a,b\n1,2') })
    .mockResolvedValueOnce({ name: 'b.tsv', data: btoa('x\ty\n1') })
  startResearch('chat', turn({ papers: [], samples: ['D:\\a.csv', 'D:\\b.tsv'], question: '盘点字段' }))
  await done()
  expect(active()?.progress?.error).toBe('research.assistant.tableFormat')
  expect(active()?.progress?.tables).toBeUndefined()
  expect(events).toEqual([])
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

test('the current chat and subsequent tree pick up reviews without rerunning the original study', async () => {
  selection.treeVersion = 1
  startResearch('chat', turn({ localOnly: true }))
  await done()
  const worker = active()!.worker!
  const original = active()!.progress!.runs[0]!.view
  updateResearchReview(worker, { ...original, runId: 'another', revision: 2 })
  expect(active()?.progress?.runs[0]?.view.revision).toBe(1)
  updateResearchReview(worker, { ...original, revision: 2 })
  updateResearchReview(worker, original)
  expect(active()?.progress?.runs[0]?.view.revision).toBe(2)
  startResearch('chat', turn({ tree: true, papers: [], reuse: true, localOnly: true }))
  await done()
  expect(active()?.progress?.runs[0]?.view.revision).toBe(2)
  expect(create).toHaveBeenCalledTimes(1)
  lose()
  updateResearchReview(worker, { ...original, revision: 3 })
  expect(active()?.progress?.runs).toEqual([])
})
