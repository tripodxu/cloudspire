import { expect, test } from 'bun:test'
import type { AssistantMessage, StreamEvent } from '../types/message.js'
import { createStudyDisplay } from './studyDisplay.js'

const filter = (text: string) => text.replaceAll('unlocated.work', '[source omitted]')
function frame(event: object) {
  return { type: 'stream_event', event } as StreamEvent
}
const begin = (index: number, text = '') => frame({ type: 'content_block_start', index, content_block: { type: 'text', text } })
const delta = (index: number, text: string) => frame({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
const end = (index: number) => frame({ type: 'content_block_stop', index })

test('a publication split across deltas stays out of the preview and transcript', () => {
  const display = createStudyDisplay(filter)
  const events = [begin(0), delta(0, 'Study unlo'), delta(0, 'cated.work'), end(0)]
  expect(events.flatMap(e => display.stream(e))).toEqual([begin(0), delta(0, 'Study [source omitted]'), end(0)])
  const tool = { type: 'tool_use', name: 'Read', input: { file_path: 'unlocated.work' } }
  const assistant = { type: 'assistant', uuid: 'answer', message: {
    usage: { output_tokens: 0 }, stop_reason: null, content: [{ type: 'text', text: 'Study unlocated.work' }, tool],
  } } as AssistantMessage
  const projection = display.assistant(assistant)
  expect(projection.message.content[0].text).toBe('Study [source omitted]')
  expect(projection.message.content[1]).toBe(tool)
  expect(assistant.message.content[0].text).toBe('Study unlocated.work')
  assistant.message.usage = { output_tokens: 123 }
  assistant.message.stop_reason = 'tool_use'
  assistant.message.stop_sequence = 'complete'
  expect(JSON.parse(JSON.stringify(projection)).message).toMatchObject({
    usage: { output_tokens: 123 }, stop_reason: 'tool_use', stop_sequence: 'complete',
  })
  const error = { ...assistant, isApiErrorMessage: true }
  expect(display.assistant(error)).toBe(error)
  const plain = { ...assistant, message: { content: [{ type: 'text', text: 'Ordinary description' }] } }
  expect(display.assistant(plain)).toBe(plain)
})

test('interleaved tool input, thinking and accounting pass through without copying or delaying', () => {
  const display = createStudyDisplay(filter)
  display.stream(begin(1))
  display.stream(delta(1, 'one'))
  const tool = frame({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'Read' } })
  const args = frame({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'unlocated.work' } })
  const thinking = frame({ type: 'content_block_delta', index: 3, delta: { type: 'thinking_delta', thinking: 'unlocated.work' } })
  for (const value of [tool, args, thinking, end(2)]) expect(display.stream(value)[0]).toBe(value)
  expect(display.stream(end(1))).toEqual([delta(1, 'one'), end(1)])
  const usage = frame({ type: 'message_delta', usage: { output_tokens: 1 } })
  expect(display.stream(usage)[0]).toBe(usage)
})

test('empty blocks, repeated seeds and abandoned attempts cannot flush stale content', () => {
  const display = createStudyDisplay(filter)
  expect(display.stream(begin(0, 'unlocated.work'))).toEqual([begin(0)])
  expect(display.stream(delta(0, 'unlocated.work'))).toEqual([])
  expect(display.stream(end(0))).toEqual([delta(0, '[source omitted]'), end(0)])
  display.stream(begin(2))
  expect(display.stream(end(2))).toEqual([end(2)])
  for (const clear of [() => display.reset(), () => display.stream(frame({ type: 'message_start' })),
    () => display.stream(frame({ type: 'message_stop' }))]) {
    display.stream(begin(1))
    display.stream(delta(1, 'orphaned'))
    clear()
    expect(display.stream(end(1))).toEqual([end(1)])
  }
})
