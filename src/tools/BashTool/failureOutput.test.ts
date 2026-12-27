import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolUseContext } from '../../Tool.js'
import { asAgentId } from '../../types/ids.js'
import * as shell from '../../utils/Shell.js'
import { ShellError } from '../../utils/errors.js'
import * as fsOperations from '../../utils/fsOperations.js'
import { SandboxManager } from '../../utils/sandbox/sandbox-adapter.js'
import { getMaxOutputLength } from '../../utils/shell/outputLimits.js'
import { TaskOutput } from '../../utils/task/TaskOutput.js'
import * as disk from '../../utils/task/diskOutput.js'
import { formatError } from '../../utils/toolErrors.js'
import { BashTool } from './BashTool.js'

let dir: string
let output: TaskOutput
const restore: (() => void)[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bash-failure-'))
  const path = spyOn(disk, 'getTaskOutputPath').mockReturnValue(join(dir, 'fixture.output'))
  const enabled = spyOn(SandboxManager, 'isSandboxingEnabled').mockReturnValue(false)
  restore.push(() => path.mockRestore(), () => enabled.mockRestore())
  output = new TaskOutput('fixture', null, true)
})

afterEach(async () => {
  for (const reset of restore.splice(0).reverse()) reset()
  output.clear()
  await rm(dir, { recursive: true, force: true })
})

async function invoke(
  text: string, beforeRead?: () => Promise<void>, code = 7, command = 'fixture',
  interrupted = false, stderr = '',
) {
  await writeFile(output.path, text)
  const stdout = await output.getStdout()
  if (beforeRead) await beforeRead()
  // No subprocess: use the same file/head metadata as ShellCommand on exit.
  const exec = spyOn(shell, 'exec').mockResolvedValue({
    status: 'completed', taskOutput: output, background: () => false, cleanup() {}, kill() {},
    result: Promise.resolve({
      code, interrupted, stdout, stderr,
      ...(!output.outputFileRedundant && {
        outputTaskId: output.taskId, outputFilePath: output.path, outputFileSize: output.outputFileSize,
      }),
    }),
  })
  const context: Partial<ToolUseContext> = {
    abortController: new AbortController(), agentId: asAgentId('fixture'), setAppState() {},
  }
  try {
    return await BashTool.call({ command }, context as ToolUseContext)
  } finally {
    const calls = exec.mock.calls.length
    exec.mockRestore()
    expect(calls).toBe(1)
  }
}

async function failure(text: string, beforeRead?: () => Promise<void>, code = 7, interrupted = false, stderr = '') {
  const error = await invoke(text, beforeRead, code, 'fixture', interrupted, stderr).catch(e => e)
  expect(error).toBeInstanceOf(ShellError)
  return formatError(error)
}

test('a long failed foreground run reports its exit and final diagnostic, without the middle or task path', async () => {
  const text = 'initializing\n' + 'x'.repeat(getMaxOutputLength()) + 'private middle' +
    'y'.repeat(8192) + '\n数据不完整 🌧\nTraceback: missing final interval\n'
  const sent = await failure(text)
  expect(sent).toStartWith('Exit code 7\ninitializing')
  expect(sent).toContain('数据不完整 🌧\nTraceback: missing final interval')
  expect(sent).toMatch(/truncated/i)
  expect(sent).not.toContain('private middle')
  expect(sent).not.toContain(dir)
  expect(sent.length).toBeLessThan(10_000)
})

test('a missing output cannot replace the original failure with a file error', async () => {
  const sent = await failure('x'.repeat(getMaxOutputLength() + 100), () => rm(output.path))
  expect(sent).toStartWith('Exit code 7')
  expect(sent).toMatch(/tail unavailable/i)
  expect(sent).not.toContain(dir)
})

test('a short failed foreground run still reports precisely its own output', async () => {
  expect(await failure('mesh unavailable')).toBe('Exit code 7\nmesh unavailable')
})

test('remote launcher exit codes preserve diagnostics without guessing a cause or duplicating the merged stream', async () => {
  for (const code of [137, 143]) {
    const text = 'x'.repeat(getMaxOutputLength() + 100) + '\nworker stopped before writing output'
    const message = await failure(text, undefined, code)
    expect(message).toStartWith('Exit code ' + code)
    expect(message).toEndWith('worker stopped before writing output')
    expect(message).not.toMatch(/interrupt|timed out|out of memory/i)
  }
  const actualTimeout = await failure('partial results', undefined, 143, false, 'Command timed out after 5s')
  expect(actualTimeout).toBe('Exit code 143\nCommand timed out after 5s\npartial results')
  expect(await failure('same output', undefined, 1, false, 'same output')).toBe('Exit code 1\nsame output')
})

test('a changed output and an unreadable tail never replace the exit result or expose paths', async () => {
  const text = 'x'.repeat(getMaxOutputLength() + 100)
  const read = spyOn(fsOperations, 'tailFile').mockRejectedValue(new Error(output.path))
  restore.push(() => read.mockRestore())
  const changed = await failure(text, async () => {
    await writeFile(output.path, 'replacement'.padEnd(text.length, 'y'))
    const changedAt = new Date(Date.now() + 5000)
    await utimes(output.path, changedAt, changedAt)
  })
  expect(changed).toContain('tail unavailable')
  expect(read).not.toHaveBeenCalled()
  const failed = await failure(text)
  expect(read).toHaveBeenCalledTimes(1)
  expect(failed).toStartWith('Exit code 7')
  expect(failed).toContain('tail unavailable')
  expect(failed).not.toContain(dir)
})

test('successful commands, false checks and interruptions never request a failure preview', async () => {
  const read = spyOn(output, 'failurePreview')
  restore.push(() => read.mockRestore())
  const text = 'x'.repeat(getMaxOutputLength() + 100)
  // Remove the fixture before the normal success path can persist a copy.
  const removeOutput = () => rm(output.path)
  expect((await invoke(text, removeOutput, 0)).data.stdout).toContain('xxx')
  const negative = await invoke(text, removeOutput, 1, 'test -s output.nc')
  expect(negative.data.returnCodeInterpretation).toContain('Condition is false')
  expect(await failure(text, undefined, 137, true)).toContain('interrupted by user')
  expect(read).not.toHaveBeenCalled()
})
