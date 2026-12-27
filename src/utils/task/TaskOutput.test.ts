import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as fsOperations from '../fsOperations.js'
import { getMaxOutputLength } from '../shell/outputLimits.js'
import { TaskOutput } from './TaskOutput.js'
import { writeTaskOutput } from './diskOutput.js'

const outputs: TaskOutput[] = []

function createOutput(...args: ConstructorParameters<typeof TaskOutput>) {
  const output = new TaskOutput(...args)
  outputs.push(output)
  return output
}

afterEach(async () => {
  mock.restore()
  for (const output of outputs.splice(0)) {
    await output.flush()
    output.clear()
    await output.deleteOutputFile()
  }
})

test('pipe progress keeps the last 5/100 lines and the original counts across spill', async () => {
  const progress = mock(() => {})
  const output = createOutput('pipe-progress', progress, false, 50)
  const lines = Array.from({ length: 120 }, (_, i) => '进度' + i)
  const first = '\n' + lines.slice(0, 10).join('\n')
  const second = '\n' + lines.slice(10).join('\n')
  output.writeStdout(first)
  expect(output.isOverflowed).toBe(false)
  expect(await output.getStdout()).toBe(first)
  output.writeStdout(second)
  expect(output.isOverflowed).toBe(true)
  expect(progress).toHaveBeenLastCalledWith(
    lines.slice(-5).join('\n'), lines.slice(-100).join('\n'),
    120, first.length + second.length, false,
  )
  output.writeStderr('\nlast')
  const recent = [...lines, 'last']
  expect(progress).toHaveBeenLastCalledWith(
    recent.slice(-5).join('\n'), recent.slice(-100).join('\n'),
    121, first.length + second.length + 5, true,
  )
  await output.flush()
  expect(readFileSync(output.path, 'utf8')).toBe(first + second + '[stderr] \nlast')
})

test('backgrounding without progress retains the five-line preview and full disk output', async () => {
  const output = createOutput('pipe-background', null)
  const lines = Array.from({ length: 150 }, (_, i) => 'line-' + i)
  const stdout = '\n' + lines.join('\n')
  output.writeStdout(stdout)
  output.writeStderr('warning')
  expect(output.getStderr()).toBe('warning')
  output.spillToDisk()
  output.spillToDisk()
  output.writeStdout('\ntail')
  await output.flush()
  expect(output.getStderr()).toBe('')
  expect(readFileSync(output.path, 'utf8')).toBe(stdout + '[stderr] warning\ntail')
  expect(output.totalLines).toBe(151)
  expect(output.totalBytes).toBe(stdout.length + 12)
  expect(await output.getStdout()).toBe(
    lines.slice(-4).join('\n') + '\ntail\nOutput truncated (1KB total). Full output saved to: ' + output.path,
  )
})

test('a single long line spills with a notice and no fabricated preview', async () => {
  const output = createOutput('pipe-long-line', null, false, 4)
  output.writeStdout('🦊🦊')
  expect(output.isOverflowed).toBe(false)
  output.writeStderr('!')
  await output.flush()
  expect(await output.getStdout()).toBe('Output truncated (0KB total). Full output saved to: ' + output.path)
  expect(readFileSync(output.path, 'utf8')).toBe('🦊🦊[stderr] !')
})

test('file mode preserves the size and only marks a complete read redundant', async () => {
  const output = createOutput('file-head', null, true)
  const limit = getMaxOutputLength()
  await writeTaskOutput(output.taskId, 'x'.repeat(limit + 50))
  expect((await output.getStdout()).length).toBe(limit)
  expect(output.outputFileSize).toBe(limit + 50)
  expect(output.outputFileRedundant).toBe(false)
  await writeTaskOutput(output.taskId, 'ok')
  expect(await output.getStdout()).toBe('ok')
  expect(output.outputFileRedundant).toBe(true)
})

test('failed output reuses a matching progress sample but refreshes a stale one once', async () => {
  const output = createOutput('file-error-cache', mock(() => {}), true)
  const text = 'x'.repeat(getMaxOutputLength()) + 'cached diagnostic'
  await writeTaskOutput(output.taskId, text)
  const clock = spyOn(globalThis, 'setInterval')
  const read = spyOn(fsOperations, 'tailFile')
    .mockResolvedValueOnce({ content: 'cached diagnostic', bytesRead: 17, bytesTotal: text.length })
  TaskOutput.startPolling(output.taskId)
  const tick = clock.mock.calls.at(-1)![0] as () => void
  tick()
  await Promise.resolve()
  expect(await output.failurePreview(await output.getStdout())).toEndWith('cached diagnostic')
  expect(read).toHaveBeenCalledTimes(1)
  await writeTaskOutput(output.taskId, text + '\nnew diagnostic')
  expect(await output.failurePreview(await output.getStdout())).toEndWith('new diagnostic')
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[1]![0]).toBe(output.path)
  expect(read.mock.calls[1]![1]).toBeLessThanOrEqual(4096)
})

