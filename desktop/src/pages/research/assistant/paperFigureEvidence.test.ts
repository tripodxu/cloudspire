import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createEvidenceRef } from '../../../../../src/services/research/evidence'
import { paperFigureQueries, readPaperFigures } from './paperFigureEvidence'
import { planResearch } from './intent'

const pick = { id: 'edition', sourceId: 'pdf', revision: 'paper-r1', sourceRevision: 'file-r1' }
const other = { id: 'index', sourceId: 'index', revision: 'record' }
const picks = [other, pick]
const titles = ['Metadata', 'Methods paper']
function span(quote: string, sourceId = 'pdf', revision = 'file-r1', page = 2) {
  return { ref: createEvidenceRef({
    kind: 'paper', scopeId: 'project', sourceId, revision, unitId: 'page.' + page, text: quote,
  }, 0, quote.length), page, quote }
}
function response() {
  return {
    imageRead: false, rawDataRead: false, incomplete: false, coverage: [{ sourceId: 'pdf', status: 'text', matched: 1 }],
    figures: [{
      kind: 'table', number: '2', evidence: 'printed-row', label: span('Table 2'),
      caption: span('Table 2. Precipitation'), columns: [
        { heading: span('Lead'), value: span('12 h') },
        { heading: span('Bias (mm)'), value: span('−0.5'), unit: span('mm') },
      ], mentions: [],
    }],
  }
}

beforeEach(() => vi.stubGlobal('crypto', webcrypto))
afterEach(() => vi.unstubAllGlobals())

test('the composer keeps both original paths local and reuses exact paper references on a follow-up', () => {
  const args = { enabled: true, workDir: 'D:\\research', attachments: [] }
  const first = planResearch({ ...args, reuse: false, text: [
    '两项研究怎样分组？请分别核对原件。', '"D:\\research\\field notes.pdf"', '"D:\\research\\model.pdf"',
  ].join('\n') })
  expect(first).toMatchObject({ type: 'local', innovate: true,
    papers: [{ path: 'D:\\research\\field notes.pdf' }, { path: 'D:\\research\\model.pdf' }] })
  for (const text of ['请看论文 Figure 1 的原图，核对图例和图注。', '仅本机，核对论文表 1 中的百分数。', 'Which unit does Table 2 use?']) {
    const followup = planResearch({ ...args, reuse: true, text, loaded: { readable: 2, repositories: [] } })
    expect(followup).toMatchObject({ type: 'local', reuse: true, papers: [] })
  }
})

test('paper questions use printed labels and leave unrelated page numbers and opt-outs alone', () => {
  expect(paperFigureQueries('请看图 ３（B），和 Fig. 3b、表 A1 对照')).toEqual(['Figure 3b', 'Table A1'])
  expect(paperFigureQueries('請核對圖4的圖例')).toEqual(['Figure 4'])
  expect(paperFigureQueries('Check Table II and Figure S2c')).toEqual(['Table II', 'Figure S2c'])
  expect(paperFigureQueries('请列出论文中的图表')).toEqual([])
  expect(paperFigureQueries('请分别核对图 1 和表 2')).toEqual(['Figure 1', 'Table 2'])
  expect(paperFigureQueries('Figure out how the papers define the anomaly.')).toBeUndefined()
  expect(paperFigureQueries('请勿读图表')).toBeUndefined()
  expect(paperFigureQueries('第 12 页降水量是多少？')).toBeUndefined()
  expect(paperFigureQueries('不要查看图 3，只总结摘要')).toBeUndefined()
  expect(paperFigureQueries('Do not read Figure 1')).toBeUndefined()
})

test('reads the selected original, reconciles paginated coverage and retains exact cell references', async () => {
  const found = response()
  const post = vi.fn().mockResolvedValueOnce({ ...found, figures: [], incomplete: true, nextCursor: 'next' })
    .mockResolvedValueOnce(found)
  const result = await readPaperFigures({ post, signal: new AbortController().signal }, picks, titles, ['Table 2'])
  expect(post).toHaveBeenCalledTimes(2)
  expect(post).toHaveBeenLastCalledWith('figures', {
    expectedPicks: picks, sourceIds: ['pdf'], limit: 20, cursor: 'next', queries: ['Table 2'],
  })
  expect(result).toMatchObject({ checked: 1, files: 1, incomplete: false, items: [{ title: titles[1] }] })
  expect(result.items[0]!.columns![1]!.value).toEqual(found.figures[0]!.columns[1]!.value)
})

