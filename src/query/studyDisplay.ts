import type { AssistantMessage, StreamEvent, SystemAPIErrorMessage, SystemStreamingFallbackMessage } from '../types/message.js'

type Visible = StreamEvent | AssistantMessage

// Keep only the shape of the current provider reply. A tool block can
// disappear from the UI, so observe the stream before any delivery guard.
export function createStudyResponseTrace() {
  let reasoning = false
  let other = false
  let limited = false
  return {
    observe({ event }: StreamEvent) {
      if (event.type === 'message_start') {
        reasoning = other = limited = false
      } else if (event.type === 'content_block_start') {
        const { type } = event.content_block
        if (type === 'thinking' || type === 'redacted_thinking') reasoning = true
        else other = true
      } else if (event.type === 'message_delta' && event.delta?.stop_reason) {
        limited = event.delta.stop_reason === 'max_tokens'
      }
    },
    get interrupted() { return limited && reasoning && !other },
  }
}

// A provider can ignore tool_choice=none. Suppress both representations
// before the UI, transcript, streaming executor and batch executor see them.
export function createStudyDeliveryGuard() {
  const hidden = new Set<number>()
  let blocked = false
  function reset() {
    hidden.clear()
    blocked = false
  }
  function project(row: Visible): Visible | undefined {
    if (row.type === 'assistant') {
      const content = row.message.content.filter(block => block.type !== 'tool_use')
      if (content.length === row.message.content.length) return row
      blocked = true
      if (!content.length) return
      return withContent(row, content)
    }
    const { event } = row
    if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
      blocked = true
      hidden.add(event.index)
      return
    }
    if (event.type === 'content_block_delta' && (hidden.has(event.index) || event.delta.type === 'input_json_delta')) return
    if (event.type === 'content_block_stop' && hidden.delete(event.index)) return
    return row
  }
  return { project, reset, get blocked() { return blocked } }
}

// A replacement is authorized for one read-only study step only. The first
// assistant tool row must not reach either executor until all rows are known.
export async function* guardStudyRetry(
  stream: AsyncIterable<Visible | SystemAPIErrorMessage | SystemStreamingFallbackMessage>,
  valid: (input: unknown) => boolean, denied: () => AssistantMessage,
  feasibilitySignal?: AbortSignal,
) {
  const preview = createStudyDeliveryGuard()
  // A feasibility response is either an explanation or one proposed step.
  // A preamble to a tool cannot report its result yet. Hold both text
  // representations before they enter the transcript or the next request.
  const prose = feasibilitySignal && createStudyDisplay(text => text, true)
  let request: AssistantMessage | undefined
  let streamedId: string | undefined
  let blocked = false
  let failed: AssistantMessage | undefined
  const interrupted = (reason: string | null | undefined) =>
    reason === 'refusal' || reason === 'pause_turn' || reason === 'max_tokens' || reason === 'model_context_window_exceeded'
  for await (const row of stream) {
    if (feasibilitySignal?.aborted) return
    if (row.type === 'system') {
      yield row
      continue
    }
    if (row.type === 'assistant') {
      if (interrupted(row.message.stop_reason)) blocked = true
      const tool = row.message.content.find(block => block.type === 'tool_use' || block.type.endsWith('_tool_use'))
      if (row.isApiErrorMessage && !tool) { failed ??= row; continue }
      if (tool) {
        if (request || row.isApiErrorMessage || row.message.content.length !== 1 ||
            tool.type !== 'tool_use' || tool.name !== 'ResearchStudy' ||
            !tool.id || (streamedId && tool.id !== streamedId) || !valid(tool.input)) blocked = true
        else request = row
        continue
      }
    } else if (row.event.type === 'message_delta' && interrupted(row.event.delta.stop_reason)) {
      blocked = true
    } else if (row.event.type === 'content_block_start') {
      const block = row.event.content_block
      if (block.type.endsWith('_tool_use')) { blocked = true; continue }
      if (block.type === 'tool_use') {
        if (request || streamedId || block.name !== 'ResearchStudy' || !block.id) blocked = true
        streamedId = block.id
      }
    }
    const visible = preview.project(row)
    if (!visible) continue
    if (prose) yield* prose.push(visible)
    else yield visible
  }
  if (feasibilitySignal?.aborted) return
  if (prose) yield* prose.finish(!!request || !!streamedId || blocked || !!failed)
  if (feasibilitySignal?.aborted) return
  if (failed) yield failed
  else if (blocked || (streamedId && !request)) yield denied()
  else if (request) yield request
}

function projected(row: AssistantMessage, next: () => string): AssistantMessage {
  const response = row.message
  let changed = false
  const content = response.content.map(block => {
    if (block.type !== 'text') return block
    const text = next()
    if (text === block.text) return block
    changed = true
    return { ...block, text }
  })
  return changed ? withContent(row, content) : row
}

