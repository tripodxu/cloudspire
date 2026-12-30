import { expect, test } from 'bun:test'
import { scoreTable } from './columns.js'
import { reviewBaseline, reviewPairs } from './pairReview.js'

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

const triple = { ...pair, baseline: 'z' }

test('symmetric decimal forecasts tie even after QC filtering, scientific notation and row deletion', () => {
  const text = 'x,y,z,q\n1,2,3,B\n.2,0.300,1E-1,A\nNA,1,0,A\n-.6,-.7,-5e-1,A\n1,1,2,A'
  const columns = { ...triple, quality: { column: 'q', allow: ['A'] } }
  const stats = scoreTable(text, columns)
  expect(reviewBaseline(text, columns, stats, true)).toMatchObject({
    verified: true, improved: 1, tied: 2, worsened: 0, excludedRows: 2,
    skillSign: 'positive', leaveOneOut: { firstChangedRow: 5, positive: 2, zero: 1 },
    absolute: { direction: 'positive', leaveOneOut: { firstChangedRow: 5, positive: 2, zero: 1 } },
  })
})

test('opposing decimal margins cancel exactly without flattening real differences or inventing a perfect control', () => {
  const text = 'x,y,z\n0.2,0.3,0.4\n1.2,1.4,1.1'
  const stats = scoreTable(text, triple)
  const deletion = { positive: 1, negative: 1, zero: 0, firstChangedRow: 1 }
  expect(stats.mseSkill).toBe(0)
  expect(reviewBaseline(text, triple, stats, true)).toMatchObject({
    verified: true, improved: 1, tied: 0, worsened: 1,
    skillSign: 'zero', leaveOneOut: deletion, absolute: { direction: 'zero', leaveOneOut: deletion },
  })
  const close = 'x,y,z\n1,1.00000000000000001,1.00000000000000002'
  const precise = scoreTable(close, triple)
  expect(precise).toMatchObject({
    mseSkill: 0.75, paired: { mae: 1e-17 }, baseline: { mae: 2e-17 },
    differences: { positive: 1, maximum: { value: 1e-17, row: 1 } },
    diagnostics: { estimate: { maxAbsoluteError: 1e-17 }, baseline: { maxAbsoluteError: 2e-17 } },
  })
  expect(reviewBaseline(close, triple, precise, true)).toMatchObject({
    verified: true, improved: 1, skillSign: 'positive', absolute: { direction: 'positive' },
  })
})

test('decimal means are rounded after summing, including exact cancellation and a narrow MAE margin', () => {
  const text = 'x,y,z\n0,0.1,0\n0,0.2,0\n0,-0.3,0'
  const stats = scoreTable(text, triple)
  expect(stats.paired?.biasCompareMinusColumn).toBe(0)
  expect(reviewBaseline(text, triple, stats, true)?.verified).toBe(true)
  const small = 'x,y,z\n0,1.0000000000000001,1\n0,1e-16,1.5e-16'
  const scores = scoreTable(small, triple)
  expect(scores.paired?.mae).toBe(0.5000000000000001)
  expect(scores.paired!.mae).toBeGreaterThanOrEqual(scores.baseline!.mae)
  expect(reviewBaseline(small, triple, scores, true)).toMatchObject({ verified: true, absolute: { direction: 'negative' } })
  expect(scoreTable('x,y,z\n0,9,10', triple).mseSkill).toBe(1 - 81 / 100)
})

test('calendar reductions retain within-row differences even when endpoints round to the same binary value', () => {
  const months = Array.from({ length: 12 }, (_, i) => '2012-' + String(i + 1).padStart(2, '0'))
  const text = ['date,x,y,z', ...months.map(month => month + ',1,1.00000000000000001,1.00000000000000002')].join('\n')
  for (const reduction of ['mean', 'sum'] as const) {
    const stats = scoreTable(text, triple, { column: 'date', cadence: 'month', aggregate: 'year', reduction })
    expect(stats.mseSkill).toBe(0.75)
    expect(stats.aggregate).toMatchObject({
      mseSkill: 0.75, paired: { mae: reduction === 'mean' ? 1e-17 : 1.2e-16 },
    })
  }
})