test.each(['source', 'revision', 'digest', 'scope', 'page', 'unexpected-image', 'replay'])(
  'rejects %s without displaying unverified rows', async fault => {
    const found = response()
    const cell = found.figures[0]!.columns[1]!.value
    if (fault === 'source') Object.assign(cell, span(cell.quote, 'index'))
    if (fault === 'revision') Object.assign(cell, span(cell.quote, 'pdf', 'new'))
    if (fault === 'digest') cell.quote = '+0.5'
    if (fault === 'scope') cell.ref.scopeId = 'other'
    if (fault === 'page') cell.page++
    if (fault === 'unexpected-image') found.imageRead = true
    const post = vi.fn().mockResolvedValue(fault === 'replay' ? { ...found, nextCursor: 'same' } : found)
    await expect(readPaperFigures({ post, signal: new AbortController().signal }, picks, titles, [])).rejects.toThrow()
    expect(post.mock.calls.length).toBeLessThanOrEqual(2)
  },
)

test('link a printed value to the right paragraph without mixing pages, revisions or file identities', async () => {
  const found = response()
  const row = found.figures[0]!
  const otherPage = (quote: string) => span(quote, 'pdf', 'file-r1', 3)
  const mention = otherPage('See Table 2 for the forecast comparison.')
  const comparison = { condition: otherPage('12 h'), value: otherPage('−0.7 mm') }
  const item = { ...row, evidence: 'review', mentions: [mention], textComparison: comparison }
  const check = (change: Record<string, unknown>) => readPaperFigures({
    post: vi.fn().mockResolvedValue({ ...found, figures: [{ ...item, ...change }] }),
    signal: new AbortController().signal,
  }, picks, titles, ['Table 2'])
  const actual = await check({})
  expect(actual.items[0]?.textComparison).toEqual(comparison)
  expect(actual.incomplete).toBe(true)
  for (const changes of [
    { evidence: 'printed-row' }, { mentions: [] }, { columns: undefined },
    { textComparison: { ...comparison, value: { ...comparison.value, quote: '+0.7 mm' } } },
    { textComparison: { ...comparison, value: { ...comparison.value, page: 2 } } },
    { textComparison: { ...comparison, value: span('−0.7 mm', 'pdf', 'file-r2', 3) } },
    { textComparison: { ...comparison, condition: span('12 h', 'other', 'file-r1', 3) } },
    { mentions: [{ ...mention, page: 2 }] },
  ]) await expect(check(changes)).rejects.toThrow()
})

test('a continuation of a long reference on a different page stays with the mention', async () => {
  const found = response()
  const mention = span('As reported in Table 2 ...', 'pdf', 'file-r1', 3)
  const continuation = span('precipitation anomaly', 'pdf', 'file-r1', 3)
  const item = { ...found.figures[0], mentions: [mention], continuations: [continuation] }
  const result = await readPaperFigures({ post: vi.fn().mockResolvedValue({ ...found, figures: [item] }),
    signal: new AbortController().signal }, picks, titles, ['Table 2'])
  expect(result.items[0]?.mentions).toEqual([mention, continuation])
  expect(result.items[0]?.continuations).toEqual([])
})

function segment(text: string, paragraph: number, x: number, y: number, start = 0, end = text.length) {
  const ref = createEvidenceRef({
    kind: 'paper', scopeId: 'project', sourceId: 'pdf', revision: 'file-r1', unitId: 'page.2.part.' + paragraph, text,
  }, start, end)
  return { ref, quote: text.slice(start, end), page: 2, paragraph, method: 'text', pageWidth: 300, pageHeight: 400,
    bounds: { x, y, width: 50, height: 10 } }
}

const multi = 'Average  Maximum'
const lines = [
  [segment('in the reference period.', 2, 10, 40)],
  [segment(multi, 3, 10, 60, 0, 7), segment(multi, 3, 110, 60, 9)],
]
function review(changes: Record<string, unknown> = {}, queries = ['Table A2']) {
  const found = response()
  const table = { ...found.figures[0], label: span('表 A2'), number: 'A2',
    caption: span('表 A2. Observations'), columns: undefined, evidence: 'review', reason: 'uncertain-layout',
    reviewLines: lines, ...changes }
  return readPaperFigures({ signal: new AbortController().signal,
    post: vi.fn().mockResolvedValue({ ...found, figures: [table] }) }, picks, titles, queries)
}

