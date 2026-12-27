import { expect, test } from 'bun:test'
import { ProtocolTraceObserver } from '../../../proxy/protocolTrace.js'
import { createTraceBodySnapshot, type TraceCallRecord } from '../../traceCaptureService.js'
import { projectTraces } from './trace.js'
import { promptTokens, totalTokens } from './wire.js'

const usage = { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 60, cache_creation_input_tokens: 20 }
function call(body: unknown, overrides: Partial<TraceCallRecord> = {}): TraceCallRecord {
  return {
    id: 'call1', sessionId: 's', source: 'anthropic', agentId: 'child',
    startedAt: '2026-05-01T00:00:01Z', durationMs: 120, status: 'ok', model: 'claude-sonnet-4',
    request: {
      method: 'POST', url: 'https://private.invalid', headers: { authorization: 'private' },
      body: createTraceBodySnapshot({ messages: [{ role: 'user', content: 'private' }] }),
    },
    response: {
      status: 200, headers: { 'x-request-id': 'req', 'set-cookie': 'private' },
      body: createTraceBodySnapshot(body),
    },
    ...overrides,
  }
}

function project(...records: TraceCallRecord[]) {
  return projectTraces(records.map((record, i) => ({
    entry: { type: 'call', record }, byteStart: 100 * i, byteEnd: 100 * i + 99,
  })), 's')
}

test('projects the actual persisted response snapshot, filters by session and never returns payloads', () => {
  const record = call({ type: 'message', usage, content: [{ type: 'text', text: 'private' }] })
  const pending = { ...record, status: 'pending' as const, response: undefined }
  const rows = project(pending, record, record, pending, { ...record, sessionId: 'other', id: 'foreign' })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    requestId: 'req', trace: { status: 'ok', bytes: record.request.body.bytes, agentId: 'child' },
    usage: { input: 20, read: 60, write: 20, output: 5 },
  })
  expect(totalTokens(rows[0]!.usage!)).toBe(105)
  expect(JSON.stringify(rows)).not.toContain('private')
  expect(project(pending)[0]).toMatchObject({ usage: null, trace: { bytes: null } })
})

test('uses one copy of proxy JSON and the proxy cache convention without inferring unreported fields', () => {
  const upstream = { usage: {
    prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 70 }, completion_tokens: 8,
  } }
  const proxy = { source: 'proxy' as const }
  const [dual, passthrough, partial, converted] = project(
    call({ upstream, anthropic: { usage: { input_tokens: 30, cache_read_input_tokens: 70, output_tokens: 8 } } }, proxy),
    call({ upstream: JSON.stringify({ type: 'message', usage }) }, { ...proxy, id: 'pass' }),
    call({ upstream: { usage: { total_tokens: 120 } }, anthropic: { usage: { input_tokens: 120, output_tokens: 0 } } },
      { ...proxy, id: 'partial' }),
    call({ upstream: { usageMetadata: {} }, anthropic: { usage } }, { ...proxy, id: 'converted' }),
  )
  expect(dual?.usage).toEqual({ input: 30, read: 70, write: null, output: 8, cost: null })
  expect(promptTokens(dual!.usage!)).toBeNull()
  expect(totalTokens(passthrough!.usage!)).toBe(105)
  expect(partial?.usage).toBeNull()
  expect(totalTokens(converted!.usage!)).toBe(105)
})

test('does not turn contradictory nested counts into a 100% hit or drop counts without a denominator', () => {
  const nested = { prompt_tokens_details: { cached_tokens: 46 }, completion_tokens: 5 }
  const [conflict, partial] = project(
    call({ usage: { ...nested, prompt_tokens: 30, cache_creation_input_tokens: 0 } }),
    call({ usage: { ...nested, total_tokens: 20 } }, { id: 'no-input' }),
  )
  expect(conflict).toMatchObject({ error: true, usage: { input: null, read: null, output: 5, cost: null } })
  expect(partial?.usage).toMatchObject({ input: null, read: 46, output: 5, cost: null })
})