function withContent(row: AssistantMessage, content: AssistantMessage['message']['content']): AssistantMessage {
  const response = row.message
  // The provider updates usage and terminal fields after yielding a block.
  return { ...row, message: {
    ...response, content,
    get usage() { return response.usage },
    get stop_reason() { return response.stop_reason },
    get stop_sequence() { return response.stop_sequence },
  } }
}

// The preview and transcript encode the same text separately. Treat adjacent
// text blocks as one passage even if the provider commits a row per block.
export function createStudyDisplay(filter: (text: string) => string, waitForCommit = false) {
  const held: Visible[] = []
  const pending = new Map<number, string[]>()
  const ready: Visible[] = []
  function reset() {
    pending.clear()
    ready.length = 0
    held.length = 0
  }
  function reader(chunks: string[]) {
    let index = 0
    if (!chunks.length) return () => ''
    const original = chunks.join('')
    const safe = filter(original)
    if (safe === original) return () => chunks[index++]!
    if (chunks.length > 1) {
      const blocks = chunks.map(filter)
      if (blocks.join('') === safe) return () => blocks[index++]!
    }
    // The replacement crosses a block boundary. Emit the audited text once
    // and preserve every block's identity, usage and stop events.
    return () => index++ === 0 ? safe : ''
  }

  function finish(): Visible[] {
    if (!ready.length) return []
    const preview: string[] = [], transcript: string[] = []
    for (const row of ready) {
      if (row.type === 'assistant') {
        for (const block of row.message.content) if (block.type === 'text') transcript.push(block.text)
      } else if (row.event.type === 'content_block_delta' && row.event.delta.type === 'text_delta') {
        preview.push(row.event.delta.text)
      }
    }
    const nextText = reader(transcript), nextDelta = reader(preview)
    return ready.splice(0).map((row): Visible => {
      if (row.type === 'assistant') return projected(row, nextText)
      const { event } = row
      if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') return row
      return { ...row, event: { ...event, delta: { ...event.delta, text: nextDelta() } } }
    })
  }

  function push(frame: Visible): Visible[] {
    if (frame.type === 'assistant') {
      if (frame.isApiErrorMessage || !frame.message.content.some(block => block.type === 'text')) return [...finish(), frame]
      ready.push(frame)
      return frame.message.content.every(block => block.type === 'text') ? [] : finish()
    }
    const { event } = frame
    if (event.type === 'message_start') reset()
    if (event.type === 'message_stop') pending.clear()
    if (event.type === 'content_block_start' && event.content_block.type === 'text') {
      pending.set(event.index, [])
      // Some providers repeat the first delta in the start event. The API
      // assembler takes only deltas as authoritative.
      const start: StreamEvent = event.content_block.text ? { ...frame, event: {
        ...event, content_block: { ...event.content_block, text: '' },
      } } : frame
      if (!ready.length) return [start]
      ready.push(start)
      return []
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const chunks = pending.get(event.index) ?? []
      chunks.push(event.delta.text)
      pending.set(event.index, chunks)
      return []
    }
    if (event.type === 'content_block_stop' && pending.has(event.index)) {
      const chunks = pending.get(event.index)!
      pending.delete(event.index)
      if (chunks.length) {
        const delta = { type: 'text_delta' as const, text: chunks.join('') }
        ready.push({ type: 'stream_event', event: { type: 'content_block_delta', index: event.index, delta } })
      }
      ready.push(frame)
      return []
    }
    return [...finish(), frame]
  }
  if (!waitForCommit) return { push, finish, reset }

  // A bounded study may discard the entire reply at the tool boundary.
  // An SDK transcript can already be durable by the time a tombstone is
  // delivered. Hold text (including its previews) until the batch commits.
  function release(discard = false) {
    const rows = held.splice(0).concat(finish())
    if (!discard) return rows
    // Keep framing, usage and the stop reason for diagnostics.
    return rows.filter(row => row.type === 'stream_event' &&
      !(row.event.type === 'content_block_delta' && row.event.delta.type === 'text_delta'))
  }
  function stage(frame: Visible) {
    const rows = push(frame)
    if (!held.length && !rows.some(row => row.type === 'assistant'
      ? row.message.content.some(block => block.type === 'text')
      : row.event.type === 'content_block_delta' && row.event.delta.type === 'text_delta')) return rows
    for (const row of rows) held.push(row)
    if (frame.type === 'assistant' && frame.message.content.some(block => block.type === 'tool_use')) return release()
    return []
  }
  return { push: stage, finish: release, reset }
}
