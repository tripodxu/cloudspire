import { printedLabels } from '../../../../tools/ResearchLibraryTool/input.js'
import type { PaperUnit } from './pdf.js'
import { uncertainPdfNotation } from './pdfLayout.js'

export type Span = { unit: PaperUnit; start: number; end: number }
type Cell = Span & { box: NonNullable<ReturnType<typeof textBounds>>; text: string }
export type TableRow = { headings: Cell[]; values: Cell[]; captionParts?: Span[] }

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
function separatedRows(units: PaperUnit[], index: number): TableRow[] {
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

// Require a definite end to a wrapped caption. Preserve each original offset.
function wrappedCaption(units: PaperUnit[], index: number) {
  const caption = units[index]!
  const [label, extra] = printedLabels(caption.text)
  const area = textBounds({ unit: caption, start: 0, end: caption.text.length })
  if (!area || caption.method !== 'text' || label?.kind !== 'table' || label.start || label.panel || extra ||
      !/^[.:：。]/u.test(caption.text.slice(label.end)) || /[\r\n\t]/u.test(caption.text)) return
  const { x, y, width, height: em } = area
  const captionParts: Span[] = []
  let lastY = y
  let title = caption.text
  let i = index + 1
  while (!/[.。:：]$/u.test(title.trimEnd())) {
    const next = units[i++]
    if (captionParts.length >= 3 || !next || next.page !== caption.page) return
    const [line, ...others] = cells(next)
    if (!line || printedLabels(line.text).length || Math.abs(line.box.x - x) > 0.5 * em ||
        line.box.y - lastY < 0.8 * em || line.box.y - lastY > 1.5 * em ||
        line.box.x + line.box.width > x + width + 0.5 * em ||
        others.some(c => c.box.x < x + width + em)) return
    captionParts.push({ unit: next, start: line.start, end: line.end })
    title = line.text
    lastY = line.box.y
  }

  return { i, captionParts, area, lastY }
}

// Keep a small, literal excerpt when a table has a multi-level heading,
// uneven rows or a mixture of labels and numbers. Alignment only establishes
// that the lines form a grid. It never binds a value to a heading or unit.
export function reviewTableLines(units: PaperUnit[], index: number): Span[][] | undefined {
  const caption = units[index]!
  const boundary = wrappedCaption(units, index)
  if (!boundary || uncertainPdfNotation(caption).length) return
  const { area: { x, height: em, width }, captionParts } = boundary
  const { pageWidth, pageHeight, page } = caption
  if (!pageWidth || !pageHeight || x < 0 || x + width > pageWidth) return
  const lines: Span[][] = captionParts.map(part => [part])
  let pos = boundary.i
  let prev = boundary.lastY
  let count = lines.length
  let grid = false
  let sample: Cell[] | undefined
  const valid = (unit: PaperUnit, y: number) =>
    unit.pageWidth === pageWidth && unit.pageHeight === pageHeight && unit.page === page &&
      !/[\u2028\u2029]/u.test(unit.text) &&
      unit.section !== 'references' && unit.boxes.every(box =>
        Math.abs(box.height - em) <= 0.2 * em && Math.abs(box.y - y) <= 0.2 * em &&
        box.y >= 0 && box.y + box.height <= pageHeight &&
        box.x >= Math.max(0, x - 0.5 * em) && box.x + box.width <= Math.min(pageWidth, x + width + 0.5 * em))
  if (!valid(caption, boundary.area.y) ||
      captionParts.some(s => !valid(s.unit, s.unit.boxes[0]!.y))) return
  for (let n = 0; n < 5; n++) {
    const y = units[pos]?.boxes[0]?.y
    if (y === undefined) return
    const step = (y - prev) / em
    if (n === 0 ? step < 1.5 || step > 3 : step < 0.8 || step > 2.15) return
    const line: Cell[] = []
    while (pos < units.length) {
      const unit = units[pos]!
      if (unit.page !== page || (unit.boxes[0]?.y ?? y) > y + 0.35 * em) break
      if (!valid(unit, y) || printedLabels(unit.text).length || /[.!?。！？]$/u.test(unit.text.trimEnd())) return
      const parts = cells(unit)
      if (!parts.length || line.length + parts.length > 8) return
      for (const part of parts) {
        const last = line.at(-1)?.box
        if (last && part.box.x <= last.x + last.width) return
        line.push(part)
      }
      pos++
    }
    count += line.length
    if (!line.length || count > 20) return
    lines.push(line)
    prev = y
    if (line.length < 2 || !line.some(c => /^[<>≤≥≈~(（+−-]?\s*\d/u.test(c.text))) {
      if (sample || !line.some(c => /\p{L}/u.test(c.text))) return
      grid ||= line.length > 1
      continue
    }
    if (!grid) return
    if (sample) {
      // Two distinct aligned positions in successive lines. Missing leading
      // or trailing cells remain missing, with no synthetic placeholders.
      let next = 0
      let matches = 0
      for (const cell of line) {
        const i = sample.findIndex((other, j) => j >= next && aligned(cell, other))
        if (i < 0) continue
        next = i + 1
        if (++matches === 2) return lines
      }
      return
    }
    sample = line
  }
}

// PDF.js can join header runs with ordinary spaces. Only use the original
// geometry to separate columns after a clear caption boundary.
function spacedHeader(units: PaperUnit[], index: number) {
  const boundary = wrappedCaption(units, index)
  if (!boundary) return
  const caption = units[index]!
  const { area, captionParts, lastY } = boundary
  const { x, width, height: em } = area
  let i = boundary.i
  const header = units[i++]
  if (!header || header.page !== caption.page || header.method !== 'text' ||
      header.boxes.length < 2 || header.boxes.length > 8 || printedLabels(header.text).length ||
      /[\r\n]/u.test(header.text) || uncertainPdfNotation(header).length) return
  const top = header.boxes[0]!.y
  if (top - lastY < 1.5 * em || top - lastY > 3 * em) return
  const headings: Cell[] = []
  for (const box of header.boxes) {
    const prev = headings.at(-1)
    const { start, end } = box
    const text = header.text.slice(start, end)
    const gap = header.text.slice(prev?.end ?? 0, start)
    if (gap.trim() || prev && (!gap || box.x - prev.box.x - prev.box.width < em)) return
    if (!/^\p{L}/u.test(text) || text !== text.trim() || text.length > 160 ||
        Math.abs(box.y - top) > 0.2 * em || Math.abs(box.height - em) > 0.2 * em ||
        box.x < x - 0.35 * em || box.x + box.width > x + width + 0.35 * em) return
    headings.push({ unit: header, box, start, end, text })
  }
  if (header.text.slice(headings.at(-1)!.end).trim() ||
      new Set(headings.map(c => c.text)).size !== headings.length) return
  return { i, captionParts, headings, top, area }
}

function spacedRows(units: PaperUnit[], index: number): TableRow[] {
  const header = spacedHeader(units, index)
  if (!header) return []
  const { headings, captionParts, area: { x, height: em } } = header
  const rows: TableRow[] = []
  const page = units[index]!.page
  let lastY = header.top
  let i = header.i
  let spacing: number | undefined
  while (i < units.length && units[i]!.page === page) {
    const first = units[i]!
    const box = first.boxes[0]
    if (!box || first.method !== 'text') return []
    const step = (box.y - lastY) / em
    // Require positive evidence that the table ended. Truncation, a page
    // break or a blank line within the same grid cannot certify a prefix.
    if (step >= 2.5) {
      const prose = !first.text.includes('\t') && /^\p{L}/u.test(first.text) && Math.abs(box.x - x) < em &&
        box.x + box.width >= headings.at(-1)!.box.x
      return rows.length >= 2 && prose ? rows : []
    }
    if (step < 0.8 || (rows.length && step > 1.65) ||
        (spacing !== undefined && Math.abs(step - spacing) > 0.2)) return []
    if (rows.length === 1) spacing = step
    const values: Cell[] = []
    while (values.length < headings.length) {
      const unit = units[i++]
      if (!unit || unit.page !== page) return []
      const parts = cells(unit)
      if (!parts.length || parts.length !== unit.boxes.length) return []
      for (const cell of parts) {
        const heading = headings[values.length]
        const sample = rows[0]?.values[values.length]
        if (!heading || !numeric(cell.text) || Math.abs(cell.box.y - box.y) > 0.2 * em ||
            Math.abs(cell.box.height - em) > 0.2 * em || Math.abs(cell.box.x - heading.box.x) > 0.35 * em ||
            cell.box.x + cell.box.width > heading.box.x + heading.box.width + 0.35 * em ||
            sample && /[%％]$/u.test(cell.text) !== /[%％]$/u.test(sample.text)) return []
        values.push(cell)
      }
    }
    rows.push({ headings, values, captionParts })
    lastY = box.y
  }
  return []
}

export function printedRows(units: PaperUnit[], index: number): TableRow[] {
  const rows = separatedRows(units, index)
  return rows.length ? rows : spacedRows(units, index)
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
