import { z } from 'zod/v4'
import { ApiError } from '@/api/client'
import type { LibraryApi, SourceSelection } from '@/components/research/library/libraryApi'
import { evidenceRefSchema, MAX_EVIDENCE_CHARS, researchIdSchema } from '../../../../../src/shared/research'
import { printedLabels } from '../../../../../src/shared/researchPaperLabels'
import { matchesPaperQuote } from './studyPages'

const span = z.object({
  ref: evidenceRefSchema, page: z.int().positive(), quote: z.string().min(1).max(MAX_EVIDENCE_CHARS),
})
const reviewSpan = span.extend({
  quote: z.string().min(1).max(160).regex(/^[^\r\n\t\u2028\u2029]+$/u),
  method: z.literal('text'), paragraph: z.int().positive().optional(),
  pageWidth: z.number().positive(), pageHeight: z.number().positive(),
  bounds: z.object({
    x: z.number().nonnegative(), y: z.number().nonnegative(), width: z.number().positive(), height: z.number().positive(),
  }),
}).refine(({ ref, bounds, paragraph, pageWidth, pageHeight }) =>
  bounds.x + bounds.width <= pageWidth && bounds.y + bounds.height <= pageHeight &&
  (!paragraph || ref.unitId.endsWith('.part.' + paragraph)))
const figure = z.object({
  kind: z.enum(['figure', 'table']), number: z.string(), panel: z.string().optional(),
  evidence: z.enum(['review', 'caption-only', 'printed-row']), reason: z.string().optional(),
  label: span, caption: span, panelText: span.optional(),
  continuations: z.array(span).optional(), mentions: z.array(span),
  columns: z.array(z.object({ heading: span, value: span, unit: span.optional() })).min(2).optional(),
  textComparison: z.object({ condition: span, value: span }).optional(),
  reviewLines: z.array(z.array(reviewSpan).min(1).max(8)).min(2).max(8).optional(),
})
const page = z.object({
  figures: z.array(figure).max(20), imageRead: z.literal(false), rawDataRead: z.literal(false),
  incomplete: z.boolean(), nextCursor: researchIdSchema.optional(),
  coverage: z.array(z.object({
    sourceId: researchIdSchema, status: z.enum(['text', 'partial', 'unavailable', 'metadata-only']),
  })).min(1).max(4),
})

export type PaperFigureSpan = z.infer<typeof span>
export type PaperFigureItem = z.infer<typeof figure> & { title: string }
export type PaperFigureResult = {
  items: PaperFigureItem[]
  files: number
  checked: number
  incomplete: boolean
}

