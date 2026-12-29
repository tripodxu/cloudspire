import { expect, test } from 'bun:test'
import { computeColumn, scoreTable } from './columns.js'

const daily = 'site\tdate\tobs\test\tbase\nX\t1\t0\t1\t2\nY\t1\t5\t3\t5\nY\t2\t-999\t0\t2\nY\t3\t2\tNA\t1\nX\t2\t2\t8\t\n'
const columns = { reference: 'obs', estimate: 'est', baseline: 'base', keys: ['site', 'date'], missing: [-999] }

test('fair paired errors use one common mask, preserve zeros and report every exclusion', () => {
  const result = scoreTable(daily, columns)
  expect(result).toMatchObject({ rows: 5, valid: 2, missing: 3, minimum: 0, maximum: 5, sum: 5, mean: 2.5,
    paired: { biasCompareMinusColumn: -0.5, mae: 1.5, rmse: Math.sqrt(2.5) },
    baseline: { biasCompareMinusColumn: 1, mae: 1, rmse: Math.sqrt(2) },
    mseSkill: -0.25, uniqueKeys: true })
  expect(scoreTable(daily, { ...columns, baseline: undefined }).valid).toBe(3)
  expect(scoreTable('obs,est,base\r\n1,2,1\r\n', { ...columns, keys: undefined })).toMatchObject({
    mseSkill: null, uniqueKeys: null,
  })
})

test('rejects duplicates including excluded rows, ambiguous axes, corrupt values and zero overlap', () => {
  for (const table of [daily + 'Y\t2\t2\t6\t5\n', daily.replace('Y\t3', '\t3'),
    daily.replace('obs', 'base'), daily.replace('est', 'unknown'), daily.replace('\t2\n', '\t2\t3\n'),
    daily.replace('NA', '3mm'), daily.replace('NA', '1e309'), daily.replace('NA', '"2"')]) {
    expect(() => scoreTable(table, columns)).toThrow()
  }
  expect(() => scoreTable(daily, { ...columns, estimate: 'obs' })).toThrow()
  expect(() => scoreTable(daily, { ...columns, keys: ['site', 'site'] })).toThrow()
  expect(() => scoreTable(daily, { ...columns, missing: [0, 5, -999] })).toThrow()
  expect(() => computeColumn('a,b\n-1e308,1e308', 'a', 'b')).toThrow('Numeric overflow')
  expect(() => computeColumn('a,b\n0,1e-999', 'a', 'b')).toThrow('Expected finite decimal observations')
  expect(() => computeColumn('a\n1e308\n1e308', 'a')).toThrow('Numeric overflow')
  expect(() => scoreTable('obs,est,base\n0,1e280,1e-200', { ...columns, keys: undefined })).toThrow('Numeric overflow')
})

test('representable aggregate values survive intermediate overflow and widely separated scales', () => {
  const columns = { reference: 'x', estimate: 'y' }
  const wide = scoreTable('x,y\n1e308,0\n1e308,0\n-1e308,0\n-1e308,0', columns)
  expect(wide.sum).toBe(0)
  expect(wide.diagnostics.reference).toEqual({ mean: 0, populationStdDev: 1e308 })
  const offset = scoreTable('x,y\n0,1e-200\n0,1e308\n0,-1e308', columns)
  expect(offset.diagnostics.estimate.mean).toBe(1e-200 / 3)
  expect(offset.paired!.biasCompareMinusColumn).toBe(1e-200 / 3)
})

test('paired RMSE and skill survive tiny and huge residuals without changing the summary contract', () => {
  expect(computeColumn('a,b\n1,3\n3,2', 'a', 'b')).toEqual({
    column: 'a', rows: 2, valid: 2, missing: 0, minimum: 1, maximum: 3, sum: 4, mean: 2,
    paired: { compare: 'b', biasCompareMinusColumn: 0.5, mae: 1.5, rmse: Math.sqrt(2.5) },
  })
  for (const exponent of [-200, 280]) {
    const unit = Number('1e' + exponent)
    const text = 'obs,est,base\n0,' + unit + ',' + 2 * unit + '\n0,' + -unit + ',' + -2 * unit
    expect(computeColumn(text, 'obs', 'est').paired!.rmse / unit).toBeCloseTo(1, 14)
    const result = scoreTable(text, { ...columns, keys: undefined })
    expect(result.paired!.rmse / unit).toBeCloseTo(1, 14)
    expect(result.baseline!.rmse / unit).toBeCloseTo(2, 14)
    expect(result.mseSkill).toBeCloseTo(0.75, 14)
    expect(result.diagnostics.estimate.maxAbsoluteError).toBe(unit)
  }
  expect(computeColumn('x,y\n0,1e308\n0,1e308', 'x', 'y').paired).toMatchObject({
    rmse: 1e308, mae: 1e308, biasCompareMinusColumn: 1e308,
  })
})

