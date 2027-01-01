import { expect, test } from 'bun:test'
import { columnSpec, scoreTable, sharedTableSample } from './columns.js'

const columns = { reference: 'obs', estimate: 'new', baseline: 'old', keys: ['cell'], cellArea: 'area' }
const header = 'cell,obs,new,old,area'
const table = (a: string, b: string) => [header, 'A,0,0,2.5,' + a, 'B,0,4,2.5,' + b].join('\n')

test('the same grid triples can rank forecasts in opposite orders by area and by count', () => {
  const stats = scoreTable(table('3', '1'), columns)
  expect(stats.paired!.rmse).toBeCloseTo(Math.sqrt(8), 13)
  expect(stats.mseSkill).toBeLessThan(0)
  expect(stats.byArea).toMatchObject({
    column: 'area', listed: 4, used: 4, coverage: 1,
    estimate: { mae: 1, rmse: 2 }, baseline: { mae: 2.5, rmse: 2.5 },
    mseSkill: 0.36, orderChanged: true,
  })
  const rescaled = scoreTable(table('3000000', '1000000'), columns)
  expect(rescaled.byArea?.mseSkill).toBe(stats.byArea!.mseSkill)
  expect(rescaled.byArea?.estimate).toEqual(stats.byArea!.estimate)
  const equal = scoreTable(table('0.01', '0.01'), columns)
  expect(equal.byArea?.estimate.rmse).toBeCloseTo(equal.paired!.rmse, 12)
  expect(equal.byArea?.orderChanged).toBe(false)
  expect(scoreTable(table('3', '1'), { ...columns, cellArea: undefined })).not.toHaveProperty('byArea')
})

test('quality failures and missing observations retain area in the denominator exactly once', () => {
  const source = [header + ',flag', 'A,1,0,2,12,ok', 'B,2,7,NA,5,ok', 'C,NA,NA,NA,2,bad', 'D,1,2,1,1,ok']
  const selected = { ...columns, quality: { column: 'flag', allow: ['ok'] } }
  const one = scoreTable(source.join('\n'), selected)
  const two = scoreTable([source[0], ...source.slice(1).reverse()].join('\n'), selected)
  expect(two.byArea).toEqual(one.byArea!)
  expect(one).toMatchObject({
    rows: 4, valid: 2, missing: 1, qualityRejected: 1, byArea: {
      listed: 20, used: 13, coverage: 0.65, estimate: { mae: 1, rmse: 1 },
    },
  })
  expect(one.byArea?.baseline.rmse).toBeCloseTo(Math.sqrt(12 / 13), 13)
  expect(one.byArea?.mseSkill).toBeCloseTo(-1 / 12, 13)
})

test('require a real positive area for every listed cell, a distinct baseline, and unique grid keys', () => {
  for (const area of ['0', '-0.1', '1e-800', 'NA', 'NaN', '2 km2', 'Infinity', '']) {
    expect(() => scoreTable(table('1', area).replace('B,0,4,', 'B,NA,4,'), columns)).toThrow()
  }
  for (const change of [{ keys: undefined }, { baseline: undefined }, { cellArea: 'old' },
    { cellArea: 'cell' }, { quality: { column: 'area', allow: ['1'] } }]) {
    expect(columnSpec.safeParse({ ...columns, ...change }).success).toBe(false)
  }
  expect(() => scoreTable(table('1', '1').replace('B,', 'A,'), columns)).toThrow()
  expect(() => scoreTable(table('3', '1'), { ...columns, missing: [3] })).toThrow()
})

test('retain exact decimal ties, undefined skill, and finite weighted errors outside the range of binary squares', () => {
  const tie = [header, 'A,0.2,0.1,0.3,0.20', 'B,1,1,1,0.1'].join('\n')
  const tied = scoreTable(tie, columns).byArea!
  expect(tied.mseSkill).toBe(0)
  expect(tied.orderChanged).toBe(false)
  expect(tied.estimate).toEqual(tied.baseline)
  expect(scoreTable([header, 'A,0,1,0,4'].join('\n'), columns).byArea?.mseSkill).toBeNull()
  for (const v of ['1e180', '1e-180']) {
    const data = [header, 'A,0,' + v + ',' + v + ',1e200', 'B,0,' + v + ',' + v + ',2e200'].join('\n')
    expect(scoreTable(data, columns).byArea?.estimate.rmse).toBe(Number(v))
  }
})

test('integer areas reproduce an expanded equal-cell control, including signed errors and exclusions', () => {
  for (let k = 1; k <= 6; k++) {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      area: 1 + (3 * i + k) % 5,
      values: [i - 4, i === k ? 'NA' : i % 3 - k, 3 - i].join(','),
    }))
    const source = [header, ...rows.map(({ area, values }, i) => [i, values, area].join(','))].join('\n')
    const expanded = ['obs,new,old', ...rows.flatMap(({ area, values }) => Array<string>(area).fill(values))].join('\n')
    const control = scoreTable(expanded, { reference: 'obs', estimate: 'new', baseline: 'old' })
    const weighted = scoreTable(source, columns).byArea!
    expect(weighted.used).toBe(control.valid)
    expect(weighted.listed).toBe(control.rows)
    expect(weighted.estimate.rmse).toBeCloseTo(control.paired!.rmse, 12)
    expect(weighted.estimate.mae).toBeCloseTo(control.paired!.mae, 12)
    expect(weighted.mseSkill).toBeCloseTo(control.mseSkill!, 12)
  }
})

test('do not print a zero error or a tie when area weighting exceeds numeric resolution', () => {
  const tinyError = [header, 'A,0,1e-180,0,1e-200', 'B,0,0,1,1'].join('\n')
  const tinyGain = [header, 'A,0,0,1e-140,1e-70', 'B,0,1,1,1'].join('\n')
  expect(() => scoreTable(tinyError, columns)).toThrow(/numeric/)
  expect(() => scoreTable(tinyGain, columns)).toThrow(/numeric/)
})

test('changing cell areas cannot turn the same measurements into independent data', () => {
  const original = { text: table('3', '1'), columns }
  const adjusted = { text: table('1', '3'), columns }
  expect(sharedTableSample(original, adjusted)).toBe(true)
  expect(sharedTableSample(original, { text: table('1', '3').replace('B,0,', 'X,0,'), columns })).toBe(false)
})
