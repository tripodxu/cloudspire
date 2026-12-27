import { z } from 'zod/v4'

// Host-owned choices. Never read these from a model argument or a source document.
const selectionSchema = z.strictObject({
  version: z.literal(1),
  memory: z.enum(['standard', 'billion-context']).default('standard'),
  insights: z.boolean().default(false),
  papers: z.boolean().default(false),
  github: z.boolean().default(false),
  brainstorm: z.boolean().default(false),
})

export type ResearchSelection = Readonly<z.infer<typeof selectionSchema>>
export type ResearchModule = Exclude<keyof ResearchSelection, 'version'>

const ordinary = Object.freeze(selectionSchema.parse({ version: 1 }))

export function resolveResearchSelection(input: unknown): ResearchSelection {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ordinary
  const parsed = selectionSchema.safeParse({ ...input })
  return parsed.success ? Object.freeze(parsed.data) : ordinary
}

export function isResearchEnabled(selection: ResearchSelection, module: ResearchModule): boolean {
  return module === 'memory'
    ? selection.memory === 'billion-context'
    : selection[module] === true
}

// Opaque host IDs only. A locator is never a filesystem path, URL or credential.
export const researchIdSchema = z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
export const researchUnitKeySchema = z.strictObject({
  scopeId: researchIdSchema,
  kind: z.enum(['session', 'tool-result', 'memory', 'paper', 'github', 'web', 'artifact']),
  sourceId: researchIdSchema,
  revision: researchIdSchema,
  unitId: researchIdSchema,
})
export type ResearchUnitKey = z.infer<typeof researchUnitKeySchema>
export type ResearchSourceKind = ResearchUnitKey['kind']

export const MAX_RESEARCH_UNIT_CHARS = 65_536
export const MAX_EVIDENCE_CHARS = 4_096

// Offsets refer to the exact UTF-16 text of this revision, before search normalization.
export const researchUnitSchema = researchUnitKeySchema.extend({
  text: z.string().min(1).max(MAX_RESEARCH_UNIT_CHARS),
})
export type ResearchUnit = z.infer<typeof researchUnitSchema>

export const evidenceRefSchema = researchUnitKeySchema.extend({
  version: z.literal(1),
  start: z.int().nonnegative(),
  end: z.int().positive().max(MAX_RESEARCH_UNIT_CHARS),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(ref => ref.end > ref.start && ref.end - ref.start <= MAX_EVIDENCE_CHARS)

export type EvidenceRef = z.infer<typeof evidenceRefSchema>
export const evidenceLinkSchema = z.strictObject({
  claimId: researchIdSchema,
  relation: z.enum(['supports', 'contradicts', 'background']),
  ref: evidenceRefSchema,
})
export type EvidenceLink = z.infer<typeof evidenceLinkSchema>

// A reader must check the caller's grant and current visibility independently of the key.
export type ReadResearchUnit = (
  key: ResearchUnitKey,
  signal: AbortSignal,
) => Promise<ResearchUnit | null>

export type EvidenceResolution =
  | { status: 'verified'; ref: EvidenceRef; quote: string }
  | { status: 'unavailable' | 'stale' | 'cancelled' }

// Empty scope is never a request to search the whole collection.
const cursor = z.string().min(1).max(2048)
export const researchQuerySchema = z.strictObject({
  query: z.string().trim().min(1).max(512),
  sourceIds: z.array(researchIdSchema).min(1).max(64),
  limit: z.int().min(1).max(20),
  cursor: cursor.optional(),
})
export type ResearchQuery = z.infer<typeof researchQuerySchema>

export const researchPageSchema = z.strictObject({
  refs: z.array(evidenceRefSchema).max(20),
  nextCursor: cursor.optional(),
  incomplete: z.boolean(),
})
export type ResearchPage = z.infer<typeof researchPageSchema>
export type ResearchSearchResult =
  | { status: 'ok'; page: ResearchPage }
  | { status: 'unavailable' | 'cancelled' }

export type ResearchSource = {
  readUnit: ReadResearchUnit
  search?: (query: ResearchQuery, signal: AbortSignal) => Promise<ResearchPage>
}

export const researchLimitsSchema = z.strictObject({
  maxModelCalls: z.int().nonnegative().default(0),
  maxModelTokens: z.int().nonnegative().default(0),
  maxContextTokens: z.int().nonnegative().default(0),
})
export type ResearchLimits = z.input<typeof researchLimitsSchema>

// The engine owns mutations. The inspector supplies only a revision and user selections.
const contextRequest = z.strictObject({
  sessionId: researchIdSchema,
  expectedRevision: researchIdSchema,
  requestId: researchIdSchema,
})
const contextRef = evidenceRefSchema.refine(ref =>
  ref.kind === 'session' || ref.kind === 'tool-result' || ref.kind === 'memory',
)
export const researchContextCommandSchema = z.discriminatedUnion('action', [
  contextRequest.extend({
    action: z.enum(['pin', 'unpin', 'archive', 'restore', 'preview-compact']),
    refs: z.array(contextRef).min(1).max(32),
  }),
  contextRequest.extend({
    action: z.literal('apply-compact'),
    previewId: researchIdSchema,
  }),
])
export type ResearchContextCommand = z.infer<typeof researchContextCommandSchema>

export type ResearchContextResult =
  | { status: 'preview'; previewId: string; revision: string; estimatedDeltaTokens: number }
  | { status: 'applied'; revision: string }
  | { status: 'conflict' | 'unavailable' | 'cancelled' }

export type ResearchContextEvent = {
  sessionId: string
  agentId?: string
  requestId: string
  revision: string
  sequence: number
  action: ResearchContextCommand['action'] | 'recall' | 'offload' | 'fallback'
  deltaTokens: number | null
  measurement: 'reported' | 'estimated' | 'unavailable'
  refs: EvidenceRef[]
}