test('a slow file poll never stacks reads and a failed read allows the next tick', async () => {
  const progress = mock(() => {})
  const output = createOutput('file-slow', progress, true)
  const clock = spyOn(globalThis, 'setInterval')
  const read = spyOn(fsOperations, 'tailFile')
    .mockRejectedValueOnce(new Error('not yet created'))
    .mockResolvedValue({ content: 'ok', bytesRead: 2, bytesTotal: 2 })
  TaskOutput.startPolling(output.taskId)
  const tick = clock.mock.calls.at(-1)![0] as () => void
  tick()
  tick()
  expect(read).toHaveBeenCalledTimes(1)
  expect(progress).toHaveBeenCalledTimes(1)
  expect(progress).toHaveBeenCalledWith('', '', 0, 0, false)
  progress.mockClear()
  await Promise.resolve()
  tick()
  await Promise.resolve()
  expect(progress).toHaveBeenCalledWith('ok', 'ok', 1, 2, false)
  tick()
  output.clear()
  await Promise.resolve()
  expect(progress).toHaveBeenCalledTimes(1)
})

test('a blocked tail read keeps waking the foreground loop with its last progress until polling stops', async () => {
  const progress = mock(() => {})
  const output = createOutput('file-background-wake', progress, true)
  const clock = spyOn(globalThis, 'setInterval')
  const blocked = Promise.withResolvers<Awaited<ReturnType<typeof fsOperations.tailFile>>>()
  const read = spyOn(fsOperations, 'tailFile')
    .mockResolvedValueOnce({ content: 'a\nb\nc\nd\ne\nf', bytesRead: 11, bytesTotal: 22 })
    .mockReturnValue(blocked.promise)
  TaskOutput.startPolling(output.taskId)
  const tick = clock.mock.calls.at(-1)![0] as () => void
  tick()
  await Promise.resolve()
  expect(progress).toHaveBeenCalledWith('b\nc\nd\ne\nf', 'a\nb\nc\nd\ne\nf', 12, 22, true)
  progress.mockClear()

  try {
    tick()
    // Ctrl+B can change the task status while this read is still pending.
    // Bash checks that status only when its progress callback wakes the loop.
    tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(progress).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledWith('b\nc\nd\ne\nf', 'a\nb\nc\nd\ne\nf', 12, 22, true)
  } finally {
    TaskOutput.stopPolling(output.taskId)
    blocked.resolve({ content: 'late', bytesRead: 4, bytesTotal: 4 })
    await Promise.resolve()
  }
  tick()
  expect(progress).toHaveBeenCalledTimes(1)
})

test('restarting polling does not overlap a stopped read or publish stale output', async () => {
  const progress = mock(() => {})
  const output = createOutput('file-restart', progress, true)
  const clock = spyOn(globalThis, 'setInterval')
  const read = spyOn(fsOperations, 'tailFile')
    .mockResolvedValueOnce({ content: 'previous', bytesRead: 8, bytesTotal: 8 })
    .mockResolvedValueOnce({ content: 'stale', bytesRead: 5, bytesTotal: 5 })
    .mockResolvedValue({ content: 'current', bytesRead: 7, bytesTotal: 7 })
  TaskOutput.startPolling(output.taskId)
  const tick = clock.mock.calls.at(-1)![0] as () => void
  tick()
  await Promise.resolve()
  tick()
  TaskOutput.stopPolling(output.taskId)
  TaskOutput.startPolling(output.taskId)
  progress.mockClear()
  tick()
  await Promise.resolve()
  expect(read).toHaveBeenCalledTimes(2)
  expect(progress).toHaveBeenCalledTimes(1)
  expect(progress).toHaveBeenLastCalledWith('', '', 1, 8, false)
  tick()
  await Promise.resolve()
  expect(progress).toHaveBeenLastCalledWith('current', 'current', 1, 7, false)
})
