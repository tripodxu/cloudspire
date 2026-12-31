import { expect, test } from 'bun:test'
import { studyScopeReply } from './studyScope'

const id = 'a'.repeat(24)
const step = (key: string, value: object, failed = false) => ({
  type: 'tool_result', tool_use_id: 'toolu_study_' + key, content: JSON.stringify(value), is_error: failed,
})
const reply = (...content: ReturnType<typeof step>[]) =>
  studyScopeReply({ messages: content.map(block => ({ role: 'user', content: [block] })) }, 'profiles.csv')

test('the scope retry requires one complete original and an actual selection error on the wire', () => {
  const inventory = (complete: boolean) => step('inventory', { receipts: [{ id, tool: 'Read', usable: true, complete }] })
  const refusal = { status: 'revise', issues: [{ advice: 'Use series.where' }] }
  expect(reply(inventory(false), step('mixed', refusal))).toMatchObject({ stopReason: 'end_turn' })
  expect(reply(inventory(true), step('mixed', refusal, true))).toMatchObject({ stopReason: 'end_turn' })
  expect(reply(inventory(true), step('mixed', { status: 'computed' }))).toMatchObject({ stopReason: 'end_turn' })
  expect(reply(inventory(true), step('mixed', refusal))).toMatchObject({
    stopReason: 'tool_use', content: [{ name: 'ResearchStudy', input: {
      source: id, series: { where: [{ column: 'station', equals: '01' }, { column: 'level', equals: '850' }] },
    } }],
  })
})

test('only a reusable basis and a matching reviewed delta can produce the scoped answer', () => {
  const selected = step('selected', { status: 'computed', id, statistics: { change: {
    status: 'computed', from: { row: 4 }, to: { row: 9, utc: '2024-04-02T00:00Z', value: 8 }, delta: 6.25,
  } } })
  const resume = 'b'.repeat(24)
  const repair = (link: string) => step('reuse', {
    status: 'revise', issues: [{ code: 'dependent' }], repair: { id: resume, reuse: [{ id: 'profile', link }] },
  })
  expect(reply(selected, repair('check'))).toMatchObject({ stopReason: 'end_turn' })
  expect(reply(selected, repair('basis'))).toMatchObject({ content: [
    { input: { action: 'review', resume, assessments: [{ reuse: 'basis', verdict: 'inconclusive' }] } },
  ] })
  const review = (source: string, value: number) => step('qualified', {
    status: 'partial', assessments: [{ verdict: 'inconclusive', links: [{ id: source, value, metric: 'change.delta' }] }],
  })
  for (const mismatch of [review(id, -3.5), review(resume, 6.25)]) {
    expect(reply(selected, mismatch)).toMatchObject({ content: [{ text: 'No verified result' }] })
  }
  expect(reply(selected, review(id, 6.25))).toMatchObject({ content: [{ text: expect.stringMatching(/6\.25.*4 和 9/) }] })
})
