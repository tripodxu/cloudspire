import { expect, test } from 'bun:test'
import { seriesSpec, summarizeSeries, type SeriesSpec } from './series.js'
import { measuredSeries, seriesSignature, timelineInput } from './seriesEvidence.js'

const instant: SeriesSpec = { time: 'recorded', value: 'reading', stepMinutes: 30, stamp: 'instant' }
const csv = (...rows: string[]) => ['recorded,reading', ...rows].join('\n')
const stamp = (row: number, date: string) => ({ row, utc: date + ':00.000Z' })

test('quality exclusions do not become extremes, threshold hits, numeric gaps or new time steps', () => {
  const spec = { ...instant, quality: { column: 'flag', allow: ['00'] },
    threshold: { op: 'gt' as const, value: 40 }, missing: [-999] }
  const input = ['recorded,reading,flag',
    '2012-03-01T00:00Z,10,00', '2012-03-01T00:30Z,50,0', '2012-03-01T01:00Z,12,00',
    '2012-03-01T02:00Z,-999,00', '2012-03-01T02:30Z,90,', '2012-03-01T03:00Z,NaN,bad',
  ].join('\n')
  expect(summarizeSeries(input, spec)).toMatchObject({
    rows: 6, valid: 2, missing: 1, qualityRejected: 3, gaps: 1, missingSteps: 1,
    max: { value: 12, first: { row: 3 } }, threshold: { matches: 0, first: null },
    first: { row: 1 }, last: { row: 6 },
  })
  expect(() => summarizeSeries(input.replace('00:30Z', '00:00Z'), spec)).toThrow(/duplicate/i)
  expect(() => summarizeSeries(input.replace('00:30Z', '00:40Z'), spec)).toThrow(/multiple/i)
  for (const column of ['recorded', 'reading', 'absent']) {
    expect(() => summarizeSeries(input, { ...spec, quality: { ...spec.quality, column } })).toThrow()
  }
})

test('series evidence binds the quality rule and returns counts without private codes or flags', () => {
  const input = (code: string) => timelineInput.parse({
    action: 'series', objective: 'a', source: 'a'.repeat(24),
    series: { ...instant, quality: { column: 'private_flag', allow: [code] } },
  })
  const accepted = input('private-code')
  const text = 'recorded,reading,private_flag\n2019-05-01T00:00Z,5,private-code\n2019-05-01T00:30Z,8,other'
  const output = measuredSeries(text, accepted)
  expect(output.statistics).toMatchObject({ valid: 1, missing: 0, qualityRejected: 1, max: { value: 5 } })
  expect(JSON.stringify(output)).not.toContain('private')
  expect(seriesSignature(accepted)).not.toBe(seriesSignature(input('other')))
})

test('preserves original row numbers, missing values, cadence gaps and every tied extreme', () => {
  const data = [
    '\uFEFFrecorded,reading,private',
    '2016-02-28T23:30Z,NA,do-not-return',
    '2016-02-29T00:00Z,3,other',
    '2016-02-29T01:30Z,-999,other',
    '2016-02-29T02:00Z,3.0,other',
    '2016-02-29T03:00Z,-2,other',
    '2016-02-29T03:30Z,-2e0,other',
    '2016-02-29T04:00Z,,other',
  ].join('\r\n') + '\r\n'
  const threshold = { op: 'gt', value: 3 } as const
  const result = summarizeSeries(data, { ...instant, missing: [-999], threshold })
  expect(result).toEqual({
    rows: 7, valid: 4, missing: 3, gaps: 2, missingSteps: 3,
    stepMinutes: 30, stamp: 'instant',
    first: stamp(1, '2016-02-28T23:30'), last: stamp(7, '2016-02-29T04:00'),
    min: { value: -2, count: 2, first: stamp(5, '2016-02-29T03:00'), last: stamp(6, '2016-02-29T03:30') },
    max: { value: 3, count: 2, first: stamp(2, '2016-02-29T00:00'), last: stamp(4, '2016-02-29T02:00') },
    threshold: { ...threshold, matches: 0, equal: 2, first: null, last: null },
  })
})

