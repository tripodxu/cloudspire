import { expect, test } from 'bun:test'
import { printedRows, printedUnit, reviewTableLines } from './figureTables.js'
import type { PaperUnit } from './pdf.js'
import { differingTableValues } from './tableComparison.js'

function line(y: number, parts: [number, string, number][], separator = ' '): PaperUnit {
  let text = ''
  const boxes = parts.map(([x, part, width]) => {
    if (text) text += separator
    const start = text.length
    text += part
    return { start, end: text.length, x, y, width, height: 10 }
  })
  return { unitId: 'line-' + y + '-' + boxes[0]!.x, page: 1, paragraph: y, section: 'body', method: 'text', text, boxes }
}

function readings() {
  return [
    line(30, [[30, 'Table 2.', 36], [70, 'Nightly temperature and frequency of', 180]]),
    line(42, [[30, 'freezing conditions at the coastal station.', 190]]),
    line(69, [[56, 'Minimum (K)', 70], [140, 'Frost frequency', 88]]),
    line(87, [[56, '271.6', 25]]), line(87, [[140, '85 %', 19]]),
    line(99, [[56, '270.4', 25]]), line(99, [[140, '91 %', 19]]),
    line(111, [[56, '274.8', 25]]), line(111, [[140, '0 %', 15]]),
    line(144, [[30, 'The seasonal pattern is discussed below.', 180]]),
  ]
}

test('wrapped captions and a spaced single-tier header retain exact run and cell offsets', () => {
  const units = readings()
  const rows = printedRows(units, 0)
  expect(rows.map(r => r.values.map(c => c.text))).toEqual([['271.6', '85 %'], ['270.4', '91 %'], ['274.8', '0 %']])
  const { headings, values } = rows[1]!
  expect(headings.map(h => h.text)).toEqual(['Minimum (K)', 'Frost frequency'])
  expect(headings[1]!.unit).toBe(units[2]!)
  expect(headings[1]!.start).toBe(units[2]!.text.indexOf('Frost'))
  expect(values[1]!.unit).toBe(units[6]!)
  expect(rows[1]!.captionParts).toEqual([{ unit: units[1]!, start: 0, end: units[1]!.text.length }])
  expect(printedUnit(headings[0]!, values[0]!).unit).toMatchObject({ start: 9, end: 10 })
  expect(printedUnit(headings[1]!, values[1]!).unit).toMatchObject({ start: 3, end: 4 })
  for (const row of rows) {
    for (const c of [...row.values, ...row.headings]) expect(c.unit.text.slice(c.start, c.end)).toBe(c.text)
  }
})

test('compare two explicit printed measurements across a line wrap without picking a winner', () => {
  const rows = printedRows(readings(), 0)
  const reference = line(150, [[30, '见表 2，在271.6 K时为85%；在270.4 K时为', 160]])
  const other = line(162, [[30, '89.2％，见下文。', 90]])
  const result = differingTableValues(rows, [reference, other], 0)
  expect(result?.size).toBe(1)
  const { condition, value } = result!.get(rows[1]!)!
  expect(condition.unit).toBe(reference)
  expect(value.unit).toBe(other)
  expect(reference.text.slice(condition.start, condition.end)).toBe('270.4 K')
  expect(other.text.slice(value.start, value.end)).toBe('89.2％')
  expect(rows[1]!.values[1]!.text).toBe('91 %')
  for (const changed of [
    { ...other, method: 'ocr' as const }, { ...other, page: 2 }, { ...other, section: 'methods' as const },
    { ...other, boxes: [] }, line(162, [[320, other.text, 90]]), line(184, [[30, other.text, 90]]),
    line(162, [[30, 'See Table 4 for 89.2 %.', 160]]),
  ]) {
    expect(differingTableValues(rows, [reference, changed], 0)).toBeUndefined()
  }
})

