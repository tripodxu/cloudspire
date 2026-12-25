/**
 * Composer Prompt Optimization — rewrites the user's draft prompt into a
 * clearer, more specific instruction while sharing the current session's
 * conversation context and prompt cache.
 *
 * Uses runForkedAgent with the parent's cacheSafeParams (same pattern as
 * promptSuggestion and sideQuestion) so the API prefix hits prompt cache,
 * sees the active conversation context, executes zero tools, and leaves the
 * main conversation and transcript completely untouched.
 */

import { formatAPIError } from '../services/api/errorUtils.js'
import type { NonNullableUsage } from '../services/api/logging.js'
import type { Message, SystemAPIErrorMessage } from '../types/message.js'
import { type CacheSafeParams, runForkedAgent } from './forkedAgent.js'
import { createUserMessage, extractTextContent } from './messages.js'
import { prepareSideQuestionContext } from './sideQuestion.js'
import { buildPromptOptimizeUserMessage, cleanOptimizedPrompt } from './promptOptimizeText.js'

export { buildPromptOptimizeUserMessage, cleanOptimizedPrompt } from './promptOptimizeText.js'

export type PromptOptimizeResult = {
  optimizedPrompt: string
  usage: NonNullableUsage
}

function extractPromptOptimizeResponse(messages: Message[]): string | null {
  const assistantError = messages.find(
    message => message.type === 'assistant' && message.isApiErrorMessage,
  )
  if (assistantError?.type === 'assistant') {
    throw new Error(
      extractTextContent(assistantError.message.content, '\n').trim() ||
        'Prompt optimization failed',
    )
  }
  const apiError = messages.find(
    (message): message is SystemAPIErrorMessage =>
      message.type === 'system' && message.subtype === 'api_error',
  )

  // claude.ts yields one AssistantMessage per content block (thinking, then text).
  const assistantBlocks = messages.flatMap(message =>
    message.type === 'assistant' ? message.message.content : [],
  )

  if (assistantBlocks.length > 0) {
    const text = cleanOptimizedPrompt(extractTextContent(assistantBlocks, '\n\n'))
    if (text) return text

    const toolUse = assistantBlocks.find(block => block.type === 'tool_use')
    if (toolUse) {
      const toolName = 'name' in toolUse ? toolUse.name : 'a tool'
      throw new Error(
        `Prompt optimization cannot call ${toolName}. Please try again.`,
      )
    }
  }

  if (apiError) throw new Error(formatAPIError(apiError.error))
  return null
}

/**
 * Run prompt optimization using a cache-sharing forked agent.
 * Shares the parent's prompt cache — no thinking/tools/output-token override,
 * no cache write, no transcript writes, all tools blocked, capped at 1 turn.
 */
export async function runPromptOptimize({
  prompt,
  cacheSafeParams,
  signal,
}: {
  prompt: string
  cacheSafeParams: CacheSafeParams
  signal?: AbortSignal
}): Promise<PromptOptimizeResult> {
  signal?.throwIfAborted()
  const trimmed = prompt.trim()
  if (!trimmed) {
    throw new Error('Prompt must not be empty')
  }

  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  controller.signal.throwIfAborted()

  const wrappedPrompt = buildPromptOptimizeUserMessage(trimmed)

  try {
    const agentResult = await runForkedAgent({
      promptMessages: [createUserMessage({ content: wrappedPrompt })],
      // Do NOT override tools/thinkingConfig/maxOutputTokens — diverging from
      // the parent request busts the prompt cache.
      cacheSafeParams: {
        ...cacheSafeParams,
        forkContextMessages: prepareSideQuestionContext(
          cacheSafeParams.forkContextMessages,
        ),
      },
      overrides: { abortController: controller, requireCanUseTool: true },
      skipTranscript: true,
      // Stop before tool dispatch so even PreToolUse hooks cannot run.
      onMessage: message => {
        if (message.type !== 'assistant') return
        const tool = message.message.content.find(
          block => block.type === 'tool_use',
        )
        if (tool?.type === 'tool_use') {
          throw new Error(`Prompt optimization cannot call ${tool.name}`)
        }
      },
      canUseTool: async () => ({
        behavior: 'deny' as const,
        message: 'Prompt optimization cannot use tools',
        decisionReason: { type: 'other' as const, reason: 'prompt_optimize' },
      }),
      querySource: 'prompt_optimize',
      forkLabel: 'prompt_optimize',
      maxTurns: 1,
      skipCacheWrite: true,
    })

    controller.signal.throwIfAborted()
    const optimizedPrompt = extractPromptOptimizeResponse(agentResult.messages)
    if (!optimizedPrompt) throw new Error('No optimized prompt received')
    return { optimizedPrompt, usage: agentResult.totalUsage }
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
