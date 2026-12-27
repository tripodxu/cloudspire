import { expect, test } from 'bun:test'
import { localTrialResultSchema, localTrialSchema, type LocalTrialResult } from './researchLocalTrial.js'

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
