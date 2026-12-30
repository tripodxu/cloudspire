import { expect, test } from 'bun:test'
import { createUserMessage, mergeUserMessagesAndToolResults, wrapInSystemReminder } from '../../../src/utils/messages'
import { pressureComparison, pressureRecorder, pressureSummary } from './researchContextPressure'
import { startMockLlmServer } from './server'

test('mock token accounting preserves default usage and measures all three protocol paths when supplied', async () => {
  for (const measured of [false, true]) {
    const estimate = (v: unknown) => Array.isArray(v) ? 75 : 1234
    const upstream = startMockLlmServer(() => ({
      kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'reply' }],
    }), measured ? estimate : undefined)
    try {
      const call = (suffix: string, stream = false) => fetch(upstream.url + '/v1/messages' + suffix, {
        method: 'POST', body: JSON.stringify({ stream, messages: [{ role: 'user', content: 'test' }] }),
        headers: { 'Content-Type': 'application/json' },
      })
      const input = measured ? 1234 : 12
      const output = measured ? 75 : 8
      expect(await (await call('/count_tokens')).json()).toEqual({ input_tokens: input })
      expect(await (await call('')).json()).toMatchObject({ usage: { input_tokens: input, output_tokens: output } })
      const events = (await (await call('', true)).text()).split('\n')
        .filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
      expect(events[0]).toMatchObject({ type: 'message_start', message: { usage: { input_tokens: input, output_tokens: 1 } } })
      expect(events.at(-2)).toMatchObject({ type: 'message_delta', usage: { output_tokens: output } })
    } finally {
      await upstream.stop()
    }
  }
})

test('pressure sample discards the original value in summaries and separates automatic hits from tool evidence', () => {
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'ResearchContext' : 'fixture' + i }))
  const prior = 'SENSOR_0002 = ZEPHYR_64057'
  const prompt = 'Retrieve exact measurement for SENSOR_0002 after 25'
  const check = { tools, messages: [{ content: prompt }] }
  const auto = pressureRecorder('auto')
  const tool = pressureRecorder('tool')
  const batch = auto.observe('batch_2', { tools, messages: [{ content: 'Collect batch number 02.' }] })
  expect(JSON.stringify(batch.content)).toContain(prior)
  const summary = auto.observe('batch_24', {
    tools, messages: [{ content: prior + ' MUST_STAY1' }, { content: 'CRITICAL: Respond with TEXT ONLY. Collect batch number 24.' }],
  })
  expect(summary.content).toEqual([{ type: 'text', text: '<summary>Processed. Collect batch number 24.</summary>' }])
  expect(auto.observe('check_25', check).stopReason).toBe('end_turn')
  expect(auto.rows.at(-1)).toMatchObject({ phase: 'main', exact: false })
  expect(tool.observe('check_25', check).content).toMatchObject([{ type: 'tool_use', input: { action: 'search', query: 'SENSOR_0002' } }])
  tool.observe('check_25', { tools, messages: [{ role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'find_check_25', content: JSON.stringify({
      tool: 'ResearchContext', evidence: [{ handle: 'a'.repeat(64), quote: prior }],
    }) },
  ] }] })
  expect(tool.rows).toMatchObject([
    { phase: 'main', exact: false, requestedSearch: true },
    { phase: 'continuation', exact: true, handle: true, quotedExact: true },
  ])
  for (const content of ['missing handle ' + prior, JSON.stringify({ tool: 'ResearchContext', evidence: [{ handle: 'short', quote: prior }] })]) {
    tool.observe('check_25', { tools, messages: [{ role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'find_check_25', content },
    ] }] })
    expect(tool.rows.at(-1)).toMatchObject({ exact: true, handle: false, quotedExact: false })
  }
  expect(tool.observe('check_mission', { tools, messages: [{ content: 'Retrieve exact measurement for MISSION_REF' }] }).content)
    .toMatchObject([{ type: 'tool_use', input: { query: 'MISSION_REF' } }])
})