const start = 'event: message_start\r\ndata: ' + JSON.stringify({
  type: 'message_start', message: { usage: { ...usage, output_tokens: 1 } },
}) + '\r\n\r\n'
const delta = (output: number) => 'event: message_delta\r\ndata: ' + JSON.stringify({
  type: 'message_delta', usage: { input_tokens: 0, output_tokens: output },
}) + '\r\n\r\n'

test('merges cumulative SSE counters across replay and late frames, ignoring content blocks', () => {
  const text = ': keepalive\r\n\r\n' + start +
    'data: {"type":"content_block_delta","delta":{"text":"private"},"usage":{"output_tokens":333}}\r\n\r\n' +
    delta(5) + delta(5) + delta(3) + 'data: {"type":"message_stop"}\r\n\r\n'
  const [row] = project(call(text, { source: 'proxy' }))
  expect(row).toMatchObject({ truncated: false, usage: { input: 20, read: 60, write: 20, output: 5 } })
  expect(totalTokens(row!.usage!)).toBe(105)
  expect(JSON.stringify(row)).not.toContain('private')
})

test('incomplete, malformed, omitted and over-budget captures never invent final usage', () => {
  const omitted = call({ usage }, { id: 'omitted' })
  omitted.response!.body.captureOmitted = 'byte-budget'
  const oversized = call(null, { id: 'oversized' })
  oversized.response!.body.preview = ' '.repeat(240_000) + JSON.stringify({ usage })
  const [partial, broken, missing, large, placeholder] = project(
    call(start + 'data: {"type":"message_del'),
    call('{"usage":', { id: 'broken' }), omitted, oversized,
    call({ usage: { input_tokens: 0, output_tokens: 0 } }, { id: 'placeholder' }),
  )
  expect(partial).toMatchObject({ truncated: true, usage: { input: 20, output: null, cost: null } })
  expect(project(call(start + delta(4)))[0]).toMatchObject({
    truncated: true, usage: { input: 20, output: null, cost: null },
  })
  expect(broken?.usage).toBeNull()
  expect(missing).toMatchObject({ truncated: true, usage: null })
  expect(large).toMatchObject({ truncated: true, usage: null })
  expect(placeholder?.usage).toBeNull()
})

test('supports raw Responses SSE, explicit zero cache writes and case-insensitive request IDs', () => {
  const terminal = {
    type: 'response.completed',
    response: { usage: {
      input_tokens: 100, input_tokens_details: { cached_tokens: 60 },
      cache_creation_input_tokens: 0, output_tokens: 4,
    } },
  }
  const record = call('data: ' + JSON.stringify(terminal) + '\n\ndata: [DONE]\n\n', { source: 'proxy' })
  record.response!.headers = { 'Request-Id': 'req_123', 'X-Private': 'private' }
  const [row] = project(record)
  expect(row).toMatchObject({ requestId: 'req_123', usage: { input: 40, read: 60, write: 0, output: 4 } })
  expect(totalTokens(row!.usage!)).toBe(104)
  record.response!.headers = { 'Request-Id': 'Bearer private' }
  expect(project(record)[0]?.requestId).toBeNull()
})

test('a separate write bucket does not turn inclusive hits into extra prompt tokens', () => {
  const raw = { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 70 },
    cache_creation_input_tokens: 5 }
  for (const direct of [undefined, 0, 70]) {
    const [row] = project(call({ usage: { ...raw, cache_read_input_tokens: direct } }))
    expect(row?.usage).toMatchObject({ input: 30, read: 70, write: 5, output: 10 })
    expect(promptTokens(row!.usage!)).toBe(105)
  }
  expect(project(call({ usage: { ...raw, prompt_tokens: 60 } }))[0]).toMatchObject({
    error: true, usage: { input: null, read: null, write: 5, output: 10, cost: null },
  })
})

