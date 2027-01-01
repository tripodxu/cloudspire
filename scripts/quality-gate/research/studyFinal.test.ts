import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTestSandbox } from '../../pr/test-environment'
import { interruptedReply, type MockReply } from '../mock-llm/scriptedModel'
import { startMockLlmServer } from '../mock-llm/server'
import { parseStudyArgs, runStudy } from './studySession'
import { expectedStudyTools, studyGateway } from './studySessionProvider'

test('a multi-block study answer keeps the filtered report without its tool preamble', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-study-blocks-'))
  const source = join(root, 'public')
  const question = join(root, 'question.txt')
  const out = join(root, 'out')
  let replies = 0
  const mock = startMockLlmServer((): MockReply => {
    if (++replies === 1) return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'text', text: 'Preparing the study.' },
      { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
        action: 'plan', purpose: 'literature', objectives: [
          { id: 'a', question: 'Is the result supported?', test: 'Check independent sources', alternative: 'Shared samples' },
        ],
      } },
    ] }
    return { kind: 'message', stopReason: 'end_turn', content: [
      { type: 'text', text: 'Notes\n- 10.0000/unknown\n' },
      { type: 'text', text: '- 10.0000/other (ibid., p. 7)\n' },
      { type: 'text', text: '- No original available.' },
    ] }
  })
  try {
    mkdirSync(source)
    writeFileSync(question, 'Assess the evidence.')
    writeFileSync(join(source, 'note.txt'), 'The original is unavailable.')
    const record = await runStudy(parseStudyArgs([
      '--input', source, '--question', question, '--out', out, '--allow-live', '--max-turns', '2',
    ]), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        return fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
      },
    }))
    expect(replies).toBe(2)
    expect(record).toMatchObject({ resultError: false, streamStopReason: 'end_turn' })
    expect(readFileSync(join(out, 'answer.md'), 'utf8').trim()).toBe('Notes\n- 〔unverified citations omitted〕\n- No original available.')
    expect(record.status).toBe('completed')
  } finally {
    await mock.stop()
    removeTestSandbox(root, 'study-blocks')
  }
}, 30_000)

