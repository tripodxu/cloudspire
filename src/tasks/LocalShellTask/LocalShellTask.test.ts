import { expect, spyOn, test } from 'bun:test'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import type { TaskContext } from '../../Task.js'
import { asAgentId } from '../../types/ids.js'
import * as files from '../../utils/fsOperations.js'
import * as queue from '../../utils/messageQueueManager.js'
import { drainSdkEvents } from '../../utils/sdkEventQueue.js'
import { type ExecResult, wrapSpawn } from '../../utils/ShellCommand.js'
import { TaskOutput } from '../../utils/task/TaskOutput.js'
import { parseTaskNotificationXml } from '../../utils/taskNotificationPolicy.js'
import { stopTask } from '../stopTask.js'
import { killTask } from './killShellTasks.js'
import { spawnShellTask } from './LocalShellTask.js'

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

test.each([
  { code: 7, stopAtExit: true },
  { code: 7, stopAtExit: false },
  { code: 0, stopAtExit: false },
])('a late stop cannot replace a child result %j', async ({ code, stopAtExit }) => {
  let state = getDefaultAppState()
  const context: TaskContext = {
    abortController: new AbortController(), getAppState: () => state,
    setAppState(update) { state = update(state) },
  }
  const taskId = 'b' + crypto.randomUUID()
  const child = new EventEmitter() as ChildProcess
  const output = new TaskOutput(taskId, null, true)
  const pending = Promise.withResolvers<void>()
  const flush = spyOn(output, 'flush').mockReturnValue(pending.promise)
  const stdout = spyOn(output, 'getStdout').mockResolvedValue('')
  const enqueue = spyOn(queue, 'enqueuePendingNotification').mockImplementation(() => {})
  const shellCommand = wrapSpawn(child, context.abortController.signal, 5000, output)
  try {
    await spawnShellTask({ command: 'fixture', description: 'Trial', toolUseId: 'tool-1', shellCommand }, context)
    child.emit('exit', code, null)
    if (stopAtExit) await expect(stopTask(taskId, context)).rejects.toMatchObject({ code: 'not_running' })
    expect((await shellCommand.result).code).toBe(code)
    expect(shellCommand.status).toBe('completed')
    expect(state.tasks[taskId]?.status).toBe('running')
    if (!stopAtExit) {
      if (code) await expect(stopTask(taskId, context)).rejects.toMatchObject({ code: 'not_running' })
      else await killTask(taskId, context.setAppState)
    }
    expect(drainSdkEvents().some(event => event.subtype === 'task_notification' && event.task_id === taskId)).toBe(false)
    pending.resolve()
    await settle()
    const status = code ? 'failed' : 'completed'
    expect(state.tasks[taskId]).toMatchObject({ status, result: { code, interrupted: false }, shellCommand: null })
    expect(enqueue).toHaveBeenCalledTimes(1)
    const notice = parseTaskNotificationXml(String(enqueue.mock.calls[0]![0].value))
    expect(notice).toMatchObject({ taskId, toolUseId: 'tool-1', status })
    expect(notice.summary).toContain('exit code ' + code)
  } finally {
    pending.resolve()
    await settle()
    drainSdkEvents()
    enqueue.mockRestore()
    stdout.mockRestore()
    flush.mockRestore()
  }
})

test('a stalled prompt is one private progress update, followed by the real terminal status', async () => {
  let state = getDefaultAppState()
  const done = Promise.withResolvers<ExecResult>()
  const taskOutput = new TaskOutput('b' + crypto.randomUUID(), null)
  const agentId = asAgentId('fixture-agent')
  const timer = spyOn(globalThis, 'setInterval')
  const now = spyOn(Date, 'now').mockReturnValue(0)
  const stat = spyOn(fs, 'stat').mockResolvedValue({ size: 40 } as Stats)
  const tail = spyOn(files, 'tailFile')
    .mockResolvedValueOnce({ content: 'Still working', bytesRead: 13, bytesTotal: 40 })
    .mockResolvedValue({ content: 'private sample\nOverwrite? (y/n)', bytesRead: 31, bytesTotal: 40 })
  const enqueue = spyOn(queue, 'enqueuePendingNotification').mockImplementation(() => {})
  const finish = () => done.resolve({ code: 7, stdout: '', stderr: '', interrupted: false })
  try {
    await spawnShellTask({
      command: 'fixture', description: 'Trial', toolUseId: 'tool-1', agentId,
      shellCommand: { taskOutput, result: done.promise, status: 'backgrounded', background: () => true,
        cleanup() { taskOutput.clear() }, kill() {} },
    }, {
      abortController: new AbortController(), getAppState: () => state,
      setAppState(update) { state = update(state) },
    })
    const tick = timer.mock.calls.at(-1)![0] as () => void
    tick()
    await settle()
    now.mockReturnValue(46_000)
    tick()
    await settle()
    expect(enqueue).not.toHaveBeenCalled()
    now.mockReturnValue(92_000)
    tick()
    tick()
    await settle()
    expect(enqueue).toHaveBeenCalledTimes(1)
    const [notice] = enqueue.mock.calls[0]!
    expect(notice).toMatchObject({ agentId, mode: 'task-notification', priority: 'next' })
    const message = String(notice.value)
    expect(parseTaskNotificationXml(message)).toMatchObject({
      taskId: taskOutput.taskId, toolUseId: 'tool-1', outputFile: taskOutput.path, status: undefined,
    })
    expect(message).toContain('waiting for interactive input')
    expect(message).not.toMatch(/private sample|Overwrite|echo y|kill this task|re-run/i)
    expect(message).toContain('intended input')
    expect(state.tasks[taskOutput.taskId]?.status).toBe('running')
    finish()
    await settle()
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(parseTaskNotificationXml(String(enqueue.mock.calls[1]![0].value)).status).toBe('failed')
  } finally {
    finish()
    await settle()
    enqueue.mockRestore()
    tail.mockRestore()
    stat.mockRestore()
    now.mockRestore()
    timer.mockRestore()
  }
})
