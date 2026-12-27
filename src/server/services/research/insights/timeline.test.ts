import { expect, test } from 'bun:test'
import { projectEvents, toolBlocks } from './timeline.js'

const result = { type: 'tool_result', tool_use_id: 'a', content: '查' }
const followUp = { type: 'text', text: 'Check again' }
const input = (content: object[], isMeta = false) => ({
  type: 'user', uuid: 'u', durationMs: 8, isMeta, message: { role: 'user', content },
})

test('surfaces only the retry number and projected status from system API errors', () => {
  const attempt = (retryAttempt: number) => ({
    type: 'system', subtype: 'api_error', level: 'error', uuid: 's' + retryAttempt,
    retryAttempt, retryInMs: 1000, maxRetries: 2, error: { status: 503, message: 'private upstream detail' },
  })
  const page = [attempt(2), attempt(3)].map((entry, i) => ({ entry, byteStart: i * 100, byteEnd: i * 100 + 99 }))
  const rows = projectEvents(page, 'session')
  expect(rows).toMatchObject([
    { kind: 'error', label: 'api_retry', attempt: 2, preview: '', usage: null },
    { kind: 'error', label: 'api_error', attempt: 3, preview: '', usage: null },
  ])
  expect(JSON.stringify(rows)).not.toContain('private upstream detail')
})

test('a result alongside a follow-up keeps one original locator and does not become the next prompt', () => {
  const entry = input([{ ...result, is_error: true }, followUp])
  const record = { entry, byteStart: 25, byteEnd: 225 }
  const rows = projectEvents([record, { ...record, byteStart: 226, byteEnd: 426 }], 'session')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    kind: 'user', preview: 'Check again', error: true, rowId: 'u:u', loc: [[25, 225]],
    tools: [{ id: 'a', resultBytes: 3, durationMs: 8, error: true }],
  })
  expect(entry.message.content).toEqual([{ ...result, is_error: true }, followUp])
  expect(toolBlocks(input([followUp, result]))[0]?.durationMs).toBe(8)
})

test('keeps injected follow-ups out of user turns, and never assigns a batch duration to an individual result', () => {
  const second = { ...result, tool_use_id: 'b', content: 'end' }
  const rows = projectEvents([
    { entry: input([result, second, followUp], true), byteStart: 0, byteEnd: 225 },
    { entry: { ...input([result, second]), uuid: 'other' }, byteStart: 226, byteEnd: 360 },
  ], 'session')
  expect(rows).toMatchObject([
    { kind: 'context', rowId: 'c:u', preview: 'Check again', tools: [{ id: 'a', durationMs: null }, { id: 'b', durationMs: null }] },
    { kind: 'result', rowId: 't:a', tools: [{ id: 'a', durationMs: null }, { id: 'b', durationMs: null }] },
  ])
  expect(toolBlocks(input([result, { ...second, tool_use_id: null }]))[0]?.durationMs).toBeNull()
})
