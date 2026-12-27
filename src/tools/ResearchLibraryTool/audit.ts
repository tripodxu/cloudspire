import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { evidenceRefSchema } from '../../shared/research.js'
import type { Tool, ToolUseContext } from '../../Tool.js'
import { createWorkflowRunId } from '../../utils/workflows/paths.js'
import { executeWorkflowScript, prepareWorkflowScript } from '../../utils/workflows/runtime.js'
import { WORKFLOW_TOOL_NAME } from '../WorkflowTool/constants.js'
import type { createPaperClient } from './bridge.js'
import type { PaperToolInput } from './input.js'
import { PAPER_REVIEW_SCRIPT } from './workflow.js'

/**
 * Check distinct passages sequentially against the current grant. Never pass
 * quotes, search terms, credentials, or other tools across the VM boundary.
 */
export async function auditPaperLinks(
  links: Extract<PaperToolInput, { action: 'audit' }>['links'],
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
  const statuses = new Map<string, 'verified' | 'review-ocr' | 'stale' | 'unavailable'>()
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
        typeof result.quote === 'string' && result.quote.length === ref.end - ref.start &&
        result.quote.isWellFormed() && result.quote.trim()
        ? 'verified' : result.status === 'stale' ? 'stale' : 'unavailable'
      // A matching digest verifies the transcription, not the glyphs in the scan.
      if (status === 'verified' && result.method === 'ocr') status = 'review-ocr'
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
  return { checks, review: outcome.result }
}
