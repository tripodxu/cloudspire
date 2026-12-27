import { expect, test } from 'bun:test'
import { reviewBudget } from './budget.js'
import { handleModelAdmission } from './model.js'

const consent = { version: 1, github: true }
const limits = { maxModelCalls: 2, maxModelTokens: 3200, maxContextTokens: 3000 }

test('denies zero, malformed, disabled, unbounded and cancelled review budgets', () => {
  const { signal } = new AbortController()
  for (const maxModelCalls of [0, -1, 1.5, 200, NaN, Infinity]) {
    expect(() => reviewBudget('project', consent, signal, { ...limits, maxModelCalls })).toThrow()
  }
  const spend = { inputBytes: 1, maxOutput: 1 }
  for (const selection of [undefined, {}, { ...consent, version: 0 }, { ...consent, github: false }]) {
    const budget = reviewBudget('project', selection, signal, limits)
    expect(() => budget.admit(spend)).toThrow()
    expect(budget.meter('s').calls).toBe(0)
  }
  const budget = reviewBudget('project', consent, AbortSignal.abort(), limits)
  expect(() => budget.admit(spend)).toThrow()
  expect(budget.meter('s').tokens).toBe(0)
  for (const invalid of [0, -1, Infinity, 0.1, 5000]) {
    const next = reviewBudget('project', consent, signal, limits)
    expect(() => next.admit({ inputBytes: 1, maxOutput: invalid })).toThrow()
    expect(next.meter('s').calls).toBe(0)
  }
})

test('an unknown provider charge keeps the full ceiling and cannot be spent on a fallback', () => {
  const { signal } = new AbortController()
  const budget = reviewBudget('project', consent, signal, limits)
  budget.admit({ inputBytes: 476, maxOutput: 100 })
  const snapshot = budget.meter('review')
  snapshot.limits.maxModelCalls = 1_000
  expect(() => budget.admit({ inputBytes: 476, maxOutput: 101 })).toThrow()
  expect(budget.meter('review')).toEqual({ sessionId: 'review', calls: 1, tokens: 1600, context: 1500, limits, denied: true })
  const second = reviewBudget('project', consent, signal, limits)
  second.admit({ inputBytes: 476, maxOutput: 1 })
  expect(() => second.admit({ inputBytes: 477, maxOutput: 1 })).toThrow()
  expect(second.meter('s')).toMatchObject({ calls: 1, context: 1500 })
})

test('an admission packet without a live approved turn cannot create model permission', async () => {
  for (const input of [
    { inputBytes: 100, maxOutput: 10 },
    { inputBytes: 100, maxOutput: 10, message: 'private' },
    { inputBytes: 100, maxOutput: 0 },
  ]) {
    const res = await handleModelAdmission(new Request('http://localhost/api/research/github/admit', {
      method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' },
    }), 'side-github-unknown')
    expect(res.status).toBe(403)
    expect(res.headers.get('x-should-retry')).toBe('false')
    expect(await res.text()).toBe('')
  }
})