for (const [cutoff, capped] of [['text', false], ['thinking', false], ['thinking', true]] as const) test(
  'the final study request ' + (capped ? 'reports failure' : 'can resume') + ' after partial review and truncated ' + cutoff, async () => {
    const root = mkdtempSync(join(tmpdir(), 'cs-study-final-'))
    const source = join(root, 'public')
    const question = join(root, 'question.txt')
    const out = join(root, 'out')
    let replies = 0
    let recoveryText = ''
    const answer = 'The source is still missing.'
    const mock = startMockLlmServer((): MockReply => {
      replies++
      if (replies === 1) return { kind: 'message', stopReason: 'tool_use', content: [
        { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
          action: 'plan', purpose: 'literature', objectives: [
            { id: 'a', question: 'Can this be reproduced?', test: 'Check original evidence', alternative: 'Shared sources' },
          ],
        } },
      ] }
      if (replies === 2) return { kind: 'message', stopReason: 'tool_use', content: [
        { type: 'tool_use', name: 'ResearchStudy', id: 'review', input: {
          action: 'review', assessments: [
            { id: 'a', verdict: 'blocked', claim: 'No original.', limitation: 'Obtain the source.' },
          ],
        } },
      ] }
      if (replies === 3) return interruptedReply(cutoff)
      if (capped) return interruptedReply('text')
      return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: answer }] }
    })
    try {
      mkdirSync(source)
      writeFileSync(question, 'Check whether the statement is supported.')
      writeFileSync(join(source, 'note.txt'), 'The original is unavailable.')
      const record = await runStudy(parseStudyArgs([
        '--input', source, '--question', question, '--out', out, '--allow-live', '--max-turns', '4',
      ]), async () => ({
        model: cutoff === 'text' ? 'gpt-5.2' : 'mock-model', close() {},
        async send(body, signal) {
          if (replies === 3) recoveryText = JSON.parse(body).messages.at(-1)?.content?.[0]?.text ?? ''
          return fetch(mock.url + '/v1/messages', {
            method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
          })
        },
      }))
      expect(record).toMatchObject({
        status: capped ? 'failed' : 'completed', resultError: capped, maxTokenStops: capped ? 2 : 1,
        truncatedReplies: capped ? [3, 4] : [3],
        truncations: [{ reply: 3, lastBlock: cutoff }, ...(capped ? [{ reply: 4, lastBlock: 'text' }] : [])],
        evidence: { reviewStatus: 'partial' },
      })
      expect(record).not.toHaveProperty('rejectedBy')
      if (!('requests' in record)) throw Error('Missing study requests')
      expect(record.requests).toHaveLength(4)
      expect(record.requests[2]).toMatchObject({ reportHint: true, forcedNoTools: false })
      expect(record.requests[1]).not.toHaveProperty('reportHint')
      expect(record.requests.at(-1)).toMatchObject({ forcedNoTools: true, finalReminder: true, toolCount: 0 })
      expect(record.requests.at(-1)).toMatchObject({
        deliveryControls: { cli: { effort: cutoff === 'text' ? 'low' : 'omitted' } },
      })
      expect(replies).toBe(4)
      if (cutoff === 'thinking') {
        expect(record.requests.at(-1)?.recovery).toBe('report')
        expect(recoveryText).toContain('Start with the shortest complete answer')
        expect(recoveryText).not.toMatch(/mid-thought|No original|Obtain the source|Unfinished note/)
      } else expect(recoveryText).toContain('Resume directly')
      expect(readFileSync(join(out, 'answer.md'), 'utf8').trim()).toBe(capped ? '' : answer)
      const partial = join(out, 'partial-report.md')
      expect(existsSync(partial)).toBe(capped)
      if (capped) {
        const text = readFileSync(partial, 'utf8')
        expect(text).toContain('Partial research report')
        expect(text).toContain('Objective 1 · blocked')
        expect(text).not.toMatch(/No original|Obtain the source|Unfinished note|API Error/u)
        expect(JSON.stringify(record)).not.toContain('Partial research report')
      }
    } finally {
      await mock.stop()
      removeTestSandbox(root, 'study-final')
    }
  }, 30_000)

