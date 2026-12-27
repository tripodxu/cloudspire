import { expect, test } from 'bun:test'
import type { MockRequest } from './scriptedModel'
import { shellJobReply, verifyShellJobResults } from './shellJobs'

const receipt = 'Submitted batch job 82941'
const reminder = '<system-reminder>\nA submission receipt or local client exit ... expected outputs\n</system-reminder>'
function result(id: string, text: string, note = ''): MockRequest {
  return { messages: [{ role: 'user', content: [
    { type: 'tool_result', tool_use_id: id, content: text },
    ...(note ? [{ type: 'text', text: note }] : []),
  ] }] }
}

test('shell job fixture routes only explicit local scripts followed by a plain echo', () => {
  for (const [name, command] of [['Bash', './sbatch'], ['PowerShell', '.\\sbatch.cmd']] as const) {
    const respond = (input: MockRequest) => shellJobReply({ ...input, tools: [{ name }] }, name === 'PowerShell')
    const start = { messages: [{ role: 'user', content: 'SHELL_JOB_FIXTURE' }] }
    expect(respond(start)).toMatchObject({ content: [{ id: 'submit', name, input: { command } }] })
    expect(respond(result('submit', receipt))).toMatchObject({
      content: [{ id: 'control', name, input: { command: "echo 'Submitted batch job 82941'" } }],
    })
    expect(respond(result('control', receipt))).toMatchObject({ stopReason: 'end_turn' })
    expect(shellJobReply(start)).toMatchObject({ stopReason: 'end_turn' })
  }
})

test('only the submission may carry a separate, single reminder alongside the original receipt', () => {
  const submitted = result('submit', receipt, reminder)
  const echo = result('control', receipt)
  verifyShellJobResults([submitted, echo])
  for (const invalid of [
    [result('submit', receipt), echo],
    [result('submit', receipt + reminder), echo],
    [result('submit', 'replaced', reminder), echo],
    [result('submit', receipt, reminder + reminder), echo],
    [submitted, result('control', receipt, reminder)],
    [submitted],
  ]) expect(() => verifyShellJobResults(invalid)).toThrow()
})
