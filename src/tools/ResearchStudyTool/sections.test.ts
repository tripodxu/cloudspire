import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { collectStudyReceipts } from './receipts.js'
import { currentDrafts } from './sections.js'
import { runStudyAction, studyInput } from './study.js'
import type { Message } from '../../types/message.js'

const target = resolve('study', 'paper.md')
const first = { action: 'stage', file_path: target, text: 'Private working text  \r\n' }
const plan = { action: 'plan', purpose: 'design', objectives: [
  { id: 'a', question: 'Is the test general?', test: 'Repeat at a remote site', alternative: 'A site effect' },
] }

function turn() {
  const rows: Message[] = [{ type: 'user', uuid: 'main', message: { content: 'Run the study.' } } as unknown as Message]
  const add = (input: object, result: object, name = 'ResearchStudy', failed = false) => {
    const id = 'call_' + rows.length
    rows.push({ type: 'assistant', uuid: id, message: { content: [{ type: 'tool_use', id, name, input }] } } as unknown as Message)
    rows.push({ type: 'user', uuid: id + '_end', sourceToolAssistantUUID: id, toolUseResult: result,
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(result), is_error: failed }] },
    } as unknown as Message)
  }
  const run = (input: object) => {
    const result = runStudyAction(studyInput.parse(input), rows)
    add(input, result)
    return result
  }
  const drafts = () => currentDrafts(collectStudyReceipts(rows), 2)
  return { rows, add, run, drafts }
}

test('a staged section is never a file, computation, evidence link or completed paper', () => {
  const s = turn()
  expect(runStudyAction(studyInput.parse(first), s.rows)).toMatchObject({ status: 'revise' })
  s.run(plan)
  const one = s.run(first)
  expect(one).toMatchObject({ status: 'staged', saved: false, bytes: Buffer.byteLength(first.text), parts: 1 })
  expect(JSON.stringify(one)).not.toContain('Private')
  expect(JSON.stringify(one)).not.toContain(target)
  expect(s.run(first)).toMatchObject({ status: 'revise' })
  const two = s.run({ ...first, after: one.id, text: '第二段\n' })
  expect(two).toMatchObject({ status: 'staged', saved: false, parts: 2 })
  expect(s.run({ ...first, after: one.id })).toMatchObject({ status: 'revise' })
  expect(s.run({ ...first, after: two.id, file_path: target + '.txt' })).toMatchObject({ status: 'revise' })
  expect(s.drafts().get(target)?.content).toBe(first.text + '第二段\n')
  expect(s.run({ action: 'inspect' })).toMatchObject({ receipts: [], drafts: [{ id: two.id, parts: 2 }] })
  expect(s.run({ action: 'review', assessments: [
    { id: 'a', verdict: 'inconclusive', claim: 'No held-out data.', basis: { id: two.id, quote: 'Private working text' },
      limitation: 'Obtain independent data.' },
  ] })).toMatchObject({ status: 'revise' })
  s.add({ file_path: target }, { type: 'create' }, 'Write', true)
  expect(s.drafts().size).toBe(1)
  s.add({ file_path: target }, { type: 'create' }, 'Write')
  expect(s.drafts().size).toBe(0)
})

test('only intact, sequential, current-turn acknowledgments are recoverable', () => {
  const s = turn()
  s.run(plan)
  const firstReceipt = s.run(first)
  const two = { ...first, text: 'Next section', after: firstReceipt.id }
  s.run(two)
  const original = structuredClone(s.rows)
  expect(s.drafts().get(target)?.parts).toBe(2)
  const history = collectStudyReceipts(s.rows)
  expect(currentDrafts({ ...history, truncated: true }, 2).size).toBe(0)
  expect(currentDrafts({ ...history, available: false }, 2).size).toBe(0)
  expect(currentDrafts(collectStudyReceipts(s.rows, 'subagent'), 2).size).toBe(0)
  s.rows[0] = { ...s.rows[0]!, uuid: 'another-turn' } as unknown as Message
  expect(s.drafts().size).toBe(0)
  s.rows.splice(0, s.rows.length, ...original)
  const replaced = structuredClone(history)
  replaced.checkpoints[1]!.input = { ...first, text: 'Forged contents' }
  expect(currentDrafts(replaced, 2).size).toBe(0)
  const parallel = structuredClone(history)
  parallel.checkpoints[2]!.started = parallel.checkpoints[1]!.started
  expect(currentDrafts(parallel, 2).get(target)?.parts).toBe(1)
  s.rows.push({ type: 'system', subtype: 'compact_boundary' } as unknown as Message)
  expect(s.drafts().size).toBe(0)
})

test('names and counts are bounded and the target must be explicit', () => {
  const s = turn()
  s.run(plan)
  for (const file_path of ['', 'relative.txt', target + '\n', target + '\0']) {
    expect(studyInput.safeParse({ ...first, file_path }).success).toBe(false)
  }
  expect(s.run({ ...first, text: '雨'.repeat(3000) })).toMatchObject({ status: 'revise' })
  for (let i = 0; i < 12; i++) expect(s.run({ ...first, file_path: target + i }).status).toBe('staged')
  expect(s.run(first)).toMatchObject({ status: 'revise' })
})
