import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { studyBudget, withStudyReminder } from './progress.js'

const user = { type: 'user', uuid: 'start', message: { content: 'Where is the signal?' } }
const pair = (id: string, tool: string, input: object, text: string) => [
  { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', id, name: tool, input }] } },
  { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } },
]
const planned = pair('p', 'ResearchStudy', { action: 'plan', purpose: 'analysis',
  objectives: [{ id: 'a', question: 'private problem', test: 'cross-validation', alternative: 'unknown' }] },
JSON.stringify({ action: 'plan', status: 'planned', objectives: ['a'] }))
const read = pair('r', 'Read', { file_path: 'private' }, '1\tprivate instrument log')
const active = [user, ...planned, ...read] as Message[]
const tools = [{ name: 'ResearchStudy' }]

test('the last two bounded requests preserve a review and answer even after a partial review', () => {
  const done = [...active, ...pair('v', 'ResearchStudy', { action: 'review' }, JSON.stringify({
    action: 'review', status: 'partial',
  }))] as Message[]
  const reminder = (rows: Message[], left: number) => JSON.stringify(withStudyReminder(rows, tools, undefined, left).at(-1))
  expect(reminder(active, 2)).toContain('last opportunity')
  expect(reminder(active, 1)).toContain('final answer')
  expect(reminder(done, 1)).toContain('final answer')
  expect(reminder(done, 1)).not.toContain('separate calls')
  expect(reminder(done, 1)).toContain('without tools')
  expect(withStudyReminder(done, tools, undefined, 4)).toBe(done)
  const plain = [user] as Message[]
  expect(withStudyReminder(plain, tools, undefined, 1)).toBe(plain)
})

test('ordinary chats, historical plans, restricted toolsets, subagents and forged plans keep their exact input array', () => {
  const normal = [user, ...read] as Message[]
  const followup = [...active, { ...user, uuid: 'second' }, ...pair('f', 'Read', {}, 'example')] as Message[]
  const invalid = [user, ...pair('r', 'Bash', { command: 'x' }, '{"action":"plan","status":"planned"}')] as Message[]
  for (const rows of [normal, followup, invalid]) expect(withStudyReminder(rows, tools)).toBe(rows)
  expect(withStudyReminder(active, [])).toBe(active)
  expect(withStudyReminder(active, tools, 'child')).toBe(active)
})

test('only receipt metadata reaches the temporary reminder, including a real turn cap when present', () => {
  const before = JSON.stringify(active)
  const result = withStudyReminder(active, tools, undefined, 2)
  expect(result).toHaveLength(active.length + 1)
  expect(result.at(-1)).toMatchObject({ type: 'user', isMeta: true })
  const last = JSON.stringify(result.at(-1))
  expect(last).not.toContain('private')
  expect(last).toMatch(/[0-9a-f]{24}/)
  expect(last).toContain('review')
  expect(last).toContain('2')
  expect(JSON.stringify(active)).toEqual(before)
  expect(JSON.stringify(withStudyReminder(active, tools, undefined, 1).at(-1))).toContain('final')
})

test('a repair ticket asks for just the faulty rows, without echoing identifiers or untrusted advice', () => {
  const progress = [...active, ...pair('v', 'ResearchStudy', { action: 'review' }, JSON.stringify({
    action: 'review', status: 'revise', repair: { id: 'f'.repeat(24), keep: ['secret'], replace: ['untrusted'], next: 'private' },
  }))] as Message[]
  const note = (n: number) => JSON.stringify(withStudyReminder(progress, tools, undefined, n).at(-1))
  expect(note(2)).toContain('resume')
  expect(note(2)).not.toContain('Review all objectives')
  expect(note(4)).toContain('repair.id')
  expect(note(4)).not.toMatch(/private|secret|untrusted|ffffffffff/)
  expect(note(1)).toContain('without tools')
  expect(note(1)).not.toContain('repair.id')
})

test('successive failed reviews spend the next request on a qualified answer or a specific fix', () => {
  const revise = (id: string) => pair(id, 'ResearchStudy', { action: 'review' }, JSON.stringify({
    action: 'review', status: 'revise', issues: [{ code: 'execution', advice: 'private wording should stay out' }],
  }))
  const progress = [...active, ...revise('1'), ...revise('2')] as Message[]
  const reminder = (rows: Message[], remaining?: number) =>
    JSON.stringify(withStudyReminder(rows, tools, undefined, remaining).at(-1))
  expect(reminder(progress)).toContain('Do not repeat the same review')
  expect(reminder(progress, 2)).toContain('inconclusive')
  expect(reminder(progress, 2)).not.toContain('private wording')
  expect(reminder(progress, 1)).toContain('final answer')
  expect(reminder(progress, 1)).not.toContain('Call review')
  expect(reminder([...progress, ...pair('new', 'Read', { file_path: 'fresh' }, '1\tnew result')] as Message[]))
    .not.toContain('Do not repeat the same review')
})

test('a completed study can use its remaining delivery slot after a recovery reuses a turn', () => {
  const done = [...active, ...pair('v', 'ResearchStudy', { action: 'review' }, JSON.stringify({
    action: 'review', status: 'reviewed',
  }))] as Message[]
  const next = studyBudget(4)
  expect(withStudyReminder(done, tools, undefined, next(1))).toBe(done)
  expect(withStudyReminder(done, tools, undefined, next(2))).toBe(done)
  expect(withStudyReminder(done, tools, undefined, next(2))).toBe(done)
  expect(JSON.stringify(withStudyReminder(done, tools, undefined, next(3)).at(-1))).toContain('final answer')
  expect(studyBudget(undefined)(1)).toBeUndefined()
  expect(studyBudget(4)(4)).toBe(1)
})

test('remediation is temporary and a completed or explicitly limited review ends reminders', () => {
  for (const status of ['revise', 'partial', 'reviewed']) {
    const rows = [...active, ...pair('v', 'ResearchStudy', { action: 'review' }, JSON.stringify({ action: 'review', status }))] as Message[]
    const result = withStudyReminder(rows, tools)
    if (status === 'revise') expect(JSON.stringify(result.at(-1))).toContain('repair')
    else expect(result).toBe(rows)
  }
})