test('reject uncertain, unmatched, duplicate or rounded pairs even next to a valid row', () => {
  const rows = printedRows(readings(), 0)
  function compare(text: string, input = rows) {
    return differingTableValues(input, [line(150, [[30, 'See Table 2. ' + text, 250]])], 0)
  }
  const known = 'At 271.6 K we measured 85 %. '
  const different = 'At 270.4 K the rate was 87 %.'
  expect(compare(known + different)?.size).toBe(1)
  expect(compare(different)).toBeUndefined()
  expect(compare(known + different, [rows[0]!, rows[1]!, rows[1]!])).toBeUndefined()
  for (const text of [
    'At 270.4 K the rate was 90.5 %.', 'At 270.4 K the rate was 91.4 %.',
    'At 270.4 K the rate was 87 ‰.', 'At 270.4 °C the rate was 87 %.',
    'At 270.4 K the rate was 87.', 'At 270.4 K the rate was 87 % per day.',
    'At 270.4 K the rate was below 87 %.', 'At 270.4 K we found about 87 %.',
    'At 270.4 K the rate was 87 % ± 4 %.', 'At 270.4 K the rate was 87–89 %.',
    'At 270.4 K the rate was 7.2e+1 %.', 'At 270.4 K the rate was < 87 %.',
    'At 270.4 K under scenario 2 the rate was 87 %.', 'At 270.4 K. A different season had 87 %.',
    'At 270.4 K the 95 % CI covered 87 %.', 'At 270.4 K s−1 the rate was 87 %.',
    'At 270.4 K the rate was 87,6 %.', 'At 270.4 K the rate was 87 %–92 %.',
    different + ' Again at 270.4 K we found 91 %.', 'At 270.4 K or 271.6 K we measured 87 %.',
    'At 270.4 K, Table 7 indicates 87 %.',
  ]) {
    expect(compare(known + text), text).toBeUndefined()
  }
})

test('another column outside the continued caption is never read as a heading or cell', () => {
  const units = readings()
  units[0] = line(30, [[30, '表 II：', 36], [70, '每日最低温与', 180]])
  units[1] = line(42, [[30, '结霜频率。', 80], [280, 'unrelated paragraph', 80]], '\t')
  const rows = printedRows(units, 0)
  expect(rows).toHaveLength(3)
  const [part] = rows[0]!.captionParts!
  expect(part!.unit.text.slice(part!.start, part!.end)).toBe('结霜频率。')
  units[1] = line(42, [[30, '结霜频率。', 80], [145, 'another group', 80]], '\t')
  expect(printedRows(units, 0)).toEqual([])
})

test('three ordered caption spans and tabbed body rows can support three distinct columns', () => {
  const row = (y: number, a: string, b: string, c: string) =>
    line(y, [[42, a, 28], [110, b, 28], [175, c, 28]], '\t')
  const units = [
    line(30, [[30, 'Table S3. Rainfall statistics on days when', 220]]),
    line(42, [[30, 'the sensors at both elevations reported', 213]]),
    line(54, [[30, 'a complete record within the selected', 213]]),
    line(66, [[30, 'summer months.', 86]]),
    line(90, [[42, 'Day', 32], [110, 'Rain [mm]', 49], [175, 'Count', 36]]),
    row(108, '1', '8.21', '25'), row(120, '2', '0.09', '48'),
    line(150, [[30, 'The coastal stations differ considerably.', 219]]),
  ]
  const result = printedRows(units, 0)
  expect(result[0]!.captionParts?.map(c => c.unit)).toEqual(units.slice(1, 4))
  expect(result[1]!.values.map(c => c.text)).toEqual(['2', '0.09', '48'])
  units.splice(3, 1, line(66, [[30, 'summer', 35]]), line(78, [[30, 'months.', 40]]))
  for (const unit of units.slice(5)) for (const box of unit.boxes) box.y += 12
  expect(printedRows(units, 0)).toEqual([])
})

test('complex table excerpts preserve wraps and whole lines without crossing a gap or assigning columns', () => {
  function nested() {
    const units = readings()
    units.splice(3, 0, line(78, [[56, 'Early', 40], [140, 'Late', 40]], '\t'))
    return units.map(u => ({ ...u, pageWidth: 300, pageHeight: 700 }))
  }
  const units = nested()
  expect(printedRows(units, 0)).toEqual([])
  const preview = reviewTableLines(units, 0)
  expect(preview?.map(parts => parts.map(p => p.unit.text.slice(p.start, p.end)))).toEqual([
    ['freezing conditions at the coastal station.'], ['Minimum (K) Frost frequency'],
    ['Early', 'Late'], ['271.6', '85 %'], ['270.4', '91 %'],
  ])
  for (const [reason, change] of [
    ['incomplete caption', (u: PaperUnit[]) => { u[1]!.text = u[1]!.text.slice(0, -1) }],
    ['prose follows a complete caption', (u: PaperUnit[]) => { u[0]!.text += '.' }],
    ['prose after a gap', (u: PaperUnit[]) => { u[2]!.text = 'A separate finding was 65%.' }],
    ['mixed columns', (u: PaperUnit[]) => { u[1]!.boxes[0]!.x += 75 }],
    ['different page', (u: PaperUnit[]) => { u[7]!.page = 2 }],
    ['OCR', (u: PaperUnit[]) => { u[4]!.method = 'ocr' }],
    ['other caption', (u: PaperUnit[]) => { u[2]!.text = 'Figure 1. Shared criterion.' }],
    ['not repeated', (u: PaperUnit[]) => { u[7]!.boxes[0]!.x += 54 }],
    ['overlapping', (u: PaperUnit[]) => { u[5]!.boxes[0]!.x = 66 }],
    ['off paper', (u: PaperUnit[]) => { for (const unit of u) unit.pageWidth = 115 }],
    ['unknown page geometry', (u: PaperUnit[]) => { delete u[3]!.pageHeight }],
    ['superscript', (u: PaperUnit[]) => { u[3]!.boxes[1]!.y -= 5 }],
    ['partial line', (u: PaperUnit[]) => { u[7]!.text = '2'.repeat(161) }],
  ] as const) {
    const changed = nested()
    change(changed)
    expect(reviewTableLines(changed, 0), reason).toBeUndefined()
  }
})

