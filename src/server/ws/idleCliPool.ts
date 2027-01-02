export type IdleCliHibernationReason =
  | 'lru_evict'
  | 'idle_timeout'
  | 'long_idle_timeout'

export type IdleCliPoolConfig = {
  /** Maximum idle CLI subprocesses retained simultaneously. 0 disables LRU cap. */
  maxIdle: number
  /** Number of most-recently-active idle CLIs allowed to use longIdleMs instead of idleMs. */
  keepWarmCount: number
  /** Hibernation timeout for background idle CLIs beyond keepWarmCount (ms). 0 disables. */
  idleMs: number
  /** Hibernation timeout for the warmest idle CLI(s) (ms). 0 disables. */
  longIdleMs: number
}

export const DEFAULT_MAX_IDLE_CLI_PROCESSES = 2
export const DEFAULT_KEEP_WARM_IDLE_CLI_PROCESSES = 1
export const DEFAULT_IDLE_CLI_HIBERNATE_MS = 30_000
export const DEFAULT_LONG_IDLE_CLI_HIBERNATE_MS = 0

let configOverride: Partial<IdleCliPoolConfig> | null = null

function parseNonNegativeIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export function getIdleCliPoolConfig(): IdleCliPoolConfig {
  const maxIdle = configOverride?.maxIdle ??
    parseNonNegativeIntEnv('CLOUDSPIRE_MAX_IDLE_CLI_PROCESSES', DEFAULT_MAX_IDLE_CLI_PROCESSES)
  const rawKeepWarm = configOverride?.keepWarmCount ??
    parseNonNegativeIntEnv('CLOUDSPIRE_KEEP_WARM_IDLE_CLI_PROCESSES', DEFAULT_KEEP_WARM_IDLE_CLI_PROCESSES)
  const keepWarmCount = maxIdle > 0 ? Math.min(rawKeepWarm, maxIdle) : rawKeepWarm
  const idleMs = configOverride?.idleMs ??
    parseNonNegativeIntEnv('CLOUDSPIRE_IDLE_CLI_HIBERNATE_MS', DEFAULT_IDLE_CLI_HIBERNATE_MS)
  const longIdleMs = configOverride?.longIdleMs ??
    parseNonNegativeIntEnv('CLOUDSPIRE_LONG_IDLE_CLI_HIBERNATE_MS', DEFAULT_LONG_IDLE_CLI_HIBERNATE_MS)
  return { maxIdle, keepWarmCount, idleMs, longIdleMs }
}

export function __setIdleCliPoolConfigForTests(override: Partial<IdleCliPoolConfig>): void {
  configOverride = { ...(configOverride ?? {}), ...override }
}

export function __resetIdleCliPoolConfigForTests(): void {
  configOverride = null
}

type IdleCliEntry = {
  sessionId: string
  instanceId: number | null
  idleSince: number
  timer: ReturnType<typeof setTimeout> | null
  scheduledDeadline: number | null
  scheduledReason: Exclude<IdleCliHibernationReason, 'lru_evict'> | null
}

export type IdleCliPoolCallbacks = {
  hasSession: (sessionId: string) => boolean
  getInstanceId: (sessionId: string) => number | null
  isEligible: (sessionId: string) => boolean
  onHibernate: (
    sessionId: string,
    expectedInstanceId: number | null,
    reason: IdleCliHibernationReason,
  ) => void
  getConfig?: () => IdleCliPoolConfig
  now?: () => number
}

/**
 * Tracks idle CLI subprocesses in LRU order (oldest first, MRU last) so open
 * desktop tabs can keep their WebSocket connected without holding one ~90 MiB
 * Bun CLI process per tab. Active turns, pending permissions, background tasks,
 * teams, Antigravity ACP sessions, and side chats are excluded by `isEligible`.
 */
export class IdleCliPool {
  private readonly entries = new Map<string, IdleCliEntry>()
  private readonly callbacks: IdleCliPoolCallbacks

  constructor(callbacks: IdleCliPoolCallbacks) {
    this.callbacks = callbacks
  }

  private now(): number {
    return this.callbacks.now ? this.callbacks.now() : Date.now()
  }

  private config(): IdleCliPoolConfig {
    return this.callbacks.getConfig ? this.callbacks.getConfig() : getIdleCliPoolConfig()
  }

