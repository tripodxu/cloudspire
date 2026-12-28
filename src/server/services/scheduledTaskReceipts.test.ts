import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TaskRun } from './cronScheduler.js'
import {
  claimScheduledTaskReceipt,
  finishScheduledTaskReceipt,
  readScheduledTaskReceipts,
  type ScheduledTaskReceipt,
} from './scheduledTaskReceipts.js'

const receipt: ScheduledTaskReceipt = {
  version: 1,
  occurrenceId: 'task:1:2026-01-01T00:00:00Z',
  taskId: 'task',
  taskRevision: 1,
  runId: 'run',
  scheduledFor: '2026-01-01T00:00:00Z',
  claimedAt: '2026-01-01T00:00:01Z',
  ownerPid: process.pid,
  state: 'claimed',
}
const run: TaskRun = {
  id: receipt.runId,
  taskId: receipt.taskId,
  taskName: 'local trial',
  startedAt: receipt.claimedAt,
  status: 'completed',
  prompt: 'synthetic sample',
}

let directory: string

beforeEach(async () => {
  directory = await fs.mkdtemp(join(tmpdir(), 'scheduled-receipt-'))
  expect(await claimScheduledTaskReceipt(receipt, directory)).toBe(true)
})

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true })
})

test('transient Windows locks leave the receipt readable and the occurrence claimed during replacement', async () => {
  await finishScheduledTaskReceipt(receipt, run, directory)
  const rename = fs.rename
  let attempts = 0
  const replace = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    attempts++
    if (attempts <= 2) {
      expect(await readScheduledTaskReceipts(directory)).toEqual([
        { ...receipt, state: 'finished', run, historyWritten: false },
      ])
      expect(await claimScheduledTaskReceipt(receipt, directory)).toBe(false)
      throw Object.assign(new Error('file in use'), { code: attempts === 1 ? 'EPERM' : 'EBUSY' })
    }
    return rename(from, to)
  })
  try {
    const pending = finishScheduledTaskReceipt(receipt, run, directory, true)
    if (process.platform === 'win32') {
      await pending
      expect(attempts).toBe(3)
    } else {
      await expect(pending).rejects.toMatchObject({ code: 'EPERM' })
      expect(attempts).toBe(1)
    }
    expect(await readScheduledTaskReceipts(directory)).toEqual([
      { ...receipt, state: 'finished', run, historyWritten: process.platform === 'win32' },
    ])
    expect(await fs.readdir(directory)).toHaveLength(1)
  } finally {
    replace.mockRestore()
  }
})

test.each(['EBUSY', 'EIO'])('a persistent %s preserves the original claim and removes only the temporary file', async code => {
  const failure = Object.assign(new Error('replacement failed'), { code })
  const replace = spyOn(fs, 'rename').mockRejectedValue(failure)
  try {
    await expect(finishScheduledTaskReceipt(receipt, run, directory)).rejects.toBe(failure)
    expect(replace).toHaveBeenCalledTimes(process.platform === 'win32' && code === 'EBUSY' ? 4 : 1)
    expect(await readScheduledTaskReceipts(directory)).toEqual([receipt])
    expect(await claimScheduledTaskReceipt(receipt, directory)).toBe(false)
    expect(await fs.readdir(directory)).toHaveLength(1)
  } finally {
    replace.mockRestore()
  }
})
