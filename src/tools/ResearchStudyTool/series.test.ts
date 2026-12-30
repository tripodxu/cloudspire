import { expect, test } from 'bun:test'
import { combineSeriesPoint, compareSeriesLabels, seriesSpec, summarizeSeries, type PointOperation, type SeriesSpec } from './series.js'
import { measuredSeries, seriesSignature, timelineInput } from './seriesEvidence.js'

const instant: SeriesSpec = { time: 'recorded', value: 'reading', stepMinutes: 30, stamp: 'instant' }
const csv = (...rows: string[]) => ['recorded,reading', ...rows].join('\n')
const stamp = (row: number, date: string) => ({ row, utc: date + ':00.000Z' })

const pointTable = [
  'recorded,reading,second,q',
  '2024-05-01T00:00Z,-3,4,V',
  '2024-05-01T00:30Z,0,0,V',
  '2024-05-01T01:00Z,1,-999,V',
  '2024-05-01T01:30Z,NA,2,V',
  '2024-05-01T02:00Z,4,invalid,R',
  '2024-05-01T02:30Z,1e307,1e307,V',
].join('\n')
const pointInput = {
  time: instant.time, value: instant.value, missing: [-999], quality: { column: 'q', allow: ['V'] },
  at: '2024-04-30T20:00-04:00', combine: { column: 'second', operation: 'magnitude' as const },
}

test('a spot calculation binds both operands to the one requested record in the original table', () => {
  const check = (operation: PointOperation) => combineSeriesPoint(pointTable, {
    ...pointInput, combine: { column: 'second', operation },
  })
  expect(check('magnitude')).toEqual({ status: 'computed', row: 1, utc: '2024-05-01T00:00:00.000Z',
    left: -3, right: 4, value: 5 })
  for (const [op, value] of [['sum', 1], ['difference', -7], ['product', -12], ['ratio', -0.75]] as const) {
    expect(check(op)).toHaveProperty('value', value)
  }
  const settings = { ...instant, quality: pointInput.quality, missing: pointInput.missing, at: [pointInput.at] }
  const input = (series: SeriesSpec) => timelineInput.parse({
    action: 'series', objective: 'a', source: 'e'.repeat(24), series,
  })
  const request = input({ ...settings, combine: pointInput.combine })
  expect(seriesSignature(request)).toBe(seriesSignature(input(settings)))
  const result = measuredSeries(pointTable, request)
  expect(result.statistics).toMatchObject({
    combined: { status: 'computed', operation: 'magnitude', value: 5 },
    points: { p0: { value: -3, row: 1 } }, valid: 4,
  })
  expect(result.settings).toMatchObject({ combine: { operation: 'magnitude', left: -3, right: 4 } })
  expect(JSON.stringify(result)).not.toMatch(/reading|second|invalid|-999|recorded/)
  expect(result.statistics).not.toHaveProperty('combined.right')
  // Ordinary single-column statistics and observations keep their own mask.
  expect(result.statistics).toMatchObject(measuredSeries(pointTable, input(settings)).statistics)
})

test('direction specifies east and north, clockwise from north, and whether it points towards or away', () => {
  for (const [east, north, to] of [[0, 2, 0], [1, 0, 90], [0, -2, 180], [-3, 0, 270],
    [2, 2, 45], [-2, 2, 315], [-2, -2, 225], [2, -2, 135]] as const) {
    const table = 'recorded,reading,north\n2024-05-01T00:00Z,' + east + ',' + north
    for (const operation of ['directionFrom', 'directionTo'] as const) {
      const point = combineSeriesPoint(table, { ...pointInput, quality: undefined, combine: { column: 'north', operation } })
      expect(point).toHaveProperty('value', operation === 'directionTo' ? to : (to + 180) % 360)
    }
  }
})

