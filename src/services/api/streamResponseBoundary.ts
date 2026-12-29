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
type Discarded = { kind: 'study' } | { kind: 'file'; name: string }
const discardedStudies = new WeakMap<LimitCommit, Discarded>()
const studyErrors = new WeakMap<object, number>()
const fileErrors = new WeakMap<object, { name: string; limit: number }>()
export function getDiscardedStudyToolLimit(error: object) {
  return studyErrors.get(error)
}

// This marker only permits a tool-free report. It never authorizes a write.
export function getDiscardedStudyWrite(error: object) {
  return fileErrors.get(error)
}

function discardedOperation({ source, blocks, completed, messages }: LimitStream): Discarded | undefined {
  if (source !== 'explicit' || messages.length !== completed.size || completed.size > blocks.length) return
  const ids = new Map<string, string>()
  const prose = (type: string) => type === 'text' || type === 'thinking' || type === 'redacted_thinking'
  let file: string | undefined
  for (const [index, block] of blocks.entries()) {
    if (!block) return
    if (prose(block.type) && completed.has(index)) continue
    if (block.type !== 'tool_use' || typeof block.id !== 'string' || !block.id || ids.has(block.id) || file) return
    if (block.name !== 'ResearchStudy') {
      if (ids.size || typeof block.name !== 'string' ||
          !(block.name === 'Write' || /^mcp__[\w.-]+__write$/.test(block.name))) return
      file = block.name
    }
    // The sole open write may be reported as discarded. A read-only
    // replacement still needs a fully closed all-ResearchStudy response.
    if (!completed.has(index)) {
      if (!file || index !== blocks.length - 1 || completed.size !== index) return
    } else ids.set(block.id, block.name)
  }
  if (!file && !ids.size) return
  // Compare the assembled messages too. A repeated or replaced stream index
  // cannot make an earlier foreign tool disappear from the pending batch.
  for (const row of messages) {
    const [block] = row.message.content
    if (row.isApiErrorMessage || row.message.content.length !== 1 || !block) return
    if (prose(block.type)) continue
    if (block.type !== 'tool_use' || ids.get(block.id) !== block.name || !ids.delete(block.id)) return
  }
  if (ids.size) return
  return file ? { kind: 'file', name: file } : { kind: 'study' }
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
  const discarded = stopReason === 'max_tokens' && truncatedToolUse && !buffer.hasCommitted() && stream
    ? discardedOperation(stream) : undefined
  const commit = {
    messages: truncatedToolUse
      ? buffer.flushWithoutToolUse()
      : buffer.flush(),
    truncatedToolUse,
    ...(openToolUse && { openToolUse }),
  }
  if (discarded) discardedStudies.set(commit, discarded)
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
  const discarded = commit && discardedStudies.get(commit)
  if (commit && discardedStudies.delete(commit) && discarded && truncatedToolUse && stopReason === 'max_tokens' &&
      !canRetry && Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0) {
    if (discarded.kind === 'file') fileErrors.set(message, { name: discarded.name, limit: maxOutputTokens })
    else studyErrors.set(message, maxOutputTokens)
  }
  return canRetry ? markOutputLimitRetryBudget(message, retryBudget) : message
}
