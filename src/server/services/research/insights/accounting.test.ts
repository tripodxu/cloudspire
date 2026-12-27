import { expect, test } from 'bun:test'
import { addUsage, compactSize, emptyTotals, readRequest } from './accounting.js'
import { projectEvents } from './timeline.js'
import { projectTraces } from './trace.js'
import { promptTokens, totalTokens } from './wire.js'

const usage = { input_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 20, output_tokens: 5 }
function reply(values: Record<string, unknown>, requestId = 'req') {
  return {
    type: 'assistant', requestId, uuid: 'same', sessionId: 's',
    message: { id: 'msg', model: 'claude-sonnet-4', content: [{ type: 'text', text: 'result' }], usage: values },
  }
}
const page = (...entries: Record<string, unknown>[]) =>
  entries.map((entry, i) => ({ entry, byteStart: i * 100, byteEnd: i * 100 + 99 }))

test('charges a response once across block replay, keeps retries, ignores inherited and mismatched records', () => {
  const full = reply({ ...usage, cache_creation: { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 8 } })
  const rows = projectEvents(page(full, reply({ ...usage, output_tokens: 1 }), full,
    { ...reply(usage), attempt: 2 }, reply(usage, 'retry'),
    { ...reply(usage, 'old'), forkedFrom: { sessionId: 'a', messageUuid: 'b' } },
    { ...reply(usage, 'wrong'), sessionId: 'other' }, { ...reply(usage, 'side'), isSidechain: true },
  ), 's')
  expect(rows).toHaveLength(3)
  const totals = emptyTotals()
  for (const row of rows) addUsage(totals, row.usage!)
  expect(totals).toMatchObject({ measured: 3, requests: 3, tokens: 315, cacheRead: 180, prompt: 300, priced: 3 })
  expect(totals.breakdown).toEqual({ input: 60, read: 180, write: 60, output: 15 })
  addUsage(totals, { input: 4, read: 10, write: 6, output: null, cost: null })
  expect(totals).toMatchObject({ requests: 4, measured: 3, tokens: 315, prompt: 320, cacheRead: 190 })
  expect(totals.breakdown).toEqual({ input: 60, read: 180, write: 60, output: 15 })
  expect(totals.cost).toBeCloseTo(3 * (20 * 3 + 60 * .3 + 20 * 3.75 + 5 * 15) / 1e6, 9)
})

test('marks the tool scan incomplete even if replayed blocks hid the limit, and bounds source locators', () => {
  const full = reply(usage)
  const calls = Array.from({ length: 34 }, (_, i) =>
    ({ type: 'tool_use', id: i === 32 ? 't0' : 't' + i, name: 'Read', input: { query: '查' } }))
  const message = { ...full, message: { ...full.message, content: calls } }
  const [row] = projectEvents(page(message), 's')
  expect(row?.tools).toHaveLength(32)
  expect(row?.tools[0]?.inputBytes).toBe(Buffer.byteLength('{"query":"查"}'))
  expect(row?.truncated).toBe(true)
  const [many] = projectEvents(page(...Array.from({ length: 70 }, (_, i) => ({ ...full, uuid: 'a' + i }))), 's')
  expect(many?.loc).toHaveLength(64)
  expect(many?.truncated).toBe(true)
})

test('keeps compaction and synthetic failures on the timeline without counting a new model response', () => {
  const rows = projectEvents(page(
    { type: 'user', uuid: 'u', message: { role: 'user', content: 'ready' } },
    { type: 'system', uuid: 'm', subtype: 'microcompact_boundary', microcompactMetadata: { preTokens: 401, tokensSaved: 98 } },
    { type: 'system', uuid: 'b', subtype: 'compact_boundary', compactMetadata: { preTokens: 200, postCompactTokenCount: 22 } },
    { ...reply(usage), uuid: 'e', isApiErrorMessage: true, message: {
      id: 'error', model: '<synthetic>', content: [{ type: 'text', text: 'private failure' }],
    } },
  ), 's')
  expect(rows.map(row => row.kind)).toEqual(['user', 'compact', 'compact', 'error'])
  expect(rows.map(row => [row.before, row.after])).toEqual([[null, null], [401, 303], [200, null], [null, null]])
  expect(rows.every(row => !row.usage)).toBe(true)
  expect(JSON.stringify(rows)).not.toContain('private failure')
})

