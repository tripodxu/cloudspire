import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import * as fsPromises from 'fs/promises'
import type { AppState } from '../state/AppState.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { killShellTasksForAgent, killTask } from '../tasks/LocalShellTask/killShellTasks.js'
import { spawnShellTask } from '../tasks/LocalShellTask/LocalShellTask.js'
import { stopTask } from '../tasks/stopTask.js'
import { asAgentId } from '../types/ids.js'
import { getCleanupTimeoutMs, runCleanupFunctions } from './cleanupRegistry.js'
import {
  clearAllAsyncHooks,
  finalizePendingAsyncHooks,
  registerPendingAsyncHook,
} from './hooks/AsyncHookRegistry.js'
import { type HookResponseEvent, registerHookEventHandler } from './hooks/hookEvents.js'
import { drainSdkEvents } from './sdkEventQueue.js'
import {
  killDetachedProcessGroup,
  killShellProcessTree,
  WINDOWS_SHELL_TREE_KILL_TIMEOUT_MS,
  wrapSpawn,
} from './ShellCommand.js'
import { _resetTaskOutputDirForTest } from './task/diskOutput.js'
import { TaskOutput } from './task/TaskOutput.js'

describe('killDetachedProcessGroup', () => {
  const originalKill = process.kill

  afterEach(() => {
    process.kill = originalKill
  })

  test('targets the process group for POSIX detached shell commands', () => {
    if (process.platform === 'win32') {
      expect(killDetachedProcessGroup(1234)).toBe(false)
      return
    }

    const calls: Array<{ pid: number, signal: NodeJS.Signals | number | undefined }> = []
    process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
      calls.push({ pid, signal })
      return true
    }) as typeof process.kill

    expect(killDetachedProcessGroup(1234)).toBe(true)
    expect(calls).toEqual([{ pid: -1234, signal: 'SIGKILL' }])
  })

  test('treats a missing process group as an already-clean fallback case', () => {
    if (process.platform === 'win32') {
      expect(killDetachedProcessGroup(1234)).toBe(false)
      return
    }

    process.kill = (() => {
      throw Object.assign(new Error('missing'), { code: 'ESRCH' })
    }) as typeof process.kill

    expect(killDetachedProcessGroup(1234)).toBe(false)
  })
})