test('uses documented window length independently of sampling cadence across a UTC year boundary', () => {
  const text = 'recorded\treading\n2017-01-01 05:30:00\t2\n2017-01-01 06:00:00\t5'
  const spec = { ...instant, zone: '+05:45', durationMinutes: 75, threshold: { op: 'gte', value: 2 } } as const
  const utc = stamp(1, '2016-12-31T23:45')
  const start = summarizeSeries(text, { ...spec, stamp: 'start' })
  const end = summarizeSeries(text, { ...spec, stamp: 'end' })
  expect(start.first).toEqual({ ...utc, start: utc.utc, end: '2017-01-01T01:00:00.000Z' })
  expect(end.first).toEqual({ ...utc, start: '2016-12-31T22:30:00.000Z', end: utc.utc })
  expect(end.max.last).toEqual({
    ...stamp(2, '2017-01-01T00:15'), start: '2016-12-31T23:00:00.000Z', end: '2017-01-01T00:15:00.000Z',
  })
  expect(end.threshold).toEqual({
    ...spec.threshold, matches: 2, equal: 1, first: { ...end.first, value: 2 }, last: { ...end.last, value: 5 },
  })
  expect(end).toMatchObject({ gaps: 0, missingSteps: 0, durationMinutes: 75, stepMinutes: 30 })
})

test('matches each comparator without epsilon smoothing, including a repeated clock hour with explicit offsets', () => {
  const text = csv('2018-10-28T02:00+02:00,1', '2018-10-28T02:30+02:00,1.0000000000000002',
    '2018-10-28T02:00+01:00,1e0', '2018-10-28T02:30+01:00,0.9999999999999999')
  for (const [op, matches, first, last] of [
    ['gt', 1, 2, 2], ['gte', 3, 1, 3], ['lt', 1, 4, 4], ['lte', 3, 1, 4], ['eq', 2, 1, 3],
  ] as const) {
    const result = summarizeSeries(text, { ...instant, threshold: { op, value: 1 } })
    expect(result.threshold).toMatchObject({ op, matches, equal: 2, first: { row: first }, last: { row: last } })
    expect(result.gaps).toBe(0)
  }
})

test('rejects incompatible timestamp or interval declarations and unverified offsets', () => {
  for (const fields of [
    { time: instant.value }, { stepMinutes: 0 }, { stepMinutes: 1.25 }, { stamp: undefined },
    { stamp: 'start' }, { stamp: 'end', durationMinutes: 0 }, { durationMinutes: 30 },
    { threshold: { op: 'gte', value: NaN } }, { zone: '-00:00' }, { zone: '+14:01' }, { zone: 'Europe/Paris' },
  ]) expect(seriesSpec.safeParse({ ...instant, ...fields }).success).toBe(false)
  for (const label of ['2016-01-01T12:00', '2016-01-01T12:00-00:00', '2016-02-30T00:00Z', '2016-01-01', '']) {
    expect(() => summarizeSeries(csv(label + ',1'), instant)).toThrow(/timestamp|offset/i)
  }
  const mixed = csv('2016-01-01T12:00,1', '2016-01-01T12:30Z,2')
  for (const zone of ['Z', undefined]) expect(() => summarizeSeries(mixed, { ...instant, zone })).toThrow(/timestamp|offset/i)
  expect(() => summarizeSeries(csv('9999-12-31T23:59Z,7'), { ...instant, stamp: 'start', durationMinutes: 1 })).toThrow(/calendar/i)
})

test('validates missing rows too and reports the specific reason an axis or numeric sample cannot be used', () => {
  const first = '2000-01-01T00:00Z,3'
  for (const [row, issue] of [
    ['2000-01-01T01:00+01:00,NA', /duplicate/i],
    ['1999-12-31T23:30Z,1', /ascending/i],
    ['2000-01-01T00:45Z,NA', /stepMinutes/],
    ['2000-01-01T00:30Z,1e-500', /finite decimal/],
    ['2000-01-01T00:30Z,1,2', /width/],
  ] as const) expect(() => summarizeSeries(csv(first, row), instant)).toThrow(issue)
  expect(() => summarizeSeries(csv('2000-01-01T00:00Z,NULL'), instant)).toThrow(/No usable rows/)
  expect(() => summarizeSeries(csv('\n'.repeat(100_001)), instant)).toThrow(/limit/i)
})
