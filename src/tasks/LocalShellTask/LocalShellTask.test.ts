import { expect, spyOn, test } from 'bun:test'
import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { asAgentId } from '../../types/ids.js'
import * as files from '../../utils/fsOperations.js'
import * as queue from '../../utils/messageQueueManager.js'
import type { ExecResult } from '../../utils/ShellCommand.js'
import { TaskOutput } from '../../utils/task/TaskOutput.js'
import { parseTaskNotificationXml } from '../../utils/taskNotificationPolicy.js'
import { spawnShellTask } from './LocalShellTask.js'

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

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
