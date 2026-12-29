import { describe, expect, test } from 'bun:test'
import type { AssistantMessage } from '../../types/message.js'
import { StreamAssistantCommitBuffer } from './streamAssistantCommitBuffer.js'
import { getOutputLimitRetryBudget } from './outputBudget.js'
import {
  commitOutputLimitResponse,
  createOutputLimitErrorMessage,
  getDiscardedStudyToolLimit,
  getDiscardedStudyWrite,
} from './streamResponseBoundary.js'

function assistant(uuid: string): AssistantMessage {
  return {
    type: 'assistant',
    uuid,
    timestamp: '2026-08-18T00:00:00.000Z',
    message: { role: 'assistant', content: [] } as AssistantMessage['message'],
  }
}

describe('stream response boundary', () => {
  test('keeps a larger retry budget on the exact response without persisting it', () => {
    const error = createOutputLimitErrorMessage({
      stopReason: 'max_tokens', maxOutputTokens: 8_000, truncatedToolUse: false, retryBudget: 32_000,
    })
    expect(getOutputLimitRetryBudget(error)).toBe(32_000)
    expect(getOutputLimitRetryBudget(JSON.parse(JSON.stringify(error)))).toBeUndefined()
  })

  test('allows clean replay of a truncated tool only with a larger supported budget', () => {
    const error = createOutputLimitErrorMessage({
      stopReason: 'max_tokens', maxOutputTokens: 8_000, truncatedToolUse: true, retryBudget: 32_000,
    })
    expect(error.apiError).toBe('max_output_tokens')
    expect(getOutputLimitRetryBudget(error)).toBe(32_000)
    expect(JSON.stringify(error.message.content)).toContain('not executed')
  })

  test('never retries the same or smaller budget or increases a context-window limit', () => {
    for (const retryBudget of [4_096, 8_000]) {
      const error = createOutputLimitErrorMessage({
        stopReason: 'max_tokens', maxOutputTokens: 8_000, truncatedToolUse: true, retryBudget,
      })
      expect(getOutputLimitRetryBudget(error)).toBeUndefined()
      expect(error.apiError).toBeUndefined()
    }
    const error = createOutputLimitErrorMessage({
      stopReason: 'model_context_window_exceeded', maxOutputTokens: 8_000, truncatedToolUse: false, retryBudget: 32_000,
    })
    expect(getOutputLimitRetryBudget(error)).toBeUndefined()
    expect(error.apiError).toBe('max_output_tokens')
  })

  test('does not report an internal requested budget as a proven upstream limit', () => {
    for (const truncatedToolUse of [true, false]) {
      const error = createOutputLimitErrorMessage({
        stopReason: 'max_tokens', maxOutputTokens: 32_000, truncatedToolUse,
      })
      const text = JSON.stringify(error.message.content)
      expect(text).not.toContain('32000')
      expect(text).toContain('upstream length limit')
      if (truncatedToolUse) expect(text).toContain('not executed')
    }
  })
  test('drops a local tool block when max_tokens proves it was truncated', () => {
    const buffer = new StreamAssistantCommitBuffer<AssistantMessage>({
      deferToolUseCommit: true,
    })
    buffer.add(assistant('thinking'), 'thinking')
    buffer.add(assistant('tool'), 'tool_use')

    const result = commitOutputLimitResponse(buffer, 'max_tokens')
    const error = createOutputLimitErrorMessage({
      stopReason: 'max_tokens',
      maxOutputTokens: 131_072,
      truncatedToolUse: result?.truncatedToolUse ?? false,
    })

    expect(result).toEqual({
      messages: [expect.objectContaining({ uuid: 'thinking' })],
      truncatedToolUse: true,
    })
    expect(error).toMatchObject({
      isApiErrorMessage: true,
      error: 'max_output_tokens',
      apiError: undefined,
    })
  })

  test('only an explicitly capped, uncommitted all-Study stream can authorize a fresh request', () => {
    const study = { type: 'tool_use', name: 'ResearchStudy', id: 'call', input: 'abandoned-input-marker' }
    const write = { ...study, name: 'Write', id: 'write' }
    const text = { type: 'text', text: 'intermediate observation' }
    function limited(blocks: { type: string; name?: string; id?: string }[], options: {
      source?: 'default' | 'explicit'; committed?: boolean; context?: boolean; missing?: boolean; retryBudget?: number
    } = {}) {
      const buffer = new StreamAssistantCommitBuffer<AssistantMessage>({ deferToolUseCommit: true })
      if (options.committed) {
        buffer.add(assistant('already sent'), 'text')
        buffer.flush()
      }
      // The provider only materializes a row after content_block_stop.
      const closed = options.missing ? blocks.slice(0, -1) : blocks
      const messages = closed.map((block, index) => {
        const row = assistant(String(index))
        row.message.content = [block] as AssistantMessage['message']['content']
        buffer.add(row, block.type)
        return row
      })
      const completed = new Set(closed.map((_, index) => index))
      const stopReason = options.context ? 'model_context_window_exceeded' : 'max_tokens'
      const commit = commitOutputLimitResponse(buffer, stopReason, { source: options.source, blocks, completed, messages })!
      const error = createOutputLimitErrorMessage({
        stopReason, maxOutputTokens: 8192, truncatedToolUse: commit.truncatedToolUse,
        retryBudget: options.retryBudget, commit,
      })
      return { error, commit }
    }
    const explicit = { source: 'explicit' as const }
    const good = limited([text, study, { ...study, id: 'other' }], explicit)
    expect(getDiscardedStudyToolLimit(good.error)).toBe(8192)
    expect(good.error.apiError).toBeUndefined()
    expect(good.commit.messages.map(row => row.uuid)).toEqual(['0'])
    expect(JSON.stringify(good)).not.toContain('abandoned-input-marker')
    expect(getDiscardedStudyToolLimit(JSON.parse(JSON.stringify(good.error)))).toBeUndefined()
    const open = { ...explicit, missing: true }
    const connector = { ...write, name: 'mcp__workspace__write' }
    for (const result of [limited([write], explicit), limited([text, write], open), limited([connector], explicit)]) {
      expect(getDiscardedStudyWrite(result.error)).toMatchObject({ limit: 8192 })
      expect(getDiscardedStudyToolLimit(result.error)).toBeUndefined()
      expect(getDiscardedStudyWrite(JSON.parse(JSON.stringify(result.error)))).toBeUndefined()
      expect(JSON.stringify(result)).not.toContain('abandoned-input-marker')
    }
    for (const item of [
      good, limited([write]), limited([write], { source: 'default' }), limited([write, study], explicit),
      limited([study, write], open), limited([write, connector], explicit), limited([{ ...write, name: 'Bash' }], explicit),
      limited([write], { ...explicit, context: true }), limited([write], { ...explicit, committed: true }),
      limited([write], { ...explicit, retryBudget: 16000 }),
    ]) expect(getDiscardedStudyWrite(item.error)).toBeUndefined()
    for (const { error, commit } of [
      limited([write], { missing: true }),
      limited([study], open),
      limited([study, { ...study, id: 'open' }], open),
      limited([study, write], open),
      limited([study, write], { ...open, retryBudget: 32_000 }),
      limited([write], { missing: true, context: true }),
    ]) {
      expect(commit.truncatedToolUse).toBe(true)
      expect(commit.messages).toEqual([])
      expect(error.apiError).toBeUndefined()
      expect(getOutputLimitRetryBudget(error)).toBeUndefined()
      expect(getDiscardedStudyToolLimit(error)).toBeUndefined()
      expect(JSON.stringify(error)).not.toContain('abandoned-input-marker')
    }
    const prose = limited([text], open)
    expect(prose.commit.truncatedToolUse).toBe(false)
    expect(prose.error.apiError).toBe('max_output_tokens')
    for (const blocked of [
      limited([study]), limited([study], { source: 'default' }), limited([study], { ...explicit, context: true }),
      limited([study], { ...explicit, committed: true }), limited([study], { ...explicit, missing: true }),
      limited([study], { ...explicit, retryBudget: 32_000 }), limited([text], explicit), limited([write], explicit),
      limited([study, write], explicit), limited([study, study], explicit),
      limited([study, { ...study, id: 'remote', type: 'server_tool_use' }], explicit),
    ]) expect(getDiscardedStudyToolLimit(blocked.error)).toBeUndefined()
  })

  test('keeps ordinary output-limit recovery when no tool is pending', () => {
    const buffer = new StreamAssistantCommitBuffer<AssistantMessage>()
    buffer.add(assistant('text'), 'text')

    const result = commitOutputLimitResponse(buffer, 'max_tokens')
    const error = createOutputLimitErrorMessage({
      stopReason: 'max_tokens',
      maxOutputTokens: 32_000,
      truncatedToolUse: result?.truncatedToolUse ?? false,
    })

    expect(result).toEqual({
      messages: [expect.objectContaining({ uuid: 'text' })],
      truncatedToolUse: false,
    })
    expect(error.apiError).toBe('max_output_tokens')
  })

  test('handles context-window truncation and ignores normal stops', () => {
    const buffer = new StreamAssistantCommitBuffer<AssistantMessage>({
      deferToolUseCommit: true,
    })
    buffer.add(assistant('tool'), 'tool_use')

    expect(commitOutputLimitResponse(buffer, 'tool_use')).toBeNull()
    const result = commitOutputLimitResponse(
      buffer,
      'model_context_window_exceeded',
    )
    const error = createOutputLimitErrorMessage({
      stopReason: 'model_context_window_exceeded',
      maxOutputTokens: 32_000,
      truncatedToolUse: result?.truncatedToolUse ?? false,
    })

    expect(result).toEqual({ messages: [], truncatedToolUse: true })
    expect(error.apiError).toBeUndefined()
  })
})
