import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { withStudyReminder } from './progress.js'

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

test('remediation is temporary and a completed or explicitly limited review ends reminders', () => {
  for (const status of ['revise', 'partial', 'reviewed']) {
    const rows = [...active, ...pair('v', 'ResearchStudy', { action: 'review' }, JSON.stringify({ action: 'review', status }))] as Message[]
    const result = withStudyReminder(rows, tools)
    if (status === 'revise') expect(JSON.stringify(result.at(-1))).toContain('repair')
    else expect(result).toBe(rows)
  }
})
