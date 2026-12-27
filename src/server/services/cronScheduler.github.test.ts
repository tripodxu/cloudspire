import { afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrationMaintenance } from '../migrationMaintenance.js'
import { CronScheduler } from './cronScheduler.js'
import { CronService } from './cronService.js'
import { powerActivityClock } from './powerActivityClock.js'
import { setScheduledSessionTaskExecutor } from './scheduledTaskExecution.js'

const start = Date.parse('2026-11-01T05:29:40Z')
const first = Date.parse('2026-11-01T05:30:00Z')
const everyMinute = { kind: 'cron', expression: '* * * * *', timeZone: 'UTC' } as const
const original = {
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CLOUDSPIRE_LOCAL_INDEX: process.env.CLOUDSPIRE_LOCAL_INDEX,
  CLOUDSPIRE_TASK_TIMEOUT_MS: process.env.CLOUDSPIRE_TASK_TIMEOUT_MS,
}

let directory: string
let service: CronService
let scheduler: CronScheduler
let grant: AbortController
let removeHost: (() => void) | undefined

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'github-schedule-'))
  process.env.CLAUDE_CONFIG_DIR = directory
  process.env.CLOUDSPIRE_LOCAL_INDEX = 'off'
  setSystemTime(start)
  service = new CronService()
  scheduler = new CronScheduler(service)
  grant = new AbortController()
})

afterEach(async () => {
  scheduler.stop()
  await migrationMaintenance.drain()
  migrationMaintenance.resetForTests()
  removeHost?.()
  removeHost = undefined
  mock.restore()
  setSystemTime()
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(directory, { recursive: true, force: true })
})

function register(execute: (signal: AbortSignal, at: number) => Promise<void>, taskId = 'fixture') {
  return scheduler.registerGitHubSync({ taskId, schedule: everyMinute, signal: grant.signal, execute })
}

test('one native clock runs only the authorized collectors, with no saved tasks, CLI, model turns or power actions', async () => {
  const list = spyOn(service, 'listTasks')
  const spawn = spyOn(Bun, 'spawn').mockImplementation(() => { throw new Error('CLI forbidden') })
  const turn = mock(async () => ({ status: 'completed' as const }))
  removeHost = setScheduledSessionTaskExecutor({ canStart: async () => true, execute: turn })
  const initial = powerActivityClock.read(false)
  const clocks = spyOn(globalThis, 'setInterval')
  const clear = spyOn(globalThis, 'clearInterval')
  const ticks: number[] = []
  const a = register(async (_, at) => { ticks.push(at) })
  const b = register(async (_, at) => { ticks.push(at) }, 'another')
  expect(clocks).toHaveBeenCalledTimes(1)
  await scheduler.tick(new Date(first - 1))
  expect(ticks).toEqual([])
  await Promise.all([scheduler.tick(new Date(first)), scheduler.tick(new Date(first + 2_000))])
  await migrationMaintenance.drain()
  expect(ticks).toEqual([first, first])
  a()
  expect(clear).not.toHaveBeenCalled()
  await scheduler.tick(new Date(first + 60_000))
  await migrationMaintenance.drain()
  expect(ticks).toEqual([first, first, first + 60_000])
  b()
  expect(clear).toHaveBeenCalledTimes(1)
  expect(scheduler.hasActiveWork()).toBe(false)
  expect(scheduler.getProcessIds()).toEqual([])
  expect(powerActivityClock.read(false).scheduledCompletionSequence).toBe(initial.scheduledCompletionSequence)
  expect(list).not.toHaveBeenCalled()
  expect(turn).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual([])
})

test('the first saved-task start still runs legacy tasks and preserves v0 data when the timer was native-only', async () => {
  const file = join(directory, 'scheduled_tasks.json')
  const legacy = { id: 'fixture', cron: '* * * * *', createdAt: 1, prompt: 'synthetic', extra: 'keep' }
  const originalFile = JSON.stringify({ tasks: [legacy], future: true })
  await writeFile(file, originalFile)
  const collect = mock(async () => {})
  const stop = register(collect)
  const standalone = spyOn(scheduler, 'executeTask').mockImplementation(async task => ({
    id: 'fake', taskId: task.id, taskName: 'fixture', prompt: task.prompt, status: 'completed',
    startedAt: new Date().toISOString(),
  }))
  const listed = spyOn(service, 'listTasks')
  scheduler.start()
  scheduler.start()
  expect(listed).toHaveBeenCalledTimes(1)
  await listed.mock.results[0]!.value
  await migrationMaintenance.drain()
  expect(standalone).toHaveBeenCalledTimes(1)
  expect(standalone.mock.calls[0]![0]).toMatchObject({ ...legacy, revision: 1 })
  expect(standalone.mock.calls[0]![0].execution).toBeUndefined()
  await scheduler.tick(new Date(first))
  await migrationMaintenance.drain()
  expect(collect).toHaveBeenCalledTimes(1)
  stop()
  await scheduler.tick(new Date(first + 60_000))
  expect(standalone).toHaveBeenCalledTimes(3)
  expect(collect).toHaveBeenCalledTimes(1)
  expect(await readFile(file, 'utf8')).toBe(originalFile)
  await expect(service.createTask({ ...legacy, execution: { kind: 'github-sync' } as never })).rejects.toThrow('execution target')
})

