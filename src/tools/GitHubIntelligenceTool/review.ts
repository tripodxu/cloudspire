import { z } from 'zod/v4'
import type { ToolUseContext } from '../../Tool.js'
import { resolveEvidence } from '../../services/research/evidence.js'
import { MAX_EVIDENCE_CHARS, researchIdSchema } from '../../shared/research.js'
import { getBundledGitHubReviewScript } from '../../utils/workflows/bundled/index.js'
import { createWorkflowRunId } from '../../utils/workflows/paths.js'
import { executeWorkflowScript, prepareWorkflowScript } from '../../utils/workflows/runtime.js'
import { githubEvidenceRefSchema } from './schema.js'

const eventSchema = z.object({
  id: researchIdSchema,
  repo: z.string().min(1).max(256),
  // Match the authorized observation format. Older event summaries lack the node ID.
  repoId: z.string().min(1).max(200).optional(),
  sha: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
  kind: z.string().min(1).max(64),
  title: z.string().max(4096),
  at: z.int().nonnegative(),
  labels: z.array(z.string().max(64)).max(32),
  url: z.string().max(2048).refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search
  }),
  ref: githubEvidenceRefSchema,
  quote: z.string().min(1).max(MAX_EVIDENCE_CHARS),
})
const reviewSchema = z.object({ events: z.array(z.unknown()).max(20), incomplete: z.boolean() })

// The server verifies access and resolves originals. Check wire integrity again
// before grouping. Do not pass raw replies, diagnostics or invalid excerpts on.
export async function reviewGitHubChanges(reply: unknown, context: ToolUseContext) {
  const parsed = reviewSchema.safeParse(reply)
  if (!parsed.success) throw new Error('GitHub review unavailable')
  const signal = context.abortController.signal
  const events: z.infer<typeof eventSchema>[] = []
  let scopeId: string | undefined
  for (const candidate of parsed.data.events) {
    signal.throwIfAborted()
    const item = eventSchema.safeParse(candidate)
    if (!item.success) continue
    const { ref, quote } = item.data
    if (ref.unitId !== item.data.id || ref.start !== 0 || ref.end !== quote.length) continue
    if (scopeId && scopeId !== ref.scopeId) throw new Error('GitHub review unavailable')
    const result = await resolveEvidence(scopeId ?? ref.scopeId, ref, async key => ({ ...key, text: quote }), signal)
    if (result.status !== 'verified') continue
    scopeId = ref.scopeId
    events.push(item.data)
  }
  const unverified = parsed.data.events.length - events.length
  // Discovery permits project scripts to shadow built-ins. This review never
  // resolves a script by user-controlled name or replays a previous journal.
  const script = getBundledGitHubReviewScript()
  if (!script) throw new Error('GitHub review unavailable')
  const prepared = prepareWorkflowScript(script)
  if (!prepared.ok) throw new Error('GitHub review unavailable')
  signal.throwIfAborted()
  const blocked = async (): Promise<never> => { throw new Error('Nested calls disabled') }
  const outcome = await executeWorkflowScript({
    vmScript: prepared.vmScript,
    workflowName: prepared.meta.name,
    runId: createWorkflowRunId(),
    toolUseContext: context,
    args: { events, unverified, incomplete: parsed.data.incomplete || unverified > 0 },
    seedPhaseTitles: prepared.meta.phases?.map(phase => phase.title),
    canUseTool: blocked,
    runAgentImpl: blocked,
    onAgentController: () => {},
  })
  if (signal.aborted || outcome.agentCount || outcome.error || !outcome.result) {
    throw new Error('GitHub review unavailable')
  }
  return outcome.result as Record<string, unknown>
}
