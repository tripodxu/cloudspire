import { printedLabels } from '../../../../shared/researchPaperLabels.js'
import { printedUnit, textBounds, type Span, type TableRow } from './figureTables.js'
import type { PaperUnit } from './pdf.js'
import { uncertainPdfNotation } from './pdfLayout.js'

export type TextComparison = { condition: Span; value: Span }

// A table label alone does not establish which measurement a sentence describes.
// Require a second exact row in the same passage, with both printed units. This
// is a cue to compare denominators, not a correction or a scientific verdict.
function decimal(raw: string) {
  const text = raw.replaceAll('−', '-')
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(text) || text.length > 15) return
  const value = Number(text)
  return { value, places: text.split('.')[1]?.length ?? 0 }
}

function quantity(row: TableRow, index: number) {
  const cell = row.values[index]!
  const printed = printedUnit(row.headings[index]!, cell).unit
  const number = decimal(cell.text.replace(/\s*[%％]$/u, ''))
  if (!number || !printed) return
  const symbol = printed.unit.text.slice(printed.start, printed.end).normalize('NFKC')
  return { ...number, symbol }
}

function indexedRows(rows: TableRow[]) {
  const index = new Map<number, { row: TableRow; value: number; places: number }>()
  let keyUnit: string | undefined, valueUnit: string | undefined
  if (rows.length < 2) return
  for (const row of rows) {
    if (row.headings.length !== 2 || row.values.length !== 2) return
    const key = quantity(row, 0)
    const result = quantity(row, 1)
    if (!key || !result || index.has(key.value)) return
    keyUnit ??= key.symbol
    valueUnit ??= result.symbol
    if (key.symbol !== keyUnit || result.symbol !== valueUnit) return
    index.set(key.value, { row, value: result.value, places: result.places })
  }
  return { index, keyUnit, valueUnit }
}

// Match whole, simple decimal measurements. Do not convert units, consume the
// tail of a range/exponent, or split a compound unit into its numerator.
const measured = /(?<![\p{Script=Latin}\d_.,+−–—±-])([+−-]?(?:\d+(?:\.\d+)?|\.\d+)) *([%％‰]|°[CF]?|℃|[a-zA-Zµμ]+(?:\/[a-zA-Zµμ]+)?)(?![\p{Script=Latin}\p{N}_/·⋅^%％])/gu
const qualified = /[±≈~<>≤≥≲≳=–—]|(?:[+−-]|\d\s*[-−+,，]|\b(?:about|roughly|approximately|at least|at most|above|below|over|under|around|nearly|to|vs|between|from|less than|more than)|约|至少|至多|不到|超过|大于|小于)\s*[(（]?\s*$/iu

const suffix = /^\s*(?:[±/·⋅^–—-]|[a-zµμ]{1,8}\s*(?:\^|[+−⁺⁻-])[\d⁰¹²³⁴⁵⁶⁷⁸⁹]|(?:to|per|points?|CI|confidence|uncertainty|interval)\b|个百分点|置信区间)/iu

// A common unit is not a common measurement. An explicitly named statistic
// or acronym that is absent from the result column rules out this pairing.
function unrelated(description: string, heading: string) {
  if (/\b(?:not|neither|rather than|except|instead of)\b|并非|並非|不是|未达|不足/iu.test(description)) return true
  const terms = description.match(/\b[A-Z]{2,}\b/gu) ?? []
  const metrics = description.match(/\b(?:bias|mean|median|variance|spread|rmse|mae|mse|percentile)\b|均方根误差|平均绝对误差|偏差|方差|中位数/giu) ?? []
  const lower = heading.toLowerCase()
  const words = new Set(lower.match(/[a-z]+/gu))
  return [...terms, ...metrics].some(term => /^[a-z]/iu.test(term)
    ? !words.has(term.toLowerCase()) : !lower.includes(term))
}

function passage(units: PaperUnit[], at: number) {
  const first = units[at]
  if (!first) return
  const labels = printedLabels(first.text)
  if (labels.length !== 1 || labels[0]!.kind !== 'table') return
  const tokens: Array<{ span: Span; offset: number; symbol: string; value: number; places: number }> = []
  let text = ''
  let previous: ReturnType<typeof textBounds>
  for (const unit of units.slice(at, at + 8)) {
    if (unit.method !== 'text' || unit.page !== first.page || unit.section !== first.section ||
        /[\t\r\n]/u.test(unit.text) || unit.text.length > 1024 || uncertainPdfNotation(unit).length) break
    const bounds = textBounds({ unit, start: 0, end: unit.text.length })
    if (!bounds) break
    if (previous) {
      const step = bounds.y - previous.y
      const em = previous.height
      if (step < em * 0.6 || step > em * 1.75 || Math.abs(bounds.x - previous.x) > em ||
          Math.abs(bounds.height - em) > em * 0.25 || printedLabels(unit.text).length) break
    }
    const start = previous ? 0 : labels[0]!.end
    const run = unit.text.slice(start)
    for (const m of run.matchAll(measured)) {
      const number = decimal(m[1]!)
      if (!number) continue
      const i = start + m.index
      tokens.push({ ...number, offset: text.length + m.index, symbol: m[2]!.normalize('NFKC'),
        span: { unit, start: i, end: i + m[0].length } })
    }
    text += run + '\n'
    previous = bounds
  }
  return { tokens, text }
}

export function differingTableValues(rows: TableRow[], units: PaperUnit[], mention: number) {
  const table = indexedRows(rows)
  if (!table) return
  const { index, keyUnit, valueUnit } = table
  const evidence = passage(units, mention)
  if (!evidence) return
  const { tokens, text } = evidence
  const differences = new Map<TableRow, TextComparison>()
  const seen = new Set<TableRow>()
  let confirmed = false
  for (const [i, key] of tokens.entries()) {
    if (key.symbol !== keyUnit) continue
    const entry = index.get(key.value)
    if (!entry) continue
    if (seen.has(entry.row)) return
    seen.add(entry.row)
    const result = tokens[i + 1]
    if (!result || result.symbol !== valueUnit || keyUnit === valueUnit && index.has(result.value)) continue
    const before = text.slice(Math.max(0, key.offset - 36), key.offset).split(/[.;。；!?！？]/u).pop()!
    const between = text.slice(key.offset + key.span.end - key.span.start, result.offset)
    const end = result.offset + result.span.end - result.span.start
    const after = text.slice(end, end + 48)
    const next = tokens[i + 2]
    const ambiguous = next?.symbol === valueUnit && !(next.symbol === keyUnit && index.has(next.value)) &&
      !/[.;。；!?！？]/u.test(text.slice(end, next.offset))
    if (ambiguous || unrelated(before + ' ' + between, entry.row.headings[1]!.text)) continue
    if (between.length > 80 || /[\d.;。；!?！？]/u.test(between) || qualified.test(before) ||
        qualified.test(between) || suffix.test(between) || suffix.test(after)) continue
    if (entry.value === result.value) confirmed = true
    else {
      const tolerance = 0.5 * 10 ** -Math.min(entry.places, result.places)
      const noise = Number.EPSILON * Math.max(1, Math.abs(entry.value), Math.abs(result.value))
      if (Math.abs(entry.value - result.value) > tolerance + noise) {
        differences.set(entry.row, { condition: key.span, value: result.span })
      }
    }
  }
  if (confirmed && differences.size) return differences
}
