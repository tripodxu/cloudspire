import { MAX_RESEARCH_UNIT_CHARS } from '../../../../shared/research.js'
import { printedLabels } from '../../../../shared/researchPaperLabels.js'
import type { PaperUnit } from './pdf.js'

export type PdfLine = Pick<PaperUnit, 'text' | 'boxes'> & { tableRow?: boolean }
export type PdfViewport = { width: number; height: number }

export type NotationSpan = { start: number; end: number }

// An embedded math font can map an unknown glyph to a plausible digit. The
// saved run boxes can flag a subscript, but cannot recover the original glyph.
// Keep native offsets and never guess a replacement in the indexed text.
export function uncertainPdfNotation(unit: Pick<PaperUnit, 'text'> & Partial<Pick<PaperUnit, 'boxes' | 'method'>>) {
  const spans: NotationSpan[] = []
  const { text, boxes } = unit
  if (!boxes || unit.method === 'ocr') return spans
  for (let i = 1; i < boxes.length; i++) {
    const base = boxes[i - 1]!
    const sub = boxes[i]!
    if (base.end !== sub.start || base.end - base.start !== 1 || sub.end - sub.start > 8 ||
      !/^\d$/u.test(text[base.start] ?? '') || /\d[.,]?$/u.test(text.slice(Math.max(0, base.start - 2), base.start)) ||
      !/^\p{L}+$/u.test(text.slice(sub.start, sub.end))) continue
    const em = base.height
    const drop = sub.y - base.y
    if (em > 0 && sub.height >= em * 0.45 && sub.height <= em * 0.88 &&
      drop >= em * 0.18 && drop <= em * 0.7 && Math.abs(sub.x - base.x - base.width) <= em * 0.18) {
      spans.push({ start: base.start, end: sub.end })
    }
  }
  return spans
}

const tableCaption = /^(?:table|表)\s*(?:\d+|[IVX]+[.:\s])/i
const headings = [
  ['abstract', /^(?:abstract|摘\s*要|概要)$/i],
  ['introduction', /^(?:introduction|引言|绪论|前言)$/i],
  ['related-work', /^(?:related work|background|相关工作|文献综述|背景)$/i],
  ['methods', /^(?:(?:materials? and )?methods?|methodology|approach|(?:研究|实验)?方法|材料与方法|方法论)$/i],
  ['experiments', /^(?:experiments?|experimental (?:setup|design|evaluation)|evaluation|实验(?:设计|设置|评估)?|评估)$/i],
  ['results', /^(?:results?(?: and discussion)?|experimental results|(?:实验)?结果(?:与讨论)?)$/i],
  ['discussion', /^(?:discussion|limitations?|讨论|局限性)$/i],
  ['conclusion', /^(?:conclusions?(?: and future work)?|summary|结论(?:与展望)?|总结)$/i],
  ['references', /^(?:references|bibliography|参考文献|引用文献)$/i],
] as const

function withoutSectionNumber(text: string) {
  return text.replace(/^(?:\d+(?:\.\d+)*|[IVX]+|[一二三四五六七八九十]+)[.、)\s]+/i, '')
}

// A bibliography may be followed by supporting data, figures or methods.
// Match the entire heading. In particular, a reference title beginning
// "Supplementary data: ..." must not end the bibliography.
function appendixHeading(text: string) {
  if (text.length > 80) return false
  const title = withoutSectionNumber(text.trim()).replace(/[:：—]$/u, '').trim()
  return /^(?:appendix|appendices|supplement)(?:\s+(?:[a-z]|\d{1,3}|[IVX]{1,6}))?$/iu.test(title) ||
    /^(?:supplement(?:al|ary)|supporting)\s+(?:materials?|information|data|methods|figures|tables|results)$/iu.test(title) ||
    /^(?:附[录錄]|付録|부록|[补補]充(?:材料|[资資]料|信息|[数數][据據]))(?:\s*(?:[a-z]|\d{1,3}|[一二三四五六七八九十]{1,3}))?$/iu.test(title)
}

// A heading with inline content starts a section, but still carries evidence.
export function isSectionHeading(text: string) {
  const title = withoutSectionNumber(text.trim()).replace(/[:：—]$/u, '').trim()
  return appendixHeading(text) || headings.some(([, pattern]) => pattern.test(title))
}