test('invalid inputs, missing records and undefined operations cannot supply numeric evidence', () => {
  const check = (clock: string, operation: PointOperation) => combineSeriesPoint(pointTable, {
    ...pointInput, at: '2024-05-01T' + clock + 'Z', combine: { column: 'second', operation },
  })
  for (const [time, operation, status] of [
    ['00:30', 'ratio', 'zeroDivisor'], ['00:30', 'directionFrom', 'zeroVector'], ['00:30', 'directionTo', 'zeroVector'],
    ['01:00', 'sum', 'missing'], ['01:30', 'product', 'missing'], ['02:00', 'sum', 'qualityRejected'],
    ['02:30', 'product', 'overflow'], ['03:00', 'sum', 'absent'],
  ] as const) {
    const point = check(time, operation)
    expect(point.status).toBe(status)
    for (const key of ['value', 'left', 'right']) expect(point).not.toHaveProperty(key)
  }
  expect(check('00:30', 'magnitude')).toHaveProperty('value', 0)
  expect(() => combineSeriesPoint(pointTable, { ...pointInput, at: '2024-05-01T00:00' })).toThrow()
  expect(() => combineSeriesPoint(pointTable.replace('00:30Z', '00:00Z'), pointInput)).toThrow(/Duplicate UTC/)
  const request = { ...instant, at: [pointInput.at], combine: pointInput.combine, quality: pointInput.quality }
  for (const invalid of [
    { at: undefined }, { at: [pointInput.at, '2024-05-01T01:00Z'] }, { stamp: 'end', durationMinutes: 30 },
    { combine: { column: 'second', operation: 'eval' } }, { combine: { ...pointInput.combine, number: 5 } },
    ...['reading', 'recorded', 'q'].map(column => ({ combine: { ...pointInput.combine, column } })),
  ]) expect(seriesSpec.safeParse({ ...request, ...invalid }).success).toBe(false)
})

test('queries exact points in request order and never borrows values from another column or time', () => {
  const text = [
    'recorded,reading,other,q',
    '2024-02-29T00:00Z,0,13,01',
    '2024-02-29T00:30Z,-999,12,01',
    '2024-02-29T01:00Z,NA,11,1',
    '2024-02-29T02:00Z,-5,10,01',
  ].join('\n')
  const at = ['2024-02-28T21:00-05:00', '2024-02-29T00:30Z', '2024-02-29T02:30+01:00',
    '2024-02-29T01:00Z', '2024-02-29T00:00Z']
  const spec = { ...instant, at, quality: { column: 'q', allow: ['01'] }, missing: [-999] }
  const result = summarizeSeries(text, spec)
  expect(result.points).toEqual({
    p0: { ...stamp(4, '2024-02-29T02:00'), status: 'ok', value: -5 },
    p1: { ...stamp(2, '2024-02-29T00:30'), status: 'missing' },
    p2: { utc: '2024-02-29T01:30:00.000Z', status: 'absent' },
    p3: { ...stamp(3, '2024-02-29T01:00'), status: 'qualityRejected' },
    p4: { ...stamp(1, '2024-02-29T00:00'), status: 'ok', value: 0 },
  })
  expect(summarizeSeries(text, { ...spec, value: 'other' }).points).toMatchObject({
    p0: { value: 10 }, p1: { value: 12 }, p4: { value: 13 },
  })
  expect(result).toMatchObject({ valid: 2, missing: 1, qualityRejected: 1, missingSteps: 1 })
})

test('point lookups share exact window labels with change without extending the desktop label API', () => {
  const data = csv('2020-03-01T00:00,9', '2020-03-01T00:30,NA')
  const change = { from: '2020-02-29T23:30Z', to: '2020-03-01T00:00Z' }
  const spec = { ...instant, zone: 'Z', stamp: 'end' as const, durationMinutes: 60, change }
  const result = summarizeSeries(data, { ...spec, at: [change.from, change.to, '2020-03-01T00:30Z'] })
  expect(result.change).toEqual(summarizeSeries(data, spec).change)
  expect(result.change?.from).toEqual({ status: 'absent' })
  expect(result.points).toEqual({
    p0: { status: 'absent', utc: '2020-02-29T23:30:00.000Z' },
    p1: { ...stamp(1, '2020-03-01T00:00'), status: 'ok', value: 9,
      start: '2020-02-29T23:00:00.000Z', end: '2020-03-01T00:00:00.000Z' },
    p2: { ...stamp(2, '2020-03-01T00:30'), status: 'missing',
      start: '2020-02-29T23:30:00.000Z', end: '2020-03-01T00:30:00.000Z' },
  })
  const labels = { time: instant.time, value: instant.value, change, at: [change.to] }
  expect(() => compareSeriesLabels(csv(change.to + ',9'), labels)).toThrow()
})

