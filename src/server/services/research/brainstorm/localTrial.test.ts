import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { localTrialResultSchema, type LocalTrial } from '../../../../shared/researchLocalTrial.js'
import { evaluateLocalTrial } from './localTrial.js'

const ending = '2024-03-01T08:00+08:00'
const rain = { version: 1, method: 'rain-24h', endTime: ending, threshold: 2.4 } as const
const pair = {
  version: 1, method: 'paired-mae', endTime: ending,
  unit: 'degC', stepHours: 6, count: 3, threshold: 1,
} as const
const stamp = (hours: number) => new Date(Date.parse(ending) + hours * 3600000).toISOString().slice(0, 16) + 'Z'
const rHeader = 'end_time,amount_mm'
const pHeader = 'issue_time,valid_time,unit,obs,baseline,candidate'
const hourly = Array.from({ length: 24 }, (_, i) => stamp(i - 23) + ',0.100')
const paired = [
  [stamp(-18), stamp(-12), 'degC', -2, -5, -1],
  [stamp(-12), stamp(-6), 'degC', 0, 2, -1],
  [stamp(-6), ending, 'degC', 10, 11, 11],
].map(row => row.join(','))

function check(spec: LocalTrial, header: string, rows: string[]) {
  const result = evaluateLocalTrial(spec, [header, ...rows].join('\n'))
  expect(localTrialResultSchema.safeParse(result).success).toBeTrue()
  return result
}

function blocked(spec: LocalTrial, header: string, rows: string[], code: string, line?: number) {
  const result = check(spec, header, rows)
  expect(result.status).toBe('insufficient')
  expect(result.issues.some(issue => issue.code === code && (!line || issue.line === line))).toBeTrue()
  expect(result.rain).toBeUndefined()
  expect(result.paired).toBeUndefined()
  return result
}

test('24 hourly increments use the open-left UTC window across leap day and exact decimal thresholds', () => {
  const rows = [stamp(-24) + ',500', ...hourly.toReversed(), stamp(1) + ',900']
  const result = check(rain, rHeader, rows)
  expect(result).toMatchObject({
    validRows: 24, expectedRows: 24, outsideRows: 2, issues: [], status: 'met', rain: { totalMm: 2.4 },
  })
  expect(check({ ...rain, threshold: 2.401 }, rHeader, hourly).status).toBe('not-met')
  expect(check({ ...rain, threshold: 0.001 }, rHeader, hourly.map(row => row.replace('0.100', '0'))).rain?.totalMm).toBe(0)
  const milli = hourly.map(row => row.replace('0.100', '1.001'))
  expect(check({ ...rain, threshold: 24.024 }, rHeader, milli).status).toBe('met')
})

test('source fingerprint covers the unmodified input, including tab separators and line endings', () => {
  const raw = '\uFEFF' + [rHeader, ...hourly, ''].join('\r\n').replaceAll(',', '\t')
  const result = evaluateLocalTrial(rain, raw)
  expect(result.status).toBe('met')
  expect(result.sourceDigest).toBe(createHash('sha256').update(raw).digest('hex'))
  expect(result.sourceDigest).not.toBe(check(rain, rHeader, hourly).sourceDigest)
  expect(JSON.stringify(result)).not.toContain(stamp(-6))
})

test('a missing interval or an equivalent duplicate instant cannot be summed as an independent reading', () => {
  const partial = blocked(rain, rHeader, hourly.slice(1), 'coverage')
  expect(partial.validRows).toBe(23)
  expect(partial.issues).toEqual([{ code: 'coverage', count: 1 }])
  const repeated = blocked(rain, rHeader, [...hourly, ending + ',0.100'], 'duplicate', 26)
  expect(repeated.validRows).toBe(23)
  const offGrid = stamp(-1).replace(':00Z', ':30Z') + ',1'
  blocked(rain, rHeader, [offGrid, ...hourly], 'step', 2)
  const badDates = ['2023-02-29T00:00Z,1', '2024-03-01T00:00,1']
  const dates = blocked(rain, rHeader, [...badDates, ...hourly], 'timestamp', 2)
  expect(dates.issues).toEqual([{ code: 'timestamp', line: 2, count: 2 }])
})

