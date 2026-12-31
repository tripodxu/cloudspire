import { expect, test } from 'bun:test'
import type { AssistantMessage, Message, StreamEvent } from '../types/message.js'
import { studyPublicationFilter } from '../tools/ResearchStudyTool/publications.js'
import { createStudyDeliveryGuard, createStudyDisplay, createStudyResponseTrace, guardStudyRetry } from './studyDisplay.js'

const filter = (text: string) => text.replaceAll('unlocated.work', '[source omitted]')
function frame(event: object) {
  return { type: 'stream_event', event } as StreamEvent
}
const begin = (index: number, text = '') => frame({ type: 'content_block_start', index, content_block: { type: 'text', text } })
const delta = (index: number, text: string) => frame({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
const end = (index: number) => frame({ type: 'content_block_stop', index })

test('a restart needs an actual output stop with only reasoning, never a hidden tool, text or context stop', () => {
  const trace = createStudyResponseTrace()
  const thinking = (type: string) => frame({ type: 'content_block_start', index: 0, content_block: { type } })
  const cap = (stop_reason = 'max_tokens') => frame({ type: 'message_delta', delta: { stop_reason } })
  for (const kind of ['thinking', 'redacted_thinking']) {
    trace.observe(frame({ type: 'message_start' }))
    trace.observe(thinking(kind))
    expect(trace.interrupted).toBe(false)
    trace.observe(cap())
    expect(trace.interrupted).toBe(true)
  }
  for (const [events, reason] of [
    [[], undefined], [[thinking('thinking')], 'model_context_window_exceeded'],
    [[thinking('thinking'), begin(1), delta(1, 'Draft')], undefined],
    [[thinking('tool_use'), thinking('thinking')], undefined],
    [[thinking('thinking'), thinking('server_tool_use')], undefined],
  ] as const) {
    trace.observe(frame({ type: 'message_start' }))
    for (const row of events) trace.observe(row)
    trace.observe(cap(reason))
    expect(trace.interrupted).toBe(false)
  }
})

test('a bounded study waits for the tool batch before displaying claims about a write', () => {
  const text = 'unlocated.work was saved.'
  const report = { type: 'assistant', message: { content: [{ type: 'text', text }] } } as AssistantMessage
  const tool = { type: 'tool_use', id: 'write', name: 'Write', input: {} }
  const startTool = frame({ type: 'content_block_start', index: 1, content_block: tool })
  const confirmed = { type: 'assistant', message: { content: [tool] } } as AssistantMessage
  for (const mode of ['commit', 'discard', 'fallback', 'prose']) {
    const display = createStudyDisplay(filter, true)
    for (const row of [begin(0), delta(0, text), end(0), startTool, end(1), report]) {
      expect(JSON.stringify(display.push(row))).not.toContain('was saved')
    }
    if (mode === 'commit') {
      const data = display.push(confirmed)
      expect(data.at(-1)).toBe(confirmed)
      expect(JSON.stringify(data)).toContain('[source omitted] was saved')
      expect(display.finish()).toEqual([])
    } else if (mode === 'fallback') {
      display.reset()
      expect(display.finish()).toEqual([])
    } else if (mode === 'discard') {
      const data = display.finish(true)
      expect(JSON.stringify(data)).not.toContain('was saved')
      expect(data).toContain(startTool)
      expect(data.some(row => row.type === 'assistant')).toBe(false)
    } else {
      expect(JSON.stringify(display.finish())).toContain('[source omitted] was saved')
    }
  }
})

test('an ignored no-tools directive cannot leak arguments into the stream or launch an action', () => {
  const guard = createStudyDeliveryGuard()
  const tool = { type: 'tool_use', name: 'Write', id: 'invalid', input: { text: 'private' } }
  expect(guard.project(frame({ type: 'content_block_start', index: 2, content_block: tool }))).toBeUndefined()
  expect(guard.project(frame({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'private' } }))).toBeUndefined()
  expect(guard.project(end(2))).toBeUndefined()
  // A streamed action can be dropped by the API assembler. It cannot
  // count as a successful empty answer, even without a final tool row.
  expect(guard.blocked).toBe(true)
  guard.reset()
  expect(guard.blocked).toBe(false)
  const partial = { type: 'assistant', message: { content: [{ type: 'text', text: 'Partial' }, tool] } } as AssistantMessage
  const visible = guard.project(partial)
  expect(JSON.stringify(visible)).not.toContain('private')
  expect(JSON.stringify(visible)).toContain('Partial')
  expect(guard.blocked).toBe(true)
  expect(guard.project({ ...partial, message: { ...partial.message, content: [tool] } } as AssistantMessage)).toBeUndefined()
  const usage = frame({ type: 'message_delta', usage: { output_tokens: 90 } })
  expect(guard.project(usage)).toBe(usage)
  expect(guard.project(delta(1, 'untouched'))).toEqual(delta(1, 'untouched'))
  expect(partial.message.content[1]).toBe(tool)
  guard.reset()
  expect(guard.blocked).toBe(false)
})

test('a study retry releases only one complete verified action after its whole batch has ended', async () => {
  const study = { type: 'tool_use', name: 'ResearchStudy', id: 'a', input: { action: 'inspect' } }
  const write = { ...study, name: 'Write', id: 'b', input: { text: 'private' } }
  const reply = (...content: object[]) => ({ type: 'assistant', message: { content } }) as AssistantMessage
  const rejected = { ...reply({ type: 'text', text: 'not executed' }), isApiErrorMessage: true }
  const original = { ...rejected, error: 'max_output_tokens' } as AssistantMessage
  const valid = reply(study)
  const start = (tool: object) => frame({ type: 'content_block_start', index: 0, content_block: tool })
  const args = frame({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: 'private' } })
  const check = (input: unknown) => input === study.input
  async function run(...rows: (AssistantMessage | StreamEvent)[]) {
    let finished = false
    async function* source() { yield* rows; finished = true }
    const visible = []
    for await (const row of guardStudyRetry(source(), check, () => rejected)) {
      if (row === valid) expect(finished).toBe(true)
      visible.push(row)
    }
    return visible
  }
  expect(await run(start(study), args, end(0), valid)).toEqual([valid])
  for (const invalid of [
    [valid, reply(write)], [reply(write), valid], [reply(study, write)], [valid, valid],
    [valid, reply({ ...write, type: 'mcp_tool_use' })], [start({ ...write, type: 'server_tool_use' }), valid],
    [start(write), args, end(0), valid], [start({ ...study, id: 'foreign' }), end(0), valid],
    [reply({ ...study, input: {} })], [start(study), args, end(0)],
  ]) expect(await run(...invalid)).toEqual([rejected])
  expect(await run(start(study), args, end(0), original)).toEqual([original])
  expect(await run(original, valid, rejected)).toEqual([original])
  for (const reason of ['refusal', 'pause_turn', 'max_tokens']) {
    const stop = frame({ type: 'message_delta', delta: { stop_reason: reason } })
    expect(await run(valid, stop)).toEqual([stop, rejected])
  }
})