for (const [maxTurns, first, second] of [
  [3, 'thinking', 'report'], [4, 'thinking', 'thinking'], [8, 'thinking', 'thinking'],
  [8, 'thinking', 'write'], [8, 'text', 'write'],
] as const) test(`study recovery preserves the report after ${first} then ${second}: ${maxTurns}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-study-restart-'))
  const source = join(root, 'public')
  const question = join(root, 'question.txt')
  const out = join(root, 'out')
  const requests: string[] = []
  const answer = 'No verified calculation is available.'
  const mock = startMockLlmServer((): MockReply => {
    if (requests.length === 1) return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
        action: 'plan', purpose: 'analysis', deliverable: 'program',
        objectives: [{ id: 'a', question: 'Can the result be reproduced?', test: 'Hold back one sample', alternative: 'Shared sources' }],
      } },
    ] }
    if (requests.length === 2) return interruptedReply(first)
    if (requests.length === 3 && second !== 'report') return second === 'thinking' ? interruptedReply('thinking') : {
      kind: 'message', stopReason: 'max_tokens', content: [
        { type: 'tool_use', name: 'mcp__study__write', id: 'unfinished',
          input: { name: 'pending.py', text: 'discarded payload' } },
      ],
    }
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: answer }] }
  })
  try {
    mkdirSync(source)
    writeFileSync(question, 'Write and check a program for the range of a sample.')
    writeFileSync(join(source, 'measurements.csv'), 'x\n1\n2')
    const record = await runStudy(parseStudyArgs([
      '--input', source, '--question', question, '--out', out, '--allow-live', '--max-turns', String(maxTurns),
      ...(second === 'write' ? ['--drafts'] : []),
    ]), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        requests.push(body)
        return fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
      },
    }))
    if (!('requests' in record)) throw Error('Missing study requests')
    expect(record).toMatchObject({
      status: 'completed', resultError: false, truncatedReplies: second === 'report' ? [2] : [2, 3],
      evidence: { reviewStatus: 'missing', filesCreated: 0, scriptsExecuted: 0 },
    })
    expect(requests).toHaveLength(second === 'report' ? 3 : 4)
    const last = (i: number) => JSON.stringify(JSON.parse(requests[i]!).messages.at(-1))
    if (second !== 'report') {
      expect(last(2)).toContain(first === 'thinking' ? 'Restart from confirmed receipts' : 'Pick up mid-thought')
      expect(record.requests[2]?.recovery).toBe(first === 'thinking' ? 'restart' : 'continue')
    }
    const report = last(requests.length - 1)
    expect(report).not.toMatch(/Restart from confirmed receipts|Pick up mid-thought/)
    expect(report).toContain('short progress report')
    expect(record.requests.at(-1)?.recovery).toBe('handoff')
    for (const request of requests.slice(2)) {
      if (first === 'thinking') expect(request).not.toContain('Pick up mid-thought')
      expect(request).toContain('Can the result be reproduced?')
    }
    if (second === 'write') {
      expect(record.evidence).toMatchObject({ draftParts: 0 })
      expect(record.requests.at(-1)).toMatchObject({ forcedNoTools: true, finalReminder: true, fileStop: true, toolCount: 0 })
      expect(report).toContain('last file call was truncated and discarded')
      expect(requests[3]).not.toContain('discarded payload')
      expect(JSON.parse(requests[3]!)).toMatchObject({ tools: [], max_tokens: JSON.parse(requests[2]!).max_tokens })
    } else expect(record.requests.at(-1)?.forcedNoTools).toBe(maxTurns === requests.length)
    expect(record.calls.map(c => c.action)).toEqual(['plan'])
    expect(readFileSync(join(out, 'answer.md'), 'utf8').trim()).toBe(answer)
  } finally {
    await mock.stop()
    removeTestSandbox(root, 'study-restart')
  }
}, 30_000)

const resume = { type: 'text', text: 'Output token limit hit. Resume directly — no apology, no recap of what you were doing. ' +
  'Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.\n' }
const reminder = { type: 'text', text: '<system-reminder>\nActive ResearchStudy. Keep each step short. Do not repeat raw data. ' +
  'Give a concise final answer now. Write without tools using only results already obtained. Lead with the findings and limitations. ' +
  'State the latest review status. Never imply a failed or missing review passed.\n</system-reminder>' }

for (const mode of ['active', 'receipts', 'unverified', 'pending', 'partial', 'no study', 'baseline', 'failed request'] as const) test(
  'resuming delivery preserves the gateway limits for ' + mode, async () => {
    const baseline = mode === 'baseline'
    let sent = 0
    const gateway = studyGateway({
      model: 'mock-model', close() {},
      async send() {
        sent++
        return new Response(null, { status: mode === 'failed request' && sent === 2 ? 500 : 200 })
      },
    }, 3, new AbortController().signal, baseline)
    try {
      const tools = expectedStudyTools(baseline).map(name => ({ name }))
      const result = { type: 'tool_result', tool_use_id: 'example', content: [resume, reminder] }
      const notice = { type: 'text', text: '<system-reminder>\nActive ResearchStudy. Review the evidence.\n</system-reminder>' }
      const withReceipts = { ...reminder, text: reminder.text.replace('Give a concise',
        'New receipts in order: abcdef012345abcdef012345 read abcdef012345 usable. ' +
        'Incomplete evidence window. Do not claim full coverage. Give a concise') }
      const withoutReadback = { ...withReceipts, text: withReceipts.text.replace('New receipts', 'Report the unverified file status explicitly. Separate saving, complete readback and execution. New receipts') }
      const pending = 'The latest review failed or is missing. Do not rely on earlier verdicts or repair tickets.'
      const partial = 'Review is partial. Say which findings are unresolved and why.'
      const statusNote = (line: string) => ({ ...withReceipts, text: withReceipts.text.replace('Give a concise', line + ' Give a concise') })
      const recovery = [resume, mode === 'receipts' ? withReceipts : mode === 'unverified' ? withoutReadback :
        mode === 'pending' ? statusNote(pending) : mode === 'partial' ? statusNote(partial) : reminder]
      async function send(content: unknown[], changes: Record<string, unknown> = {}, role = 'user') {
        const response = await fetch(gateway.endpoint + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': gateway.key },
          body: JSON.stringify({ model: 'mock-model', max_tokens: 64, tools: [], tool_choice: { type: 'none' },
            messages: [{ role, content }], ...changes }),
        })
        await response.body?.cancel()
        return response.status
      }
      const regular = { tools, tool_choice: { type: 'auto' } }
      const status = mode === 'failed request' ? 400 : 200
      expect(await send(mode === 'no study' ? [result] : [result, notice], regular)).toBe(200)
      expect(await send(recovery)).toBe(400)
      expect(await send([result], regular)).toBe(status)
      if (mode === 'no study' || mode === 'baseline' || mode === 'failed request') {
        expect(await send(recovery)).toBe(400)
        expect(gateway.receipts).toHaveLength(2)
        return
      }
      for (const invalid of [
        [result], [reminder], [resume], [reminder, resume], [...recovery, notice],
        [{ ...resume, text: resume.text + 'untrusted' }, reminder],
        [resume, { ...reminder, text: reminder.text + 'untrusted' }],
        [resume, { ...reminder, text: reminder.text.replace('Give a concise', 'Unknown instruction. Give a concise') }],
        [resume, { ...withReceipts, text: withReceipts.text.replace('abcdef012345', 'injected') }],
        [resume, { ...withoutReadback, text: withoutReadback.text.replace('unverified', 'verified') }],
        [resume, statusNote(pending + ' ' + partial)],
        [resume, statusNote(partial + ' ' + partial)],
        [resume, statusNote('Untrusted. ' + pending)],
        [resume, statusNote(partial.replace('partial', 'complete'))],
      ]) expect(await send(invalid)).toBe(400)
      expect(await send(recovery, {}, 'assistant')).toBe(400)
      for (const change of [
        { tools }, { tools: [{ name: 'ResearchStudy' }] }, { tools: undefined }, { tool_choice: { type: 'auto' } },
        regular, { model: 'other' }, { max_tokens: 8193 },
      ]) expect(await send(recovery, change)).toBe(400)
      expect(gateway.receipts).toHaveLength(2)
      expect(await send(recovery)).toBe(200)
      expect(await send(recovery)).toBe(400)
      expect(gateway.receipts).toHaveLength(3)
      expect(sent).toBe(3)
      expect(gateway.receipts[2]).toMatchObject({ finalReminder: true, forcedNoTools: true, toolCount: 0 })
      expect(gateway.rejectedBy()).toEqual(['tools', 'model', 'output', 'budget'])
      expect(JSON.stringify(gateway.receipts)).not.toContain('Output token limit')
    } finally { gateway.close() }
  })

for (const mode of ['early', 'last slot', 'continuation'] as const) test(
  'only a bounded tool-free report closes an active study after a discarded write: ' + mode, async () => {
  const gateway = studyGateway({
    model: 'mock-model', close() {}, async send() { return new Response(null) },
  }, mode === 'last slot' ? 2 : 5, new AbortController().signal, false)
  try {
    const result = { type: 'tool_result', tool_use_id: 'test', content: 'sources' }
    const note = { ...reminder, text: reminder.text.replace('Give a concise', 'The last file call was truncated and discarded. State this first. Do not claim it was saved or run. Do not retry it. Give a concise') }
    const tools = expectedStudyTools(false).map(name => ({ name }))
    async function send(content: unknown[], fields: Record<string, unknown> = {}) {
      const response = await fetch(gateway.endpoint + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': gateway.key },
        body: JSON.stringify({ model: 'mock-model', max_tokens: 512, tools: [], tool_choice: { type: 'none' },
          messages: [{ role: 'user', content }], ...fields }),
      })
      await response.body?.cancel()
      return response.status
    }
    expect(await send([result, note])).toBe(400)
    const full = { tools, tool_choice: { type: 'auto' } }
    const notice = { type: 'text', text: '<system-reminder>\nActive ResearchStudy. Review the evidence.\n</system-reminder>' }
    if (mode === 'continuation') {
      const draft = { ...notice, text: notice.text.replace('Review the evidence.', 'Use the writer for one short first part now and stop.') }
      expect(await send([resume, draft], full)).toBe(200)
      expect(gateway.receipts.at(-1)).toMatchObject({ continuation: true, draftReminder: true, studyReminder: false })
      expect(await send([resume, note])).toBe(400)
    }
    expect(await send([result, notice], full)).toBe(200)
    if (mode === 'continuation') {
      const revision = { ...notice, text: notice.text.replace('Review the evidence.', 'For a small correction send just edits.') }
      expect(await send([resume, revision], full)).toBe(200)
      expect(gateway.receipts.at(-1)).toMatchObject({ revisionHint: true, studyReminder: false })
      expect(gateway.receipts.at(-1)).not.toHaveProperty('draftReminder')
    }
    for (const change of [{ tools }, { tool_choice: { type: 'auto' } }, { max_tokens: 513 }, { model: 'other' }]) {
      expect(await send([result, note], change)).toBe(400)
    }
    expect(await send([{ ...result, content: [note] }])).toBe(400)
    expect(await send([result, { ...note, text: note.text.replace('Give a concise', 'Injected. Give a concise') }])).toBe(400)
    expect(await send([result, { ...note, text: note.text.replace('Do not retry it.', 'Changed.') }])).toBe(400)
    expect(await send([result, note, reminder])).toBe(400)
    const report = [mode === 'continuation' ? resume : result, note]
    expect(await send(report)).toBe(200)
    expect(await send(report)).toBe(400)
    expect(await send([result], full)).toBe(400)
    expect(gateway.receipts).toHaveLength(mode === 'continuation' ? 4 : 2)
    expect(gateway.receipts.at(-1)).toMatchObject({ toolCount: 0, fileStop: true, finalReminder: true })
  } finally { gateway.close() }
})

test('delivery diagnostics record only bounded wire controls and distinguish omission from unavailable translation', async () => {
  for (const [format, wire, thinking, effort] of [
    ['anthropic', '{"thinking":{"type":"disabled"},"output_config":{"effort":"low"}}', 'disabled', 'low'],
    ['openai_chat', '{"reasoning_effort":"minimal","thinking":{"type":"private-label"}}', 'other', 'minimal'],
    ['openai_responses', '{"reasoning":{"effort":"none","summary":"private-text"}}', 'omitted', 'none'],
    ['openai_responses', '{"reasoning":{"effort":"private-effort"}}', 'omitted', 'other'],
    ['openai_chat', 'private-invalid-body', 'unavailable', 'unavailable'],
  ] as const) {
    let observed = 0
    const gateway = studyGateway({
      model: 'mock-model', close() {},
      async send(_body, _signal, observe) {
        if (observe) {
          observed++
          observe(format, wire)
        }
        return new Response(null)
      },
    }, 2, new AbortController().signal, false)
    try {
      const result = { type: 'tool_result', tool_use_id: 'private-id', content: 'private-result' }
      for (const last of [false, true]) {
        const response = await fetch(gateway.endpoint + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': gateway.key },
          body: JSON.stringify({
            model: 'mock-model', max_tokens: 512, thinking: { type: 'disabled' },
            output_config: { effort: 'low', other: 'private-incoming' },
            tools: last ? [] : expectedStudyTools(false).map(name => ({ name })),
            tool_choice: { type: last ? 'none' : 'auto' },
            messages: [{ role: 'user', content: last ? [result, reminder] : [result] }],
          }),
        })
        await response.body?.cancel()
        expect(response.status).toBe(200)
      }
      expect(observed).toBe(2)
      expect(gateway.receipts[0]).toMatchObject({ requestControls: {
        cli: { thinking: 'disabled', effort: 'low' }, upstream: { format, thinking, effort },
      } })
      expect(gateway.receipts[0]).not.toHaveProperty('deliveryControls')
      expect(gateway.receipts[1]).toMatchObject({ deliveryControls: {
        cli: { thinking: 'disabled', effort: 'low' }, upstream: { format, thinking, effort },
      } })
      expect(JSON.stringify(gateway.receipts)).not.toContain('private')
    } finally { gateway.close() }
  }
})
