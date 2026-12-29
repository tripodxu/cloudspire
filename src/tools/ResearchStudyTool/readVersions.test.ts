import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { fileStep } from './fileStep.js'
import { collectStudyReceipts } from './receipts.js'
import { studySources } from './sources.js'
import { runStudyAction } from './study.js'

const filePath = '/work/analysis.py'
const content = 'from model import estimate\nscore = estimate()\nprint(score)\n'
const tools = ['ResearchStudy', 'Read', 'Write', 'Bash'].map(name => ({ name }))

function session(save = true) {
  const messages: unknown[] = [{ uuid: 'request', type: 'user', message: { content: 'Check the analysis.' } }]
  const history = () => collectStudyReceipts(messages as Message[])
  function record(name: string, input: object, text: string, toolUseResult?: object) {
    const id = String(messages.length)
    messages.push({ uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
    return history().receipts.at(-1)?.id
  }
  function read(body = content, startLine = 1, totalLines = 4, overrides = {}) {
    const lines = body.split('\n')
    const file = { filePath, startLine, totalLines, numLines: lines.length, content: body, ...overrides }
    const text = lines.map((line, i) => String(startLine + i) + '\t' + line).join('\n')
    return record('Read', { file_path: filePath, offset: startLine, limit: lines.length }, text, { type: 'text', file })!
  }
  const run = () => record('Bash', { command: 'python3 ' + filePath }, 'score = 12',
    { interrupted: false, stdout: 'score = 12', stderr: '' })!
  const review = () => runStudyAction({ action: 'review', assessments: [
    { id: 'a', claim: 'No independent comparison.', verdict: 'blocked', limitation: 'A control is missing.' },
  ] }, messages as Message[])
  const next = () => fileStep(history(), tools, { remaining: 5, recovering: false, discardedWrite: false })
  const sources = () => studySources(history().receipts)
  record('ResearchStudy', { action: 'plan', purpose: 'analysis', deliverable: 'program', objectives: [
    { id: 'a', question: 'How large?', test: 'Compare results', alternative: 'Sampling error' },
  ] }, JSON.stringify({ action: 'plan', status: 'planned', objectives: ['a'] }))
  if (save) record('Write', { file_path: filePath, content }, 'File saved')
  return { read, run, record, review, next, sources }
}

test('a changed line or line count retires earlier readbacks and runs even if a later full read restores the text', () => {
  for (const [fragment, total] of [['score = revised()', 4], ['score = estimate()', 5]] as const) {
    const s = session()
    const original = s.read()
    const earlier = s.run()
    s.read(fragment, 2, total)
    const stale = s.run()
    expect(s.sources().get(original)?.superseded).toBe(true)
    expect(s.sources().get(earlier)?.programRead).toBeUndefined()
    expect(s.sources().get(stale)?.programRead).toBeUndefined()
    expect(s.review()).toMatchObject({ status: 'partial', readBack: 0 })
    expect(s.next()).toMatchObject({ blocked: true })
    s.read('score = estimate()', 2)
    expect(s.review().readBack).toBe(0)
    const restored = s.read()
    const fresh = s.run()
    expect(s.sources().get(earlier)?.programRead).toBeUndefined()
    expect(s.sources().get(stale)?.programRead).toBeUndefined()
    expect(s.sources().get(fresh)?.programRead).toBe(restored)
    expect(s.review().readBack).toBe(1)
  }
})

test('consistent ranges and unconfirmed metadata leave a checked file intact', () => {
  const s = session()
  const original = s.read()
  s.read('from model import estimate\nscore = estimate()', 0)
  s.read('print(score)\n', 3)
  s.read('wrong', 2, 6, { filePath: '/work/other.py' })
  s.read('wrong', 2, 6, { content: 'different from the visible line' })
  s.read('wrong', 2, 6, { startLine: 1 })
  s.read('wrong', 2, 6, { numLines: 2 })
  s.read('wrong', 2, 6, { truncatedByBytes: true })
  s.read('wrong', 2, 1)
  expect(s.next()?.blocked).not.toBe(true)
  const run = s.run()
  expect(s.sources().get(run)?.programRead).toBe(original)
  expect(s.review().readBack).toBe(1)
})

test('a newly shorter original file invalidates an old source even when Read returns only its range warning', () => {
  const s = session(false)
  const old = s.read()
  const file = { filePath, content: '', numLines: 0, totalLines: 2, startLine: 3 }
  s.record('Read', { file_path: filePath, offset: 3 },
    '<system-reminder>Warning: the file exists but is shorter than the provided offset (3). The file has 2 lines.</system-reminder>',
    { type: 'text', file })
  expect(s.sources().get(old)?.superseded).toBe(true)
})
