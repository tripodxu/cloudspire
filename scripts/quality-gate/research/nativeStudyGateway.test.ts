import { expect, test } from 'bun:test'
import { matchesStudyTools, nativeStudyGateway, studyGateway, type StudyTarget } from './studySessionProvider'

const native = ['ResearchStudy', 'Read', 'Write', 'Bash']
const baseline = ['mcp__study__list', 'mcp__study__read', 'mcp__study__summarize', 'mcp__study__write']
const candidate = [...baseline, 'ResearchStudy']
const model = 'offline-fixture'

function fixture() {
  const caps: number[] = []
  const target: StudyTarget = {
    model, outputCap: 1024, close() {},
    async send(payload, _signal, observe) {
      caps.push(JSON.parse(payload).max_tokens)
      observe?.('anthropic', payload)
      return new Response(null)
    },
  }
  return { target, caps, controller: new AbortController() }
}

async function send(gateway: ReturnType<typeof studyGateway>, names: unknown[], more = {}) {
  const res = await fetch(gateway.endpoint + '/v1/messages', {
    method: 'POST', headers: { 'x-api-key': gateway.key },
    body: JSON.stringify({ model, max_tokens: 512, tools: names.map(name => ({ name })), ...more }),
  })
  await res.body?.cancel()
  return res.status
}

function marked(note: string, final = false) {
  const result = { type: 'tool_result', tool_use_id: 'fixture', content: 'fixture input excluded from receipts' }
  const text = '<system-reminder>\nActive ResearchStudy. ' + note + '\n</system-reminder>'
  return { messages: [{ role: 'user', content: [result, { type: 'text', text }] }],
    ...(final && { tool_choice: { type: 'none' } }) }
}

test('the native, candidate and baseline profiles reject one another and incomplete or mixed tools', async () => {
  const { target, caps, controller: { signal } } = fixture()
  const local = nativeStudyGateway(target, 3, signal)
  const current = studyGateway(target, 3, signal, false)
  const prior = studyGateway(target, 3, signal, true)
  try {
    for (const names of [
      candidate, baseline, [], native.slice(1), [...native, 'PowerShell'], [...native, 'Write'],
      ['ResearchStudy', 'Read', 'Write', 'Read'], ['ResearchStudy', 'Read', 'Write', 'bash'],
      ['ResearchStudy', 'Read', 'Write', 'mcp__example__Bash'], ['ResearchStudy', 'Read', 'Write', null],
    ]) expect(await send(local, names)).toBe(400)
    for (const profile of [true, false]) {
      const endpoint = profile ? prior : current
      expect(matchesStudyTools(native, profile)).toBe(false)
      expect(await send(endpoint, native)).toBe(400)
      expect(await send(endpoint, profile ? candidate : baseline)).toBe(400)
    }
    expect(caps).toEqual([])
    expect(await send(local, [...native].reverse())).toBe(200)
    expect(await send(current, candidate)).toBe(200)
    expect(await send(prior, baseline)).toBe(200)
    expect(caps).toEqual([512, 512, 512])
    expect(local.rejectedBy()).toEqual(['tools'])
  } finally { local.close(); current.close(); prior.close() }
})

test('one read-only replacement and the tool-free last slot remain inside the native request budget', async () => {
  const { target, caps, controller } = fixture()
  const gateway = nativeStudyGateway(target, 4, controller.signal)
  const retry = marked('The previous ResearchStudy call was truncated. Submit one shorter step.')
  const final = marked('Give a concise final answer now.', true)
  try {
    expect(await send(gateway, ['ResearchStudy'], retry)).toBe(400)
    expect(await send(gateway, native, marked('Review the evidence.'))).toBe(200)
    expect(await send(gateway, [], final)).toBe(400)
    expect(await send(gateway, ['Bash'], retry)).toBe(400)
    expect(await send(gateway, native, retry)).toBe(400)
    expect(await send(gateway, ['ResearchStudy'], { ...retry, max_tokens: 513 })).toBe(400)
    expect(await send(gateway, ['ResearchStudy'], retry)).toBe(200)
    expect(await send(gateway, ['ResearchStudy'], retry)).toBe(400)
    expect(await send(gateway, native)).toBe(200)
    expect(await send(gateway, [], { tool_choice: { type: 'none' } })).toBe(400)
    expect(await send(gateway, [], final)).toBe(200)
    expect(await send(gateway, native)).toBe(400)
    expect(gateway.rejectedBy()).toEqual(['tools', 'budget'])
    expect(caps).toHaveLength(4)
    expect(gateway.receipts[1]).toMatchObject({ retryReminder: true, toolCount: 1 })
    expect(gateway.receipts[3]).toMatchObject({ forcedNoTools: true, finalReminder: true, toolCount: 0 })
    const diagnostics = JSON.stringify(gateway.receipts)
    expect(diagnostics.includes(gateway.key)).toBe(false)
    expect(diagnostics).not.toContain('fixture input')
  } finally { gateway.close() }
})

test('an early tool-free file stop closes the native gateway and cannot increase the previous output cap', async () => {
  const { target, caps, controller } = fixture()
  const gateway = nativeStudyGateway(target, 6, controller.signal)
  const stop = marked('Keep each step short. Do not repeat raw data. The last file call was truncated and discarded. ' +
    'State this first. Do not claim it was saved or run. Do not retry it. Give a concise final answer now. ' +
    'Write without tools using only results already obtained. Lead with the findings and limitations. ' +
    'State the latest review status. Never imply a failed or missing review passed.', true)
  try {
    expect(await send(gateway, [], stop)).toBe(400)
    expect(await send(gateway, native, marked('Inspect the results.'))).toBe(200)
    expect(await send(gateway, native, stop)).toBe(400)
    expect(await send(gateway, [], { ...stop, max_tokens: 513 })).toBe(400)
    expect(await send(gateway, [], stop)).toBe(200)
    expect(await send(gateway, native)).toBe(400)
    expect(caps).toEqual([512, 512])
    expect(gateway.receipts.at(-1)).toMatchObject({ fileStop: true, toolCount: 0 })
  } finally { gateway.close() }
})

test('native dispatch respects provider, model, abort and combined output limits', async () => {
  const { target, caps, controller } = fixture()
  expect(() => nativeStudyGateway(target, 13, controller.signal, 16384)).toThrow('Invalid study budget')
  const gateway = nativeStudyGateway(target, 5, controller.signal, 2048)
  try {
    expect(await send(gateway, native, { model: 'different' })).toBe(400)
    for (const max_tokens of [0, 1.5, 2049]) expect(await send(gateway, native, { max_tokens })).toBe(400)
    expect(await send(gateway, native, { max_tokens: 2048 })).toBe(200)
    controller.abort()
    expect(await send(gateway, native)).toBe(400)
    expect(gateway.outputCap).toBe(1024)
    expect(caps).toEqual([1024])
    expect(gateway.rejectedBy()).toEqual(['model', 'output', 'aborted'])
  } finally { gateway.close() }
})