test('monthly means weight each completed month once and skip no leap day', () => {
  const rows = Array.from({ length: 60 }, (_, i) => {
    const day = new Date(Date.UTC(2016, 0, i + 1)).toISOString().slice(0, 10)
    return day + (i < 31 ? ',1,1.2,1.1' : ',1,0.8,0.9')
  })
  const text = ['date,x,y,z', ...rows.reverse()].join('\n')
  const calendar = { column: 'date', cadence: 'day', aggregate: 'month' } as const
  expect(scoreTable(text, triple, { ...calendar, reduction: 'mean' }).aggregate).toMatchObject({
    valid: 2, mseSkill: -3, paired: { biasCompareMinusColumn: 0, mae: 0.2 },
    baseline: { biasCompareMinusColumn: 0, mae: 0.1 },
  })
  expect(scoreTable(text, triple, { ...calendar, reduction: 'sum' }).aggregate).toMatchObject({
    valid: 2, mseSkill: -3, paired: { biasCompareMinusColumn: 0.2, mae: 6 },
  })
})

test('an unrepresentable nonzero residual never becomes a perfect control', () => {
  expect(() => scoreTable('x,y,z\n1e-323,2e-323,1.1e-323', triple)).toThrow('numeric range')
  expect(() => scoreTable('x,y,z\n1,2,0.' + '7'.repeat(800), triple)).toThrow('precision')
  expect(scoreTable('x,y,z\n0e999999,1,+2.00', triple).mseSkill).toBe(0.75)
})

test('MAE and MSE can favor opposite forecasts on the same QC-filtered triples', () => {
  const text = 'x,y,z,q\nNA,5,7,A\n0,0,50,R\n0,0,NA,A\n0,NA,8,A\n10,16,7,A\n10,10,13,A\n10,10,8,A'
  const columns = { ...triple, quality: { column: 'q', allow: ['A'] } }
  const stats = scoreTable(text, columns)
  const original = reviewBaseline(text, columns, stats)
  expect(original).not.toHaveProperty('absolute')
  expect(stats).toMatchObject({ paired: { mae: 2 }, baseline: { mae: 8 / 3 }, missing: 3, qualityRejected: 1 })
  const result = reviewBaseline(text, columns, stats, true)
  expect(result).toMatchObject({
    verified: true, pairedRows: 3, excludedRows: 4, skillSign: 'negative',
    absolute: { direction: 'positive', leaveOneOut: { positive: 1, negative: 1, zero: 1, firstChangedRow: 6 } },
  })
  expect(result).toEqual({ ...original, absolute: result!.absolute })
})

test('absolute error comparisons allow perfect baselines and count deletions that create or break ties', () => {
  const check = (rows: string) => {
    const text = 'x,y,z\n' + rows
    return reviewBaseline(text, triple, scoreTable(text, triple), true)
  }
  expect(check('0,0,0\n2,0,2')).toMatchObject({
    verified: true, skillSign: 'undefined',
    absolute: { direction: 'negative', leaveOneOut: { positive: 0, negative: 1, zero: 1, firstChangedRow: 2 } },
  })
  expect(check('0,0,0\n1,1,1')?.absolute).toEqual({
    direction: 'zero', leaveOneOut: { positive: 0, negative: 0, zero: 2 },
  })
  expect(check('0,-1,0\n1,1,2')?.absolute).toEqual({
    direction: 'zero', leaveOneOut: { positive: 1, negative: 1, zero: 0, firstChangedRow: 1 },
  })
  expect(check('3,5,3')?.absolute).toEqual({ direction: 'negative' })
})

test('absolute error direction survives cancellation even when both reported means round to the same value', () => {
  for (const small of [1, Number.MIN_VALUE]) {
    const text = 'x,y,z\n0,' + small + ',1e180\n0,1e180,0'
    const stats = scoreTable(text, triple)
    expect(stats.paired!.mae).toBe(stats.baseline!.mae)
    expect(reviewBaseline(text, triple, stats, true)?.absolute).toEqual({
      direction: 'negative', leaveOneOut: { positive: 1, negative: 1, zero: 0, firstChangedRow: 2 },
    })
  }
})

