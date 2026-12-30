import { expect, test } from 'bun:test'
import { createStudyStreamTrace } from './studySession'

const limit = { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }
const start = (index: number, name: string) => ({
  type: 'content_block_start', index,
  content_block: { type: 'tool_use', name, id: 'private-id', input: { name: 'private.py', text: 'private input' } },
})
const stop = (index: number) => ({ type: 'content_block_stop', index })
const empty = { text: 0, thinking: 0, study: 0, write: 0, 'other-tool': 0, unknown: 0 }

test('the same final write can follow a mixed batch or be the only visible tool block', () => {
  const stream = createStudyStreamTrace()
  stream.observe({ type: 'message_start' })
  stream.observe(start(0, 'ResearchStudy'))
  stream.observe(stop(0))
  stream.observe(start(1, 'mcp__study__write'))
  const mixed = stream.observe(limit)
  stream.observe(stop(1))
  stream.observe({ type: 'message_stop' })
  stream.observe({ type: 'message_start' })
  stream.observe(start(0, 'mcp__study__write'))
  expect(stream.observe(limit)).toEqual({
    starts: { ...empty, write: 1 }, stops: empty, invalid: 0,
  })
  // A late stop and a new reply must not mutate the earlier cutoff snapshot.
  expect(mixed).toEqual({
    starts: { ...empty, study: 1, write: 1 }, stops: { ...empty, study: 1 }, invalid: 0,
  })
})

test('only fixed categories and counts survive a cutoff, even for private or malformed events', () => {
  const stream = createStudyStreamTrace()
  expect(stream.observe(limit)).toBeUndefined()
  stream.observe({ type: 'message_start' })
  const blocks = [
    { type: 'redacted_thinking', data: 'private reasoning' },
    { type: 'text', text: 'private text' },
    { type: 'private-block', name: 'private source' },
  ]
  for (const [index, content_block] of blocks.entries()) {
    stream.observe({ type: 'content_block_start', index, content_block })
    stream.observe(stop(index))
  }
  stream.observe(start(3, 'mcp__private__write'))
  stream.observe(stop(3))
  stream.observe(stop(3))
  stream.observe(start(3, 'mcp__study__write'))
  stream.observe(stop(-1))
  stream.observe(start(4, 'mcp__study__write'))
  const closed = { ...empty, thinking: 1, text: 1, unknown: 1, 'other-tool': 1 }
  expect(stream.observe(limit)).toEqual({
    starts: { ...closed, write: 2 }, stops: closed, invalid: 3,
  })
  stream.observe({ type: 'message_stop' })
  expect(stream.observe(limit)).toBeUndefined()
  stream.observe({ type: 'message_start' })
  expect(stream.observe({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })).toBeUndefined()
})