test('pressure counts a paired receipt after the CLI merges reminder text into the tool result', () => {
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'ResearchContext' : 'fixture' + i }))
  const handle = 'b'.repeat(64)
  const gold = 'ZEPHYR_64057'
  for (const repeated of [false, true]) {
    const recorder = pressureRecorder('tool')
    recorder.observe('check_2', { tools, messages: [{ role: 'user', content: 'Retrieve exact measurement for SENSOR_0002' }] })
    const evidence = repeated ? { handle, sameAs: 'source@34' } : { handle, quote: gold }
    const content = JSON.stringify({ tool: 'ResearchContext', evidence: [evidence] })
    const merged = mergeUserMessagesAndToolResults(
      createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'find_check_2', content }] }),
      createUserMessage({ content: wrapInSystemReminder('Task reminder ' + gold), isMeta: true }),
    )
    const result = Array.isArray(merged.message.content) && merged.message.content[0]
    if (!result || result.type !== 'tool_result') throw Error('Expected a merged tool result')
    expect(result.content).toContain('<system-reminder>')
    recorder.observe('check_2', { tools, messages: [{ role: 'user', content: [result] }] })
    expect(recorder.rows.at(-1)).toMatchObject({ phase: 'continuation', handle: true, quotedExact: !repeated, sameAs: repeated })
    expect(pressureSummary('tool', false, recorder.rows, []).recoveredOnContinuation).toBe(repeated ? 0 : 1)
  }
})

test('pressure rejects failed, unrelated or malformed receipts even if the answer is visible', () => {
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'ResearchContext' : 'fixture' + i }))
  const evidence = [{ handle: 'a'.repeat(64), quote: 'ZEPHYR_64057' }]
  const content = JSON.stringify({ tool: 'ResearchContext', evidence })
  const block = { type: 'tool_result', tool_use_id: 'find_check_2', content }
  const reminder = '\n\n' + wrapInSystemReminder(content)
  const read = (blocks: (typeof block & { is_error?: boolean })[], role = 'user', requested = true) => {
    const recorder = pressureRecorder('tool')
    if (requested) recorder.observe('check_2', { tools, messages: [{ role: 'user', content: 'Retrieve exact measurement for SENSOR_0002' }] })
    recorder.observe('check_2', { tools, messages: [{ role, content: blocks }] })
    return recorder.rows.at(-1)
  }
  const rejected = { handle: false, quotedExact: false, sameAs: false }
  expect(read([block], 'assistant')).toMatchObject(rejected)
  expect(read([block], 'user', false)).toMatchObject(rejected)
  expect(read([block, block])).toMatchObject(rejected)
  expect(read([{ ...block, is_error: true }])).toMatchObject(rejected)
  expect(read([{ ...block, tool_use_id: 'find_check_1' }])).toMatchObject(rejected)
  expect(read([{ ...block, content: content + reminder + reminder }])).toMatchObject({ handle: true, quotedExact: true })
  for (const body of [
    JSON.stringify({ tool: 'Read', evidence }),
    JSON.stringify({ tool: 'ResearchContext', evidence: [] }) + reminder,
    JSON.stringify({ tool: 'ResearchContext', evidence: [{ ...evidence[0], sameAs: 'other' }] }),
    'model text ' + content, content + '\n\nextra text', content + reminder.slice(0, -1),
    content + reminder + 'trailing text', content + '\n\n' + content,
  ]) expect(read([{ ...block, content: body }])).toMatchObject(rejected)
})

test('a previous context meter cannot be attributed to a later check even when usage is identical', () => {
  const recorder = pressureRecorder('auto')
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'ResearchContext' : 'fixture' + i }))
  for (const n of [25, 28, 30, 32, 34]) {
    recorder.observe('check_' + n, { tools, messages: [{ content: 'Read SENSOR_0002 after ' + n }] })
  }
  const { input, output } = recorder.rows[0]!
  const first = { requestId: 'req25', tools: 316, input, output }
  const fresh = { ...first, requestId: 'req30' }
  const turns = [first, first, fresh, null, { ...fresh, requestId: 'req34', input: input + 1 }]
    .map((lastRequest, i) => ({ id: recorder.rows[i]!.turn, lastRequest, durationMs: 1, authMs: 1 }))
  const report = pressureSummary('auto', true, recorder.rows, turns)
  expect(report.checks.map(check => check.meter)).toEqual([
    { status: 'matched', requestId: 'req25' }, { status: 'reused', requestId: null },
    { status: 'matched', requestId: 'req30' }, { status: 'missing', requestId: null },
    { status: 'mismatch', requestId: null },
  ])
  expect(turns[1]?.lastRequest).toBe(first)
  expect(report.hits).toBe(0)
})