  private clearTimer(entry: IdleCliEntry): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    entry.scheduledDeadline = null
    entry.scheduledReason = null
  }

  private pruneStaleEntries(): void {
    for (const [sessionId, entry] of [...this.entries.entries()]) {
      if (!this.callbacks.hasSession(sessionId)) {
        this.clearTimer(entry)
        this.entries.delete(sessionId)
        continue
      }
      const currentInstanceId = this.callbacks.getInstanceId(sessionId)
      if (entry.instanceId !== null && currentInstanceId !== null && currentInstanceId !== entry.instanceId) {
        this.clearTimer(entry)
        this.entries.delete(sessionId)
        continue
      }
      if (!this.callbacks.isEligible(sessionId)) {
        this.clearTimer(entry)
        this.entries.delete(sessionId)
      }
    }
  }

  private evictToLimit(limit: number, excludeSessionId?: string): number {
    if (limit < 0) return 0
    this.pruneStaleEntries()
    let evicted = 0
    for (const [sessionId, entry] of [...this.entries.entries()]) {
      if (this.entries.size <= limit) break
      if (sessionId === excludeSessionId) continue
      this.clearTimer(entry)
      this.entries.delete(sessionId)
      if (!this.callbacks.isEligible(sessionId)) continue
      const currentInstanceId = this.callbacks.getInstanceId(sessionId)
      if (entry.instanceId !== null && currentInstanceId !== null && currentInstanceId !== entry.instanceId) {
        continue
      }
      evicted += 1
      this.callbacks.onHibernate(sessionId, entry.instanceId, 'lru_evict')
    }
    return evicted
  }

  private rescheduleTimers(): void {
    const cfg = this.config()
    const now = this.now()
    const ordered = [...this.entries.values()]
    const total = ordered.length

    for (let index = 0; index < total; index++) {
      const entry = ordered[index]!
      const rankFromNewest = total - 1 - index
      const isWarmSlot = rankFromNewest < cfg.keepWarmCount
      const timeoutMs = isWarmSlot ? cfg.longIdleMs : cfg.idleMs
      const reason: Exclude<IdleCliHibernationReason, 'lru_evict'> = isWarmSlot
        ? 'long_idle_timeout'
        : 'idle_timeout'

      if (timeoutMs <= 0) {
        this.clearTimer(entry)
        continue
      }

      const deadline = entry.idleSince + timeoutMs
      if (
        entry.timer !== null &&
        entry.scheduledDeadline === deadline &&
        entry.scheduledReason === reason
      ) {
        continue
      }

      this.clearTimer(entry)
      const delayMs = Math.max(0, deadline - now)
      entry.scheduledDeadline = deadline
      entry.scheduledReason = reason
      const sessionId = entry.sessionId
      const expectedInstanceId = entry.instanceId
      const timer = setTimeout(() => {
        const current = this.entries.get(sessionId)
        if (!current || current.timer !== timer) return
        this.clearTimer(current)
        this.entries.delete(sessionId)
        if (!this.callbacks.hasSession(sessionId)) {
          this.rescheduleTimers()
          return
        }
        const liveInstanceId = this.callbacks.getInstanceId(sessionId)
        if (expectedInstanceId !== null && liveInstanceId !== null && liveInstanceId !== expectedInstanceId) {
          this.rescheduleTimers()
          return
        }
        if (!this.callbacks.isEligible(sessionId)) {
          this.rescheduleTimers()
          return
        }
        this.callbacks.onHibernate(sessionId, expectedInstanceId, reason)
        this.rescheduleTimers()
      }, delayMs)
      entry.timer = timer
    }
  }

  /** Record a session's CLI as idle, enforcing the LRU cap and two-tier timers. */
  markIdle(sessionId: string): boolean {
    if (!this.callbacks.isEligible(sessionId)) {
      this.remove(sessionId)
      return false
    }
    const existing = this.entries.get(sessionId)
    if (existing) {
      this.clearTimer(existing)
      this.entries.delete(sessionId)
    }
    const entry: IdleCliEntry = {
      sessionId,
      instanceId: this.callbacks.getInstanceId(sessionId),
      idleSince: this.now(),
      timer: null,
      scheduledDeadline: null,
      scheduledReason: null,
    }
    this.entries.set(sessionId, entry)

    const cfg = this.config()
    if (cfg.maxIdle > 0) {
      this.evictToLimit(cfg.maxIdle, sessionId)
    }
    this.rescheduleTimers()
    return true
  }

  /** Promote an already-idle session to MRU (e.g. tab focused/reconnected). */
  touch(sessionId: string): boolean {
    const existing = this.entries.get(sessionId)
    if (!existing) return false
    if (!this.callbacks.isEligible(sessionId)) {
      this.remove(sessionId)
      return false
    }
    this.clearTimer(existing)
    this.entries.delete(sessionId)
    existing.instanceId = this.callbacks.getInstanceId(sessionId)
    existing.idleSince = this.now()
    this.entries.set(sessionId, existing)
    this.rescheduleTimers()
    return true
  }

  /** Remove a session from the idle pool because it is starting or running work. */
  markBusy(sessionId: string): void {
    this.remove(sessionId)
  }

  /**
   * Free an idle slot before spawning a new CLI process when the idle pool is
   * already at or above `maxIdle`, avoiding a transient peak above the cap.
   */
  evictForIncomingStart(startingSessionId: string): number {
    this.remove(startingSessionId)
    const cfg = this.config()
    if (cfg.maxIdle <= 0) return 0
    this.pruneStaleEntries()
    if (this.entries.size < cfg.maxIdle) return 0
    const targetLimit = Math.max(0, cfg.maxIdle - 1)
    const evicted = this.evictToLimit(targetLimit, startingSessionId)
    if (evicted > 0) this.rescheduleTimers()
    return evicted
  }

  remove(sessionId: string): boolean {
    const existing = this.entries.get(sessionId)
    if (!existing) return false
    this.clearTimer(existing)
    this.entries.delete(sessionId)
    this.rescheduleTimers()
    return true
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.clearTimer(entry)
    }
    this.entries.clear()
  }

  getIdleSessionIds(): string[] {
    return [...this.entries.keys()]
  }

  size(): number {
    return this.entries.size
  }
}
