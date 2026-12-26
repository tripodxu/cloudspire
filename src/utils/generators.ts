const NO_VALUE = Symbol('NO_VALUE')

export async function lastX<A>(as: AsyncGenerator<A>): Promise<A> {
  let lastValue: A | typeof NO_VALUE = NO_VALUE
  for await (const a of as) {
    lastValue = a
  }
  if (lastValue === NO_VALUE) {
    throw new Error('No items in generator')
  }
  return lastValue
}

export async function returnValue<A>(
  as: AsyncGenerator<unknown, A>,
): Promise<A> {
  let e
  do {
    e = await as.next()
  } while (!e.done)
  return e.value
}

const READ_ERROR = Symbol('read error')
function failedRead(error: unknown) {
  return { [READ_ERROR]: error }
}

type PendingRead<A> = {
  next: () => void
  result?: IteratorResult<A, void> | ReturnType<typeof failedRead>
}

// Run all generators concurrently up to a concurrency cap, yielding values as they come in
export async function* all<A>(
  generators: AsyncGenerator<A, void>[],
  concurrencyCap = Infinity,
): AsyncGenerator<A, void> {
  if (generators.length === 1 && concurrencyCap > 0) {
    // Preserve one-item prefetch and handle a rejection even when the caller
    // stops after a yield. A single tool needs no scheduling set or wakeup.
    const source = generators[0]!
    let pending = source.next().catch(failedRead)
    while (true) {
      const result = await pending
      // Match the original race reaction before prefetching. A subscriber
      // to the same read may still cancel the source in this microtask.
      await undefined
      if (READ_ERROR in result) throw result[READ_ERROR]
      if (result.done === true) return
      pending = source.next().catch(failedRead)
      if (result.value !== undefined) yield result.value
    }
  }

  const waiting = [...generators].reverse()
  const active = new Set<PendingRead<A>>()
  let wake: ((read: PendingRead<A>) => void) | undefined

  function nextReady() {
    // Among results ready before this wait, insertion order wins.
    // Otherwise the first read to settle claims the waiting consumer.
    for (const read of active) {
      if (read.result) return read
    }
    return new Promise<PendingRead<A>>(resolve => { wake = resolve })
  }

  function start(generator: AsyncGenerator<A, void>) {
    const read: PendingRead<A> = { next }
    function settle(result: IteratorResult<A, void> | ReturnType<typeof failedRead>) {
      read.result = result
      wake?.(read)
      wake = undefined
    }
    function fail(error: unknown) {
      settle(failedRead(error))
    }
    // Subscribe once. Racing the same slow read again on every progress
    // event would retain a pair of reactions per event until it settled.
    function next() {
      read.result = undefined
      active.add(read)
      generator.next().then(settle, fail)
    }
    next()
  }

  try {
    while (active.size < concurrencyCap && waiting.length) {
      start(waiting.pop()!)
    }
    while (active.size) {
      const read = await nextReady()
      // Preserve the race reaction between a settled read and the consumer.
      await undefined
      active.delete(read)
      const result = read.result!
      if (READ_ERROR in result) throw result[READ_ERROR]
      if (result.done !== true) {
        read.next()
        if (result.value !== undefined) yield result.value
      } else if (waiting.length) {
        start(waiting.pop()!)
      }
    }
  } finally {
    // A slow source may still settle after the consumer stops.
    active.clear()
    waiting.length = 0
    wake = undefined
  }
}

export async function toArray<A>(
  generator: AsyncGenerator<A, void>,
): Promise<A[]> {
  const result: A[] = []
  for await (const a of generator) {
    result.push(a)
  }
  return result
}

export async function* fromArray<T>(values: T[]): AsyncGenerator<T, void> {
  for (const value of values) {
    yield value
  }
}
