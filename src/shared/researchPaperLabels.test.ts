import { expect, test } from 'bun:test'
import { printedLabels } from './researchPaperLabels.js'

test('queries and PDF captions resolve the same number and panel without discarding offsets', () => {
  const text = '对照表 A１ 和图 ２（B），另核对 Fig. 2b 与 Table II。'
  const labels = printedLabels(text, 4)
  expect(labels.map(({ kind, number, panel }) => [kind, number, panel])).toEqual([
    ['table', 'A1', undefined], ['figure', '2', 'b'], ['figure', '2', 'b'], ['table', 'II', undefined],
  ])
  expect(labels.map(({ start, end }) => text.slice(start, end))).toEqual(['表 A１', '图 ２（B）', 'Fig. 2b', 'Table II'])
  expect(printedLabels('stable 3, Figure 1234567 or Table 2xz')).toEqual([])
})
