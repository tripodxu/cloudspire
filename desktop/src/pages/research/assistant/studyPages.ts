import type { UIMessage } from '@/types/chat'
import { z } from 'zod/v4'
import { evidenceRefSchema, MAX_EVIDENCE_CHARS, researchIdSchema, type EvidenceRef } from '../../../../../src/shared/research'
import { paperToolInputSchema, printedLabels } from '../../../../../src/tools/ResearchLibraryTool/input'
import { turnPairs, visibleText } from './studySource'

export type StudyPage = {
  title: string
  page: number
  section: 'figure' | 'table'
  quote: string
  revision: string
}

const envelope = z.object({ untrustedPaperData: z.looseObject({}) })
const list = z.array(z.unknown()).max(20)
const catalog = z.object({
  sourceId: researchIdSchema, sourceRevision: researchIdSchema, workId: researchIdSchema.optional(),
  citation: z.object({ title: z.string().trim().min(1).max(512) }),
})
const identity = catalog.pick({ sourceId: true })
const crop = z.object({
  status: z.literal('region-prepared'), digest: z.string().regex(/^[a-f0-9]{64}$/),
  ref: evidenceRefSchema, label: z.string().min(1).max(MAX_EVIDENCE_CHARS), page: z.int().positive(),
})
const excerpt = z.object({
  ref: evidenceRefSchema, quote: z.string().min(1).max(MAX_EVIDENCE_CHARS),
  page: z.int().positive(), paragraph: z.int().positive().optional(),
  method: z.enum(['text', 'ocr']).optional(), section: z.string().max(128).optional(),
  truncated: z.boolean().optional(),
})

// Use the same UTF-16 offsets and fixed field order as matchesEvidenceQuote
// in the native reader, without importing the server's Node crypto module.
export async function matchesPaperQuote(ref: EvidenceRef, quote: string, page: number, paragraph?: number) {
  const unit = /^page\.([1-9]\d*)(?:\.part\.([1-9]\d*))?$/.exec(ref.unitId)
  if (!unit || Number(unit[1]) !== page || (paragraph && Number(unit[2]) !== paragraph)) return false
  if (ref.end - ref.start !== quote.length || !quote.trim() || /[\uD800-\uDFFF]/u.test(quote)) return false
  const bytes = new TextEncoder().encode(JSON.stringify([
    1, ref.scopeId, ref.kind, ref.sourceId, ref.revision, ref.unitId, ref.start, ref.end, quote,
  ]))
  const hash = await crypto.subtle.digest('SHA-256', bytes).catch(() => undefined)
  if (!hash) return false
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('') === ref.digest
}

// The catalog names an edition. Only a paired, visible read of that edition
// can provide a page. A search hit, approval proposal or note cannot.
export async function studyPages(messages: readonly UIMessage[], turn: string): Promise<StudyPage[]> {
  const user = messages.findLast(row => row.type === 'user_text' && !row.pending && !row.optimisticQueued)
  if (user?.type !== 'user_text' || user.id !== turn || user.scheduledTask || user.teammateFrom ||
      user.collaboration || !globalThis.crypto?.subtle) return []
  const editions = new Map<string, z.infer<typeof catalog>>()
  const invalid = new Set<string>()
  const pages = new Map<string, { source: string; item: StudyPage }>()
  let scope: string | undefined
  let remaining = 2 * 1024 * 1024
  for (const { call, reply } of turnPairs(messages, turn)) {
    if (call.toolName !== 'ResearchLibrary') continue
    const input = paperToolInputSchema.safeParse(call.input).data
    if (!input || (input.action !== 'catalog' && input.action !== 'read' &&
        input.action !== 'resolve' && input.action !== 'inspectFigure')) continue
    const content = reply.content
    const image = input.action === 'inspectFigure' && Array.isArray(content) &&
      content.length === 2 && content[0]?.type === 'text' && content[1]?.type === 'image'
    const text = reply.isError ? '' : visibleText(image ? content.slice(0, 1) : content)
    if ((remaining -= text.length) < 0) return []
    let data
    try { data = envelope.safeParse(JSON.parse(text)).data?.untrustedPaperData } catch { /* Incomplete receipt. */ }
    if (input.action === 'catalog') {
      const records = list.safeParse(data?.records).data
      if (!records) return []
      for (const row of records) {
        const edition = catalog.safeParse(row).data
        if (!edition) {
          const source = identity.safeParse(row).data?.sourceId
          if (source) invalid.add(source)
          continue
        }
        const prior = editions.get(edition.sourceId)
        if (prior && (prior.sourceRevision !== edition.sourceRevision || prior.workId !== edition.workId ||
            prior.citation.title !== edition.citation.title)) invalid.add(edition.sourceId)
        else editions.set(edition.sourceId, edition)
      }
      continue
    }
    const source = input.action === 'read' ? input.sourceId : input.ref.sourceId
    const edition = editions.get(source)
    if (!edition || invalid.has(source)) continue
    let records: unknown[] | undefined
    if (input.action === 'read') {
      records = list.safeParse(data?.records).data
    } else if (input.action === 'resolve') {
      if (data?.status === 'verified' && (!edition.workId || !data.workId || data.workId === edition.workId)) records = [data]
    } else {
      // A prepared crop may lose approval before display. Only use its
      // visible label when the paired response actually included an image.
      const figure = image && crop.safeParse(data).data
      if (!figure) continue
      const [label] = printedLabels(figure.label)
      if (label?.kind !== 'figure' || label.start || label.end !== figure.label.length) continue
      records = [{ ref: figure.ref, quote: figure.label, page: figure.page, section: 'figure', method: 'text' }]
    }
    if (!records) {
      invalid.add(source)
      continue
    }
    for (const row of records) {
      const item = excerpt.safeParse(row).data
      if (!item) continue
      const { ref, quote, page, paragraph, section } = item
      scope ??= ref.scopeId
      if (scope !== ref.scopeId) return []
      if (ref.kind !== 'paper' || ref.sourceId !== source || ref.revision !== edition.sourceRevision ||
          (input.action !== 'read' && JSON.stringify(ref) !== JSON.stringify(input.ref))) {
        invalid.add(source)
        break
      }
      if (item.truncated || item.method !== 'text' || (section !== 'figure' && section !== 'table')) continue
      if (input.action === 'read' && (ref.start !== (input.charOffset ?? 0) ||
          (input.page && page !== input.page) || (input.section && section !== input.section))) continue
      if (!await matchesPaperQuote(ref, quote, page, paragraph)) continue
      if (pages.has(ref.digest) && pages.get(ref.digest)?.item.section !== section) invalid.add(source)
      pages.set(ref.digest, { source, item: { title: edition.citation.title, revision: ref.revision, page, section, quote } })
    }
  }
  return [...pages.values()].flatMap(({ source, item }) => invalid.has(source) ? [] : [item])
}