test('reject rates, unsupported syntax and invalid readings without emitting raw content', () => {
  for (const header of ['end_time,amount_m', 'end_time,rate_mm_h', 'origin,accumulated', 'end_time,amount_mm,extra']) {
    blocked(rain, header, hourly, 'header', 1)
  }
  const when = stamp(-23) + ','
  for (const value of ['NA', '', ' NaN ', 'null', 'N/A']) blocked(rain, rHeader, [when + value, ...hourly.slice(1)], 'missing', 2)
  for (const value of ['1e2', '0.0001', '100000.001', '=private', 'Infinity', '3 mm', '1.2.3']) {
    const result = blocked(rain, rHeader, [when + value, ...hourly.slice(1)], 'number', 2)
    expect(JSON.stringify(result)).not.toContain(value)
  }
  blocked(rain, rHeader, [when + '-0.001'], 'negative', 2)
  for (const value of [when + '"2"', when + '2,3', '', 'out of format']) {
    blocked(rain, rHeader, [value, ...hourly], 'row', 2)
  }
})

test('same observations and lead yield paired MAE and descriptive RMSE, even in reverse order', () => {
  const result = check(pair, pHeader, paired.toReversed())
  expect(result).toMatchObject({
    status: 'met', expectedRows: 3, validRows: 3, outsideRows: 0, issues: [],
    paired: { baselineMae: 2, candidateMae: 1, reduction: 1, leadHours: 6, candidateRmse: 1 },
  })
  expect(result.paired!.baselineRmse).toBeCloseTo(Math.sqrt(14 / 3), 12)
  const swapped = paired.map(row => {
    const cols = row.split(',')
    return [...cols.slice(0, 4), cols[5], cols[4]].join(',')
  })
  expect(check(pair, pHeader, swapped)).toMatchObject({ status: 'not-met', paired: { reduction: -1 } })
  const fractional = paired.map(row => row.split(',').slice(0, 3).join(',') + ',0,1.002,0.001')
  expect(check({ ...pair, threshold: 1.001 }, pHeader, fractional).status).toBe('met')
  expect(check({ ...pair, threshold: 1.002 }, pHeader, fractional).status).toBe('not-met')
})

test('RMSE preserves small signed errors after a maximum error across all 48 pairs', () => {
  const spec = { ...pair, count: 48, stepHours: 1, threshold: 4166.668 } as const
  const rows = Array.from({ length: 48 }, (_, i) => {
    const time = stamp(i - 47)
    return [time, time, 'degC', ...(i === 0 ? [-100000, 100000, -100000] : [0, -0.002, 0])].join(',')
  })
  const result = check(spec, pHeader, rows)
  expect(result).toMatchObject({ status: 'met', paired: { reduction: 4166.668625, candidateRmse: 0 } })
  // Decimal reference for sqrt((200000² + 47 × 0.002²) / 48).
  const expected = 28_867.513459481356
  expect(Math.abs(result.paired!.baselineRmse - expected)).toBeLessThanOrEqual(expected * 2e-15)
  const swapped = rows.map(row => {
    const [issue, valid, unit, obs, base, candidate] = row.split(',')
    return [issue, valid, unit, obs, candidate, base].join(',')
  })
  const worse = check(spec, pHeader, swapped)
  expect(worse).toMatchObject({ status: 'not-met', paired: { reduction: -4166.668625, baselineRmse: 0 } })
  expect(Math.abs(worse.paired!.candidateRmse - expected)).toBeLessThanOrEqual(expected * 2e-15)
})

test('no silent complete-case deletion, mixed lead times, implicit unit conversion or off-grid interpolation', () => {
  const rows = paired.slice(0, 2)
  function last(first: string, valid: string, values = 'degC,10,11,11') {
    return [...rows, [first, valid, values].join(',')]
  }
  for (const issue of [stamp(-7), stamp(-721), stamp(1), stamp(-6).replace(':00Z', ':30Z')]) {
    blocked(pair, pHeader, last(issue, ending), 'lead', 4)
  }
  blocked(pair, pHeader, last(stamp(-6), ending, 'K,283.15,284.15,284.15'), 'unit', 4)
  blocked(pair, pHeader, last(stamp(-6), ending, 'degC,10,NA,11'), 'missing', 4)
  blocked(pair, pHeader, last(stamp(-7), stamp(-1)), 'step', 4)
  blocked(pair, pHeader, [...paired, paired[0]!], 'duplicate', 5)
  for (const unit of ['K', 'mm', 'hPa'] as const) {
    blocked({ ...pair, unit }, pHeader, paired.map(row => row.replace('degC', unit)), 'negative', 2)
  }
  const extra = check(pair, pHeader, [...paired, [stamp(-24), stamp(-18), 'degC,0,20,20'].join(',')])
  expect(extra.outsideRows).toBe(1)
  expect(extra.paired?.reduction).toBe(1)
})
