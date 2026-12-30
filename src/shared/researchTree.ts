import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema as id } from './research.js'
import { localTrialResultSchema } from './researchLocalTrial.js'
import { resourceActionSchema, resourceStateSchema } from './researchResources.js'

const plain = (limit: number) => z.string().trim().min(1).max(limit).refine(s => !/\p{Cs}/u.test(s))
const note = z.enum(['direction', 'hypothesis', 'plan', 'knowledge', 'proof', 'case', 'counterexample', 'correction'])
const kind = z.enum([...note.options, 'question', 'run', 'experiment', 'review', 'conclusion', 'evidence'])
const state = z.enum(['pending', 'running', 'completed', 'stopped', 'failed', 'blocked', 'unverified', 'supported', 'refuted', 'disputed'])
const decision = z.enum(['open', 'keep', 'reject'])
const count = z.int().nonnegative()
const revision = z.int().positive()
const digest = z.string().regex(/^[0-9a-f]{64}$/)

export const newTree = z.strictObject({ requestId: id, question: plain(1024) })
const change = z.strictObject({ requestId: id, expectedRevision: revision, nodeId: id })
const language = z.enum(['zh', 'zh-TW', 'en', 'jp', 'kr'])
const context = z.array(id).max(16).refine(ids => new Set(ids).size === ids.length)

export const treeCommand = z.discriminatedUnion('action', [
  change.extend({ action: z.literal('add'), kind: note, text: plain(2000), required: z.boolean().optional() }),
  change.extend({ action: z.literal('flag'), name: z.enum(['paused', 'priority', 'shared']), value: z.boolean() }),
  change.extend({ action: z.literal('decide'), decision }),
  change.extend({ action: z.literal('attach'), runId: id, runRevision: revision }),
  change.extend({ action: z.literal('resume'), runId: id, modelId: id.optional() }),
  change.extend({ action: z.literal('resources'), input: resourceActionSchema, language: language.optional() }),
  change.extend({
    action: z.literal('explore'), question: plain(1024), language,
    directions: z.array(plain(280)).max(4).refine(rows => new Set(rows).size === rows.length),
    context, sourceRunId: id.optional(),
    // A model is selected for this dispatch only. Neither titles nor prior inputs grant that permission.
    modelId: id.optional(), calls: count.max(12), tokens: count.max(1_048_576),
    concurrency: z.int().min(1).max(2), seconds: z.int().min(10).max(1800),
  }),
])
export type TreeCommand = z.infer<typeof treeCommand>
type Contents<T> = T extends TreeCommand ? Omit<T, keyof z.infer<typeof change>> : never
export type TreeAction = Contents<TreeCommand>
export type TreeNote = z.infer<typeof note>
export type TreeCreate = z.infer<typeof newTree>

const node = z.looseObject({
  id, parentId: id.optional(), kind, status: state, text: z.string().max(2000),
  createdAt: count, agentId: id.optional(), ticketId: id.optional(), runId: id.optional(), route: id.optional(),
  runRevision: revision.optional(),
  evidence: z.array(digest), context: context.optional(), required: z.boolean().optional(),
  excerpts: z.array(z.strictObject({ at: count, digest })).optional(),
  decision: decision.optional(), outdated: z.boolean().optional(), paused: z.boolean().optional(),
  priority: z.boolean().optional(), shared: z.boolean().optional(),
})
const run = z.looseObject({
  runId: id, workflowRunId: id, revision, stage: id, status: state, reasons: z.array(id),
  receiptOwner: digest.optional(),
  evidence: z.array(evidenceRefSchema), trial: localTrialResultSchema.optional(),
  modelCalls: count, modelTokens: count, reservedTokens: count, concurrency: count,
  budget: z.object({ calls: count, tokens: count, seconds: count, concurrency: count }).optional(),
})

