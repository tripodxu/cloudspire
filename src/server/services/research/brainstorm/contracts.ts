import { z } from 'zod/v4'
import {
  MAX_EVIDENCE_CHARS, researchIdSchema as id, type EvidenceLink, type EvidenceRef, type ResearchSelection,
} from '../../../../shared/research.js'
import { localTrialSchema, type LocalTrial, type LocalTrialResult } from '../../../../shared/researchLocalTrial.js'

export type { LocalTrial, LocalTrialResult } from '../../../../shared/researchLocalTrial.js'

const kind = z.enum(['paper', 'github', 'artifact'])
export type Kind = z.infer<typeof kind>
export type Gap = 'incomplete' | 'unavailable' | 'stale' | 'no-match' | 'offline' | 'limit' | 'metadata'
export type Coverage = { kind: Kind; pages: number; verified: number; gaps: Gap[] }

const papers = z.strictObject({
  revision: id,
  expectedPicks: z.array(z.strictObject({
    id, revision: id, sourceId: id, sourceRevision: id.optional(),
  })).min(1).max(64),
})
const github = z.strictObject({ revision: id, epoch: id, sourceIds: z.array(id).max(64) })
const permission = z.strictObject({
  id, kinds: z.array(kind).max(3).transform(kinds => kinds.sort()), allowPrivate: z.boolean(),
})
const exploration = z.strictObject({
  // An empty list asks the planner to split the question. Never schedule duplicate directions.
  directions: z.array(z.string().trim().min(1).max(280).refine(text => text.isWellFormed()))
    .max(4).refine(rows => new Set(rows).size === rows.length),
})
const material = z.strictObject({
  title: z.string().trim().min(1).max(120),
  // Evidence offsets are relative to the user's unmodified text, including initial whitespace.
  text: z.string().min(1).max(65_536).refine(value => !!value.trim()),
  upstream: z.string().trim().max(120).optional(),
  localTrial: localTrialSchema.optional(),
})

export const runInput = z.strictObject({
  requestId: id,
  question: z.string().trim().min(1).max(1024),
  language: z.enum(['en', 'zh', 'zh-TW', 'jp', 'kr']),
  materials: z.array(material).max(12),
  chosen: z.strictObject({ papers: papers.optional(), github: github.optional(), online: z.boolean() }),
  /** Supplement literal search with representative passages from the exact selected editions. */
  paperOverview: z.boolean().optional(),
  /** Supplement literal search with locally synced activity from selected public subscriptions. */
  githubOverview: z.boolean().optional(),
  budget: z.strictObject({
    calls: z.int().min(0).max(12), tokens: z.int().min(0).max(1_048_576),
    concurrency: z.int().min(1).max(2), seconds: z.int().min(10).max(1800),
  }),
  model: permission.optional(),
  strategy: z.enum(['batch', 'dispute']),
  exploration: exploration.optional(),
}).refine(({ paperOverview, chosen }) => paperOverview === undefined || !!chosen.papers)
.refine(({ githubOverview, chosen }) => githubOverview === undefined || !!chosen.github?.sourceIds.length)
.refine(({ materials, chosen, model, budget, exploration }) =>
  !materials.some(item => item.localTrial) || (
    !exploration && materials.length === 1 && materials[0]!.text.length <= MAX_EVIDENCE_CHARS &&
    materials[0]!.text.isWellFormed() && !chosen.online && !chosen.github && !chosen.papers &&
    !model && budget.calls === 0 && budget.tokens === 0
  ),
).refine(({ materials, chosen, model, budget, exploration }) =>
  (exploration || materials.length || chosen.papers || chosen.github?.sourceIds.length) &&
  materials.reduce((sum, item) => sum + item.text.length, 0) <= 192_000 &&
  (!model || (budget.calls && budget.tokens && new Set(model.kinds).size === model.kinds.length &&
    (model.kinds.length || (exploration && !materials.length && !chosen.papers && !chosen.github)) &&
    (!model.allowPrivate || chosen.online && model.kinds.includes('github')) &&
    model.kinds.every(key => key === 'artifact' ? materials.length :
      key === 'paper' ? chosen.papers?.expectedPicks.some(pick => pick.sourceRevision) : chosen.github?.sourceIds.length))),
)

