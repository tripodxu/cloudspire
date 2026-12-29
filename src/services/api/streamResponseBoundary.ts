import type { BetaStopReason } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import type { AssistantMessage } from '../../types/message.js'
import { createAssistantAPIErrorMessage } from '../../utils/messages.js'
import { API_ERROR_MESSAGE_PREFIX } from './errors.js'
import type { StreamAssistantCommitBuffer } from './streamAssistantCommitBuffer.js'
import { markOutputLimitRetryBudget } from './outputBudget.js'

export type OutputLimitStopReason = Extract<
  BetaStopReason,
  'max_tokens' | 'model_context_window_exceeded'
>

type LimitStream = {
  source?: 'default' | 'explicit'
  blocks: readonly { type: string; name?: unknown; id?: unknown }[]
  completed: ReadonlySet<number>
  messages: readonly AssistantMessage[]
}
type LimitCommit = {
  messages: AssistantMessage[]
  truncatedToolUse: boolean
  openToolUse?: boolean
}

// A discarded input is never replayable. Only the exact in-memory error can
// authorize asking for a fresh, smaller study step, never a transcript copy.
const discardedStudies = new WeakSet<LimitCommit>()
const studyErrors = new WeakMap<object, number>()
export function getDiscardedStudyToolLimit(error: object) {
  return studyErrors.get(error)
}

function studyOnly({ source, blocks, completed, messages }: LimitStream) {
  if (source !== 'explicit' || blocks.length !== completed.size || messages.length !== blocks.length) return false
  const ids = new Set<string>()
  const prose = (type: string) => type === 'text' || type === 'thinking' || type === 'redacted_thinking'
  for (const [index, block] of blocks.entries()) {
    if (!block || !completed.has(index)) return false
    if (prose(block.type)) continue
    if (block.type !== 'tool_use' || block.name !== 'ResearchStudy' ||
        typeof block.id !== 'string' || !block.id || ids.has(block.id)) return false
    ids.add(block.id)
  }
  if (!ids.size) return false
  // Compare the assembled messages too. A repeated or replaced stream index
  // cannot make an earlier foreign tool disappear from the pending batch.
  for (const row of messages) {
    const [block] = row.message.content
    if (row.isApiErrorMessage || row.message.content.length !== 1 || !block) return false
    if (prose(block.type)) continue
    if (block.type !== 'tool_use' || block.name !== 'ResearchStudy' || !ids.delete(block.id)) return false
  }
  return !ids.size
}

export function commitOutputLimitResponse(
  buffer: StreamAssistantCommitBuffer<AssistantMessage>,
  stopReason: BetaStopReason | null,
  stream?: LimitStream,
): LimitCommit | null {
  if (
    stopReason !== 'max_tokens' &&
    stopReason !== 'model_context_window_exceeded'
  ) {
    return null
  }
  // Only content_block_stop adds a row to the commit buffer. A local call
  // still open at a length stop cannot be treated as prose or a complete batch.
  const openToolUse = stream?.blocks.some((block, index) =>
    block?.type === 'tool_use' && !stream.completed.has(index),
  ) ?? false
  const truncatedToolUse = openToolUse || buffer.hasPendingToolUse()
  const discarded = stopReason === 'max_tokens' && truncatedToolUse && !openToolUse &&
    !buffer.hasCommitted() && stream && studyOnly(stream)
  const commit = {
    messages: truncatedToolUse
      ? buffer.flushWithoutToolUse()
      : buffer.flush(),
    truncatedToolUse,
    ...(openToolUse && { openToolUse }),
  }
  if (discarded) discardedStudies.add(commit)
  return commit
}

export function createOutputLimitErrorMessage({
  stopReason,
  maxOutputTokens,
  truncatedToolUse,
  retryBudget,
  commit,
}: {
  stopReason: OutputLimitStopReason
  maxOutputTokens: number
  truncatedToolUse: boolean
  retryBudget?: number
  commit?: LimitCommit
}): AssistantMessage {
  const canRetry = !commit?.openToolUse && stopReason === 'max_tokens' &&
    retryBudget !== undefined && retryBudget > maxOutputTokens
  const content = stopReason === 'max_tokens'
    ? truncatedToolUse
      ? `${API_ERROR_MESSAGE_PREFIX}: The model's tool call was truncated at an upstream length limit, so it was not executed. Retry with a larger supported output budget or split the operation into smaller tool calls.`
      : `${API_ERROR_MESSAGE_PREFIX}: The model's response was truncated at an upstream length limit (output or context). Check the provider's output budget and context limit.`
    : truncatedToolUse
      ? `${API_ERROR_MESSAGE_PREFIX}: The model's tool call was truncated at the context window limit, so it was not executed.`
      : `${API_ERROR_MESSAGE_PREFIX}: The model has reached its context window limit.`

  const message = createAssistantAPIErrorMessage({
    content,
    ...(!truncatedToolUse || canRetry ? { apiError: 'max_output_tokens' } : undefined),
    error: 'max_output_tokens',
  })
  if (commit && discardedStudies.delete(commit) && truncatedToolUse && stopReason === 'max_tokens' &&
      !canRetry && Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0) {
    studyErrors.set(message, maxOutputTokens)
  }
  return canRetry ? markOutputLimitRetryBudget(message, retryBudget) : message
}