test('rejects invalid, repeated UTC or oversized point requests and supports twelve distinct instants', () => {
  const at = Array.from({ length: 12 }, (_, i) => '2020-01-01T' + String(i).padStart(2, '0') + ':00Z')
  for (const invalid of [
    [], [...at, '2020-01-01T12:00Z'], at[0], [0], ['2022-02-29T00:00Z'], ['2020-01-01T00:00'],
    ['2020-01-01T00:00-00:00'], ['2020-01-01T12:00+14:01'], [at[0], at[0]],
    [at[0], '2019-12-31T19:00:00-05:00'], ['0001-01-01T00:00+14:00'],
  ]) expect(seriesSpec.safeParse({ ...instant, zone: 'Z', at: invalid }).success).toBe(false)
  const result = summarizeSeries(csv(at[11] + ',2'), { ...instant, at })
  expect(Object.keys(result.points!)).toEqual(at.map((_, i) => 'p' + i))
  expect(result.points?.p11).toEqual({ ...stamp(1, '2020-01-01T11:00'), status: 'ok', value: 2 })
})

test('point selectors leave clock identity intact and arbitrary column names out of the result', () => {
  const series = { ...instant, time: 'private_time', value: 'private_value', zone: '+05:45' }
  const input = (extra: Partial<SeriesSpec>) => timelineInput.parse({
    action: 'series', objective: 'a', source: 'e'.repeat(24), series: { ...series, ...extra },
  })
  const at = ['2000-01-01T05:45+05:45']
  const selected = input({ at })
  expect(seriesSignature(selected)).toBe(seriesSignature(input({})))
  expect(seriesSignature(selected)).not.toBe(seriesSignature(input({ at, time: 'another' })))
  expect(seriesSignature(selected)).not.toBe(seriesSignature(input({ at, value: 'another' })))
  expect(seriesSignature(selected)).not.toBe(seriesSignature(input({ at, zone: 'Z' })))
  const output = measuredSeries('private_time,private_value\n2000-01-01T05:45,0', selected)
  expect(output.settings).toMatchObject({ at })
  expect(output.statistics).toMatchObject({ points: { p0: { ...stamp(1, '2000-01-01T00:00'), value: 0 } } })
  expect(output.statistics).not.toHaveProperty('at')
  expect(JSON.stringify(output)).not.toContain('private')
})

test('compares irregular, offset-labelled rows without claiming a cadence or observation window', () => {
  const data = [
    'recorded\treading\tq',
    '2021-01-31T23:00Z\tNA\t01',
    '2021-02-01 05:10+05:45\t7\t01',
    '2021-01-31T23:26Z\t-999\t01',
    '2021-01-31T23:29Z\tNA\t1',
    '2021-01-31T23:51Z\t8\t01',
    '2021-02-01T00:02:30Z\t-1\t01',
    '2021-02-01T02:59Z\t123\tbad',
  ].join('\r\n')
  const change = { from: '2021-01-31T23:25Z', to: '2021-02-01T01:02:30+01:00' }
  const spec = { time: 'recorded', value: 'reading', change, missing: [-999], quality: { column: 'q', allow: ['01'] } }
  expect(compareSeriesLabels(data, spec)).toEqual({
    rows: 7, valid: 3, missing: 2, qualityRejected: 2,
    change: {
      status: 'computed', delta: -8, elapsedMinutes: 37.5,
      from: { ...stamp(2, '2021-01-31T23:25'), status: 'ok', value: 7 },
      to: { row: 6, utc: '2021-02-01T00:02:30.000Z', status: 'ok', value: -1 },
      interior: { missing: 1, qualityRejected: 1 },
    },
  })
  expect(() => summarizeSeries(data, { ...instant, ...spec })).toThrow(/stepMinutes/)
})

