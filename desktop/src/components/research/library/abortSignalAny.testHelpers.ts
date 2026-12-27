import { afterAll, beforeAll } from 'vitest'

// jsdom predates AbortSignal.any. Keep grant, timeout and modal cancellation live.
const needsAny = typeof AbortSignal.any !== 'function'
beforeAll(() => {
  if (needsAny) Object.defineProperty(AbortSignal, 'any', {
    configurable: true,
    value(signals: AbortSignal[]) {
      const combined = new AbortController()
      for (const signal of signals) {
        if (signal.aborted) combined.abort(signal.reason)
        else signal.addEventListener('abort', () => combined.abort(signal.reason), { once: true, signal: combined.signal })
      }
      return combined.signal
    },
  })
})
afterAll(() => {
  if (needsAny) Reflect.deleteProperty(AbortSignal, 'any')
})
