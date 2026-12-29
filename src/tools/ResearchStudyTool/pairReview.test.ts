import { expect, test } from 'bun:test'
import { scoreTable } from './columns.js'
import { reviewPairs } from './pairReview.js'

const pair = { reference: 'x', estimate: 'y' }

test('the quality-aware recheck distinguishes rejected observations from numeric gaps', () => {
  const text = 'x,y,qc\n10,10,good\n50,10,rejected\n12,12,good\nNaN,0,good\n20,20,'
  const selection = { ...pair, quality: { column: 'qc', allow: ['good'] } }
  const stats = scoreTable(text, selection)
  expect(stats).toMatchObject({ valid: 2, qualityRejected: 2, missing: 1, paired: { mae: 0 } })
  expect(reviewPairs(text, selection, stats)).toMatchObject({ verified: true, pairedRows: 2, excludedRows: 3 })
  const wrong = reviewPairs(text, selection, { ...stats, qualityRejected: 1, missing: 2 })
  expect(wrong?.verified).toBe(false)
  expect(wrong?.discrepancies.sort()).toEqual(['missing', 'qualityRejected'])
  expect(reviewPairs(text, pair, stats)?.verified).toBe(false)
  expect(reviewPairs(text, selection, scoreTable(text, pair))?.verified).toBe(false)
})

function errors(residuals: number[]) {
  return ['x,y', ...residuals.map(value => '0,' + value)].join('\n')
}

function review(text: string) {
  return reviewPairs(text, pair, scoreTable(text, pair))
}

test('checks the common rows and splits them in original order, without sorting by key', () => {
  const text = '\uFEFFid\tx\ty\r\n8\t1\t3\r\n1\tNA\t8\r\n7\t2\t6\r\n2\t9\t-999\r\n' +
    '5\t8\t7\r\n4\t9\t7\r\n3\t-999\t2\r\n6\t4\t1\r\n'
  const columns = { ...pair, keys: ['id'], missing: [-999] }
  const stats = scoreTable(text, columns)
  expect(reviewPairs(text, columns, stats)).toEqual({
    verified: true, discrepancies: [], pairedRows: 5, excludedRows: 3,
    firstHalf: { count: 2, bias: 3, mae: 3 },
    secondHalf: { count: 3, bias: -2, mae: 2 },
    signRobustness: 'sensitive',
  })
  expect(reviewPairs(text, { ...pair, keys: ['id'] }, stats)?.verified).toBe(false)
})

test('detects wrong column direction, sample counts and reported metrics without echoing inputs', () => {
  const text = 'x,y\n1,3\n2,3\nNA,4'
  const stats = scoreTable(text, pair)
  const changed = {
    ...stats, column: 'private column', rows: 7, valid: 3, missing: 0, mean: 2,
    paired: { compare: 'other', biasCompareMinusColumn: -1.5, mae: 0, rmse: NaN },
    diagnostics: { ...stats.diagnostics, estimate: { ...stats.diagnostics.estimate, mean: 0 } },
  }
  const result = reviewPairs(text, pair, changed)
  expect(result?.verified).toBe(false)
  expect(result?.discrepancies.sort()).toEqual([
    'bias', 'column', 'compare', 'estimateMean', 'mae', 'mean', 'missing', 'rmse', 'rows', 'valid',
  ])
  expect(reviewPairs(text, pair, stats)?.verified).toBe(true)
})

test('rejects an incorrect RMSE even where bias, mean absolute error and extremes match', () => {
  const original = errors([0, 1, 3, 4])
  const replacement = errors([0, 2, 2, 4])
  const result = reviewPairs(replacement, pair, scoreTable(original, pair))
  expect(result?.discrepancies).toContain('rmse')
  expect(result?.verified).toBe(false)
})

test('the advertised relative tolerance admits rounding noise only within its bound', () => {
  const text = errors([1, 1])
  const stats = scoreTable(text, pair)
  const shifted = (steps: number) => reviewPairs(text, pair, {
    ...stats, paired: { ...stats.paired!, mae: 1 + steps * Number.EPSILON },
  })
  expect(shifted(16)?.verified).toBe(true)
  expect(shifted(17)?.discrepancies).toEqual(['mae'])
})