test('reports rejected, missing and absent labels separately without interpolation', () => {
  const data = ['recorded,reading,q', '2020-03-01T00:00Z,NA,bad', '2020-03-01T00:03Z,-999,ok',
    '2020-03-01T00:25Z,0,ok'].join('\n')
  const spec = { time: 'recorded', value: 'reading', missing: [-999], quality: { column: 'q', allow: ['ok'] } }
  const from = '2020-03-01T00:00Z'
  expect(compareSeriesLabels(data, { ...spec, change: { from, to: '2020-03-01T00:03Z' } }).change).toEqual({
    status: 'unavailable', elapsedMinutes: 3,
    from: { ...stamp(1, '2020-03-01T00:00'), status: 'qualityRejected' },
    to: { ...stamp(2, '2020-03-01T00:03'), status: 'missing' },
    interior: { missing: 0, qualityRejected: 0 },
  })
  const change = { from: '2020-03-01T00:10Z', to: '2020-03-01T00:25Z' }
  expect(compareSeriesLabels(csv(change.to + ',0'), { time: spec.time, value: spec.value, change })).toEqual({
    rows: 1, valid: 1, missing: 0,
    change: { status: 'unavailable', from: { status: 'absent' }, to: { ...stamp(1, '2020-03-01T00:25'), status: 'ok', value: 0 } },
  })
})

test('requires increasing absolute labels on every row even outside the requested interval', () => {
  const from = '2020-02-29T23:55Z', to = '2020-03-01T00:00Z'
  const spec = { time: 'recorded', value: 'reading', change: { from, to } }
  const data = csv(from + ',2', to + ',3')
  for (const label of ['2020-03-01T01:00+01:00', '2020-03-01T00:01+01:00', '2020-03-01T01:00',
    '2020-03-01T01:00-00:00', '2020-02-30T01:00Z']) {
    expect(() => compareSeriesLabels(data + '\n' + label + ',NA', spec)).toThrow(/duplicate|ascending|timestamp/i)
  }
  for (const change of [{ from: to, to: from }, { from, to: '2020-03-01T00:00' }, { from, to: '2020-03-01T00:55+01:00' }]) {
    expect(() => compareSeriesLabels(data, { ...spec, change })).toThrow()
  }
  const extra = { ...spec, zone: 'Z' }
  expect(() => compareSeriesLabels(data, extra)).toThrow()
  expect(() => compareSeriesLabels(data, { ...spec, quality: { column: 'recorded', allow: ['ok'] } })).toThrow()
  expect(() => compareSeriesLabels(csv(from + ',-1e308', to + ',1e308'), spec)).toThrow(/overflow/i)
})

test('exact change uses original UTC labels and distinguishes interior gaps, missing values and quality exclusions', () => {
  const data = [
    'recorded,reading,flag',
    '2020-02-28T22:00Z,NA,G',
    '2020-02-29T05:15+05:45,7,G', // 23:30 UTC on the previous date
    '2020-02-29T00:00Z,-999,G',
    '2020-02-29T00:30Z,99,F',
    '2020-02-29T01:30Z,4,G',
    '2020-02-29T02:00Z,-1,G',
    '2020-02-29T05:00Z,10,G',
  ].join('\n')
  const change = { from: '2020-02-28T23:30Z', to: '2020-02-29T03:00+01:00' }
  const result = summarizeSeries(data, { ...instant, missing: [-999], quality: { column: 'flag', allow: ['G'] }, change })
  expect(result.change).toEqual({
    status: 'computed', elapsedMinutes: 150, delta: -8,
    from: { status: 'ok', ...stamp(2, '2020-02-28T23:30'), value: 7 },
    to: { status: 'ok', ...stamp(6, '2020-02-29T02:00'), value: -1 },
    interior: { gaps: 1, missingSteps: 1, missing: 1, qualityRejected: 1 },
  })
})

