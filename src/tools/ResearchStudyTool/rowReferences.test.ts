import { expect, test } from 'bun:test'
import { rowReferenceIssues, type RowAnchor } from './rowReferences.js'

const utc = '2019-09-30T22:30:00.000Z'
const point = { table: 'first', row: 4, line: 5, utc }
const local = '2019-10-01T00:30+02:00'

function errors(text: string, anchors: RowAnchor[] = [point]) {
  return rowReferenceIssues(text, anchors).map(({ start, end }) => text.slice(start, end))
}

test('only the incorrect position in a located sentence is marked', () => {
  const target = '📍 时间 ' + local + '；'
  expect(errors(target + '数据索引（从0开始）为 4，文件第5行。')).toEqual(['数据索引（从0开始）为 4'])
  expect(errors(target + '数据行第 4 行（从 0 开始），含表头为第 5 行。')).toEqual(['数据行第 4 行（从 0 开始）'])
  expect(errors(target + '按 1 起算的数据行是第 4 行，不含表头第 4 行。')).toEqual([])
  expect(errors(target + '从０开始的索引为１，文件第２行。', [{ ...point, row: 1, line: 2 }])).toEqual(['从０开始的索引为１'])
  expect(errors(target + '从０开始的索引为０，文件第２行。', [{ ...point, row: 1, line: 2 }])).toEqual([])
  const english = 'At ' + utc + ', data row 3 (zero-based), file line 4.'
  expect(errors(english)).toEqual(['file line 4'])
  expect(errors(english, [{ table: 'first', row: 4, utc }])).toEqual([])
  expect(errors('At ' + local + ', data row 4 (zero-based).')).toEqual(['data row 4 (zero-based)'])
  expect(errors('At ' + utc + ', zero-based data index 4, file line 4.')).toEqual(['zero-based data index 4', 'file line 4'])
})

test('only an unambiguous timestamp and original table can support a location check', () => {
  const bad = local + ' 对应文件第4行。'
  expect(errors(bad, [])).toEqual([])
  expect(errors(bad, [point, { ...point }])).toEqual(['文件第4行'])
  expect(errors(bad, [point, { ...point, table: 'second' }])).toEqual([])
  expect(errors(bad, [point, { ...point, row: 2, line: 3 }])).toEqual([])
  for (const text of [
    '2019-09-30T22:30-00:00 对应文件第4行。',
    '2019-09-30T22:30 对应文件第4行。',
    '2019-09-30T22:31Z 对应文件第4行。',
    '2019-09-30T22:31Z 与 ' + bad,
    local + '。另一份文件第4行。',
    local + ' 是否对应文件第4行？',
    local + ' 原文为“文件第4行”。',
    local + ' 文件 3 已读取。',
    local + ' 数据行第2行至第4行。',
    'At ' + utc + ', data row count: 7, index 8 and row 1.',
    'At ' + utc + ', data row 3.141, data row 2–5.',
    'At ' + utc + ', no data row 7 is implied.',
    'At ' + utc + ', see line 9 of the parser source.',
    'At ' + utc + ', not data row 5.',
  ]) expect(errors(text), text).toEqual([])
})
