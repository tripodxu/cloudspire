import type { AssistantMessage, StreamEvent } from '../types/message.js'

type Visible = StreamEvent | AssistantMessage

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
export function createStudyDisplay(filter: (text: string) => string) {
  const pending = new Map<number, string[]>()
  const ready: Visible[] = []
  function reset() {
    pending.clear()
    ready.length = 0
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
  return { push, finish, reset }
}
