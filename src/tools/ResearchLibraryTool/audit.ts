import { z } from 'zod/v4'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { matchesEvidenceQuote } from '../../services/research/evidence.js'
import { evidenceRefSchema, researchIdSchema } from '../../shared/research.js'
import type { Tool, ToolUseContext } from '../../Tool.js'
import { createWorkflowRunId } from '../../utils/workflows/paths.js'
import { executeWorkflowScript, prepareWorkflowScript } from '../../utils/workflows/runtime.js'
import { WORKFLOW_TOOL_NAME } from '../WorkflowTool/constants.js'
import type { createPaperClient } from './bridge.js'
import type { PaperToolInput } from './input.js'
import { PAPER_REVIEW_SCRIPT } from './workflow.js'

type AuditLinks = Extract<PaperToolInput, { action: 'audit' }>['links']
type AuditStatus = 'verified' | 'lead-only' | 'review-ocr' | 'stale' | 'unavailable'

// Match the body sections accepted by ResearchStudyTool/libraryPublications.
// The resolver proves a location even for abstracts and reference lists.
const bodySections = new Set(['body', 'introduction', 'methods', 'experiments', 'results',
  'discussion', 'conclusion', 'figure', 'table', 'formula'])

// Join only the VM's deduplicated, resolved indices to host-issued work IDs.
// Neither editions of one work nor different works establish independence.
function workCoverage(result: unknown, links: AuditLinks, byDigest: Map<string, string>) {
  const indices = z.array(z.int().min(0).max(links.length - 1))
  const review = z.looseObject({
    kind: z.literal('proposed-relations'),
    claims: z.array(z.looseObject({ supports: indices, contradicts: indices, background: indices })),
  }).parse(result)
  const ref = (i: number) => links[i]!.ref
  const work = (i: number) => byDigest.get(ref(i).digest)
  const count = (items: number[]) => new Set(items.map(work).filter(Boolean)).size
  const claims = review.claims.map(claim => {
    const { supports, contradicts, background } = claim
    const works = {
      supports: count(supports), contradicts: count(contradicts), background: count(background),
      unknown: [...supports, ...contradicts, ...background].filter(i => !work(i)),
    }
    // Resolve a passage assigned both labels before attributing disagreement
    // to different works. Keep both original relations for inspection.
    const samePassageConflicts = supports.flatMap(i =>
      contradicts.filter(j => ref(i).digest === ref(j).digest).map(j => [i, j]))
    const ambiguous = new Set(samePassageConflicts.flat())
    let crossWorkConflict: boolean | 'unknown' = false
    for (const i of supports) for (const j of contradicts) {
      if (ambiguous.has(i) || ambiguous.has(j) || ref(i).sourceId === ref(j).sourceId) continue
      const a = work(i)
      const b = work(j)
      if (a && b && a !== b) crossWorkConflict = true
      else if ((!a || !b) && !crossWorkConflict) crossWorkConflict = 'unknown'
    }
    return { ...claim, works, samePassageConflicts, crossWorkConflict }
  })
  return { ...review, claims, independence: 'unknown' }
}

/**
 * Check distinct passages sequentially against the current grant. Never pass
 * quotes, search terms, credentials, or other tools across the VM boundary.
 */
export async function auditPaperLinks(
  links: AuditLinks,
  incomplete: boolean,
  client: ReturnType<typeof createPaperClient>,
  context: ToolUseContext,
  canUseTool: CanUseToolFn,
  parentMessage: Parameters<Tool['call']>[3],
) {
  client.check()
  // A selected chat exposes only ResearchLibrary to the model. Check the
  // existing Workflow permission for our fixed program without advertising
  // arbitrary scripts, subagents or project skills in this tool pool.
  const tools = context.options.tools
  const workflow = tools.find(tool => tool.name === WORKFLOW_TOOL_NAME) ??
    (tools.some(tool => tool.name === 'ResearchLibrary')
      ? (await import('../WorkflowTool/WorkflowTool.js')).WorkflowTool
      : undefined)
  if (!workflow?.isEnabled()) throw new Error('Workflow is unavailable')
  // Discovery permits name overrides by projects. Execute the built-in bytes only.
  const prepared = prepareWorkflowScript(PAPER_REVIEW_SCRIPT)
  if (!prepared.ok) throw new Error('Paper review is unavailable')
  const runId = createWorkflowRunId()
  const permission = await canUseTool(
    workflow, { name: prepared.meta.name, args: { links, incomplete } },
    context, parentMessage, context.toolUseId ?? runId,
  )
  if (permission.behavior !== 'allow') throw new Error('Paper review was denied')
  const statuses = new Map<string, AuditStatus>()
  const works = new Map<string, string>()
  const checks = []
  const unresolved = []
  for (const [index, { ref }] of links.entries()) {
    if (!workflow.isEnabled()) throw new Error('Workflow is unavailable')
    const key = JSON.stringify(ref)
    let status = statuses.get(key)
    if (!status) {
      const result = await client.request({ action: 'resolve', ref })
      if (result.status === 'cancelled') throw new Error('Paper review cancelled')
      const parsed = evidenceRefSchema.safeParse(result.ref)
      status = result.status === 'verified' && parsed.success && JSON.stringify(parsed.data) === key &&
        typeof result.quote === 'string' && matchesEvidenceQuote(ref, result.quote)
        ? 'verified' : result.status === 'stale' ? 'stale' : 'unavailable'
      // A matching digest verifies the transcription, not the glyphs in the scan.
      if (status === 'verified') {
        if (result.method === 'ocr') status = 'review-ocr'
        else if (result.method !== 'text' || typeof result.section !== 'string' || !bodySections.has(result.section)) {
          status = 'lead-only'
        }
      }
      if (status === 'verified') {
        const id = researchIdSchema.safeParse(result.workId)
        if (id.success) works.set(ref.digest, id.data)
      }
      statuses.set(key, status)
    }
    if (status !== 'verified') unresolved.push(index)
    checks.push({ index, status })
  }
  client.check()
  if (!workflow.isEnabled()) throw new Error('Workflow is unavailable')
  const outcome = await executeWorkflowScript({
    vmScript: prepared.vmScript,
    workflowName: prepared.meta.name,
    runId,
    args: { links, unresolved, incomplete },
    seedPhaseTitles: prepared.meta.phases?.map(phase => phase.title),
    toolUseContext: context,
    canUseTool,
    onAgentController: (_key, controller) => controller?.abort(),
    runAgentImpl: async () => { throw new Error('Paper review cannot dispatch an agent') },
  })
  client.check()
  if (outcome.error || outcome.agentCount || outcome.failures.length) {
    throw new Error('Paper review failed')
  }
  return { checks, review: workCoverage(outcome.result, links, works) }
}
