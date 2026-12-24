import { describe, expect, it } from 'bun:test'
import { validateCheckpointSequence, validateHistoryPages } from './session-open-benchmark'

const SESSION_ID = '0b0e1c5e-5e55-4a11-9b0b-0000000b0e1c'
const message = (id: string) => ({ id, sessionId: SESSION_ID })
const page = (messages: unknown[], nextCursor: string | null = null) => ({ status: 200 as const, body: { messages, page: { nextCursor } } })

describe('session-open history semantics', () => {
  it('accepts an exact ordered sequence across cursor pages', () => {
    const result = validateHistoryPages([
      page([message('a')], 'next'),
      page([message('b')]),
    ], ['a', 'b'])
    expect(result.failures).toEqual([])
    expect(result.idsDigest).toBe(result.expectedIdsDigest)
  })

  it('rejects an HTTP 200 response that returns no messages', () => {
    const result = validateHistoryPages([page([])], ['a'])
    expect(result.failures.some(failure => failure.includes('sequence differs'))).toBe(true)
  })

  it('rejects reordering, duplicates and wrong session identity', () => {
    const result = validateHistoryPages([page([message('b'), message('b'), { id: 'a', sessionId: 'other' }])], ['a', 'b'])
    expect(result.failures.some(failure => failure.includes('duplicate'))).toBe(true)
    expect(result.failures.some(failure => failure.includes('wrong session'))).toBe(true)
    expect(result.failures.some(failure => failure.includes('sequence differs'))).toBe(true)
  })

  it('rejects cursor cycles and non-200 pages', () => {
    const cycle = validateHistoryPages([page([message('a')], 'same'), page([message('b')], 'same')], ['a', 'b'])
    expect(cycle.failures.some(failure => failure.includes('cycle'))).toBe(true)
    const failed = validateHistoryPages([{ status: 500, body: null }], ['a'])
    expect(failed.failures.some(failure => failure.includes('500'))).toBe(true)
  })
})

describe('session-open checkpoint semantics', () => {
  it('accepts every user turn in stable order', () => {
    const body = { checkpoints: [
      { target: { targetUserMessageId: 'u1', userMessageIndex: 0 } },
      { target: { targetUserMessageId: 'u2', userMessageIndex: 1 } },
    ] }
    expect(validateCheckpointSequence(body, ['u1', 'u2']).failures).toEqual([])
  })

  it('rejects missing, reordered and incorrectly indexed turns', () => {
    expect(validateCheckpointSequence({ checkpoints: [] }, ['u1']).failures).not.toEqual([])
    expect(validateCheckpointSequence({ checkpoints: [
      { target: { targetUserMessageId: 'u2', userMessageIndex: 0 } },
      { target: { targetUserMessageId: 'u1', userMessageIndex: 2 } },
    ] }, ['u1', 'u2']).failures.length).toBeGreaterThanOrEqual(2)
    expect(validateCheckpointSequence({}, ['u1']).failures.some(failure => failure.includes('no checkpoints array'))).toBe(true)
  })
})