test('diagnostics describe only jointly valid rows and retain the comparison minus reference sign', () => {
  const result = scoreTable(daily, columns)
  expect(result.diagnostics).toEqual({
    reference: { mean: 2.5, populationStdDev: 2.5 },
    estimate: { mean: 2, populationStdDev: 1, pearson: 1, maxAbsoluteError: 2 },
    baseline: { mean: 3.5, populationStdDev: 1.5, pearson: 1, maxAbsoluteError: 2 },
  })
  expect(result.paired!.biasCompareMinusColumn).toBe(-0.5)
  expect(result.baseline!.biasCompareMinusColumn).toBe(1)
  const reversed = scoreTable('x,y\n1,3\n2,2\n3,2', { reference: 'x', estimate: 'y' })
  expect(reversed.diagnostics.estimate.pearson).toBeCloseTo(-Math.sqrt(3) / 2, 14)
  expect(reversed.diagnostics.estimate.populationStdDev).toBeCloseTo(Math.sqrt(2) / 3, 14)
  expect(reversed.diagnostics).not.toHaveProperty('baseline')
  expect(reversed.diagnostics.estimate).not.toHaveProperty('rows')
})

test('correlation is centered, bounded, scale invariant and undefined for a constant or a single pair', () => {
  const pair = (values: string) => scoreTable('x,y\n' + values, { reference: 'x', estimate: 'y' }).diagnostics
  for (const values of ['1,2', '1,3\n1,4', '1,3\n2,3']) {
    expect(pair(values).estimate.pearson).toBeNull()
  }
  const shifted = pair('10000000000000000,2\n10000000000000002,0')
  expect(shifted.reference.populationStdDev).toBe(1)
  expect(shifted.estimate.pearson).toBe(-1)
  const scaled = pair('1e280,3e-200\n2e280,2e-200\n3e280,1e-200')
  expect(scaled.estimate.pearson).toBeCloseTo(-1, 14)
  expect(scaled.estimate.populationStdDev / 1e-200).toBeCloseTo(Math.sqrt(2 / 3), 14)
  expect(scaled.reference.populationStdDev / 1e280).toBeCloseTo(Math.sqrt(2 / 3), 14)
})

test('keeps signed extremes tied to data row numbers including gaps, not the filtered sample order', () => {
  const stats = scoreTable('x,y\n1,NA\n10,2\n-5,1\n0,0', { reference: 'x', estimate: 'y' })
  expect(stats.differences).toEqual({
    direction: 'estimate - reference', negative: 1, zero: 1, positive: 1, oppositeSigns: 1,
    minimum: { value: -8, row: 2 }, maximum: { value: 6, row: 3 },
  })
})

test('recomputes paired errors on complete coarser samples rather than averaging individual errors', () => {
  const columns = { reference: 'flux', estimate: 'test', baseline: 'control', keys: ['time'] }
  const series = ['time,flux,test,control', ...Array.from({ length: 48 }, (_, i) => {
    const day = Math.floor(i / 24) + 1, hour = i % 24
    return '2024-04-0' + day + 'T' + String(hour).padStart(2, '0') + ':00Z,' + [day, day + (i % 2 ? -1 : 1), 0].join(',')
  })].join('\n')
  const axis = { cadence: 'hour', aggregate: 'day', reduction: 'mean', column: 'time', stamp: 'start' } as const
  const out = scoreTable(series, columns, axis)
  expect(out.paired?.mae).toBe(1)
  expect(out.aggregate).toMatchObject({
    valid: 2, paired: { mae: 0, rmse: 0 }, mseSkill: 1,
    diagnostics: { reference: { mean: 1.5 }, estimate: { mean: 1.5, pearson: 1 } },
    first: '2024-04-01', last: '2024-04-02',
  })
  expect(scoreTable(series, columns, { ...axis, reduction: 'sum' }).aggregate?.mean).toBe(36)
  expect(() => scoreTable(series.replace('1,2,0', 'NA,2,0'), columns, axis)).toThrow(/missing/i)
  expect(() => scoreTable(series, columns, { ...axis, column: 'absent' })).toThrow(/time/i)
  expect(() => scoreTable(series, columns, { ...axis, column: 'test' })).toThrow(/time/i)
})

test('single-column statistics handle scientific notation, cancellation and gaps', () => {
  expect(computeColumn('\ufeffobs,val\n1e16,3\n1,2\n-1e16,1\nnull,0', 'obs')).toEqual({
    column: 'obs', rows: 4, valid: 3, missing: 1, minimum: -1e16, maximum: 1e16, sum: 1, mean: 1 / 3,
  })
  expect(computeColumn('x,y\n-1,+.3\n0,NaN', 'x', 'y').paired?.biasCompareMinusColumn).toBeCloseTo(1.3)
})