test('the baseline recheck uses one common sample and identifies a single row that reverses MSE skill', () => {
  const text = 'x,y,z,q\nNA,0,0,X\n1,1,NA,A\n0,0,5,A\n0,4,1,A\n0,2,2,A\n0,1,2,A'
  const columns = { ...triple, quality: { column: 'q', allow: ['A'] } }
  const stats = scoreTable(text, columns)
  expect(stats.mseSkill).toBeCloseTo(13 / 34, 12)
  expect(reviewBaseline(text, columns, stats)).toMatchObject({
    verified: true, pairedRows: 4, excludedRows: 2, improved: 2, tied: 1, worsened: 1,
    leaveOneOut: { positive: 3, negative: 1, zero: 0, undefinedCount: 0, firstChangedRow: 3 },
  })
  const altered = { ...stats, mseSkill: 0, baseline: { ...stats.baseline!, rmse: 0, compare: 'wrong' },
    paired: { ...stats.paired!, mae: -1 } }
  const checked = reviewBaseline(text, columns, altered)
  expect(checked?.verified).toBe(false)
  expect(checked?.discrepancies).toEqual(expect.arrayContaining(['mae', 'baseline.rmse', 'baseline.compare', 'mseSkill']))
  expect(reviewBaseline(text, columns, { ...stats, mseSkill: null })?.verified).toBe(false)
  expect(reviewBaseline(text, pair, stats)).toBeUndefined()
  expect(reviewBaseline(text, columns, scoreTable(text, pair))).toBeUndefined()
  const yearly = ['date,x,y,z', ...Array.from({ length: 12 }, (_, i) =>
    '2000-' + String(i + 1).padStart(2, '0') + ',1,2,3')].join('\n')
  const grouped = scoreTable(yearly, triple, { column: 'date', cadence: 'month', aggregate: 'year', reduction: 'mean' })
  expect(reviewBaseline(yearly, triple, grouped)).toBeUndefined()
  expect(reviewBaseline(yearly, triple, { ...grouped, aggregate: undefined })?.pairedRows).toBe(12)
})

test('the baseline recheck distinguishes ties and lost denominators from negative skill', () => {
  const checked = (rows: string) => {
    const text = 'x,y,z\n' + rows
    return reviewBaseline(text, triple, scoreTable(text, triple))
  }
  expect(checked('0,0,0\n0,1,0')).toMatchObject({ verified: true,
    leaveOneOut: { positive: 0, negative: 0, zero: 0, undefinedCount: 2 } })
  expect(checked('0,0,0\n0,0,2')).toMatchObject({ verified: true,
    leaveOneOut: { positive: 1, negative: 0, zero: 0, undefinedCount: 1, firstChangedRow: 2 } })
  expect(checked('0,0,1\n0,1,0')).toMatchObject({ verified: true, improved: 1, worsened: 1,
    leaveOneOut: { positive: 1, negative: 0, zero: 0, undefinedCount: 1, firstChangedRow: 1 } })
  expect(checked('0,1,1\n0,-2,2')).toMatchObject({ verified: true, tied: 2,
    leaveOneOut: { zero: 2, undefinedCount: 0 } })
  expect(checked('0,1,1\n0,-2,2')?.leaveOneOut).not.toHaveProperty('firstChangedRow')
  expect(checked('3,5,5')).not.toHaveProperty('leaveOneOut')
  for (const magnitude of [Number.MIN_VALUE, 1e-199, 1e200, 5e307]) {
    const value = String(magnitude)
    const stats = checked('0,0,' + value + '\n0,' + value + ',0\n0,0,' + value)
    expect(stats).toMatchObject({ verified: true, improved: 2, worsened: 1,
      leaveOneOut: { positive: 1, zero: 2, undefinedCount: 0, firstChangedRow: 1 } })
  }
})

test('baseline direction agrees with explicit removal and retains the unrounded sign at a near tie', () => {
  const cases = [[0, 0], [1, 1], [0, 1], [2, 0], [1, 3], [4, 2]] as const
  const sign = (rows: (typeof cases[number])[]) => {
    const model = rows.reduce((total, [a]) => total + a * a, 0)
    const control = rows.reduce((total, [, b]) => total + b * b, 0)
    return !control ? 'undefined' : model === control ? 'zero' : model < control ? 'positive' : 'negative'
  }
  for (const a of cases) for (const b of cases) for (const c of cases) {
    const rows = [a, b, c]
    const table = 'x,y,z\n' + rows.map(([m, z]) => [0, m, z].join(',')).join('\n')
    const result = reviewBaseline(table, triple, scoreTable(table, triple))
    const full = sign(rows)
    const after = rows.map((_, i) => sign(rows.filter((_, j) => i !== j)))
    expect(result?.skillSign).toBe(full)
    const first = after.findIndex(x => x !== full)
    expect(result?.leaveOneOut).toEqual({ positive: after.filter(x => x === 'positive').length,
      negative: after.filter(x => x === 'negative').length, zero: after.filter(x => x === 'zero').length,
      undefinedCount: after.filter(x => x === 'undefined').length, ...(first >= 0 && { firstChangedRow: first + 1 }) })
  }
  const text = 'x,y,z\n0,1e180,1e180\n0,1,2'
  const stats = scoreTable(text, triple)
  expect(stats.mseSkill).toBe(0)
  expect(reviewBaseline(text, triple, stats)).toMatchObject({ verified: true, skillSign: 'positive',
    leaveOneOut: { zero: 1, positive: 1, firstChangedRow: 2 } })
})