function classify(text: string, current: string) {
  const line = text.trim()
  if (appendixHeading(line)) return { section: 'appendix', current: 'appendix' }
  const prefix = line.slice(0, 120)
  if (current === 'appendix') {
    const [label] = printedLabels(prefix)
    if (label?.start === 0 && /^[.:：。|—–]/u.test(prefix.slice(label.end).trimStart())) return { section: label.kind, current }
  }
  if (/^(?:fig(?:ure)?\.?|图)\s*\d/i.test(prefix)) return { section: 'figure', current }
  if (tableCaption.test(prefix)) return { section: 'table', current }
  if (/^(?:(?:equation|eq\.?|公式)\s*\(?\d|[\p{L}0-9_+*/^().-]{1,24}\s*(?:=|≡|≈|∝|≤|≥)\s*\S)/iu.test(prefix)) {
    return { section: 'formula', current }
  }
  const title = withoutSectionNumber(prefix).split(/[:：—]/, 1)[0]!.trim()
  const heading = headings.find(([, pattern]) => pattern.test(title))?.[0]
  return { section: heading ?? current, current: heading ?? current }
}

function bounds(line: PdfLine) {
  const start = line.boxes[0]!
  const right = line.boxes.reduce((x, box) => Math.max(x, box.x + box.width), start.x)
  return { ...start, right }
}

function joinRuns(cells: PdfLine[], separator: ' ' | '\t'): PdfLine {
  const row: PdfLine = { text: '', boxes: [], tableRow: separator === '\t' }
  for (const cell of cells) {
    if (row.text.length) row.text += separator
    const offset = row.text.length
    row.text += cell.text
    if (row.text.length > MAX_RESEARCH_UNIT_CHARS) throw new RangeError('page-limit')
    for (const box of cell.boxes) row.boxes.push({ ...box, start: offset + box.start, end: offset + box.end })
  }
  return row
}

// A large gap usually separates columns. Only restore a split caption when
// the number and several words share one evenly spaced, justified baseline.
// A second line starting at the same margin must confirm the column.
export function justifiedCaptions(lines: PdfLine[]) {
  const result: PdfLine[] = []
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i]!
    const next = lines[i + 1]
    if (!/^(?:fig(?:ure)?\.?|table|图|表)$/iu.test(first.text) || !next || next.text.length > 40 ||
        !/[.:：。]$/u.test(next.text) || first.boxes.length !== 1) {
      result.push(first)
      continue
    }
    const name = first.text + ' ' + next.text
    const [label] = printedLabels(name)
    const base = bounds(first)
    const em = base.height
    let right = base.right
    let space = 0
    let j = i + 1
    while (j < lines.length && j - i < 32) {
      const word = lines[j]!
      if (word.boxes.length !== 1 || word.text.length > 128 ||
          j > i + 1 && !/^\p{L}[\p{L}\p{M}'’-]*$/u.test(word.text)) break
      const box = word.boxes[0]!
      const gap = box.x - right
      if (Math.abs(box.y - base.y) > em * 0.12 || Math.abs(box.height - em) > em * 0.1 ||
          gap < em * 1.5 || gap > em * 4 || space && Math.abs(gap - space) > em * 0.22) break
      space ||= gap
      right = box.x + box.width
      j++
    }
    const after = lines[j]
    const continuation = after?.boxes.length && after.text.length >= 12 ? bounds(after) : undefined
    if (label?.start === 0 && label.end === name.length - 1 && j - i >= 4 && continuation &&
        continuation.y - base.y >= em * 0.75 && continuation.y - base.y <= em * 1.6 &&
        Math.abs(continuation.x - base.x) <= em * 0.3 && Math.abs(continuation.right - right) <= em * 2) {
      result.push(joinRuns(lines.slice(i, j), ' '))
      i = j - 1
    } else result.push(first)
  }
  return result
}

/**
 * Only reorder horizontally written pages. A spanning heading or figure
 * separates column bands. Ambiguous pages keep their original stream order.
 */
function orderColumns(lines: PdfLine[], width: number) {
  if (lines.some(line => !line.boxes.length)) return lines
  const ordered = lines.map(line => ({ line, ...bounds(line) }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const result: PdfLine[] = []
  let band: typeof ordered = []
  function flush() {
    const left = band.filter(row => row.x < width * 0.5)
    const right = band.filter(row => row.x >= width * 0.5)
    const overlaps = left.length >= 2 && right.length >= 2 &&
      left[0]!.y <= right.at(-1)!.y && right[0]!.y <= left.at(-1)!.y
    for (const row of overlaps ? [...left, ...right] : band) result.push(row.line)
    band = []
  }

  function resumesColumns(cells: typeof ordered, afterNumbers: boolean) {
    if (cells.length !== 2 || cells[0]!.x >= width * 0.5 ||
        cells[0]!.right > width * 0.53 || cells[1]!.x < width * 0.5) return false
    // A single label such as "Methods" beside a score is still a table row.
    if (cells.every(cell => isSectionHeading(cell.line.text))) return true
    // Continuous descriptions can themselves be a table. Only infer prose
    // when both columns change from a measured row to paragraph-width text.
    return afterNumbers && cells.every(cell => cell.right - cell.x >= width * 0.25 &&
      /^\p{L}/u.test(cell.line.text.trimStart()))
  }

  function alignedRow(start: number) {
    const first = ordered[start]!
    let end = start + 1
    while (end < ordered.length && ordered[end]!.y - first.y < first.height * 0.4) end++
    return ordered.slice(start, end).sort((a, b) => a.x - b.x)
  }

  function numericRow(cells: typeof ordered) {
    return cells.length > 1 && cells.some(cell => /^[+−-]?\d[\d.,]*[%％]?$/.test(cell.line.text.trim()))
  }

  function readTable(caption: number) {
    let previous = ordered[caption]!
    let maxGap = 2.5 * previous.height
    let numeric = false
    let index = caption + 1
    while (index < ordered.length) {
      const item = ordered[index]!
      const step = item.y - previous.y
      if (step >= maxGap) break
      const cells = alignedRow(index)
      if (cells.length < 2) break
      // Learn the local row spacing. A blank line can be shorter than the
      // caption gap in dense tables, but still starts a new column band.
      maxGap = Math.max(item.height * 1.5, step * 1.6)
      const next = index + cells.length
      if (index > caption + 1 && resumesColumns(cells, numeric)) {
        // A second header tier like "Methods | Results" above scores stays
        // in the table. Otherwise leave this row for normal column ordering.
        if (!ordered[next] || ordered[next]!.y - item.y >= maxGap || !numericRow(alignedRow(next))) break
      }
      result.push(joinRuns(cells.map(cell => cell.line), '\t'))
      numeric = numericRow(cells)
      previous = item
      index = next
    }
    return index - 1
  }

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i]!
    const caption = tableCaption.test(item.line.text.trim())
    if (caption || (item.x < width * 0.5 && item.right > width * 0.53)) {
      flush()
      result.push(item.line)
      if (caption) i = readTable(i)
    } else {
      band.push(item)
    }
  }
  flush()
  return result
}

// Tesseract may group words on opposite sides of a column gutter into a
// single line. Require repeated aligned gaps before splitting. Feed the
// recovered cells through the same table/column ordering as a native PDF.
function splitOcrColumns(lines: PdfLine[], width: number) {
  const cuts = new Map<PdfLine, number>()
  const candidates: Array<{ line: PdfLine; index: number; x: number }> = []
  for (const line of lines) {
    const boxes = line.boxes
    if (!boxes.length || boxes[0]!.x >= width * 0.5) continue
    let end = boxes[0]!.x + boxes[0]!.width
    for (let i = 1; i < boxes.length; i++) {
      const box = boxes[i]!
      if (box.x >= width * 0.5) {
        if (end <= width * 0.5 && box.x <= width * 0.8 &&
            box.x - end >= Math.max(width * 0.04, box.height * 1.5, boxes[i - 1]!.height * 1.5)) {
          candidates.push({ line, index: i, x: box.x })
        }
        break
      }
      end = Math.max(end, box.x + box.width)
    }
  }
  candidates.sort((a, b) => a.x - b.x)
  for (let i = 1; i < candidates.length; i++) {
    const a = candidates[i - 1]!
    const b = candidates[i]!
    if (b.x - a.x <= width * 0.035) {
      cuts.set(a.line, a.index)
      cuts.set(b.line, b.index)
    }
  }
  if (!cuts.size) return lines
  return lines.flatMap(line => {
    const index = cuts.get(line)
    if (index === undefined) return [line]
    const start = line.boxes[index]!.start
    return [
      { text: line.text.slice(0, line.boxes[index - 1]!.end), boxes: line.boxes.slice(0, index) },
      { text: line.text.slice(start), boxes: line.boxes.slice(index).map(b => ({ ...b, start: b.start - start, end: b.end - start })) },
    ]
  })
}

function continuesParagraph(prev: PdfLine, next: PdfLine, width: number) {
  if (!prev.boxes.length || !next.boxes.length || prev.text.length < 18 || /[.!?。！？:]$/.test(prev.text)) return false
  const before = bounds(prev)
  const after = bounds(next)
  const gap = after.y - before.y
  return before.right - before.x >= width * 0.25 && Math.abs(before.x - after.x) < before.height &&
    gap > before.height * 0.5 && gap <= before.height * 1.45
}

export function pageUnits(
  lines: PdfLine[],
  page: number,
  viewport: PdfViewport,
  section: string,
  method: 'text' | 'ocr',
  layout: boolean,
) {
  const units: PaperUnit[] = []
  let last: PdfLine | undefined
  const rows = layout && method === 'ocr' ? splitOcrColumns(lines, viewport.width) : lines
  for (const line of layout ? orderColumns(rows, viewport.width) : rows) {
    const classified = line.tableRow ? { section: 'table', current: section } : classify(line.text, section)
    section = classified.current
    const prev = units.at(-1)
    if (layout && prev && last && prev.section === section && classified.section === section &&
      prev.text.length + line.text.length + 1 <= MAX_RESEARCH_UNIT_CHARS && continuesParagraph(last, line, viewport.width)) {
      const offset = prev.text.length + 1
      prev.text += '\n' + line.text
      for (const box of line.boxes) prev.boxes.push({ ...box, start: offset + box.start, end: offset + box.end })
    } else {
      const paragraph = units.length + 1
      units.push({
        unitId: 'page.' + page + '.part.' + paragraph,
        page, paragraph, section: classified.section, method, text: line.text, boxes: [...line.boxes],
        pageWidth: viewport.width, pageHeight: viewport.height,
      })
    }
    last = line
  }
  return { units, section }
}
