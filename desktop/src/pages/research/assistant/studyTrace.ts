import { z } from 'zod/v4'

export const receiptId = z.string().regex(/^[a-f0-9]{24}$/)
export const sourceHash = z.string().regex(/^[a-f0-9]{12}$/)
const position = z.int().positive()
const location = z.strictObject({
  rows: z.array(position).min(1).max(32).refine(rows => rows.every((n, i) => !i || n > rows[i - 1]!)).optional(),
  role: z.enum(['reference', 'estimate', 'baseline', 'read', 'program', 'output']),
  anchor: receiptId, row: position.optional(), hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})
const locations = z.array(location).min(1).max(6)
  .refine(items => new Set(items.map(item => item.role)).size === items.length)
const definition = z.object({ status: z.literal('located'), line: position, endLine: position })
  .refine(lines => lines.endLine >= lines.line)

export type StudyLink = {
  id: string
  via: 'calculation' | 'observation' | 'paper' | 'program' | 'excerpt'
  metric?: string
  value?: number
  utc?: string
  row?: number
  line?: number
  endLine?: number
  start?: number
  end?: number
  programRead?: string
  outputLine?: number
  definition?: z.infer<typeof definition>
  sameInputRun?: string
  sourceHash?: string
  locations?: z.infer<typeof locations>
}

function allowed(link: StudyLink, item: z.infer<typeof location>) {
  if (item.rows && (item.role !== 'read' || link.via !== 'calculation' || item.row !== undefined)) return false
  if (item.role === 'program' || item.role === 'output') {
    return link.via === 'program' || !!link.sameInputRun
  }
  if (link.via === 'program') return false
  if (link.via === 'paper' || link.via === 'excerpt') return item.role === 'read'
  return link.via !== 'observation' || !item.row ||
    (item.role !== 'read' && item.role !== 'reference') || item.row === link.row
}

// Keep legacy verdicts when an optional anchor is missing or malformed. The
// accepted review and the user's matching request still have to agree.
const base = z.object({ id: receiptId, locations: locations.optional().catch(undefined) })
const metric = z.string().max(96)
export const proof = z.discriminatedUnion('via', [
  base.extend({ via: z.literal('calculation'), metric, value: z.number(), sameInputRun: receiptId.optional() }),
  base.extend({ via: z.literal('observation'), metric, value: z.number(), utc: z.string().min(1).max(32), row: position }),
  base.extend({ via: z.literal('paper'), line: position, endLine: position }),
  base.extend({ via: z.literal('program'), programRead: receiptId, outputLine: position,
    definition: definition.optional().catch(undefined) }),
  base.extend({ via: z.literal('excerpt'), start: z.int().nonnegative(), end: position }),
]).transform(({ locations, ...item }): StudyLink => {
  const link: StudyLink = item
  if (locations?.every(address => allowed(link, address))) link.locations = locations
  return link
})