test('one-row deletions include reversals and ties, and respect the minimum sample sizes', () => {
  expect(review(errors([2]))).toEqual({ verified: true, discrepancies: [], pairedRows: 1, excludedRows: 0 })
  for (const [values, expected] of [
    [[0, 0], 'zero'], [[0, 1], 'sensitive'], [[1, 1, -1], 'sensitive'],
    [[2, -3, 2], 'sensitive'], [[2, -1, 2], 'positive'], [[-2, 1, -2], 'negative'],
  ] as const) {
    const result = review(errors([...values]))
    expect(result?.verified).toBe(true)
    expect(result?.firstHalf).toBeUndefined()
    expect(result?.secondHalf).toBeUndefined()
    expect(result?.signRobustness).toBe(expected)
  }
  expect(review(errors([-1, 2, 2, 1]))?.firstHalf).toEqual({ count: 2, bias: 0.5, mae: 1.5 })
})

test('matches explicit row deletion for every triple of small signed integers', () => {
  const values = [-2, -1, 0, 1, 2]
  for (const a of values) for (const b of values) for (const c of values) {
    const remaining = [a + b, a + c, b + c]
    const expected = remaining.every(x => x === 0) ? 'zero' :
      remaining.every(x => x > 0) ? 'positive' : remaining.every(x => x < 0) ? 'negative' : 'sensitive'
    expect(review(errors([a, b, c]))?.signRobustness).toBe(expected)
  }
})

test('preserves small remaining values even when total minus largest rounds to zero', () => {
  for (const sign of [-1, 1]) {
    const result = review(errors([sign * 1e308, sign * 1e-200]))
    expect(result?.verified).toBe(true)
    expect(result?.signRobustness).toBe(sign > 0 ? 'positive' : 'negative')
  }
  const huge = review(errors([1e308, 1e308, 1e308, 1e308]))
  expect(huge?.verified).toBe(true)
  expect(huge?.secondHalf?.bias).toBe(1e308)
  expect(huge?.firstHalf?.mae).toBe(1e308)
  expect(review(errors([1e308, 1e-200, -1e308]))?.verified).toBe(true)
  const tiny = errors([1e-200, -1e-200])
  const stats = scoreTable(tiny, pair)
  expect(reviewPairs(tiny, pair, stats)?.verified).toBe(true)
  expect(reviewPairs(tiny, pair, { ...stats, paired: { ...stats.paired!, rmse: 0 } })?.discrepancies)
    .toEqual(['rmse'])
})

test('computes bias from paired differences even when rounded series means lose the offset', () => {
  const text = 'x,y\n1e16,10000000000000002\n1e16,1e16\n1e16,1e16\n1e16,1e16'
  const stats = scoreTable(text, pair)
  expect(stats.diagnostics.estimate.mean - stats.diagnostics.reference.mean).toBe(0)
  const result = reviewPairs(text, pair, stats)
  expect(result?.verified).toBe(true)
  expect(result?.firstHalf?.bias).toBe(1)
  expect(result?.signRobustness).toBe('sensitive')
  const tiny = review(errors([Number.MIN_VALUE, Number.MIN_VALUE, 0, 0]))
  expect(tiny?.verified).toBe(true)
  expect(tiny?.firstHalf?.mae).toBe(Number.MIN_VALUE)
  expect(tiny?.signRobustness).toBe('positive')
})

test('refuses invalid rows, ambiguous keys, and unsupported baseline comparisons', () => {
  const stats = scoreTable(errors([1]), pair)
  for (const text of ['x,y\n1,NA', 'x,y\n1,2,3', 'x,y\n1,1e-800', 'x,y\n-1e308,1e308']) {
    expect(reviewPairs(text, pair, stats)).toBeUndefined()
  }
  const duplicate = 'id,x,y\na,0,1\na,NA,1'
  expect(reviewPairs(duplicate, { ...pair, keys: ['id'] }, stats)).toBeUndefined()
  const text = 'x,y,z\n0,1,2'
  const triples = { ...pair, baseline: 'z' }
  expect(reviewPairs(text, triples, scoreTable(text, triples))).toBeUndefined()
  expect(reviewPairs(text, pair, scoreTable(text, triples))).toBeUndefined()
})

test('checks only the original pairs when the caller explicitly omits a calendar result', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ['2000-' + String(i + 1).padStart(2, '0'), i, i + 1].join(','))
  const text = ['date,x,y', ...rows].join('\n')
  const stats = scoreTable(text, pair, { column: 'date', cadence: 'month', aggregate: 'year', reduction: 'mean' })
  expect(reviewPairs(text, pair, stats)).toBeUndefined()
  expect(reviewPairs(text, pair, { ...stats, aggregate: undefined })).toMatchObject({
    verified: true, pairedRows: 12, signRobustness: 'positive',
  })
})
