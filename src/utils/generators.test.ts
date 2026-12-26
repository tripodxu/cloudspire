import { describe, expect, test } from 'bun:test'
import { all, fromArray, toArray } from './generators.js'

describe('all', () => {
  test('a pending read retains a bounded number of subscriptions during fast progress', async () => {
    const release = Promise.withResolvers<void>()
    let subscriptions = 0
    // Each .then on this promise or its descendants constructs one more
    // promise of the same species. Count only the blocked read's chain.
    class Tracked<T> extends Promise<T> {
      constructor(executor: ConstructorParameters<typeof Promise<T>>[0]) {
        super(executor)
        subscriptions++
      }
    }
    const slow = (async function* () {
      await release.promise
      yield -1
    })()
    const read = slow.next.bind(slow)
    slow.next = () => new Tracked(resolve => resolve(read()))
    const progress = Array.from({ length: 256 }, (_, i) => i)
    const stream = all([slow, fromArray(progress)])
    expect((await stream.next()).value).toBe(0)
    const initial = subscriptions
    for (const value of progress.slice(1)) {
      expect((await stream.next()).value).toBe(value)
    }
    const blocked = subscriptions
    release.resolve()
    expect(await toArray(stream)).toEqual([-1])
    expect(blocked).toBe(initial)
  })

  test('selects the first to settle while waiting and uses active order when already ready', async () => {
    const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>())
    const sources = gates.map((gate, i) => (async function* () {
      await gate.promise
      yield i
    })())
    const stream = all(sources)
    const first = stream.next()
    gates[2]!.resolve()
    expect((await first).value).toBe(2)
    gates[1]!.resolve()
    gates[0]!.resolve()
    // Hold the consumer until both results are already available.
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(await toArray(stream)).toEqual([0, 1])
  })

  test('rotates ready sources, skips only undefined and fills completed slots', async () => {
    const values = await toArray(all([
      fromArray<unknown>([0, '', undefined, 'a']),
      fromArray<unknown>([false, null]),
      fromArray<unknown>(['b']),
    ], 2))
    expect(values).toEqual([0, false, '', null, 'a', 'b'])
    expect(await toArray(all([]))).toEqual([])
    expect(await toArray(all([fromArray([1])], 0))).toEqual([])
  })

  test('prefetches only one value and starts no queued source on early exit', async () => {
    const started: number[] = []
    async function* source(id: number) {
      for (let i = 0; i < 4; i++) {
        started.push(id)
        yield i
      }
    }
    const stream = all([source(1), source(2)], 1)
    expect((await stream.next()).value).toBe(0)
    await stream.return()
    expect(started).toEqual([1, 1])
  })

  test('a sole source observes cancellation between the first read and prefetch', async () => {
    const controller = new AbortController()
    const source = (async function* () {
      yield 'started'
      if (!controller.signal.aborted) yield 'continued'
    })()
    const read = source.next.bind(source)
    let firstRead: ReturnType<typeof read> | undefined
    source.next = () => {
      const pending = read()
      firstRead ??= pending
      return pending
    }

    const combined = all([source])
    const first = combined.next()
    // Cancellation from a subscriber to the same read must reach the
    // source before the next step is prefetched.
    await firstRead
    await undefined
    controller.abort()
    expect((await first).value).toBe('started')
    expect((await combined.next()).done).toBe(true)
  })

  test('a sole source prefetches once, skips undefined and preserves a late failure', async () => {
    const failed = new Error('late failure')
    const seen: number[] = []
    async function* solo() {
      seen.push(1)
      yield undefined
      yield 'first'
      seen.push(2)
      throw failed
    }
    const output = all([solo()])
    expect((await output.next()).value).toBe('first')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(seen).toEqual([1, 2])
    await expect(output.next()).rejects.toBe(failed)
    const stopped = all([solo()])
    expect((await stopped.next()).value).toBe('first')
    await stopped.return()
    expect(await toArray(all([solo()], 0))).toEqual([])
    expect(seen).toEqual([1, 2, 1, 2])
  })

  test('propagates a failed read without starting the waiting source', async () => {
    const error = new Error('tool failed')
    async function* failing() {
      yield 1
      throw error
    }
    const waiting = fromArray([2])
    const stream = all([failing(), waiting], 1)
    expect((await stream.next()).value).toBe(1)
    await expect(stream.next()).rejects.toBe(error)
    expect((await waiting.next()).value).toBe(2)
  })

  test('a cancelled read throws its original reason while another tool is pending', async () => {
    const controller = new AbortController()
    const release = Promise.withResolvers<void>()
    async function* cancelled() {
      yield 'running'
      await new Promise<void>(resolve =>
        controller.signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      controller.signal.throwIfAborted()
    }
    async function* slow() {
      await release.promise
      yield 'finished'
    }
    const stream = all([cancelled(), slow()])
    expect((await stream.next()).value).toBe('running')
    const next = stream.next()
    controller.abort(new Error('cancelled'))
    await expect(next).rejects.toBe(controller.signal.reason)
    release.resolve()
  })
})