test('only dispatched terminal SSE events commit cumulative output, including CR-only streams', () => {
  const body = start + delta(5)
  const stop = 'data: {"type":"message_stop"}'
  for (const suffix of [stop, stop + '\r\n', 'data: [DONE]', 'data: [DONE]\n\n']) {
    expect(project(call(body + suffix))[0]).toMatchObject({
      truncated: true, usage: { input: 20, output: null, cost: null },
    })
  }
  const closed = (body + stop + '\r\n\r\n').replaceAll('\r\n', '\r')
  expect(project(call(closed))[0]).toMatchObject({ truncated: false, usage: { output: 5 } })
  expect(project(call(body + 'data: {"type":"error"}\n\n' + stop + '\n\n'))[0]).toMatchObject({
    error: true, truncated: true, usage: { input: 20, output: null, cost: null },
  })
  const chunk = 'data: {"object":"chat.completion.chunk","usage":{"prompt_tokens":20,"completion_tokens":7}}\n\n'
  expect(project(call(chunk + 'data: [DONE]'))[0]?.usage?.output).toBeNull()
  expect(project(call(chunk + 'data: [DONE]\n\n'))[0]?.usage?.output).toBe(7)
})

test('raw response status and SSE event names cannot contradict a successful terminal', () => {
  const response = (status: string) =>
    'event: response.completed\ndata: ' + JSON.stringify({ response: { status, usage } }) + '\n\n'
  expect(project(call(response('completed'), { source: 'proxy' }))[0]).toMatchObject({
    trace: { measurement: 'upstream' }, usage: { input: 20, output: 5 },
  })
  expect(project(call(response('failed')))[0]).toMatchObject({
    error: true, truncated: true, usage: { input: 20, output: null, cost: null },
  })
  const failed = start + delta(80) + 'event: error\ndata: {"code":"cancel"}\n\ndata: {"type":"message_stop"}\n\n'
  expect(project(call(failed))[0]).toMatchObject({
    error: true, truncated: true, usage: { input: 20, output: null, cost: null },
  })
})

function summaryCall(observer: ProtocolTraceObserver, body: unknown = '') {
  return call(body, { source: 'proxy', metadata: { protocolTrace: observer.snapshot() } })
}

test('prefers the bounded original protocol counters to converted SSE defaults even when the body was cut', () => {
  const observer = new ProtocolTraceObserver('openai_chat', {})
  observer.push(new TextEncoder().encode(
    'data: {"choices":[{"index":0,"finish_reason":"length"}]}\n\n' +
    'data: {"usage":{"prompt_tokens":100,"completion_tokens":17,"prompt_tokens_details":{"cached_tokens":70}}}\n\ndata: [DONE]\n\n',
  ))
  observer.finish('eof')
  for (const text of [start + delta(12) + 'data: {"type":"message_stop"}\n\n', 'data: {"type":"message_']) {
    const record = summaryCall(observer, text)
    record.response!.body.truncated = !text.endsWith('\n\n')
    const [row] = project(record)
    expect(row?.usage).toEqual({ input: 30, output: 17, read: 70, write: null, cost: null })
    expect(row?.trace?.measurement).toBe('upstream')
    expect(row?.truncated).toBe(record.response!.body.truncated)
  }
  const converted = call(start + delta(3) + 'data: {"type":"message_stop"}\n\n', { source: 'proxy' })
  expect(project(converted)[0]?.trace?.measurement).toBe('normalized')
  expect(project(call({ upstream: { usage } }, { source: 'proxy' }))[0]?.trace?.measurement).toBe('upstream')
})