test('spaced headers cannot authorize a shifted, missing, overlapping or mixed row', () => {
  for (const [reason, change] of [
    ['one row', (u: PaperUnit[]) => u.splice(5, 4)],
    ['truncated after two rows', (u: PaperUnit[]) => u.splice(7)],
    ['gap in row cadence', (u: PaperUnit[]) => { for (const i of [7, 8]) u[i]!.boxes[0]!.y += 11 }],
    ['farther row of the same table', (u: PaperUnit[]) => { for (const i of [7, 8]) u[i]!.boxes[0]!.y += 16 }],
    ['another row after a gap', (u: PaperUnit[]) => u.splice(9, 0, line(138, [[30, 'Winter', 42], [140, '3 %', 15]], '\t'))],
    ['lost cell in the last row', (u: PaperUnit[]) => u.splice(8, 1)],
    ['shifted last cell', (u: PaperUnit[]) => { u[8]!.boxes[0]!.x += 12 }],
    ['additional same-line cell', (u: PaperUnit[]) => u.splice(9, 0, line(111, [[200, '8', 6]]))],
    ['overlap', (u: PaperUnit[]) => { u[3]!.boxes[0]!.width = 93 }],
    ['prose immediately below', (u: PaperUnit[]) => u.splice(9, 0, line(123, [[56, 'Some text', 50]]))],
    ['OCR', (u: PaperUnit[]) => { u[6]!.method = 'ocr' }],
    ['different scale', (u: PaperUnit[]) => { u[6]!.boxes[0]!.height = 4 }],
    ['missing percent sign', (u: PaperUnit[]) => { u[6] = line(99, [[140, '91', 11]]) }],
    ['split across pages', (u: PaperUnit[]) => { u[4]!.page = 2 }],
  ] as const) {
    const units = readings()
    change(units)
    expect(printedRows(units, 0), reason).toEqual([])
  }
})

test('a list of aligned numbers in prose and uncertain header boundaries remain unassigned', () => {
  for (const [reason, change] of [
    ['reference in prose', (u: PaperUnit[]) => { u[0] = line(30, [[30, 'Table 4 shows the monthly values of', 220]]) }],
    ['new paragraph after caption', (u: PaperUnit[]) => { u[0] = line(30, [[30, 'Table 4. Historical data were lost.', 220]]) }],
    ['no visual gutter', (u: PaperUnit[]) => { u[2]!.boxes[0]!.width = 82 }],
    ['single text run', (u: PaperUnit[]) => { u[2] = line(69, [[56, 'Minimum (K) Frost frequency', 172]]) }],
    ['two header tiers', (u: PaperUnit[]) => u.splice(3, 0, line(78, [[56, 'East', 40], [140, 'West', 40]]))],
    ['subgroup', (u: PaperUnit[]) => u.splice(7, 0, line(105, [[56, 'Winter', 40]]))],
    ['duplicate label', (u: PaperUnit[]) => { u[2] = line(69, [[56, 'Dry', 50], [140, 'Dry', 50]]) }],
    ['new figure', (u: PaperUnit[]) => { u[1] = line(42, [[30, 'Figure 3. A different study.', 177]]) }],
    ['new table in header', (u: PaperUnit[]) => { u[2] = line(69, [[56, 'Table 3.', 45], [140, 'Season', 45]]) }],
  ] as const) {
    const units = readings()
    change(units)
    expect(printedRows(units, 0), reason).toEqual([])
  }
})
