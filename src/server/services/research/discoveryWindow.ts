type Identity = {
  ports: object
  adapter: object
  wait?: object
  plan: string
}

type SharedRead<T> = Identity & {
  promise: Promise<T | undefined>
  readers: number
  until?: number
  close: () => void
}

type Turn = { turn: AbortSignal; deadline: AbortSignal; timeout: AbortSignal; now: () => number }

// One pool per index. Each grant is obtained afresh by the caller. Only the
// public plan and a validated, bounded projection may outlive an active read.
export function discoveryWindow<T>() {
  const windows = new WeakMap<AbortSignal, Set<SharedRead<T>>>()
  return async function read(
    grant: AbortSignal, key: Identity, { turn, deadline, timeout, now }: Turn,
    start: (signal: AbortSignal) => Promise<{ value: T; until?: number }>,
  ): Promise<T | undefined> {
    if (grant.aborted || deadline.aborted) return
    const slots = windows.get(grant) ?? new Set<SharedRead<T>>()
    windows.set(grant, slots)
    let shared: SharedRead<T> | undefined
    for (const slot of slots) {
      if (slot.until !== undefined && slot.until <= now()) slot.close()
      else if (slot.ports === key.ports && slot.adapter === key.adapter && slot.wait === key.wait &&
        slot.plan === key.plan) shared = slot
    }
    // The initial budget belongs to the underlying operation, not its first
    // reader. Later readers may leave earlier, but can never extend that budget.
    const reader = shared ? deadline : turn
    if (!shared) {
      if (slots.size >= 8) return (await start(AbortSignal.any([grant, deadline]))).value
      const controller = new AbortController()
      const active = AbortSignal.any([controller.signal, timeout])
      let timer: ReturnType<typeof setTimeout> | undefined
      const release = () => {
        slots.delete(slot)
        grant.removeEventListener('abort', close)
        clearTimeout(timer)
      }
      const close = () => {
        release()
        if (slot.until === undefined) controller.abort()
      }
      const promise: Promise<T | undefined> = Promise.resolve().then(async () => {
        try {
          if (active.aborted) return
          const { value, until } = await start(active)
          const remaining = until === undefined ? 0 : until - now()
          if (remaining > 0 && !active.aborted) {
            slot.until = until
            timer = setTimeout(release, remaining)
            timer.unref?.()
          }
          return value
        } finally {
          if (!timer) release()
        }
      })
      const slot: SharedRead<T> = { ...key, promise, readers: 0, close }
      grant.addEventListener('abort', close, { once: true })
      slots.add(slot)
      shared = slot
    }
    if (shared.until !== undefined) return shared.promise
    const slot = shared
    slot.readers++
    const interrupted = Promise.withResolvers<undefined>()
    const stop = () => {
      if (--slot.readers === 0) slot.close()
      interrupted.resolve(undefined)
    }
    reader.addEventListener('abort', stop, { once: true })
    try { return await Promise.race([slot.promise, interrupted.promise]) }
    finally {
      reader.removeEventListener('abort', stop)
      if (!reader.aborted) slot.readers--
    }
  }
}
