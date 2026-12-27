import { z } from 'zod/v4'
import { buildTool, type ToolDef, type ToolPermissionContext, type ToolUseContext } from '../../Tool.js'
import { getAskRuleForTool, getDenyRuleForTool, getRuleByContentsForToolName } from '../../utils/permissions/permissions.js'

const name = 'ResearchBrainstorm'
const schema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('search'), kind: z.enum(['paper', 'github', 'artifact']) }),
  z.strictObject({ action: z.literal('verify'), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
])
type Input = z.infer<typeof schema>
type Result = { count: number }
const description = 'Search the approved selection or recheck an exact existing excerpt. Returns counts only.'

/** The research host has no general-purpose tool permission prompt. Unresolved asks fail closed. */
export function operationBlocked(policy: ToolPermissionContext, tool: string, action: string) {
  return !!getDenyRuleForTool(policy, { name: tool }) || !!getAskRuleForTool(policy, { name: tool }) ||
    getRuleByContentsForToolName(policy, tool, 'deny').has(action) ||
    getRuleByContentsForToolName(policy, tool, 'ask').has(action)
}

/** Registered per trusted workflow, with no CLI-global capability or model-facing source handles. */
export function createBrainstormTool(
  owner: ToolUseContext, current: () => boolean, read: (input: Input) => Promise<Result>,
) {
  function allowed(input: Input, ctx: ToolUseContext) {
    if (owner !== ctx || ctx.abortController.signal.aborted || !current()) return false
    return !operationBlocked(ctx.getAppState().toolPermissionContext, name, input.action)
  }
  return buildTool({
    name, inputSchema: schema, maxResultSizeChars: 100,
    isReadOnly: () => true,
    isEnabled: current,
    isConcurrencySafe: () => true,
    toAutoClassifierInput: input => input.action,
    async description() { return description },
    async prompt() { return description },
    renderToolUseMessage() { return null },
    async checkPermissions(input, context) {
      if (!allowed(input, context)) return {
        behavior: 'deny', message: 'Research access unavailable',
        decisionReason: { type: 'other', reason: 'No active research grant' },
      }
      return { behavior: 'allow', updatedInput: input }
    },
    async call(input, context) {
      const parsed = schema.parse(input)
      if (!allowed(parsed, context)) throw Error('Research access unavailable')
      const data = await read(parsed)
      if (!allowed(parsed, context)) throw Error('Research access unavailable')
      return { data }
    },
    mapToolResultToToolResultBlockParam(data, toolUseId) {
      return { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify(data) }
    },
  } satisfies ToolDef<typeof schema, Result>)
}