test('the repeated DST hour has only one local occurrence and no queued catch-up burst', async () => {
  const ticks: number[] = []
  scheduler.registerGitHubSync({
    taskId: 'weekly', signal: grant.signal,
    schedule: { kind: 'cron', expression: '30 1 * * 0', timeZone: 'America/New_York' },
    execute: async (_, at) => { ticks.push(at) },
  })
  for (const now of [first, first + 3_600_000, Date.parse('2026-11-08T06:30:15Z')]) {
    await scheduler.tick(new Date(now))
    await migrationMaintenance.drain()
  }
  expect(ticks).toEqual([first, Date.parse('2026-11-08T06:30:00Z')])
})

test('changing the grant aborts old work and never overlaps with its replacement', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const calls: AbortSignal[] = []
  const replacement = mock(async () => {})
  try {
    const oldStop = register(async signal => {
      calls.push(signal)
      await promise
    })
    await scheduler.tick(new Date(first))
    expect(scheduler.hasActiveWork()).toBe(true)
    await scheduler.tick(new Date(first + 60_000))
    expect(calls).toHaveLength(1)
    setSystemTime(first + 60_000)
    register(replacement)
    expect(calls[0]?.aborted).toBe(true)
    oldStop()
    await scheduler.tick(new Date(first + 120_000))
    expect(replacement).not.toHaveBeenCalled()
    resolve()
    await migrationMaintenance.drain()
    await scheduler.tick(new Date(first + 180_000))
    await migrationMaintenance.drain()
    expect(replacement).toHaveBeenCalledTimes(1)
    grant.abort()
    await scheduler.tick(new Date(first + 240_000))
    expect(replacement).toHaveBeenCalledTimes(1)
    expect(() => register(replacement)).toThrow()
  } finally { resolve() }
})

test('invalid schedules never arm the clock and a stopped job cannot run after saved tasks restart', async () => {
  const clocks = spyOn(globalThis, 'setInterval')
  const calls: AbortSignal[] = []
  for (const schedule of [
    { ...everyMinute, timeZone: 'Invalid/Zone' },
    { ...everyMinute, expression: '0 9 30 2 *' },
    { ...everyMinute, expression: 'bad' },
  ]) {
    expect(() => scheduler.registerGitHubSync({
      taskId: 'bad', schedule, signal: grant.signal, execute: async () => {},
    })).toThrow()
  }
  expect(clocks).not.toHaveBeenCalled()
  register(async signal => {
    calls.push(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  })
  await scheduler.tick(new Date(first))
  scheduler.stop()
  expect(calls[0]?.aborted).toBe(true)
  await migrationMaintenance.drain()
  scheduler.start()
  await scheduler.tick(new Date(first + 60_000))
  expect(calls).toHaveLength(1)
})

test('a rejected sync hides upstream errors and cannot prevent the next scheduled sync', async () => {
  const error = spyOn(console, 'error').mockImplementation(() => {})
  const calls: number[] = []
  register(async (_, at) => {
    calls.push(at)
    if (calls.length === 1) throw new Error('synthetic private detail')
  })
  for (const now of [first, first + 30_000, first + 60_000]) {
    await scheduler.tick(new Date(now))
    await migrationMaintenance.drain()
  }
  expect(error).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(error.mock.calls)).not.toContain('private detail')
  expect(calls).toEqual([first, first + 60_000])
  expect(await readdir(directory)).toEqual([])
})

test('revocation between admission and dispatch blocks the collector even after a restart', async () => {
  const run = mock(async () => {})
  register(run)
  const tick = scheduler.tick(new Date(first))
  grant.abort()
  await tick
  await migrationMaintenance.drain()
  scheduler.stop()
  for (let restart = 0; restart < 2; restart++) {
    scheduler = new CronScheduler(service)
    await scheduler.tick(new Date(first + 60_000 * (restart + 1)))
  }
  expect(run).not.toHaveBeenCalled()
  expect(await readdir(directory)).toEqual([])
})

test('migration cancels active work, waits for teardown and rejects another registration', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const signals: AbortSignal[] = []
  try {
    register(async signal => {
      signals.push(signal)
      await promise
    })
    await scheduler.tick(new Date(first))
    migrationMaintenance.begin()
    let drained = false
    const stopped = scheduler.stopAndWait().then(() => { drained = true })
    await Promise.resolve()
    expect(signals[0]?.aborted).toBe(true)
    expect(drained).toBe(false)
    expect(() => register(async () => {})).toThrow('migration')
    resolve()
    await stopped
    expect(scheduler.hasActiveWork()).toBe(false)
    migrationMaintenance.resetForTests()
    await scheduler.tick(new Date(first + 60_000))
    expect(signals).toHaveLength(1)
  } finally { resolve() }
})

test('the scheduler timeout cancels only that attempt and a failed attempt cannot repeat in its minute', async () => {
  process.env.CLOUDSPIRE_TASK_TIMEOUT_MS = '10'
  const attempts: number[] = []
  register(async (signal, at) => {
    attempts.push(at)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    throw new Error('untrusted fixture message')
  })
  for (const minute of [first, first, first + 60_000]) {
    await scheduler.tick(new Date(minute))
    await migrationMaintenance.drain()
  }
  expect(attempts).toEqual([first, first + 60_000])
  expect(scheduler.hasActiveWork()).toBe(false)
})
