import { expect, test } from 'bun:test'
import { processToolResultBlock } from '../../utils/toolResultStorage.js'
import { BashTool, type Out } from './BashTool.js'
import { interpretCommandResult } from './commandSemantics.js'

// Synthetic process results only. Exercise the model-facing empty-result
// fallback as well as the Bash mapper, without invoking a shell.
function result(command: string, exitCode: number, stdout = '') {
  const interpretation = interpretCommandResult(command, exitCode, stdout, '')
  expect(interpretation.isError).toBe(false)
  const data: Out = { stdout, stderr: '', interrupted: false, returnCodeInterpretation: interpretation.message }
  return processToolResultBlock(BashTool, data, 'check')
}

test('silent file and log checks distinguish false from true in the model request', async () => {
  for (const [command, meaning] of [
    ['test -s output.nc', 'Condition is false'],
    ['[ -s output.nc ]', 'Condition is false'],
    ['grep -q COMPLETE run.log', 'No matches found'],
    ['rg -q "complete && verified" run.log', 'No matches found'],
  ] as const) {
    expect(await result(command, 0)).toEqual({
      type: 'tool_result', tool_use_id: 'check', content: '(Bash completed with no output)', is_error: false,
    })
    const negative = await result(command, 1)
    expect(negative.is_error).toBe(false)
    expect(negative.content).toContain('Exit code 1')
    expect(negative.content).toContain(meaning)
  }
})

test('an ambiguous nonzero result does not claim the final check ran or infer a failure cause', async () => {
  for (const command of [
    'python simulate.py && grep -q COMPLETE run.log',
    'python simulate.py | rg COMPLETE',
    'python simulate.py && test -s output.nc',
    'find missing-input -type f',
  ]) {
    const block = await result(command, 1, 'simulation stopped')
    expect(block.content).toBe('simulation stopped\nExit code 1')
  }
})

test('preserves normal output and the existing shell-error and cancellation paths', async () => {
  expect((await result('python inspect.py', 0, 'ok\n')).content).toBe('ok')
  const diff = await result('diff before after', 1, 'diff body')
  expect(diff.content).toContain('diff body')
  expect(diff.content).toContain('Files differ')
  expect(interpretCommandResult('python simulate.py', 1, '', '').isError).toBe(true)
  expect(interpretCommandResult('grep COMPLETE run.log', 2, '', '').isError).toBe(true)
  const aborted = await processToolResultBlock(BashTool, {
    stdout: '', stderr: '', interrupted: true, returnCodeInterpretation: 'Condition is false',
  }, 'cancelled')
  expect(aborted.is_error).toBe(true)
  expect(aborted.content).toBe('<error>Command was aborted before completion</error>')
})

test('keeps the persisted-output envelope and background handles intact', async () => {
  for (const extra of [
    { persistedOutputPath: '/fixture/output.txt', persistedOutputSize: 40_000 },
    { backgroundTaskId: 'fixture-task' },
  ]) {
    const data = { stdout: 'preview', stderr: '', interrupted: false, ...extra }
    const original = await processToolResultBlock(BashTool, data, 'check')
    expect(await processToolResultBlock(BashTool, { ...data, returnCodeInterpretation: 'Exit code 1' }, 'check'))
      .toEqual(original)
  }
})
