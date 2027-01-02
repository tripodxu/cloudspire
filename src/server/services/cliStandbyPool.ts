import {
  CLI_STANDBY_ACTIVATE_TYPE,
  CLI_STANDBY_ACTIVATED_TYPE,
  CLI_STANDBY_FLAG,
  isCliStandbyReadyMessage,
  type CliStandbyActivateMessage,
} from '../../entrypoints/cliStandbyProtocol.js'

export type StandbySubprocess = ReturnType<typeof Bun.spawn>

export type CliStandbyPoolOptions = {
  buildStandbyArgs: () => string[]
  standbyCwd: () => string
  standbyEnv?: () => Record<string, string | undefined>
  replenishDelayMs?: number
  maxIdleMs?: number
  activationTimeoutMs?: number
  spawnFn?: (
    args: string[],
    options: {
      cwd: string
      env: Record<string, string | undefined>
      stdin: 'pipe'
      stdout: 'pipe'
      stderr: 'pipe'
      windowsHide: true
    },
  ) => StandbySubprocess
}

type StandbySlot = {
  proc: StandbySubprocess
  reader: ReadableStreamDefaultReader<Uint8Array>
  pending: Uint8Array
  ready: boolean
  timer?: ReturnType<typeof setTimeout>
  cancelActivation?: () => void
}

// Banners are small NDJSON messages. Keep the remainder as bytes: a chunk
// can also contain part of the first multi-byte character of CLI stdout.
async function readBanner(slot: StandbySlot): Promise<unknown> {
  for (;;) {
    const end = slot.pending.indexOf(10)
    if (end !== -1) {
      const line = slot.pending.subarray(0, end)
      slot.pending = slot.pending.subarray(end + 1)
      return JSON.parse(new TextDecoder().decode(line))
    }
    if (slot.pending.length > 4096) throw new Error('Invalid CLI standby banner')
    const { done, value } = await slot.reader.read()
    if (done) throw new Error('CLI standby closed stdout')
    slot.pending = slot.pending.length ? Buffer.concat([slot.pending, value]) : value
  }
}

function handOffStdout(slot: StandbySlot): StandbySubprocess {
  // The original stream has been disturbed by the two banners. Give the
  // caller a fresh stream, preserving Bun's native Subprocess receiver.
  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      if (slot.pending.length) controller.enqueue(slot.pending)
    },
    async pull(controller) {
      const { done, value } = await slot.reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel(reason) {
      return slot.reader.cancel(reason)
    },
  })
  return new Proxy(slot.proc, {
    get(target, prop) {
      if (prop === 'stdout') return stdout
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** A single opt-in Bun process. Ownership transfers only after activation. */
export class CliStandbyPool {
  private slot: StandbySlot | null = null
  private replenishTimer?: ReturnType<typeof setTimeout>
  private disposed = false

  constructor(private readonly options: CliStandbyPoolOptions) {}

  static isDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE === '1' ||
      env.CLOUDSPIRE_DISABLE_CLI_ZYGOTE === 'true'
  }

  isReady(): boolean {
    return Boolean(this.slot?.ready && this.slot.proc.exitCode === null)
  }

  warm(): void {
    if (this.disposed || this.slot || CliStandbyPool.isDisabledByEnv()) return
    clearTimeout(this.replenishTimer)
    this.replenishTimer = undefined
    let proc: StandbySubprocess | undefined
    try {
      const args = this.options.buildStandbyArgs()
      if (!args.includes(CLI_STANDBY_FLAG)) args.push(CLI_STANDBY_FLAG)
      const spawn = this.options.spawnFn ?? Bun.spawn
      proc = spawn(args, {
        cwd: this.options.standbyCwd(),
        env: this.options.standbyEnv?.() ?? { ...process.env },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      })
      if (!proc.stdout || typeof proc.stdout === 'number') {
        proc.kill()
        return
      }
      const slot: StandbySlot = {
        proc, reader: proc.stdout.getReader(), pending: new Uint8Array(), ready: false,
      }
      this.slot = slot
      slot.timer = setTimeout(() => this.retire(slot), 15_000)
      slot.timer.unref?.()
      void this.awaitReady(slot)
      void proc.exited.then(() => {
        if (this.slot !== slot) return
        const wasReady = slot.ready
        this.retire(slot)
        // A launcher without standby support must not spin in a restart loop.
        if (wasReady) this.scheduleReplenish()
      })
    } catch {
      proc?.kill()
      // A later request can retry warming. Cold spawn is always available.
    }
  }

  private async awaitReady(slot: StandbySlot): Promise<void> {
    try {
      const banner = await readBanner(slot)
      if (this.slot !== slot) return
      if (!isCliStandbyReadyMessage(banner)) return this.retire(slot)
      clearTimeout(slot.timer)
      slot.ready = true
      const maxIdleMs = this.options.maxIdleMs ?? 15 * 60_000
      if (maxIdleMs <= 0) return
      slot.timer = setTimeout(() => {
        if (this.slot !== slot) return
        this.retire(slot)
        this.scheduleReplenish()
      }, maxIdleMs)
      slot.timer.unref?.()
    } catch {
      this.retire(slot)
    }
  }

  private scheduleReplenish(): void {
    if (this.disposed || this.slot || this.replenishTimer || CliStandbyPool.isDisabledByEnv()) return
    this.replenishTimer = setTimeout(() => {
      this.replenishTimer = undefined
      this.warm()
    }, this.options.replenishDelayMs ?? 1_500)
    this.replenishTimer.unref?.()
  }

  async claim(
    argv: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ): Promise<StandbySubprocess | null> {
    const slot = this.slot
    if (!slot || !this.isReady() || CliStandbyPool.isDisabledByEnv()) {
      this.scheduleReplenish()
      return null
    }
    // Reserve synchronously so concurrent starts cannot activate one process
    // twice. The pool still owns it during flush, acknowledgement and disposal.
    slot.ready = false
    clearTimeout(slot.timer)
    try {
      const activation = async () => {
        const stdin = slot.proc.stdin
        if (!stdin || typeof stdin === 'number') return false
        const message: CliStandbyActivateMessage = {
          type: CLI_STANDBY_ACTIVATE_TYPE,
          argv, cwd,
          env: Object.fromEntries(Object.entries(env).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          )),
        }
        await stdin.write(JSON.stringify(message) + '\n')
        await stdin.flush()
        await stdin.end()
        const ack = await readBanner(slot)
        return (ack as { type?: unknown } | null)?.type === CLI_STANDBY_ACTIVATED_TYPE
      }
      const activated = await Promise.race([
        activation(),
        new Promise<false>(resolve => {
          slot.cancelActivation = () => resolve(false)
          slot.timer = setTimeout(slot.cancelActivation, this.options.activationTimeoutMs ?? 2_000)
        }),
      ])
      if (!activated || this.slot !== slot || slot.proc.exitCode !== null) return null
      const proc = handOffStdout(slot)
      this.slot = null
      return proc
    } catch {
      return null
    } finally {
      clearTimeout(slot.timer)
      slot.cancelActivation = undefined
      this.retire(slot)
      this.scheduleReplenish()
    }
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.replenishTimer)
    if (this.slot) this.retire(this.slot)
  }

  private retire(slot: StandbySlot): void {
    if (this.slot !== slot) return
    this.slot = null
    clearTimeout(slot.timer)
    slot.cancelActivation?.()
    void slot.reader.cancel().catch(() => {})
    try {
      if (slot.proc.exitCode === null) slot.proc.kill()
    } catch {
      // The OS may already have reaped the process.
    }
  }
}