test('keeps individually located, unassigned fragments for the explicitly selected printed table only', async () => {
  const result = await review({}, ['Figure 1', '表 A２'])
  expect(result.incomplete).toBe(true)
  expect(result.items).toMatchObject([{ title: 'Methods paper', evidence: 'review', reviewLines: lines }])
  expect(result.items[0]?.columns).toBeUndefined()
  for (const queries of [[], ['Table 2'], ['Figure A2'], ['Table A2a'], ['See Table A2'],
    ['Table 1', 'Table 2', 'Table 3', 'Table 4', 'Table A2']]) {
    await expect(review({}, queries)).rejects.toThrow()
  }
  for (const extra of [
    { kind: 'figure', label: span('Figure A2') }, { panel: 'a' }, { label: span('Table A2b') },
    { caption: span('表 A21. Other results') }, { caption: span('表 A2 shows other results.') },
    { panelText: span('a') }, { reason: 'duplicate-label' }, { reason: undefined }, { evidence: 'caption-only' },
    { columns: response().figures[0]!.columns }, { textComparison: { condition: span('12 h'), value: span('2') } },
    { continuations: [lines[0]![0]] }, { mentions: [lines[1]![0]] },
  ]) await expect(review(extra)).rejects.toThrow()
})

test('rejects unverified, duplicated, reordered or out-of-page fragments without exposing adjacent text', async () => {
  const first = lines[0]![0]!
  const { bounds } = first
  function replacement(sourceId: string, revision: string, page = 2) {
    const ref = createEvidenceRef({
      kind: 'paper', scopeId: 'project', sourceId, revision, unitId: 'page.' + page + '.part.2', text: first.quote,
    }, 0, first.quote.length)
    return { ref, page }
  }
  for (const change of [
    { quote: 'a different paragraph.' }, { method: 'ocr' }, { paragraph: 3 }, { page: 3 },
    replacement('other', 'file-r1'), replacement('pdf', 'file-r2'), replacement('pdf', 'file-r1', 3),
    { bounds: undefined }, { pageWidth: 301 }, { pageHeight: 0 },
    { bounds: { ...bounds, x: -1 } }, { bounds: { ...bounds, y: 391 } }, { bounds: { ...bounds, x: 251 } },
    { bounds: { ...bounds, width: 0 } }, { bounds: { ...bounds, height: -1 } },
    segment('x'.repeat(161), 2, 10, 40), segment('two\nlines', 2, 10, 40),
  ]) await expect(review({ reviewLines: [[{ ...first, ...change }], lines[1]] })).rejects.toThrow()

  const many = Array.from({ length: 9 }, (_, i) => Array.from({ length: 9 }, (_, j) => {
    const piece = segment('item', 10 + i * 9 + j, 5 + 30 * j, 40 + 15 * i)
    piece.bounds.width = 20
    return piece
  }))
  const limit = [many[0]!.slice(0, 8), many[1]!.slice(0, 6), ...many.slice(2, 8).map(line => line.slice(0, 1))]
  expect((await review({ reviewLines: limit })).items[0]?.reviewLines).toEqual(limit)
  for (const reviewLines of [
    [], [lines[0]], [[], lines[1]], [lines[1], lines[0]], [lines[0], [...lines[1]!].reverse()],
    [lines[0], [{ ...first, bounds: { ...bounds, y: 60 } }]],
    [lines[0], [lines[1]![0], segment(multi, 3, 115, 60, 5)]],
    [lines[0], [lines[1]![0], segment('misaligned', 4, 110, 85)]],
    [lines[0], [lines[1]![0], segment('overlap', 4, 50, 60)]],
    many.slice(0, 3).map(line => line.slice(0, 7)), many.map(line => line.slice(0, 1)), many.slice(0, 2),
  ]) await expect(review({ reviewLines })).rejects.toThrow()
})

test('a sparse first page cannot push the visible scan past the row budget', async () => {
  const found = response()
  const post = vi.fn().mockImplementation((_route, { cursor, limit }) => {
    const count = cursor ? limit : 7
    return { ...found, figures: Array(count).fill(found.figures[0]), incomplete: true, nextCursor: (cursor ?? '') + 'c' }
  })
  const result = await readPaperFigures({ post, signal: new AbortController().signal }, picks, titles, ['Table 2'])
  expect(post.mock.calls.map(c => c[1].limit)).toEqual([20, 20, 13])
  expect(result.items).toHaveLength(40)
  expect(result.incomplete).toBe(true)
})

test('a bounded scan reports unavailable files, additional results and unsearched labels', async () => {
  const found = { ...response(), figures: [], incomplete: true, coverage: [{ sourceId: 'pdf', status: 'unavailable', matched: 0 }] }
  const post = vi.fn().mockResolvedValue(found)
  const controller = new AbortController()
  const read = () => readPaperFigures({ post, signal: controller.signal }, picks, titles,
    ['Figure 1', 'Table 2', 'Figure 3', 'Table 4', 'Figure 5'])
  expect(await read()).toEqual({ files: 1, checked: 0, incomplete: true, items: [] })
  expect(post.mock.calls[0]![1].queries).toHaveLength(4)
  controller.abort()
  await expect(read()).rejects.toThrow()
  expect(post).toHaveBeenCalledTimes(1)
})