test('a feasibility tool discards its preamble from the preview and transcript but preserves a prose-only explanation', async () => {
  const text = 'Provisional statement.'
  const reply = { type: 'assistant', message: { content: [{ type: 'text', text }] } } as AssistantMessage
  const tool = { type: 'assistant', message: { content: [
    { type: 'tool_use', name: 'ResearchStudy', id: 'calc', input: { action: 'analyze' } },
  ] } } as AssistantMessage
  const usage = frame({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 17 } })
  for (const mode of ['ordinary', 'prose', 'step', 'cancel']) {
    const controller = new AbortController()
    async function* source() {
      yield* [begin(0, text), delta(0, text), end(0), reply]
      if (mode !== 'prose') yield tool
      if (mode === 'cancel') controller.abort()
      yield usage
    }
    const visible = []
    for await (const item of guardStudyRetry(source(), () => true, () => { throw Error('Unexpected rejection') },
      mode === 'ordinary' ? undefined : controller.signal)) visible.push(item)
    if (mode === 'prose' || mode === 'ordinary') expect(visible).toContain(reply)
    else expect(JSON.stringify(visible)).not.toContain(text)
    if (mode === 'ordinary' || mode === 'step') expect(visible).toContain(tool)
    else expect(visible).not.toContain(tool)
    if (mode !== 'cancel') expect(visible).toContain(usage)
  }
})

test('a publication split across deltas stays out of the preview and transcript', () => {
  const display = createStudyDisplay(filter)
  const events = [begin(0), delta(0, 'Study unlo'), delta(0, 'cated.work'), end(0)]
  expect([...events.flatMap(e => display.push(e)), ...display.finish()]).toEqual([begin(0), delta(0, 'Study [source omitted]'), end(0)])
  const tool = { type: 'tool_use', name: 'Read', input: { file_path: 'unlocated.work' } }
  const assistant = { type: 'assistant', uuid: 'answer', message: {
    usage: { output_tokens: 0 }, stop_reason: null, content: [{ type: 'text', text: 'Study unlocated.work' }, tool],
  } } as AssistantMessage
  const projection = display.push(assistant)[0] as AssistantMessage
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
  expect(display.push(error)[0]).toBe(error)
  const plain = { ...assistant, message: { content: [{ type: 'text', text: 'Ordinary description' }] } }
  expect([...display.push(plain), ...display.finish()][0]).toBe(plain)
})

