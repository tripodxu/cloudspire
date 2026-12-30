import { expect, test } from 'bun:test'
import { reviewCounts } from './researchReview.js'

const id = 'c'.repeat(24)
const attempt = 'b'.repeat(24)
const score = { via: 'calculation', metric: 'paired.mae', value: 0, sameInputRun: attempt, id }

function report(links: unknown[]) {
  return { status: 'partial', blocked: 1, assessments: [
    { id: 'private_A', verdict: 'inconclusive', links, claim: 'private claim' },
    { id: 'private_B', verdict: 'blocked', links: [] },
  ] }
}

test('display counts describe reviewed links, not independent claims or free text in tool outputs', () => {
  const result = reviewCounts(report([
    { ...score, note: 'a private summary' },
    { via: 'program', id: attempt, programRead: 'd'.repeat(24), outputLine: 2 },
    { via: 'paper', id, section: 'body', paper: 'located', line: 9, endLine: 10 },
    { via: 'excerpt', id, start: 19, end: 52 },
    { via: 'observation', id, row: 4, utc: '2020-01-01T00:00:00.000Z', value: 0, metric: 'points.p0.value' },
  ]))
  expect(result).toEqual({ objectives: 2, blocked: 1, inconclusive: 1, methods: {
    calculations: 1, programs: 1, papers: 1, excerpts: 1, observations: 1, sameInput: 1,
  } })
  expect(JSON.stringify(result)).not.toMatch(/private|paired|2020|cccc|bbbb/)
})

test('legacy, inconsistent and partial method records cannot acquire a calculation or match label', () => {
  const excerpt = { id, via: 'excerpt', start: 1, end: 8 }
  for (const link of [
    null, { id }, { ...score, value: null }, { ...score, metric: 'points.p2.value' }, { ...score, sameInputRun: id },
    { ...score, sameInputRun: 'not-a-receipt' }, { ...excerpt, sameInputRun: attempt }, { ...excerpt, via: '__proto__' },
    { ...excerpt, via: 'paper' }, { ...excerpt, via: 'program' }, { ...excerpt, via: 'observation' },
    { ...excerpt, end: 1 },
  ]) {
    expect(reviewCounts(report([score, link]))).toEqual({ objectives: 2, blocked: 1, inconclusive: 1 })
  }
  expect(reviewCounts(report(Array(9).fill(score)))).not.toHaveProperty('methods')
  expect(reviewCounts({ ...report([score]), status: 'reviewed' })).toBeUndefined()
  expect(reviewCounts({ ...report([score]), blocked: 0 })).toBeUndefined()
})