test('unreported, partial, output-only and placeholder usage cannot masquerade as zero or a window', () => {
  for (const raw of [{}, { output_tokens: 10 }, { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    { ...usage, cache_read_input_tokens: -1 }, { ...usage, input_tokens: 1.2 }, { ...usage, input_tokens: Number.MAX_SAFE_INTEGER }]) {
    const reading = readRequest(reply(raw))!
    expect(promptTokens(reading.usage)).toBeNull()
    expect(totalTokens(reading.usage)).toBeNull()
    expect(reading.usage.cost).toBeNull()
  }
  expect(readRequest(reply({ ...usage, cache_creation_input_tokens: undefined,
    cache_creation: { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 8 } }))?.usage.write).toBe(20)
  const unknown = reply(usage)
  unknown.message.model = 'no-prices'
  expect(readRequest(unknown)?.usage.cost).toBeNull()
  expect(readRequest({ ...unknown, version: 'unknown' })).toBeNull()
  expect(compactSize({ compactMetadata: { preTokens: 90, postCompactTokenCount: 30 } })).toEqual({ before: 90, after: null })
  expect(compactSize({ microcompactMetadata: { preTokens: 90, tokensSaved: 30 } })).toEqual({ before: 90, after: 60 })
})

test('a completed trace supersedes a late pending call, no bodies, credentials or inferred identity escape', () => {
  const record = { id: 'r', source: 'proxy', agentId: 'child', sessionId: 's', status: 'ok',
    response: { headers: { 'request-id': 'upstream', Authorization: 'private' } },
    request: { body: { bytes: 101, preview: 'private' } }, usage: { inputTokens: 3, outputTokens: 2 } }
  const rows = projectTraces(page({ type: 'call', record }, { ...record, status: 'pending' }, { ...record, sessionId: 'b' }), 's')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ trace: { status: 'ok', bytes: 101, agentId: 'child' }, requestId: 'upstream', usage: { read: null } })
  expect(JSON.stringify(rows)).not.toContain('private')
})

test('uses complete cache TTL details once and rejects provisional output from an unfinished block', () => {
  const cache_creation = { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 8 }
  const full = reply({ ...usage, cache_creation_input_tokens: 0, cache_creation })
  const provisional = { ...full, message: { ...full.message, stop_reason: null, usage: { ...full.message.usage, output_tokens: 1 } } }
  const first = readRequest(provisional)!
  expect(first.usage).toEqual({ input: 20, read: 60, write: 20, output: null, cost: null })
  const last = readRequest(full, first)!
  expect(totalTokens(last.usage)).toBe(105)
  expect(readRequest(provisional, last)?.usage).toEqual(last.usage)
  expect(readRequest(reply({ ...usage, cache_creation_input_tokens: 0,
    cache_creation: { ephemeral_5m_input_tokens: 12 } }))?.usage.write).toBeNull()
  expect(readRequest(reply({ ...usage, cache_creation: { ephemeral_5m_input_tokens: 0,
    ephemeral_1h_input_tokens: 0 } }))?.usage.write).toBe(20)
  expect(readRequest(reply({ ...usage, output_tokens: 0 }))?.usage.output).toBe(0)
})

test('retains separate advisor measurements on replay without copying ordinary iterations into the main request', () => {
  const advisor = { type: 'advisor_message', model: 'claude-opus-4-8', ...usage }
  const full = reply({ ...usage, iterations: [{ type: 'message', input_tokens: 999999 }, advisor] })
  const [row] = projectEvents(page(full, full, reply(usage)), 's')
  expect(row?.advisors).toEqual([{ model: advisor.model, usage: {
    input: 20, output: 5, read: 60, write: 20, cost: expect.any(Number),
  } }])
  expect(totalTokens(row!.usage!)).toBe(105)
  const [many] = projectEvents(page(reply({ ...usage, iterations: Array(35).fill(advisor) })), 's')
  expect(many?.advisors).toHaveLength(32)
  expect(many?.truncated).toBe(true)
})

test('a conflicting model on replay cannot borrow a price or usage from another model', () => {
  const raw = (model: string) => reply({ ...usage, iterations: [{ ...usage, type: 'advisor_message', model }] })
  const a = raw('claude-sonnet-4')
  const b = raw('claude-opus-4-8')
  const other = { ...a, message: { ...a.message, model: 'claude-opus-4-8' } }
  const missing = { model: null, usage: { input: null, output: null, read: null, write: null, cost: null } }
  for (const entries of [[a, b, a], [b, a, b]]) {
    const [row] = projectEvents(page(...entries), 's')
    expect(row).toMatchObject({ truncated: true, advisors: [missing], usage: { input: 20 } })
  }
  const [row] = projectEvents(page(a, other, a), 's')
  expect(row).toMatchObject({ ...missing, truncated: true })
})