test('interleaved tool input, thinking and accounting pass through without copying or delaying', () => {
  const display = createStudyDisplay(filter)
  display.push(begin(1))
  display.push(delta(1, 'one'))
  const tool = frame({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'Read' } })
  const args = frame({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'unlocated.work' } })
  const thinking = frame({ type: 'content_block_delta', index: 3, delta: { type: 'thinking_delta', thinking: 'unlocated.work' } })
  for (const value of [tool, args, thinking, end(2)]) expect(display.push(value)[0]).toBe(value)
  expect([...display.push(end(1)), ...display.finish()]).toEqual([delta(1, 'one'), end(1)])
  const usage = frame({ type: 'message_delta', usage: { output_tokens: 1 } })
  expect(display.push(usage)[0]).toBe(usage)
})

test('consecutive provider blocks cannot reconstruct an unlocated citation in the preview or transcript', () => {
  const display = createStudyDisplay(filter)
  const row = (text: string, uuid: string) => ({ type: 'assistant', uuid, message: {
    id: 'reply', content: [{ type: 'text', text }],
  } }) as AssistantMessage
  const first = row('Study unlo', 'first')
  const last = row('cated.work, to be checked.', 'last')
  const frames = [begin(0), delta(0, 'Study unlo'), first, end(0), begin(1),
    delta(1, 'cated.work, to be checked.'), last, end(1), frame({ type: 'message_stop' })]
  const visible = frames.flatMap(value => display.push(value))
  const preview = visible.flatMap(v => v.type === 'stream_event' && v.event.type === 'content_block_delta' &&
    v.event.delta.type === 'text_delta' ? [v.event.delta.text] : []).join('')
  const messages = visible.flatMap(v => v.type === 'assistant' ? v.message.content : [])
  expect(preview).toBe('Study [source omitted], to be checked.')
  expect(messages.flatMap(block => block.type === 'text' ? block.text : []).join('')).toBe(preview)
  expect(display.finish()).toEqual([])
  expect(first.message.content[0].text).toBe('Study unlo')
  const fallback = { ...first, message: { ...first.message, content: [...first.message.content, ...last.message.content] } }
  const flushed = [...display.push(fallback), ...display.finish()]
  expect(JSON.stringify(flushed)).not.toMatch(/unlo|cated\.work/)
  expect(JSON.stringify(flushed)).toContain('source omitted')
})

test('rejected citation lists split across provider blocks produce one omission in preview and transcript', () => {
  const content = '<research-brainstorm-request>\nResearch Brainstorm mode.\n</research-brainstorm-request>\n\nCheck sources.'
  const checked = studyPublicationFilter([{ type: 'user', uuid: 'user', message: { content } } as Message])!
  const display = createStudyDisplay(checked)
  const chunks = ['Notes\n- 10.0000/unknown\n', '- 10.0000/other (ibid., p. 7)\n', '- Value: 4']
  const visible = chunks.flatMap((text, index) => {
    const row = { type: 'assistant', uuid: String(index), message: { content: [{ type: 'text', text }] } } as AssistantMessage
    return [begin(index), delta(index, text), row, end(index)].flatMap(item => display.push(item))
  })
  visible.push(...display.finish())
  const preview = visible.flatMap(v => v.type === 'stream_event' && v.event.type === 'content_block_delta' &&
    v.event.delta.type === 'text_delta' ? [v.event.delta.text] : []).join('')
  const transcript = visible.flatMap(v => v.type === 'assistant' ? v.message.content : [])
  expect(preview).toBe('Notes\n- 〔unverified citations omitted〕\n- Value: 4')
  expect(transcript.map(block => block.type === 'text' && block.text).join('')).toBe(preview)
})

test('empty blocks, repeated seeds and abandoned attempts cannot flush stale content', () => {
  const display = createStudyDisplay(filter)
  expect(display.push(begin(0, 'unlocated.work'))).toEqual([begin(0)])
  expect(display.push(delta(0, 'unlocated.work'))).toEqual([])
  expect([...display.push(end(0)), ...display.finish()]).toEqual([delta(0, '[source omitted]'), end(0)])
  display.push(begin(2))
  expect([...display.push(end(2)), ...display.finish()]).toEqual([end(2)])
  for (const clear of [() => display.reset(), () => display.push(frame({ type: 'message_start' })),
    () => display.push(frame({ type: 'message_stop' }))]) {
    display.push(begin(1))
    display.push(delta(1, 'orphaned'))
    clear()
    expect([...display.push(end(1)), ...display.finish()]).toEqual([end(1)])
  }
})
