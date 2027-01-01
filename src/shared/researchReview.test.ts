import { expect, test } from 'bun:test'
import { reviewCounts, reviewMethodsFor } from './researchReview.js'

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

test('an unresolved objective cannot borrow a calculation from a sibling in the same review', () => {
  const rows = report([score]).assessments
  expect(reviewMethodsFor([rows[0]!])).toMatchObject({ calculations: 1, sameInput: 1 })
  expect(reviewMethodsFor([rows[1]!])).toBeUndefined()
  expect(reviewMethodsFor([{ links: [{ via: 'calculation', id, value: 4 }] }])).toBeUndefined()
})

test('only qualified diagnostic points and arithmetic count as observations and calculations', () => {
  const calculation = { via: 'calculation', scope: 'diagnostic', id, metric: 'combined.value', value: -2 }
  expect(reviewCounts(report([calculation]))?.methods).toMatchObject({ calculations: 1, sameInput: 0 })
  for (const invalid of [{ via: 'excerpt' }, { metric: 'paired.rmse' }, { sameInputRun: attempt }, { value: Infinity }]) {
    expect(reviewCounts(report([{ ...calculation, ...invalid }]))?.methods).toBeUndefined()
  }
  const point = { via: 'observation', scope: 'diagnostic', metric: 'points.p0.value', value: 5,
    id, row: 1, utc: '2024-03-02T11:00:00.000Z' }
  const limited = report([point, calculation])
  limited.assessments[0]!.verdict = 'blocked'
  limited.blocked++
  expect(reviewCounts(limited)?.methods).toMatchObject({ observations: 1, calculations: 1 })
  expect(reviewCounts(report([{ ...point, metric: 'points.p1.value' }]))?.methods).toBeUndefined()
  for (const verdict of ['supported', 'refuted']) {
    const input = report([calculation])
    input.assessments[0]!.verdict = verdict
    expect(reviewCounts({ ...input, assessments: [{ id: 'x', verdict, links: [point] }],
      status: 'reviewed', blocked: 0 })?.methods).toBeUndefined()
    expect(reviewCounts(input)?.methods).toBeUndefined()
  }
})

test('a partial grid can report area coverage without certifying skill or an independent run', () => {
  const area = { via: 'calculation', scope: 'diagnostic', id, metric: 'byArea.coverage', value: 0.75 }
  expect(reviewCounts(report([area]))?.methods).toMatchObject({ calculations: 1, sameInput: 0 })
  for (const verdict of ['supported', 'refuted']) {
    expect(reviewMethodsFor([{ verdict, links: [area] }])).toBeUndefined()
  }
  for (const extra of [{ sameInputRun: attempt }, { via: 'observation' }, { value: -1 }, { value: 1.1 },
    { value: '0.75' }, { metric: 'byArea.coverage.private' }]) {
    expect(reviewCounts(report([{ ...area, ...extra }]))?.methods).toBeUndefined()
  }
})

test('a second definition passage is visible only as context for a single located paper', () => {
  const scope = { start: 12, end: 28, line: 3, endLine: 4, quote: 'private definition' }
  const proof = { via: 'paper', id, section: 'body', paper: 'located', start: 40, end: 58, line: 9, endLine: 9, scope }
  const counts = reviewCounts(report([proof]))
  expect(counts?.methods).toMatchObject({ papers: 1, scopes: 1 })
  expect(JSON.stringify(counts)).not.toMatch(/private|definition|cccc/)
  for (const bad of [null, { ...scope, end: 42 }, { ...scope, line: 5 }, { ...scope, start: -1 }]) {
    expect(reviewCounts(report([{ ...proof, scope: bad }]))?.methods).toBeUndefined()
  }
  expect(reviewCounts(report([{ ...score, scope }]))?.methods).toBeUndefined()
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
