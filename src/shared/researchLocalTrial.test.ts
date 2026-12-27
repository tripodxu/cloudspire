import { expect, test } from 'bun:test'
import { localTrialResultSchema, localTrialSchema, trialInstant, type LocalTrialResult } from './researchLocalTrial.js'

const rain = { version: 1, method: 'rain-24h', endTime: '2024-03-01T00:00Z', threshold: 24 } as const
const pair = {
  ...rain, method: 'paired-mae', count: 2, stepHours: 6, unit: 'degC', threshold: 1,
} as const
const receipt: LocalTrialResult = {
  spec: pair, status: 'met', validRows: 2, expectedRows: 2, outsideRows: 1, issues: [],
  sourceDigest: 'a'.repeat(64), paired: {
    baselineMae: 2, candidateMae: 1, reduction: 1, leadHours: 12, baselineRmse: 2, candidateRmse: 1,
  },
}

test('only explicit absolute UTC hours and real dates identify a sample window', () => {
  for (const endTime of ['2024-02-29T00:00Z', '2024-03-01T08:00:00+08:00',
    '2024-03-01T05:30+05:30', '2024-02-29T19:00-05:00']) {
    expect(localTrialSchema.safeParse({ ...rain, endTime }).success).toBeTrue()
  }
  for (const endTime of ['2023-02-29T00:00Z', '2024-03-01', '2024-03-01 00:00Z',
    '2024-03-01T00:00', '2024-03-01T00:00+16:00', '2024-03-01T00:00+08:60',
    '2024-03-01T00:00+0800', '2024-03-01T00:00:00.0001Z', '2024-03-01T00:00:01Z',
    '2024-03-01T00:30Z', '2024-03-01T00:00+05:30']) {
    expect(localTrialSchema.safeParse({ ...rain, endTime }).success).toBeFalse()
  }
})

test('a plan cannot inject operations, skip a unit or silently round criteria', () => {
  expect(localTrialSchema.parse(pair)).toEqual(pair)
  for (const spec of [
    { ...pair, version: 2 }, { ...pair, method: 'run' }, { ...rain, command: 'fixture' },
    { ...rain, unit: 'm' }, { ...pair, stepHours: 2 }, { ...pair, count: 49 }, { ...pair, count: 1 },
    { ...pair, unit: 'C' }, { ...pair, unit: undefined }, { ...pair, count: 2.1 },
    ...[0, -1, 100001, 0.0001, '0.1', NaN, Infinity].map(threshold => ({ ...rain, threshold })),
  ]) expect(localTrialSchema.safeParse(spec).success).toBeFalse()
  expect(localTrialSchema.parse({ ...rain, threshold: 1.001 }).threshold).toBe(1.001)
})

test('sample times and endpoints stay inside the calendar available to the offline replayer', () => {
  for (const endTime of [
    '0000-05-01T00:00Z', '0000-12-31T23:00-02:00',
    '0001-01-01T00:00+01:00', '9999-12-31T23:00-02:00',
  ]) {
    expect(trialInstant(endTime)).toBeNull()
    expect(localTrialSchema.safeParse({ ...rain, endTime }).success).toBeFalse()
  }
  expect(trialInstant('0001-01-01T01:00+01:00')).toBe(Date.parse('0001-01-01T00:00Z'))
  expect(trialInstant('9999-12-31T21:00-02:00')).toBe(Date.parse('9999-12-31T23:00Z'))
})

test('the export projection is closed over numerical results, never raw material', () => {
  expect(localTrialResultSchema.parse({
    ...receipt, title: 'private title', text: 'secret row', paired: { ...receipt.paired, raw: 'private' },
  })).toEqual(receipt)
  const fail = {
    ...receipt, paired: undefined, validRows: 1, status: 'insufficient',
    issues: [{ code: 'unit', count: 1, line: 3, raw: 'private' }],
  }
  expect(localTrialResultSchema.parse(fail).issues).toEqual([{ code: 'unit', count: 1, line: 3 }])
  for (const data of [
    { ...receipt, validRows: 1 }, { ...receipt, expectedRows: 1 }, { ...receipt, status: 'insufficient' },
    { ...receipt, issues: fail.issues }, { ...receipt, paired: { ...receipt.paired, leadHours: -1 } },
    { ...receipt, sourceDigest: 'private-path' }, { ...receipt, rain: { totalMm: 10 } },
    { ...receipt, paired: undefined }, { ...fail, paired: receipt.paired }, { ...fail, issues: [] },
    { ...fail, issues: [{ code: 'private-message', count: 1 }] },
    { ...receipt, spec: rain, validRows: 24, expectedRows: 24 }, { ...receipt, status: 'not-met' },
  ]) expect(localTrialResultSchema.safeParse(data).success).toBeFalse()
})

test('a verdict cannot contradict the paired errors or the precision of the observations', () => {
  const accept = (change: Partial<NonNullable<LocalTrialResult['paired']>>, unit = 'K') =>
    localTrialResultSchema.safeParse({ ...receipt, spec: { ...pair, unit }, paired: { ...receipt.paired, ...change } }).success
  for (const change of [
    { reduction: 2 }, { reduction: 1 + Number.EPSILON },
    { baselineMae: 2.0001, reduction: 1.0001, baselineRmse: 2.5 },
    { baselineRmse: 1.99 }, { candidateRmse: 0.99 },
    { baselineRmse: 3 }, { candidateRmse: 1.42 },
    { baselineMae: 90_000, reduction: 89_999, baselineRmse: 99_999 },
  ]) expect(accept(change)).toBeFalse()

  expect(accept({ candidateRmse: Math.sqrt(2) })).toBeTrue()
  // The exact difference at the threshold is 1, although subtracting the two
  // binary floating point means gives a value just below 1.
  expect(accept({ baselineMae: 1.001, candidateMae: 0.001, baselineRmse: 1.001, candidateRmse: 0.001 })).toBeTrue()
  const signed = { baselineMae: 200_000, reduction: 199_999, baselineRmse: 200_000 }
  expect(accept(signed, 'degC')).toBeTrue()
  for (const unit of ['K', 'mm', 'hPa']) expect(accept(signed, unit)).toBeFalse()
})

test('a 24-hour total must be representable by 24 validated millimetre amounts', () => {
  const accept = (totalMm: number) => localTrialResultSchema.safeParse({
    ...receipt, spec: rain, paired: undefined, expectedRows: 24, validRows: 24, rain: { totalMm },
  }).success
  expect(accept(2_400_000)).toBeTrue()
  expect(accept(2_400_000.001)).toBeFalse()
  expect(accept(24.0001)).toBeFalse()
})