export const selectInput = z.strictObject({
  requestId: id, module: z.literal('brainstorm'), value: z.boolean(), expectedRevision: id,
})
export const binding = z.strictObject({ sessionId: id, revision: id })
export const stopInput = z.strictObject({ requestId: id })
export const verifyInput = stopInput.extend({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
export const resumeInput = stopInput.extend({
  confirm: z.literal(true), online: z.boolean(), model: permission.optional(),
  // After a process restart only a receipt remains. Re-supply the exact selection and materials.
  restore: runInput.optional(),
}).refine(({ restore, online, model }) => !restore?.materials[0]?.localTrial || (!online && !model))
  .refine(({ restore, model }) => !model || model.kinds.length ||
    (restore?.exploration && restore.model?.kinds.length === 0 && !model.allowPrivate))
export const reviewInput = stopInput.extend({
  expectedRevision: z.int().positive(), candidateId: id, decision: z.enum(['keep', 'reject', 'open']),
  statement: z.string().trim().min(1).max(1500),
})

export type RunInput = z.infer<typeof runInput>
// Direct desktop/host calls can arrive without the HTTP parser. Validate any
// extension before borrowing a source, including trials outside the first item.
export function localTrialFor(input: RunInput) {
  if (input.exploration === undefined) {
    if (input.model?.kinds.length === 0) throw new Error('Invalid model scope')
    if (!input.materials.length && !input.chosen.papers && !input.chosen.github?.sourceIds.length) throw new Error('Missing sources')
    if (!input.materials.some(item => item.localTrial !== undefined)) return undefined
  }
  const parsed = runInput.safeParse(input)
  if (!parsed.success) throw new Error(input.exploration === undefined ? 'Invalid local trial' : 'Invalid exploration')
  return parsed.data.materials[0]?.localTrial
}

export type ReviewInput = z.infer<typeof reviewInput>
export type ResumeInput = z.infer<typeof resumeInput>
export type SelectionView = {
  version: 1
  localTrialVersion?: 1
  treeVersion?: 1
  sessionId: string
  revision: string
  selection: ResearchSelection
  available: string[]
  guide?: Record<RunInput['language'], string>
  papers?: RunInput['chosen']['papers']
  github?: { revision: string; epoch: string; subscriptions: { id: string; label: string; private: boolean }[] }
  model?: { id: string; label: string }
  recent: Pick<RunView, 'runId' | 'stage' | 'status' | 'restoreRequired'>[]
}

export type Stage = 'scope' | 'search' | 'compare' | 'propose' | 'challenge' | 'dispute' | 'report'
export type RunStatus = 'running' | 'completed' | 'stopped' | 'failed' | 'revoked'
export type Reason = 'budget' | 'no-model' | 'no-evidence' | 'model-failed' | 'invalid-result'
  | 'deadline' | 'cancelled' | 'unavailable' | 'stale' | 'interrupted' | 'not-authorized' | 'unmetered'
export type Quote = {
  ref: EvidenceRef
  quote: string
  title: string
  upstream: string
  overview?: true
}
export type GitHubAnchor = { host: string; repo: string; url: string; sha?: string }
export type Original = Omit<Quote, 'upstream'> & { original: string; github?: GitHubAnchor }
export type SourceLoss = {
  type: 'source-revoked'; kind: 'paper' | 'github' | 'run'; sourceId?: string; runs: string[]
}
export type Work = {
  id: string
  text: string
  methods: string[]
  conditions: string[]
  metrics: string[]
  datasets: string[]
  versions: string[]
  limits: string[]
  links: EvidenceLink[]
}
export type ValidationPlan = {
  baseline: string
  variable: string
  data: string
  measurement: string
  success: string
  falsification: string
  resources: string
  stop: string
}
export type Candidate = {
  id: string
  statement: string
  original: string
  difference: string
  assumption: string
  prediction: string
  counterexample: string
  uncertainty: string
  links: EvidenceLink[]
  plan: ValidationPlan
  /** Suggested parameters only. Running a trial requires a separate, explicit local submission. */
  trialDraft?: LocalTrial
  reasons: { quality: string; testability: string; value: string; cost: string; risk: string }
  critiques: string[]
  decision: ReviewInput['decision']
  edited: boolean
  disputed: boolean
}
export type Report = {
  question: string
  localTrial?: LocalTrialResult
  subquestions: string[]
  queries: string[]
  evidence: Quote[]
  works: Work[]
  conflicts: { claim: string; links: EvidenceLink[] }[]
  gaps: string[]
  combinations: string[]
  candidates: Candidate[]
}
export type Usage = {
  modelCalls: number
  modelTokens: number
  reservedTokens: number
  contextTokens: number
  inputTokens: number
  outputTokens: number
  unreported: number
  networkRequests: number
  replayed: number
}
export type ExplorationStep = {
  id: string
  parentId?: string
  kind: 'direction' | 'hypothesis' | 'plan' | 'counterexample' | 'review' | 'conclusion' | 'correction'
  text: string
  status: 'pending' | 'running' | 'supported' | 'refuted' | 'disputed' | 'blocked' | 'unverified'
  agentId?: string
  /** Exact digests in the completed report. No quoted text in progress events. */
  evidence: string[]
}
export type RunView = {
  version: 1
  revision: number
  runId: string
  workflowRunId: string
  stage: Stage
  status: RunStatus
  budget: RunInput['budget']
  usage: Usage
  coverage: Coverage[]
  reasons: Reason[]
  restoreRequired: boolean
  report?: Report
  exploration?: ExplorationStep[]
}