describe('ShellCommand Windows process-tree kill', () => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalSystemRoot = process.env.SystemRoot
  let spawnSpy: ReturnType<typeof spyOn> | undefined

  function setPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', {
      value: platform,
      configurable: true,
    })
  }

  type FakeChild = ChildProcess & {
    killCalls: number
    exitCode: number | null
    signalCode: NodeJS.Signals | null
  }

  function createFakeChild(pid: number): FakeChild {
    const emitter = new EventEmitter() as FakeChild
    Object.defineProperty(emitter, 'pid', { value: pid, configurable: true })
    emitter.exitCode = null
    emitter.signalCode = null
    emitter.stdout = null
    emitter.stderr = null
    emitter.killCalls = 0
    emitter.kill = (() => {
      emitter.killCalls++
      return true
    }) as ChildProcess['kill']
    return emitter
  }

  afterEach(() => {
    spawnSpy?.mockRestore()
    spawnSpy = undefined
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    }
    if (originalSystemRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = originalSystemRoot
    }
    drainSdkEvents()
    _resetTaskOutputDirForTest()
  })

  for (const code of [137, 143]) {
    test(`child exit ${code} does not imply an interruption or timeout`, async () => {
      const child = createFakeChild(0)
      const output = new TaskOutput('child-exit-' + code, null)
      const command = wrapSpawn(child, new AbortController().signal, 5_000, output)
      try {
        output.writeStderr('child diagnostic')
        child.exitCode = code
        child.emit('exit', code, null)
        expect(await command.result).toMatchObject({ code, interrupted: false, stderr: 'child diagnostic' })
        expect(command.status).toBe('completed')
      } finally {
        command.cleanup()
      }
    })
  }

  for (const [signal, code] of [['SIGKILL', 137], ['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const) {
    test('external ' + signal + ' keeps its shell status without claiming a local cancellation or timeout', async () => {
      const child = createFakeChild(0)
      const command = wrapSpawn(child, new AbortController().signal, 5_000, new TaskOutput(signal, null))
      try {
        child.signalCode = signal
        child.emit('exit', null, signal)
        const result = await command.result
        expect(result.code).toBe(code)
        expect(result.interrupted).toBe(false)
        expect(result.stderr).toBe('')
      } finally {
        command.cleanup()
      }
    })
  }

  test('a child exit and cancellation in the same turn preserve the first outcome', async () => {
    for (const abortFirst of [false, true]) {
      const child = createFakeChild(0)
      const controller = new AbortController()
      const command = wrapSpawn(child, controller.signal, 5_000, new TaskOutput('exit-race', null))
      try {
        if (abortFirst) controller.abort()
        child.exitCode = 7
        child.emit('exit', 7, null)
        if (!abortFirst) {
          controller.abort()
          await command.kill()
        }
        expect(await command.result).toMatchObject({ code: abortFirst ? 137 : 7, interrupted: abortFirst })
        expect(command.status).toBe(abortFirst ? 'killed' : 'completed')
      } finally {
        command.cleanup()
      }
    }
  })

  test('uses direct System32 taskkill.exe without cmd.exe when killing on win32', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    const calls: Array<{ cmd: string[]; options: Record<string, unknown> }> = []
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation(((cmd: string[], options: Record<string, unknown>) => {
      calls.push({ cmd, options })
      return { exited: Promise.resolve(0), kill() {} } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999999)
    const controller = new AbortController()
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, new TaskOutput('win32-kill-ok', null, false))
    shellCmd.kill()
    const result = await shellCmd.result
    await Bun.sleep(10)

    expect(result.code).toBe(137)
    expect(result.interrupted).toBe(true)
    expect(calls).toEqual([{
      cmd: ['C:\\Windows\\System32\\taskkill.exe', '/PID', '999999', '/T', '/F'],
      options: { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', windowsHide: true },
    }])
    expect(child.killCalls).toBe(0)
    shellCmd.cleanup()
  })

  test('falls back to childProcess.kill() when taskkill fails on win32, even after immediate cleanup()', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill!: (code: number) => void
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999998)
    const controller = new AbortController()
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, new TaskOutput('win32-kill-fallback', null, false))
    shellCmd.kill()
    // Calling cleanup() immediately nulls #childProcess; async fallback must not crash.
    shellCmd.cleanup()
    expect(typeof resolveTaskkill).toBe('function')
    resolveTaskkill(128)
    await Bun.sleep(10)

    expect(child.killCalls).toBe(1)
  })

  test('skips taskkill for already-exited win32 processes, swallows fallback errors, and preserves POSIX tree kill', async () => {
    let winTreeCalls = 0
    const exitedChild = createFakeChild(1001)
    exitedChild.exitCode = 0
    await killShellProcessTree(exitedChild, {
      platform: 'win32',
      killWindowsTree: async () => {
        winTreeCalls++
        return true
      },
    })
    expect(winTreeCalls).toBe(0)
    expect(exitedChild.killCalls).toBe(0)

    const throwingChild = createFakeChild(1002)
    throwingChild.kill = (() => {
      throwingChild.killCalls++
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    }) as ChildProcess['kill']
    await expect(
      killShellProcessTree(throwingChild, {
        platform: 'win32',
        killWindowsTree: async () => {
          throw new Error('taskkill failed')
        },
      }),
    ).resolves.toBeUndefined()
    expect(throwingChild.killCalls).toBe(1)

    const posixCalls: string[] = []
    const posixChild = createFakeChild(2003)
    await killShellProcessTree(posixChild, {
      platform: 'darwin',
      killPosixProcessGroup: pid => {
        posixCalls.push(`group:${pid}`)
        return true
      },
      killPosixTree: (pid, signal) => {
        posixCalls.push(`tree:${pid}:${signal}`)
      },
      killWindowsTree: async () => {
        posixCalls.push('windows')
        return true
      },
    })
    expect(posixCalls).toEqual(['group:2003', 'tree:2003:SIGKILL'])
  })

  test('deduplicates concurrent win32 kills, checks signalCode, and awaits taskkill + fallback in stopTask', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill: ((code: number) => void) | undefined
    let spawnCount = 0
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      spawnCount++
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const signaledChild = createFakeChild(999996)
    signaledChild.signalCode = 'SIGTERM'
    await killShellProcessTree(signaledChild, { platform: 'win32' })
    expect(spawnCount).toBe(0)
    expect(signaledChild.killCalls).toBe(0)

    const child = createFakeChild(999997)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('win32-stop-await', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState: AppState = {
      ...getDefaultAppState(),
      tasks: {
        'win32-stop-await': {
          id: 'win32-stop-await',
          type: 'local_bash',
          status: 'running',
          command: 'sleep 30',
          description: 'long-lived bash',
          toolUseId: 'tool-win32-stop',
          startTime: Date.now(),
          outputFile: taskOutput.path,
          outputOffset: 0,
          notified: false,
          completionStatusSentInAttachment: false,
          shellCommand: shellCmd,
          lastReportedTotalLines: 0,
          isBackgrounded: true,
        } as unknown as AppState['tasks'][string],
      },
    }

    let stopResolved = false
    const stopPromise = stopTask('win32-stop-await', {
      getAppState: () => appState,
      setAppState: updater => {
        appState = updater(appState)
      },
    }).then(result => {
      stopResolved = true
      return result
    })

    try {
      // Repeated kill() calls must deduplicate instead of spawning extra taskkill.exe runs.
      void shellCmd.kill()
      await Bun.sleep(20)

      expect(spawnCount).toBe(1)
      expect(stopResolved).toBe(false)
      expect(child.killCalls).toBe(0)

      resolveTaskkill?.(128)
      const stopResult = await stopPromise

      expect(stopResult).toEqual({
        taskId: 'win32-stop-await',
        taskType: 'local_bash',
        command: 'sleep 30',
      })
      expect(child.killCalls).toBe(1)
      expect(appState.tasks['win32-stop-await']?.status).toBe('killed')
    } finally {
      resolveTaskkill?.(128)
    }
  })

  test('keeps shutdown cleanup registered and deduplicates concurrent killTask calls while win32 taskkill is in flight', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveTaskkill: ((code: number) => void) | undefined
    let spawnCount = 0
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      spawnCount++
      return {
        exited: new Promise<number>(resolve => {
          resolveTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child = createFakeChild(999995)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('win32-cleanup-inflight', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState = getDefaultAppState()
    const agentId = asAgentId('subagent-cleanup-race')
    const handle = await spawnShellTask(
      {
        command: 'sleep 30',
        description: 'agent-owned bg bash',
        shellCommand: shellCmd,
        agentId,
      },
      {
        abortController: controller,
        getAppState: () => appState,
        setAppState: updater => {
          appState = updater(appState)
        },
      } as never,
    )

    try {
      expect(WINDOWS_SHELL_TREE_KILL_TIMEOUT_MS).toBeLessThan(4_500)
      expect(getCleanupTimeoutMs()).toBeGreaterThanOrEqual(4_500)

      // Subagent exit triggers fire-and-forget killShellTasksForAgent(), racing gracefulShutdown.
      killShellTasksForAgent(
        agentId,
        () => appState,
        updater => {
          appState = updater(appState)
        },
      )

      let cleanupResolved = false
      let secondKillResolved = false
      const cleanupPromise = runCleanupFunctions().then(() => {
        cleanupResolved = true
      })
      const secondKillPromise = killTask(handle.taskId, updater => {
        appState = updater(appState)
      }).then(() => {
        secondKillResolved = true
      })

      await Bun.sleep(20)
      expect(spawnCount).toBe(1)
      expect(cleanupResolved).toBe(false)
      expect(secondKillResolved).toBe(false)
      expect(child.killCalls).toBe(0)

      resolveTaskkill?.(128)
      await Promise.all([cleanupPromise, secondKillPromise])

      expect(cleanupResolved).toBe(true)
      expect(secondKillResolved).toBe(true)
      expect(child.killCalls).toBe(1)
    } finally {
      resolveTaskkill?.(128)
      handle.cleanup?.()
    }
  })

  function blockPipeAppend(output: TaskOutput, beforeWrite?: (data: Buffer) => Promise<void>) {
    const writing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const realOpen = fsPromises.open
    const open = spyOn(fsPromises, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args)
      if (args[0] !== output.path) return handle
      const append = handle.appendFile.bind(handle)
      Object.assign(handle, {
        async appendFile(data: Buffer) {
          writing.resolve()
          await release.promise
          await beforeWrite?.(data)
          await append(data)
        },
      })
      return handle
    })
    return { writing: writing.promise, release: release.resolve, restore: () => open.mockRestore() }
  }

  test('normal pipe completion keeps queued spill output through immediate hook cleanup', async () => {
    const child = createFakeChild(0)
    const output = new TaskOutput('pipe-flush-' + crypto.randomUUID(), null, false, 4)
    const command = wrapSpawn(child, new AbortController().signal, 5_000, output)
    const blocked = blockPipeAppend(output)
    try {
      output.writeStdout('first')
      await blocked.writing
      output.writeStderr('warning')
      output.writeStdout('\nTAIL')
      expect(await output.getStdout()).toContain('TAIL')

      let resolved = false
      void command.result.then(() => { resolved = true })
      child.exitCode = 0
      child.emit('exit', 0, null)
      await new Promise<void>(resolve => setImmediate(resolve))
      const completedEarly = command.status === 'completed'
      const resolvedEarly = resolved
      expect(command.background('already-exited')).toBe(false)
      // AsyncHookRegistry may immediately clean up any completed command.
      if (completedEarly) command.cleanup()
      blocked.release()
      const result = await command.result
      command.cleanup()
      await output.flush()
      expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first[stderr] warning\nTAIL')
      expect(completedEarly).toBe(true)
      expect(resolvedEarly).toBe(false)
      expect(command.status).toBe('completed')
      expect(result.stdout).toContain('TAIL')
    } finally {
      blocked.release()
      blocked.restore()
      command.cleanup()
      await output.flush()
      await output.deleteOutputFile()
    }
  })

  for (const code of [0, 7]) {
    test('finalizing a hook during spill preserves child exit ' + code, async () => {
      const child = createFakeChild(0)
      const id = 'hook-exit-' + crypto.randomUUID()
      const output = new TaskOutput(id, null)
      const command = wrapSpawn(child, new AbortController().signal, 5_000, output)
      const blocked = blockPipeAppend(output)
      const events: HookResponseEvent[] = []
      registerHookEventHandler(event => {
        if (event.type === 'response' && event.hookId === id) events.push(event)
      })
      try {
        expect(command.background(id)).toBe(true)
        registerPendingAsyncHook({
          processId: id, hookId: id, hookName: 'test', hookEvent: 'SessionStart',
          asyncResponse: { async: true }, command: 'test', shellCommand: command,
        })
        output.writeStdout('first')
        await blocked.writing
        output.writeStdout('\nEND')
        child.exitCode = code
        child.emit('exit', code, null)
        await new Promise<void>(resolve => setImmediate(resolve))
        const done = finalizePendingAsyncHooks()
        await new Promise<void>(resolve => setImmediate(resolve))
        blocked.release()
        await done
        await output.flush()
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({ exitCode: code, outcome: code === 0 ? 'success' : 'error' })
        expect(events[0]?.stdout).toContain('END')
        expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first\nEND')
      } finally {
        registerHookEventHandler(null)
        clearAllAsyncHooks()
        blocked.release()
        blocked.restore()
        command.cleanup()
        await output.flush()
        await output.deleteOutputFile()
      }
    })
  }

  test('a descendant writing after exit cannot extend the command or replace its last line', async () => {
    const child = createFakeChild(0)
    const output = new TaskOutput('pipe-inherited-' + crypto.randomUUID(), null, false, 4)
    const command = wrapSpawn(child, new AbortController().signal, 5_000, output)
    const late = Promise.withResolvers<void>()
    const releaseLate = Promise.withResolvers<void>()
    const blocked = blockPipeAppend(output, async data => {
      if (data.includes('descendant')) {
        late.resolve()
        await releaseLate.promise
      }
    })
    try {
      output.writeStdout('first')
      await blocked.writing
      output.writeStdout('\nEND')
      let finished = false
      void command.result.then(() => { finished = true })
      child.exitCode = 0
      child.emit('exit', 0, null)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(finished).toBe(false)
      output.writeStdout('\ndescendant')
      blocked.release()
      await late.promise
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(finished).toBe(true)
      const result = await command.result
      expect(result.stdout).toContain('END')
      expect(result.stdout).not.toContain('descendant')
      await command.kill()
      expect(command.status).toBe('completed')
      expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first\nEND')
      command.cleanup()
      releaseLate.resolve()
      await output.flush()
      expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first\nEND\ndescendant')
    } finally {
      blocked.release()
      releaseLate.resolve()
      blocked.restore()
      command.cleanup()
      await output.flush()
      await output.deleteOutputFile()
    }
  })

  test('aborting during a stuck foreground spill lets the exited child settle without killing its PID', async () => {
    const child = createFakeChild(0)
    const controller = new AbortController()
    const output = new TaskOutput('pipe-abort-' + crypto.randomUUID(), null, false, 4)
    const command = wrapSpawn(child, controller.signal, 5_000, output)
    const blocked = blockPipeAppend(output)
    try {
      output.writeStdout('first')
      await blocked.writing
      output.writeStdout('\nTAIL')
      let finished = false
      void command.result.then(() => { finished = true })
      child.exitCode = 0
      child.emit('exit', 0, null)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(finished).toBe(false)
      controller.abort()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(finished).toBe(true)
      expect(child.killCalls).toBe(0)
      expect((await command.result).code).toBe(0)
      command.cleanup()
      blocked.release()
      await output.flush()
      expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first\nTAIL')
    } finally {
      blocked.release()
      blocked.restore()
      command.cleanup()
      await output.flush()
      await output.deleteOutputFile()
    }
  })

  test('an expired exit wait leaves queued writes available to flush', async () => {
    const output = new TaskOutput('pipe-deadline-' + crypto.randomUUID(), null, false, 4)
    const blocked = blockPipeAppend(output)
    try {
      output.writeStdout('first')
      await blocked.writing
      output.writeStdout('second')
      const signal = new AbortController().signal
      await output.flushOnExit(signal, 10)
      let flushed = false
      const finished = output.flush().then(() => { flushed = true })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(flushed).toBe(false)
      blocked.release()
      await finished
      expect(await fsPromises.readFile(output.path, 'utf8')).toBe('firstsecond')
    } finally {
      blocked.release()
      blocked.restore()
      output.clear()
      await output.flush()
      await output.deleteOutputFile()
    }
  })

  for (const action of ['kill', 'clear'] as const) {
    test(`${action} cancels a background pipe exit without waiting for stuck I/O`, async () => {
      const child = createFakeChild(0)
      const output = new TaskOutput('pipe-cancel-' + crypto.randomUUID(), null)
      const command = wrapSpawn(child, new AbortController().signal, 5_000, output)
      const blocked = blockPipeAppend(output)
      try {
        expect(command.background('async-hook')).toBe(true)
        output.writeStdout('first')
        await blocked.writing
        output.writeStdout('\nqueued')
        let finished = false
        void command.result.then(() => { finished = true })
        child.exitCode = 0
        child.emit('exit', 0, null)
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(command.status).toBe('completed')
        expect(finished).toBe(false)
        if (action === 'kill') await command.kill()
        else output.clear()
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(finished).toBe(true)
        expect(command.status).toBe(action === 'kill' ? 'killed' : 'completed')
        blocked.release()
        await output.flush()
        expect(await fsPromises.readFile(output.path, 'utf8')).toBe('first')
      } finally {
        blocked.release()
        blocked.restore()
        command.cleanup()
        await output.flush()
        await output.deleteOutputFile()
      }
    })
  }

  test('unregisters cleanup hook and restores cleanup timeout when spawnShellTask exits normally', async () => {
    const child = createFakeChild(999992)
    const controller = new AbortController()
    const taskOutput = new TaskOutput('normal-exit-cleanup', null, false)
    const shellCmd = wrapSpawn(child, controller.signal, 5_000, taskOutput)

    let appState = getDefaultAppState()
    const handle = await spawnShellTask(
      {
        command: 'echo ok',
        description: 'short bg bash',
        shellCommand: shellCmd,
      },
      {
        abortController: controller,
        getAppState: () => appState,
        setAppState: updater => {
          appState = updater(appState)
        },
      } as never,
    )

    try {
      expect(getCleanupTimeoutMs()).toBe(4_500)
      child.exitCode = 0
      child.emit('exit', 0, null)
      await shellCmd.result
      await Bun.sleep(20)

      expect(appState.tasks[handle.taskId]?.status).toBe('completed')
      expect(getCleanupTimeoutMs()).toBe(2_000)
    } finally {
      handle.cleanup?.()
    }
  })

  test('delays shellCommand.result until win32 taskkill settles and preserves SIGKILL/SIGTERM codes on mid-kill child exit', async () => {
    setPlatform('win32')
    process.env.SystemRoot = 'C:\\Windows'

    let resolveKillTaskkill!: (code: number) => void
    spawnSpy = spyOn(Bun, 'spawn').mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveKillTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    // Case 1: explicit kill() (code 137) with child emitting 'exit' mid-taskkill
    const child1 = createFakeChild(999994)
    const controller1 = new AbortController()
    const cmd1 = wrapSpawn(child1, controller1.signal, 5_000, new TaskOutput('win32-result-kill', null, false))

    let result1Resolved = false
    const result1Promise = cmd1.result.then(res => {
      result1Resolved = true
      return res
    })

    const kill1Promise = cmd1.kill()
    // Child exits with code 1 while taskkill is still walking descendants.
    child1.exitCode = 1
    child1.emit('exit', 1, null)
    await Bun.sleep(20)

    expect(result1Resolved).toBe(false)

    resolveKillTaskkill(0)
    await kill1Promise
    const res1 = await result1Promise
    expect(res1.code).toBe(137)
    expect(res1.interrupted).toBe(true)
    cmd1.cleanup()

    // Case 2: foreground timeout (code 143) with child still alive and taskkill failing -> fallback runs before result resolves
    let resolveTimeoutTaskkill!: (code: number) => void
    spawnSpy.mockImplementation((() => {
      return {
        exited: new Promise<number>(resolve => {
          resolveTimeoutTaskkill = resolve
        }),
        kill() {},
      } as unknown as ReturnType<typeof Bun.spawn>
    }) as unknown as typeof Bun.spawn)

    const child2 = createFakeChild(999993)
    const controller2 = new AbortController()
    const cmd2 = wrapSpawn(child2, controller2.signal, 25, new TaskOutput('win32-result-timeout', null, false))

    let result2Resolved = false
    const result2Promise = cmd2.result.then(res => {
      result2Resolved = true
      return res
    })

    await Bun.sleep(60)
    expect(typeof resolveTimeoutTaskkill).toBe('function')
    expect(result2Resolved).toBe(false)
    expect(child2.killCalls).toBe(0)

    controller2.abort()
    resolveTimeoutTaskkill(128)
    const res2 = await result2Promise
    expect(res2.code).toBe(143)
    expect(res2.interrupted).toBe(false)
    expect(res2.stderr).toContain('Command timed out after')
    expect(child2.killCalls).toBe(1)
    cmd2.cleanup()
  })
})
