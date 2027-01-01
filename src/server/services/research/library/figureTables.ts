import type { PaperUnit } from './pdf.js'
import { uncertainPdfNotation } from './pdfLayout.js'

export type Span = { unit: PaperUnit; start: number; end: number }
type Cell = Span & { box: NonNullable<ReturnType<typeof textBounds>>; text: string }
export type TableRow = { headings: Cell[]; values: Cell[] }

// The PDF reader stores run boxes. A subspan can share a run with a
// neighboring word, so these bounds must never be treated as a pixel crop.
export function textBounds({ unit, start, end }: Span) {
  let x = Infinity, y = Infinity, right = 0, bottom = 0
  for (const box of unit.boxes) {
    if (box.start >= end || box.end <= start) continue
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
  }
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y }
}

function cells(unit: PaperUnit) {
  if (unit.method !== 'text' || /[\r\n]/u.test(unit.text) || uncertainPdfNotation(unit).length) return []
  const parts = unit.text.split('\t')
  if (parts.length > 8) return []
  const result: Cell[] = []
  let offset = 0
  for (const part of parts) {
    const text = part.trim()
    if (!text || text.length > 160) return []
    const start = offset + part.indexOf(text)
    const range = { unit, start, end: start + text.length }
    const box = textBounds(range)
    if (!box) return []
    result.push({ ...range, box, text })
    offset += part.length + 1
  }
  return result
}

function aligned(a: Cell, b: Cell) {
  const tolerance = Math.max(a.box.height, b.box.height)
  return [0, 0.5, 1].some(n =>
    Math.abs(a.box.x + n * a.box.width - b.box.x - n * b.box.width) <= tolerance)
}

const number = /^[<>≤≥≈~]?\s*[+−-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[Ee][+−-]?\d+)?(?:\s*±\s*\d+(?:\.\d+)?)?$/u
const numeric = (value: string) => number.test(value.replace(/\s*[%％]$/u, ''))

// The default parser keeps each column as a separate unit. The optional
// layout parser joins aligned cells with tabs. Reconcile both from the
// original geometry, retaining the original per-unit offsets in either case.
export function printedRows(units: PaperUnit[], index: number): TableRow[] {
  const caption = units[index]!
  let previous: Cell['box'] | undefined = caption.boxes[0]
  if (!previous || caption.method !== 'text') return []
  const rows: Cell[][] = []
  for (let i = index + 1; i < units.length; i++) {
    const unit = units[i]!
    if (unit.page !== caption.page || /^(?:table|fig(?:ure)?\.?|表|图)\s*(?:[a-z]?\d|[IVX]+\b)/iu.test(unit.text)) break
    const parts = cells(unit)
    const first = parts[0]?.box
    if (!first) break
    const step = first.y - previous.y
    const height = Math.max(previous.height, first.height)
    if (step >= height * 2.5 || step < -height * 0.35) break
    if (step > height * 0.35) {
      if (rows.at(-1)?.length === 1) break
      rows.push([])
      previous = first
    }
    const row = rows.at(-1)
    if (!row || row.length + parts.length > 8) return []
    for (const cell of parts) {
      const last = row.at(-1)?.box
      if (Math.abs(cell.box.y - previous.y) > height * 0.35 ||
          last && cell.box.x <= last.x + last.width) return []
      row.push(cell)
    }
  }
  if (rows.at(-1)?.length === 1) rows.pop()
  const headings = rows.shift()
  if (!headings || !rows.length || headings.some(c => numeric(c.text)) ||
      new Set(headings.map(c => c.text)).size !== headings.length) return []
  // A second header tier, missing cell, or shifted row invalidates the
  // association. Never guess column assignments or carry them across pages.
  if (rows.some(row => row.length !== headings.length || !row.some(c => numeric(c.text)) ||
      row.some((cell, i) => !aligned(headings[i]!, cell)))) return []
  return rows.map(values => ({ headings, values }))
}

// Only literal, single-scale labels with conventional symbols. Bare
// qualifiers such as (control) or (n=30) are not units. Preserve glyphs.
const symbol = /^(?:(?:[fpnumµμkMGThc]?)(?:m|s|g|K|Pa|W|J|Hz|V|A|N|mol)|%|‰|°[CF]?|h|hr|day|d|min|yr|km|mm|kg|dB[Z]?|ppm|ppb)(?:\^?[+-]?[1-9])?$/u
function asUnit(value: string) {
  return value.normalize('NFKC').replaceAll('−', '-').split(/\s*[/·⋅]\s*|\s+/u).every(part => symbol.test(part))
}

function subspan(cell: Cell, token: string): Span {
  const start = cell.start + cell.text.lastIndexOf(token)
  return { unit: cell.unit, start, end: start + token.length }
}

export function printedUnit(heading: Cell, value: Cell): {
  unitStatus: 'heading' | 'value' | 'unstated' | 'ambiguous'; unit?: Span
} {
  const suffix = /(?:\[([^\][()]+)\]|\(([^()[\]]+)\)|（([^（）]+)）)$/u.exec(heading.text)
  const token = (suffix?.[1] ?? suffix?.[2] ?? suffix?.[3])?.trim()
  const percent = value.text.match(/[%％]$/u)?.[0]
  if (!numeric(value.text) && /\d/u.test(value.text) && token) return { unitStatus: 'ambiguous' }
  if (/[()[\]（）%％]/u.test(heading.text.slice(0, suffix?.index)) || suffix && (!token || !asUnit(token)) ||
      percent && token && token.normalize('NFKC') !== '%') return { unitStatus: 'ambiguous' }
  if (token) return { unitStatus: 'heading', unit: subspan(heading, token) }
  if (percent) return { unitStatus: 'value', unit: subspan(value, percent) }
  return { unitStatus: 'unstated' }
}
