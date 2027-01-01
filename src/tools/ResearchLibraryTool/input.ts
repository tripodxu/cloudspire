import { z } from 'zod/v4'
import {
  evidenceLinkSchema,
  evidenceRefSchema,
  researchIdSchema as id,
  researchQuerySchema,
} from '../../shared/research.js'

export const PAPER_TOOL_RESULT_BYTES = 128 * 1024

// Read user and PDF labels with exactly the same number and panel rules.
export type Label = { kind: 'figure' | 'table'; number: string; panel?: string; start: number; end: number }
export function printedLabels(text: string, limit = 2) {
  const pattern = /(\b(?:fig(?:ure)?\.?|table)|图|表)\s{0,12}([a-z]?[0-9０-９]{1,6}(?:\.\d{1,5}){0,3}|[IVXLCDM]{1,10})(?:[（(]([a-z])[)）]|([a-z]))?(?![a-z0-9０-９])/giu
  const result: Label[] = []
  for (const match of text.matchAll(pattern)) {
    const kind = /^(?:表|table)$/iu.test(match[1]!) ? 'table' : 'figure'
    const number = match[2]!.normalize('NFKC').toUpperCase()
    const panel = (match[3] ?? match[4])?.toLowerCase()
    result.push({ kind, number, ...(panel && { panel }), start: match.index, end: match.index + match[0].length })
    if (result.length >= limit) break
  }
  return result
}

const paperRef = evidenceRefSchema.safeExtend({ kind: z.literal('paper') })
const paperLink = evidenceLinkSchema.extend({ ref: paperRef })
const paperLinks = (max: number) => z.array(paperLink).min(1).max(max).refine(
  links => new Set(links.map(link => link.ref.scopeId)).size === 1,
  'Use evidence from one selection',
)
const sources = z.array(id).min(1).max(64)
const offset = z.int().nonnegative().optional()
const limit = z.int().min(1).max(20).optional()

const reads = [
  z.strictObject({
    action: z.literal('catalog'),
    query: z.string().trim().max(512).optional(),
    offset,
    limit,
  }),
  researchQuerySchema.extend({ action: z.literal('search') }),
  z.strictObject({
    action: z.literal('discover'), sourceIds: sources, offset, limit,
    queries: z.array(researchQuerySchema.shape.query).min(1).max(4)
      .describe('Short literal phrases, including synonyms, methods or counterexamples. Results refer to these by 1-based position.'),
  }),
  z.strictObject({
    action: z.literal('figures'), sourceIds: sources, cursor: id.optional(), limit,
    queries: z.array(researchQuerySchema.shape.query).min(1).max(4).optional()
      .describe('Literal caption, row or referring text phrases, or a label such as Fig. 2a. Omit to browse.'),
  }),
  z.strictObject({ action: z.literal('resolve'), ref: paperRef }),
  z.strictObject({
    action: z.literal('read'),
    sourceId: id,
    section: z.string().trim().min(1).max(80).optional(),
    page: z.int().positive().optional(),
    charOffset: z.int().min(0).max(65535).optional(),
    offset,
    limit,
  }),
  z.strictObject({
    action: z.literal('compare'),
    sourceIds: sources.min(2).refine(ids => new Set(ids).size >= 2),
  }),
  z.strictObject({ action: z.literal('references'), sourceIds: sources, cursor: id.optional() }),
  z.strictObject({ action: z.literal('related'), sourceIds: sources }),
  z.strictObject({ action: z.literal('notes'), id, offset, limit }),
  z.strictObject({
    action: z.literal('export'),
    sourceIds: sources,
    format: z.enum(['bibtex', 'ris', 'zotero']),
  }),
] as const

const inspectFigure = z.strictObject({ action: z.literal('inspectFigure'), ref: paperRef })

const note = z.strictObject({
  action: z.literal('note'),
  id,
  expectedRevision: id,
  text: z.string().trim().min(1).max(8_000),
  kind: z.enum(['note', 'claim', 'inference', 'counterevidence', 'hypothesis']),
  links: paperLinks(16).optional(),
}).refine(item => {
  if (item.kind === 'claim') return !!item.links?.some(link => link.relation === 'supports')
  if (item.kind === 'counterevidence') return !!item.links?.some(link => link.relation === 'contradicts')
  return true
}, 'Claims need supporting links. Counterevidence needs contradictory links.')

const bibliography = z.strictObject({
  action: z.literal('import'),
  input: z.string().trim().min(1).max(32_000),
  format: z.enum(['auto', 'identifier', 'bibtex', 'ris', 'zotero']),
})

// The CLI supplies the idempotency key after permission checks. The host
// accepts neither model-controlled grants nor local workflow instructions.
export const paperToolRequestSchema = z.discriminatedUnion('action', [
  ...reads,
  inspectFigure.extend({ region: id.optional() }),
  note.safeExtend({ requestId: id }),
  bibliography.extend({ requestId: id }),
])
export type PaperToolRequest = z.infer<typeof paperToolRequestSchema>

export const paperToolInputSchema = z.discriminatedUnion('action', [
  ...reads,
  inspectFigure,
  note,
  bibliography,
  z.strictObject({
    action: z.literal('audit'),
    links: paperLinks(32),
    incomplete: z.boolean().optional(),
  }),
])
export type PaperToolInput = z.infer<typeof paperToolInputSchema>
