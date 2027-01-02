import { afterEach, describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyStandbyEnv,
  CLI_STANDBY_ACTIVATE_TYPE,
  CLI_STANDBY_ACTIVATED_TYPE,
  CLI_STANDBY_FLAG,
  CLI_STANDBY_READY_TYPE,
} from './cliStandbyProtocol.js'
import { runCliStandbyHandoff } from './cliStandby.js'
import { CliStandbyPool } from '../server/services/cliStandbyPool.js'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'

const tempDirs: string[] = []
const pools: CliStandbyPool[] = []

afterEach(async () => {
  for (const pool of pools.splice(0)) {
    pool.dispose()
  }
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

class FakeStdin extends EventEmitter {
  paused = false
  resumed = false
  pause() {
    this.paused = true
    return this
  }
  resume() {
    this.resumed = true
    return this
  }
}

async function waitFor(condition: () => boolean, timeout = 3_000): Promise<void> {
  const deadline = Date.now() + timeout
  while (!condition() && Date.now() < deadline) await Bun.sleep(5)
  expect(condition()).toBe(true)
}

function fakePool(failure?: 'write' | 'flush' | 'end' | 'ack' | 'blocked') {
  const killed: number[] = []
  let spawned = 0
  const pool = new CliStandbyPool({
    buildStandbyArgs: () => ['fixture'],
    standbyCwd: () => '.',
    maxIdleMs: failure ? 60_000 : 50,
    replenishDelayMs: 5,
    activationTimeoutMs: 50,
    spawnFn: () => {
      const pid = ++spawned
      const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from(JSON.stringify({ type: CLI_STANDBY_READY_TYPE, pid }) + '\n'))
        },
      })
      return {
        pid, stdout, exitCode: null, exited: new Promise(() => {}),
        kill() { killed.push(pid) },
        stdin: {
          write() { if (failure === 'write') throw new Error('write failed') },
          async flush() {
            if (failure === 'flush') throw new Error('flush failed')
            if (failure === 'blocked') return new Promise(() => {})
          },
          async end() { if (failure === 'end') throw new Error('end failed') },
        },
      } as never
    },
  })
  pools.push(pool)
  return { pool, killed, spawned: () => spawned }
}

test.each(['write', 'flush', 'end', 'ack'] as const)(
  'failed %s retires the worker, falls back to cold spawn and replenishes',
  async (failure) => {
    const { pool, killed, spawned } = fakePool(failure)
    pool.warm()
    await waitFor(() => pool.isReady())
    expect(await pool.claim(['--print'], process.cwd(), {})).toBeNull()
    expect(killed).toEqual([1])
    await waitFor(() => spawned() === 2 && pool.isReady())
  },
)

test('a cold miss and an idle timeout both schedule one replacement, disposal cancels it', async () => {
  const { pool, killed, spawned } = fakePool()
  expect(await pool.claim([], '.', {})).toBeNull()
  expect(await pool.claim([], '.', {})).toBeNull()
  await waitFor(() => spawned() === 2 && pool.isReady(), 500)
  expect(killed).toEqual([1])
  pool.dispose()
  await Bun.sleep(15)
  expect(spawned()).toBe(2)
  expect(killed).toEqual([1, 2])
})

test('shutdown cancels a blocked activation without handing out the worker twice', async () => {
  const { pool, killed, spawned } = fakePool('blocked')
  pool.warm()
  await waitFor(() => pool.isReady())
  const activation = pool.claim(['--print'], process.cwd(), {})
  expect(await pool.claim([], '.', {})).toBeNull()
  pool.dispose()
  expect(await activation).toBeNull()
  expect(spawned()).toBe(1)
  expect(killed).toEqual([1])
})

