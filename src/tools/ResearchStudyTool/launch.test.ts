import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { studyLaunchGate } from './launch.js'

function study(purpose = 'analysis') {
  const messages: unknown[] = [{ uuid: 'start', type: 'user', message: { content: 'Compare the forecasts.' } }]
  function add(name: string, input: object, content: string, toolUseResult?: object, failed = false) {
    const id = String(messages.length)
    messages.push(
      { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult, message: {
        content: [{ type: 'tool_result', tool_use_id: id, content, is_error: failed }],
      } },
    )
  }
  add('ResearchStudy', { action: 'plan', purpose, objectives: [
    { id: 'one', question: 'Which forecast?', alternative: 'Sampling effect', test: 'Recalculate held-out errors' },
  ] }, JSON.stringify({ action: 'plan', status: 'planned', objectives: ['one'] }))
  return { add, gate: () => studyLaunchGate(messages as Message[], 8) }
}

const command = 'python3 /study/compare.py /data/a.csv'

test('a poll must identify the launch and prove completion, polling does not consume program slots', () => {
  const { add, gate } = study()
  add('Bash', { command }, 'moved to background', { backgroundTaskId: 'job' })
  const poll = (id: string, ready: boolean) => add('TaskOutput', { task_id: id }, '<output>\nresult\n</output>', {
    retrieval_status: ready ? 'success' : 'timeout',
    task: { task_type: 'local_bash', task_id: id, status: ready ? 'completed' : 'running', exitCode: 0, output: 'result' },
  })
  poll('other', true)
  for (let i = 0; i < 9; i++) poll('job', false)
  expect(gate()!('Bash', { command: 'python -B /study/compare.py /data/a.csv' })).toContain('TaskOutput')
  expect(gate()!('Bash', { command: command.replace('a.csv', 'b.csv') })).toBeUndefined()
  poll('job', true)
  expect(gate()!('Bash', { command })).toBeUndefined()
})

test('charge unregistered launches, but not ordinary shell inspection, and share the remaining slot', () => {
  const { add, gate } = study()
  for (let i = 0; i < 7; i++) add('Bash', { command: command + ' ' + i }, 'completed', { interrupted: false, stdout: 'completed' })
  const take = gate()!
  expect(take('Bash', { command: 'pwd' })).toBeUndefined()
  expect(take('Bash', { command })).toBeUndefined()
  expect(take('Bash', { command: 'Rscript /study/other.R /data/held.csv' })).toContain('run limit')
  expect(study('design').gate()).toBeUndefined()
})

test('a generated program requires a current read and actual isolation even after permission edits', () => {
  const { add, gate } = study()
  const filePath = 'C:\\study\\check.py'
  const request = { command: 'python C:/study/check.py C:/data.csv' }
  add('Write', { file_path: filePath, content: 'print(1)' }, 'done')
  expect(gate()!('PowerShell', request)).toContain('Read')
  add('Read', { file_path: filePath }, '1\tprint(1)', { type: 'text',
    file: { filePath, startLine: 1, numLines: 1, totalLines: 1, content: 'print(1)' } })
  expect(gate()!('PowerShell', request)).toContain('isolated')
  add('Edit', { file_path: filePath, old_string: '1', new_string: '2' }, 'changed')
  expect(gate()!('PowerShell', request)).toContain('Read')
})
