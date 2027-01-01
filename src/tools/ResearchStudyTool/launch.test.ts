import { expect, test } from 'bun:test'
import { openingLaunchGate, studyLaunchGate } from './launch.js'

test('plan dispatch waits for its receipt without enrolling other chats', async () => {
  const ordinary = openingLaunchGate()
  const shell = { command: 'node -e "console.log(1)"' }
  expect(await ordinary('PowerShell', shell)).toBeUndefined()
  await ordinary('ResearchStudy', { action: 'plan', purpose: 'design' })
  expect(await ordinary('Bash', shell)).toBeUndefined()
  const study = openingLaunchGate()
  await study('ResearchStudy', { action: 'plan', purpose: 'analysis' })
  expect(await study('Bash', { command: 'pwd' })).toBeUndefined()
  expect(await study('Bash', shell)).toContain('planning and execution records')
  expect(await ordinary('Bash', shell)).toBeUndefined()
})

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
  return { add, gate: () => studyLaunchGate(messages as Parameters<typeof studyLaunchGate>[0], 8) }
}

const command = 'python3 /study/compare.py /data/a.csv'

test('a program cannot run in the same response as a mutation, even with a newer Read in that response', async () => {
  for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
    const request = study().gate()!
    await request(tool, { file_path: '/study/compare.py', notebook_path: '/study/compare.ipynb' })
    await request('Read', { file_path: '/study/compare.py' })
    expect(await request('Bash', { command: 'pwd' })).toBeUndefined()
    expect(await request('Bash', { command })).toContain('Read')
    expect(await request('PowerShell', { command: 'python C:/study/compare.py' })).toContain('Read')
  }
  // A different response with no such write is unaffected.
  expect(await study().gate()!('Bash', { command })).toBeUndefined()
})

test('a poll must identify the launch and prove completion, polling does not consume program slots', async () => {
  const { add, gate } = study()
  add('Bash', { command }, 'moved to background', { backgroundTaskId: 'job' })
  const poll = (id: string, ready: boolean) => add('TaskOutput', { task_id: id }, '<output>\nresult\n</output>', {
    retrieval_status: ready ? 'success' : 'timeout',
    task: { task_type: 'local_bash', task_id: id, status: ready ? 'completed' : 'running', exitCode: 0, output: 'result' },
  })
  poll('other', true)
  for (let i = 0; i < 9; i++) poll('job', false)
  expect(await gate()!('Bash', { command: 'python -B /study/compare.py /data/a.csv' })).toContain('TaskOutput')
  expect(await gate()!('Bash', { command: command.replace('a.csv', 'b.csv') })).toBeUndefined()
  poll('job', true)
  expect(await gate()!('Bash', { command })).toBeUndefined()
})

test('an initial failure allows two repairs, then only a different input can run', async () => {
  const { add, gate } = study()
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(await gate()!('Bash', { command })).toBeUndefined()
    add('Bash', { command }, 'invalid observations', { interrupted: false, stderr: 'invalid observations' }, true)
  }
  const decide = gate()!
  expect(await decide('Bash', { command })).toContain('Two repairs')
  expect(await decide('Bash', { command: command.replace('a.csv', 'b.csv') })).toBeUndefined()
})

test('charge unregistered launches, but not ordinary shell inspection, and share the remaining slot', async () => {
  const { add, gate } = study()
  for (let i = 0; i < 7; i++) add('Bash', { command: command + ' ' + i }, 'completed', { interrupted: false, stdout: 'completed' })
  const take = gate()!
  expect(await take('Bash', { command: 'pwd' })).toBeUndefined()
  expect(await take('Bash', { command })).toBeUndefined()
  expect(await take('Bash', { command: 'Rscript /study/other.R /data/held.csv' })).toContain('run limit')
  expect(study('design').gate()).toBeUndefined()
})

test('unattributable execution cannot bypass the research ledger or a missing isolation boundary', async () => {
  const { gate } = study()
  const decide = gate()!
  expect(await decide('Bash', { command: 'pwd' })).toBeUndefined()
  if (process.platform === 'win32') {
    expect(await decide('PowerShell', { command: 'Get-Location' })).toBeUndefined()
    expect(await decide('PowerShell', { command: '(Get-Location).Path' })).toBeUndefined()
  }
  for (const [tool, text] of [
    ['Bash', 'python3 -c "print(1)"'],
    ['Bash', 'python3 run.py observations.csv'],
    ['Bash', 'cd /study && python3 /study/check.py'],
    ['PowerShell', 'python -c "print(1)"'],
    ['PowerShell', './untested.ps1'],
    ['PowerShell', '(Get-Location).ToString()'],
    ['PowerShell', '(Get-Location; Get-Date).Day'],
    ['PowerShell', '(Start-Process).Name'],
  ] as const) {
    expect(await decide(tool, { command: text })).toContain('absolute script path')
  }
  // Refusals and read-only inventory consume no program slot.
  expect(await decide('Bash', { command })).toBeUndefined()
})

test('a generated program requires a current read and actual isolation even after permission edits', async () => {
  const { add, gate } = study()
  const filePath = 'C:\\study\\check.py'
  const request = { command: 'python C:/study/check.py C:/data.csv' }
  add('Write', { file_path: filePath, content: 'print(1)' }, 'done')
  expect(await gate()!('PowerShell', request)).toContain('Read')
  add('Read', { file_path: filePath }, '1\tprint(1)', { type: 'text',
    file: { filePath, startLine: 1, numLines: 1, totalLines: 1, content: 'print(1)' } })
  expect(await gate()!('PowerShell', request)).toContain('isolated')
  add('Edit', { file_path: filePath, old_string: '1', new_string: '2' }, 'changed')
  expect(await gate()!('PowerShell', request)).toContain('Read')
})