test('meter attribution uses the final tool continuation and distinguishes unsampled turns', () => {
  const recorder = pressureRecorder('tool')
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'ResearchContext' : 'fixture' + i }))
  recorder.observe('check_2', { tools, messages: [{ content: 'Retrieve exact measurement for SENSOR_0002 after 2' }] })
  recorder.observe('check_2', { tools, messages: [{ content: [
    { type: 'tool_result', tool_use_id: 'find_check_2', content: 'Synthetic answer' },
  ] }] })
  const turn = { id: 'check_2', durationMs: 1 }
  const { input, output } = recorder.rows[1]!
  const lastRequest = { requestId: 'final', tools: 316, input, output }
  const check = (snapshot: typeof turn & { lastRequest?: typeof lastRequest }) =>
    pressureSummary('tool', false, recorder.rows, [snapshot]).checks[0]!.meter
  expect(check(turn)).toEqual({ status: 'not-sampled', requestId: null })
  expect(check({ ...turn, lastRequest })).toEqual({ status: 'matched', requestId: 'final' })
  expect(check({ ...turn, lastRequest: { ...lastRequest, tools: 0 } })).toEqual({ status: 'mismatch', requestId: null })
})

test('fixed historical denominator, paired recovery, quality miss and failed authorization in a synthetic report', () => {
  // Only exercise arithmetic over synthetic metadata. No CLI, sessions, heavy
  // strings or compaction run are needed to replay the 27 / 30 boundary.
  const recorder = pressureRecorder('auto')
  const tools = Array.from({ length: 16 }, (_, i) => ({ name: 'fixture' + i }))
  recorder.observe('first', { tools, messages: [{ content: 'initial' }] })
  const original = recorder.rows[0]!
  const probes = [18, 22, 25, 28, 30, 32, 34, 40, 48, 52, 55, 58, 60, 64, 68,
    70, 75, 80, 85, 90, 95, 99, 100, 120, 140, 160, 180, 200, 220, 240]
  function report(mode: 'auto' | 'tool', missing = false) {
    const rows = [{ ...original, atMs: 0 }]
    const turns: { id: string; durationMs: number; authMs?: number }[] = [{ id: 'first', durationMs: 1 }]
    for (let i = 1; i <= 240; i++) {
      const turn = 'batch_' + i
      if ([24, 47, 70, 93, 116, 139, 162, 185, 208, 231].includes(i)) {
        rows.push({ ...original, turn, phase: 'compaction', atMs: i * 10 })
      }
      turns.push({ id: turn, durationMs: 1 })
      rows.push({ ...original, turn, atMs: i * 10 + 1 })
      if (!probes.includes(i) || (missing && i === 240)) continue
      const query = 'check_' + i
      const exact = probes.indexOf(i) < 27
      const requestedSearch = mode === 'tool'
      turns.push({ id: query, durationMs: requestedSearch ? 3 : 1, authMs: 1 })
      rows.push({ ...original, turn: query, atMs: i * 10 + 2, hasTool: true, requestedSearch, exact })
      if (requestedSearch) rows.push({
        ...original, turn: query, phase: 'continuation', atMs: i * 10 + 4, exact: true,
        hasTool: true, handle: true, quotedExact: i !== 240, sameAs: i === 240,
      })
    }
    if (!missing) {
      const turn = 'check_mission'
      turns.push({ id: turn, durationMs: 3, authMs: 1 })
      rows.push({ ...original, turn, atMs: 2410, stages: 6, hasTool: true, requestedSearch: mode === 'tool' })
      if (mode === 'tool') rows.push({
        ...original, turn, phase: 'continuation', atMs: 2412, hasTool: true, handle: true, stages: 6,
      })
    }
    return { ...pressureSummary(mode, true, rows, turns, missing ? 'authorize HTTP 503' : undefined), elapsedMs: 500 }
  }
  const auto = report('auto')
  const tool = report('tool')
  const stopped = report('tool', true)
  expect(auto).toMatchObject({ complete: true, hits: 27, expected: 30, missionFields: 6, visibility: 0.9 })
  expect(auto.failures).toContain('exact reading visibility below 95%')
  expect(tool).toMatchObject({ complete: true, firstHits: 27, wireHits: 30, hits: 29, recoveredOnContinuation: 2 })
  expect(stopped).toMatchObject({ complete: false, expected: 30, observed: 29, missionFields: null, missing: [240] })
  expect(stopped.failures).toContain('authorize HTTP 503')
  const comparison = pressureComparison([auto, tool, stopped])
  expect(comparison[0]).toMatchObject({ visibilityPassed: false })
  expect(comparison[1]).toMatchObject({ visibilityPassed: true, deltas: [{
    vs: 'auto', calls: 31, input: original.input * 31, output: original.output * 31,
    searchRoundTripMs: 62, queryWithAuthorizationMs: 60,
  }] })
  expect(comparison[2]?.deltas).toEqual([])
})
