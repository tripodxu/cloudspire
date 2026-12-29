import type { AssistantMessage, StreamEvent } from '../types/message.js'

/** Buffer only a research reply's visible text block. Neither partial DOI
 * fragments nor citations split over deltas reach the desktop before audit.
 * Tool calls, usage and thinking blocks keep their original stream order. */
export function createStudyDisplay(filter: (text: string) => string) {
  const pending = new Map<number, string[]>()
  const reset = () => pending.clear()

  function stream(frame: StreamEvent): StreamEvent[] {
    const { event } = frame
    if (event.type === 'message_start' || event.type === 'message_stop') reset()
    if (event.type === 'content_block_start' && event.content_block.type === 'text') {
      pending.set(event.index, [])
      // Providers can repeat the first delta in a start event. The API
      // assembler also takes the deltas as authoritative.
      if (event.content_block.text) return [{ ...frame, event: {
        ...event, content_block: { ...event.content_block, text: '' },
      } }]
    }
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const chunks = pending.get(event.index) ?? []
      chunks.push(event.delta.text)
      pending.set(event.index, chunks)
      return []
    }
    if (event.type === 'content_block_stop') {
      const chunks = pending.get(event.index)
      pending.delete(event.index)
      if (chunks?.length) {
        const delta = { type: 'text_delta' as const, text: filter(chunks.join('')) }
        return [{ type: 'stream_event', event: { type: 'content_block_delta', index: event.index, delta } }, frame]
      }
    }
    return [frame]
  }

  function assistant(row: AssistantMessage): AssistantMessage {
    if (row.isApiErrorMessage) return row
    const response = row.message
    let changed = false
    const content = response.content.map(block => {
      if (block.type !== 'text') return block
      const text = filter(block.text)
      if (text === block.text) return block
      changed = true
      return { ...block, text }
    })
    if (!changed) return row
    // The provider updates usage and the terminal fields after yielding a
    // content block. The transcript queue must see these late values too.
    return { ...row, message: {
      ...response, content,
      get usage() { return response.usage },
      get stop_reason() { return response.stop_reason },
      get stop_sequence() { return response.stop_sequence },
    } }
  }
  return { stream, assistant, reset }
}