test('never upgrades an interrupted upstream observation using the converted message stop', () => {
  const observer = new ProtocolTraceObserver('openai_responses', {})
  observer.observeJson({ type: 'response.completed', response: { status: 'completed', usage } })
  observer.finish('eof')
  const complete = observer.snapshot()
  const fallback = start + delta(90) + 'data: {"type":"message_stop"}\n\n'
  const original = summaryCall(observer, fallback)
  expect(project(original)[0]?.usage?.output).toBe(5)
  for (const partial of [
    { transport: 'cancelled' }, { transport: 'error' }, { transport: 'open' }, { delivery: 'cancelled' },
    { droppedFrames: 1 }, { malformedFrames: 1 }, { delivery: 'open' },
    { termination: {} }, { termination: { event: 'response.incomplete', responseStatus: 'incomplete' } },
    { termination: { event: 'response.failed', errorType: 'server_error' } },
  ]) {
    const metadata = { protocolTrace: { ...complete, ...partial } }
    expect(project({ ...original, metadata })[0]).toMatchObject({
      truncated: true, usage: { input: 20, output: null, cost: null },
    })
  }
  expect(project({ ...original, status: 'pending' })[0]?.usage).toBeNull()
  expect(project({ ...original, status: 'error' })[0]?.usage?.output).toBeNull()
  expect(project({ ...original, metadata: { ...original.metadata, aborted: true } })[0]?.usage?.output).toBeNull()
  for (const patch of [{ version: 2 }, { protocol: 'future' }]) {
    const metadata = { protocolTrace: { ...complete, ...patch } }
    expect(project({ ...original, metadata })[0]).toMatchObject({
      trace: { measurement: 'normalized' }, usage: { output: 90 },
    })
  }
})

test('preserves Bedrock exclusive input and Gemini cached / thought counters without backfilling missing writes', () => {
  const bedrock = new ProtocolTraceObserver('bedrock_converse', {})
  bedrock.observeEvent('messageStop', { stopReason: 'tool_use' })
  bedrock.observeEvent('metadata', {
    usage: { inputTokens: 150, outputTokens: 42, cacheReadInputTokens: 20, cacheWriteInputTokens: 10 },
  })
  bedrock.finish('eof')
  const record = summaryCall(bedrock)
  record.response!.headers = { 'X-Amzn-RequestId': 'aws-1' }
  record.response!.body.captureOmitted = 'byte-budget'
  expect(project(record)[0]).toMatchObject({
    requestId: 'aws-1', truncated: true, trace: { measurement: 'upstream' },
    usage: { input: 150, output: 42, read: 20, write: 10 },
  })
  record.response!.headers['x-request-id'] = 'different-request'
  expect(project(record)[0]?.requestId).toBeNull()
  for (const protocol of ['gemini', 'google_vertex'] as const) {
    const observer = new ProtocolTraceObserver(protocol, {})
    observer.observeJson({ candidates: [{ finishReason: 'STOP' }], usageMetadata: {
      promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 250, thoughtsTokenCount: 48,
    } })
    observer.finish('non_stream')
    expect(project(summaryCall(observer))[0]?.usage).toEqual({
      input: 60, output: 298, read: 40, write: null, cost: null,
    })
  }
})

test('a Gemini continuation is not a failure or a full-turn meter, partial outputs need complete evidence', () => {
  const meter = (finishReason: string, totalTokenCount?: number) => {
    const observer = new ProtocolTraceObserver('google_vertex', {})
    observer.observeJson({ candidates: [{ finishReason }], usageMetadata: {
      promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 11, totalTokenCount,
    } })
    observer.finish('eof')
    return project(summaryCall(observer))[0]
  }
  expect(meter('CONTINUATION', 111)).toMatchObject({
    truncated: true, error: false, usage: { input: 80, output: null, cost: null },
  })
  expect(meter('STOP')?.usage?.output).toBeNull()
  expect(meter('STOP', 118)?.usage?.output).toBeNull()
  expect(meter('STOP', 111)?.usage?.output).toBe(11)
})

test('a corrupt intervening SSE delta or contradictory cache reports invalidate exact totals', () => {
  const stop = 'data: {"type":"message_stop"}\n\n'
  const broken = start + delta(7) + 'data: {"type":"message_delta","usage":\n\n' + stop
  expect(project(call(broken))[0]).toMatchObject({ truncated: true, usage: { input: 20, output: null, cost: null } })
  const raw = { prompt_tokens: 100, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 60 },
    cache_read_input_tokens: 40, cache_creation_input_tokens: 5 }
  expect(project(call({ usage: raw }))[0]).toMatchObject({
    error: true, usage: { input: null, read: null, write: 5, output: 4, cost: null },
  })
})