export const treeLimits = { nodes: 8192, runs: 512 } as const
export const storedTreeSchema = z.looseObject({
  version: z.literal(2), id, question: plain(1024), revision, updatedAt: count,
  nodes: z.array(node).min(1).max(treeLimits.nodes), runs: z.array(run).max(treeLimits.runs), resources: resourceStateSchema,
})
export type ResearchTree = z.infer<typeof storedTreeSchema>
export type ResearchNode = ResearchTree['nodes'][number]
export type TreeHeader = Pick<ResearchTree, 'id' | 'question' | 'revision' | 'updatedAt'>
// Live grants and re-bound source runs are never written to the project.
export type TreeView = ResearchTree & {
  sources: Record<string, string>
  localOnly: string[]
  reusable: { runId: string, modelId?: string, kinds: string[] }[]
  resumable: { runId: string, modelId?: string, calls: number, tokens: number, kinds: string[] }[]
  unavailable: string[]
  active: { runId: string, stage: string, started: number, finished: number, calls: number, tokens: number }[]
}

export function treePath(tree: ResearchTree, nodeId: string) {
  const byId = new Map(tree.nodes.map(row => [row.id, row]))
  const path: ResearchNode[] = []
  const seen = new Set<string>()
  let current = byId.get(nodeId)
  while (current && !seen.has(current.id)) {
    path.push(current)
    seen.add(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path.reverse()
}

// Parents and context always precede their dependants, even when the dependency
// crosses branches. One forward pass also avoids recursing through a deep notebook.
export function dependentNodes(tree: ResearchTree, matches: (node: ResearchNode) => boolean) {
  const affected = new Set<string>()
  for (const row of tree.nodes) {
    if (matches(row) || row.parentId && affected.has(row.parentId) || row.context?.some(id => affected.has(id))) {
      affected.add(row.id)
    }
  }
  return affected
}

export function excludedNodes(tree: ResearchTree, includePaused = false) {
  return dependentNodes(tree, row => row.decision === 'reject' || (includePaused && !!row.paused))
}

/** A common premise is available only below its parent. A shared note is visible across branches. */
export function branchInputs(tree: ResearchTree, nodeId: string) {
  const path = new Set(treePath(tree, nodeId).map(n => n.id))
  const excluded = excludedNodes(tree, true)
  return tree.nodes.filter(row => !excluded.has(row.id) && row.text && !row.outdated && !path.has(row.id) &&
    (row.shared || row.required && row.parentId && path.has(row.parentId)))
}

/** Explicitly including a note never expands the grant on the study it came from. */
export function allowsTreeModel(tree: TreeView, nodeId: string, context: string[], directions: string[] = [], question = '') {
  const restricted = new Set([...tree.unavailable, ...tree.localOnly])
  // Imported experiments have ticket IDs, not source runs or model grants.
  // Keep their descendants and cross-branch uses local, including after restart.
  const experiments = dependentNodes(tree, row => !!row.ticketId)
  if (!restricted.size && !experiments.size) return true
  const digests = new Set(tree.runs.filter(run => restricted.has(run.runId)).flatMap(run => run.evidence.map(ref => ref.digest)))
  const blocked = !restricted.size ? experiments : dependentNodes(tree, row => !!row.ticketId ||
    !!row.runId && restricted.has(row.runId) || row.evidence.some(key => digests.has(key)))
  if (blocked.has(nodeId) || context.some(id => blocked.has(id))) return false
  // A pasted receipt can move to a different branch without carrying its ID.
  // Match the complete text, even if the editor wrapped lines differently.
  const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  const fields = [question, ...directions].map(normalize)
  const root = normalize(tree.question)
  if (experiments.size && tree.nodes.some(row => {
    if (!experiments.has(row.id)) return false
    const value = normalize(row.text)
    // An offline run can repeat the original public question unchanged.
    if (row.kind === 'run' && value === root) return false
    return !!value && fields.some(field => field.includes(value))
  })) return false
  return !directions.length || !tree.nodes.some(row => row.kind === 'direction' && row.parentId === nodeId &&
    blocked.has(row.id) && directions.includes(row.text.trim()))
}

/** Only report current conclusions. A human decision or a successful special case never proves a parent. */
export function currentFindings(tree: ResearchTree) {
  const rejected = excludedNodes(tree)
  return tree.nodes.filter(row => row.kind === 'conclusion' && !!row.text && !row.outdated && !rejected.has(row.id))
}