// Bare requests to browse figures are distinct from unrelated questions.
// Never convert a supplied page, year or a file name into a figure number.
export function paperFigureQueries(question: string) {
  if (/(?:不要|不必|不用|禁止|请勿|請勿|(?<![分区區识識鉴鑑甄差])[别別])[^，。；,;\n]{0,16}(?:[图圖表]|fig|table)|\b(?:do not|don['’]t|never|skip|ignore)\b[^.,;\n]{0,35}\b(?:fig|table)/iu.test(question)) return
  const text = question.replace(/[圖図]|그림/gu, '图').replace(/표(?=\s*\d)/gu, '表')
  const targets = printedLabels(text, 12)
  if (targets.length) return [...new Set(targets.map(({ kind, number, panel }) =>
    (kind === 'figure' ? 'Figure ' : 'Table ') + number + (panel ?? '')))]
  if (/图表|图注|图例|分图|原图|色标|示意图|表注|图[中里]|\b(?:figures?(?!\s+out\b)|legends?|captions?|colour ?bars?|color ?bars?)\b|\btables? (?:in|from) (?:the )?(?:paper|study)/iu.test(text)) return []
}

function changed(): never {
  throw new ApiError(409, null)
}

function exactTable(text: string, number: string) {
  const [label] = printedLabels(text)
  return label?.kind === 'table' && !label.panel && label.number === number && label.start === 0 && label.end === text.length
}

// Run bounds can reject a malformed excerpt, but cannot establish which
// column a number belongs to. Only a verified text reference opens a page.
function nearbyText(item: z.infer<typeof figure>, queries: string[]) {
  const { reviewLines, caption, label } = item
  if (!reviewLines) return []
  if (item.kind !== 'table' || item.panel !== undefined || item.panelText || item.columns || item.textComparison ||
      item.evidence !== 'review' || item.reason !== 'uncertain-layout' || !exactTable(label.quote, item.number) ||
      !queries.some(query => exactTable(query, item.number)) || caption.ref.unitId !== label.ref.unitId ||
      caption.ref.start !== label.ref.start || !caption.quote.startsWith(label.quote) ||
      !/^[.:：。]/u.test(caption.quote.slice(label.quote.length))) changed()
  const used = new Set([label, caption, ...item.mentions, ...(item.continuations ?? [])].map(part => part.ref.unitId))
  const first = reviewLines[0]![0]!
  const spans: PaperFigureSpan[] = []
  let previousTop = -1
  for (const line of reviewLines) {
    const top = Math.max(...line.map(s => s.bounds.y))
    if (top <= previousTop || line.some(s => s.bounds.y + s.bounds.height <= top)) changed()
    previousTop = top
    let previousRight = -1
    for (const part of line) {
      const { bounds, ref } = part
      if (spans.length >= 20 || part.pageWidth !== first.pageWidth || part.pageHeight !== first.pageHeight ||
          bounds.x <= previousRight || used.has(ref.unitId) || spans.some(({ ref: seen }) =>
            seen.unitId === ref.unitId && seen.start < ref.end && ref.start < seen.end)) changed()
      previousRight = bounds.x + bounds.width
      spans.push(part)
    }
  }
  return spans
}

export async function readPaperFigures(
  api: Pick<LibraryApi, 'signal' | 'post'>, expectedPicks: SourceSelection[], titles: string[], labels: string[],
): Promise<PaperFigureResult> {
  const files = new Map(expectedPicks.flatMap((pick, i) => pick.sourceRevision
    ? [[pick.sourceId, { revision: pick.sourceRevision, title: titles[i]! }] as const] : []))
  const sourceIds = [...files.keys()]
  if (!files.size || !globalThis.crypto?.subtle || titles.length !== expectedPicks.length) changed()
  const queries = labels.slice(0, 4)
  let incomplete = labels.length > queries.length
  let cursor: string | undefined
  let scope: string | undefined
  const checked = new Set<string>()
  const cursors = new Set<string>()
  const items: PaperFigureItem[] = []
  // A sparse page can have no hits and a valid cursor. Bound the read even
  // for a 64-file library and report the uncovered tail explicitly.
  do {
    api.signal.throwIfAborted()
    const limit = Math.min(20, 40 - items.length)
    const raw = await api.post('figures', {
      expectedPicks, sourceIds, limit, ...(queries.length && { queries }), ...(cursor && { cursor }),
    })
    api.signal.throwIfAborted()
    const data = page.safeParse(raw).data
    if (!data || data.figures.length > limit || new Set(data.coverage.map(c => c.sourceId)).size !== data.coverage.length) changed()
    const covered = new Set<string>()
    for (const entry of data.coverage) {
      if (!files.has(entry.sourceId)) changed()
      if (entry.status !== 'text') incomplete = true
      if (entry.status === 'text' || entry.status === 'partial') {
        covered.add(entry.sourceId)
        checked.add(entry.sourceId)
      }
    }
    for (const item of data.figures) {
      const { sourceId, scopeId } = item.label.ref
      const file = files.get(sourceId)
      scope ??= scopeId
      if (!file || !covered.has(sourceId) || scope !== scopeId) changed()
      const [label] = printedLabels(item.label.quote)
      if (!label || label.kind !== item.kind || label.number !== item.number ||
          item.evidence === 'printed-row' && (!item.columns || item.kind !== 'table')) changed()
      const cells = (item.columns ?? []).flatMap(c => [c.heading, c.value, ...(c.unit ? [c.unit] : [])])
      const continued = item.continuations?.filter(c => item.mentions.some(m => m.ref.unitId === c.ref.unitId)) ?? []
      if (continued.length) {
        item.mentions.push(...continued)
        item.continuations = item.continuations!.filter(c => !continued.includes(c))
      }
      const samePage = [item.caption, ...(item.continuations ?? []), ...(item.panelText ? [item.panelText] : []),
        ...cells, ...nearbyText(item, queries)]
      if (samePage.some(piece => piece.page !== item.label.page)) changed()
      const fragments = [item.label, ...samePage, ...item.mentions]
      if (item.textComparison) {
        const { condition, value } = item.textComparison
        if (item.kind !== 'table' || item.evidence !== 'review' || item.columns?.length !== 2 ||
            condition.page !== value.page || !item.mentions.some(m => m.page === condition.page)) changed()
        fragments.push(condition, value)
      }
      for (const { ref, quote, page: location } of fragments) {
        if (ref.kind !== 'paper' || ref.sourceId !== sourceId || ref.scopeId !== scope ||
            ref.revision !== file.revision || !await matchesPaperQuote(ref, quote, location)) changed()
      }
      if (item.evidence === 'review') incomplete = true
      items.push({ ...item, title: file.title })
    }
    cursor = data.nextCursor
    if (!cursor) {
      incomplete ||= data.incomplete
      break
    }
    if (cursors.has(cursor)) changed()
    cursors.add(cursor)
  } while (cursors.size < 6 && items.length < 40)
  api.signal.throwIfAborted()
  return { files: files.size, checked: checked.size, items, incomplete: incomplete || !!cursor || checked.size !== files.size }
}