test('invalid change endpoints never yield a delta, including coincident quality and missing exclusions', () => {
  const data = [
    'recorded,reading,q', '2020-03-01T00:00Z,NA,bad', '2020-03-01T00:30Z,0,ok',
    '2020-03-01T01:30Z,-999,ok', '2020-03-01T02:00Z,99,bad',
  ].join('\n')
  const spec = { ...instant, missing: [-999], quality: { column: 'q', allow: ['ok'] } }
  const check = (from: string, to: string) => summarizeSeries(data, {
    ...spec, change: { from: '2020-03-01T' + from + 'Z', to: '2020-03-01T' + to + 'Z' },
  }).change
  expect(check('00:00', '01:30')).toEqual({
    status: 'unavailable', elapsedMinutes: 90,
    from: { status: 'qualityRejected', ...stamp(1, '2020-03-01T00:00') },
    to: { status: 'missing', ...stamp(3, '2020-03-01T01:30') },
    interior: { gaps: 1, missingSteps: 1, missing: 0, qualityRejected: 0 },
  })
  expect(check('01:00', '02:00')).toEqual({
    status: 'unavailable', from: { status: 'absent' }, to: { status: 'qualityRejected', ...stamp(4, '2020-03-01T02:00') },
  })
  expect(check('00:30', '00:31')).toEqual({
    status: 'unavailable', from: { status: 'ok', ...stamp(2, '2020-03-01T00:30'), value: 0 }, to: { status: 'absent' },
  })
})

test('change compares exact window labels, not the overlap of their measurement windows', () => {
  const data = csv('2020-03-01 00:00,5', '2020-03-01 00:30,5')
  const spec = { ...instant, zone: '+01:00', stamp: 'end' as const, durationMinutes: 1440 }
  const change = { from: '2020-02-29T23:00Z', to: '2020-02-29T23:30Z' }
  expect(summarizeSeries(data, { ...spec, change }).change).toMatchObject({
    status: 'computed', delta: 0, elapsedMinutes: 30,
    from: { start: '2020-02-28T23:00:00.000Z', end: '2020-02-29T23:00:00.000Z' },
    interior: { gaps: 0, missingSteps: 0, missing: 0, qualityRejected: 0 },
  })
  const from = '2020-02-29T22:30Z'
  const unavailable = summarizeSeries(data, { ...spec, change: { ...change, from } }).change
  expect(unavailable).toMatchObject({ status: 'unavailable', from: { status: 'absent' }, to: { status: 'ok', row: 2 } })
  expect(unavailable).not.toHaveProperty('delta')
  expect(unavailable).not.toHaveProperty('elapsedMinutes')
})

test('change requires two real, ordered absolute instants, never rollover, row numbers or a default zone', () => {
  const to = '2020-03-01T00:00Z'
  for (const from of ['1', '2019-02-29T00:00Z', '2020-02-29T12:00', '2020-02-29T10:00-00:00',
    '2020-02-29T10:00+14:01', '2020-02-29T19:00-05:00', '2020-03-01T00:01Z']) {
    expect(seriesSpec.safeParse({ ...instant, zone: 'Z', change: { from, to } }).success).toBe(false)
  }
  const from = '2020-02-29T23:30Z'
  expect(() => summarizeSeries(csv(from + ',-1e308', to + ',1e308'), { ...instant, change: { from, to } })).toThrow(/overflow/i)
})

test('change requests are settings and do not invalidate other queries on the same series', () => {
  const request = { action: 'series', source: 'a'.repeat(24), objective: 'change' }
  const change = { from: '2020-02-29T11:01Z', to: '2020-02-29T12:00Z' }
  const current = timelineInput.parse({ ...request, series: { ...instant, change, threshold: { op: 'lt', value: 99 } } })
  const initial = timelineInput.parse({ ...request, series: instant })
  const data = csv('2020-02-29T11:00Z,1', '2020-02-29T12:00Z,3')
  expect(seriesSignature(current)).toBe(seriesSignature(initial))
  const output = measuredSeries(data, current)
  expect(output.settings).toMatchObject({ change })
  expect(JSON.stringify(output.statistics)).not.toContain(change.from)
  expect(output.statistics).toMatchObject({
    change: { status: 'unavailable', from: { status: 'absent' }, to: { status: 'ok', value: 3 } },
    threshold: { matches: 2 },
  })
  expect(measuredSeries(data, initial).settings).not.toHaveProperty('change')
  expect(summarizeSeries(data, instant)).not.toHaveProperty('change')
})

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