describe('CLI warm standby (Zygote) protocol and handoff', () => {
  test('applyStandbyEnv replaces stale keys and sets incoming env cleanly', () => {
    const target: NodeJS.ProcessEnv = {
      STALE_KEY: 'old',
      SHARED_KEY: 'before',
    }
    applyStandbyEnv(target, {
      SHARED_KEY: 'after',
      FRESH_KEY: 'value',
    })
    expect(target.STALE_KEY).toBeUndefined()
    expect(target.SHARED_KEY).toBe('after')
    expect(target.FRESH_KEY).toBe('value')
    expect(target.COREPACK_ENABLE_AUTO_PIN).toBe('0')
  })

  test('activation applies split UTF-8 cwd, env and argv before acknowledgement', async () => {
    const stdin = new FakeStdin()
    const stdoutWrites: string[] = []
    const env: NodeJS.ProcessEnv = { OLD_VAR: 'drop-me' }
    let receivedCwd = ''
    let receivedArgv: string[] = []

    const handoffPromise = runCliStandbyHandoff({
      stdin: stdin as never,
      stdout: {
        write: (chunk: string | Uint8Array) => {
          stdoutWrites.push(String(chunk))
          return true
        },
      } as never,
      env,
      chdir: (dir) => {
        receivedCwd = dir
      },
      onSetArgv: (argv) => {
        receivedArgv = argv
      },
      pid: 4242,
    })

    expect(stdoutWrites).toEqual([
      `${JSON.stringify({ type: CLI_STANDBY_READY_TYPE, pid: 4242 })}\n`,
    ])

    const line = Buffer.from(
      `${JSON.stringify({
        type: CLI_STANDBY_ACTIVATE_TYPE,
        argv: ['--print', '--bare', '--sdk-url', 'ws://127.0.0.1:9999/ws'],
        cwd: '/workspace/目标',
        env: { SESSION_TOKEN: 'abc123' },
      })}\n`,
    )

    const splitAt = line.indexOf('目') + 1
    stdin.emit('data', line.subarray(0, splitAt))
    stdin.emit('data', line.subarray(splitAt))
    expect(await handoffPromise).toBe(true)
    expect(JSON.parse(stdoutWrites[1]!)).toEqual({ type: CLI_STANDBY_ACTIVATED_TYPE })
    expect(stdin.paused).toBe(true)
    expect(env.OLD_VAR).toBeUndefined()
    expect(env.SESSION_TOKEN).toBe('abc123')
    expect(receivedCwd).toBe('/workspace/目标')
    expect(env.CALLER_DIR).toBe(receivedCwd)
    expect(env.PWD).toBe(receivedCwd)
    expect(receivedArgv).toEqual([
      '--print',
      '--bare',
      '--sdk-url',
      'ws://127.0.0.1:9999/ws',
    ])
  })

  test('EOF before activation does not start the CLI', async () => {
    const stdin = new FakeStdin()
    const handoffPromise = runCliStandbyHandoff({
      stdin: stdin as never,
      stdout: { write: () => true } as never,
      env: {},
      chdir: () => {},
      onSetArgv: () => {},
    })
    stdin.emit('end')
    expect(await handoffPromise).toBe(false)
  })

  test('CliStandbyPool warms a real subprocess, claims it with unlocked stdout, and honors kill-switch', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'cloudspire-standby-pool-'))
    tempDirs.push(tempDir)
    const workerScript = [
      `console.log(JSON.stringify({ type: '${CLI_STANDBY_READY_TYPE}', pid: process.pid }));`,
      `const chunks = [];`,
      `for await (const chunk of Bun.stdin.stream()) { chunks.push(chunk); }`,
      `const line = Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8').trim();`,
      `const msg = JSON.parse(line);`,
      `console.log(JSON.stringify({ type: '${CLI_STANDBY_ACTIVATED_TYPE}' }));`,
      `console.log(JSON.stringify({ activated: true, argv: msg.argv, cwd: msg.cwd, marker: msg.env.ZYGOTE_MARKER }));`,
    ].join('\n')

    const env = createSandboxedTestEnvironment(tempDir)
    const pool = new CliStandbyPool({
      buildStandbyArgs: () => [process.execPath, '-e', workerScript, CLI_STANDBY_FLAG],
      standbyCwd: () => tempDir,
      standbyEnv: () => env,
      replenishDelayMs: 60_000,
    })
    pools.push(pool)
    pool.warm()

    const deadline = Date.now() + 5_000
    while (!pool.isReady() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    expect(pool.isReady()).toBe(true)

    const proc = await pool.claim(
      ['--print', '--sdk-url', 'ws://127.0.0.1:1/ws'],
      tempDir,
      { ...env, ZYGOTE_MARKER: 'instant-handoff' },
    )
    expect(proc).not.toBeNull()
    expect(pool.isReady()).toBe(false)

    // Verify stdout is unlocked and emits the post-activation output cleanly.
    const output = await new Response(proc!.stdout as ReadableStream).text()
    expect(await proc!.exited).toBe(0)
    expect(JSON.parse(output.trim())).toEqual({
      activated: true,
      argv: ['--print', '--sdk-url', 'ws://127.0.0.1:1/ws'],
      cwd: tempDir,
      marker: 'instant-handoff',
    })

    // Kill-switch prevents warming.
    const prev = process.env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE
    process.env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE = '1'
    try {
      expect(CliStandbyPool.isDisabledByEnv()).toBe(true)
      const disabledPool = new CliStandbyPool({
        buildStandbyArgs: () => [process.execPath, '-e', workerScript],
        standbyCwd: () => tempDir,
      })
      pools.push(disabledPool)
      disabledPool.warm()
      expect(disabledPool.isReady()).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE
      else process.env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE = prev
    }
  })
})
