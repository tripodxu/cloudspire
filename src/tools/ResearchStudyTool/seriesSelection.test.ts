import { expect, test } from 'bun:test'
import { seriesSpec, summarizeSeries } from './series.js'
import { measuredSeries, seriesSignature, timelineInput } from './seriesEvidence.js'
import { selectSeriesRows } from './seriesSelection.js'

const base = { time: 't', value: 'u', stepMinutes: 60, stamp: 'instant' as const }
const where = [{ column: 'station', equals: '01' }, { column: 'member', equals: 'ctl' }]
const selected = { ...base, where, missing: [-999], quality: { column: 'q', allow: ['01'] } }
const at = (hour: number) => '2025-01-02T0' + hour + ':00Z'
const data = [
  'station,member,t,u,v,q',
  '1,ctl,bad-clock,invalid,not-observed,01',
  '01,ctl,' + at(0) + ',3,4,01',
  '01,other,' + at(0) + ',999,999,01',
  '01,ctl,' + at(1) + ',-999,2,01',
  '01,ctl,' + at(3) + ',rejected,rejected,1',
  '1,ctl,' + at(2) + ',20,30,01',
  '01,ctl,' + at(4) + ',-5,6,01',
  '1,ctl,' + at(5) + ',8,10,01',
  '01,ctl,' + at(5) + ',3,4,01',
].join('\r\n')

test('filter before clock, QC and arithmetic while retaining original data row ordinals', () => {
  const result = summarizeSeries(data, {
    ...selected, at: [at(4), at(3), at(1), at(2), at(0)],
    threshold: { op: 'gte', value: 3 }, change: { from: '2025-01-01T19:00-05:00', to: at(4) },
  })
  expect(result).toMatchObject({
    rows: 5, valid: 3, qualityRejected: 1, missing: 1, gaps: 1, missingSteps: 1,
    first: { row: 2 }, last: { row: 9 }, min: { value: -5, first: { row: 7 } },
    max: { value: 3, count: 2, first: { row: 2 }, last: { row: 9 } },
    threshold: { matches: 2, first: { row: 2 }, last: { row: 9 } },
    change: { status: 'computed', from: { row: 2 }, to: { row: 7 }, delta: -8, elapsedMinutes: 240,
      interior: { missing: 1, qualityRejected: 1, gaps: 1, missingSteps: 1 } },
    points: { p0: { row: 7, value: -5 }, p1: { row: 5, status: 'qualityRejected' },
      p2: { row: 4, status: 'missing' }, p3: { status: 'absent' }, p4: { row: 2, value: 3 } },
  })
  const combine = { column: 'v', operation: 'magnitude' as const }
  const point = (time: string) => summarizeSeries(data, { ...selected, at: [time], combine }).combined
  expect(point('2025-01-02T07:00+02:00')).toMatchObject({ row: 9, status: 'computed', value: 5 })
  expect(point(at(3))).toMatchObject({ row: 5, status: 'qualityRejected' })
  expect(point(at(1))).toMatchObject({ row: 4, status: 'missing' })
  expect(point(at(2))).toEqual({ utc: '2025-01-02T02:00:00.000Z', status: 'absent' })
})

test('selection is replayable metadata only and does not change a clock definition', () => {
  const request = (series: unknown) => timelineInput.parse({
    action: 'series', source: 'e'.repeat(24), objective: 'wind', series,
  })
  const result = measuredSeries(data, request(selected))
  expect(result.settings.selection).toEqual({ conditions: where, totalRows: 9, matchedRows: 5 })
  expect(result.statistics).not.toHaveProperty('selection')
  expect(JSON.stringify(result)).not.toMatch(/invalid|other|not-observed|bad-clock|rejected|999/)
  const unfiltered = { ...selected, where: undefined }
  expect(seriesSignature(request(selected))).toBe(seriesSignature(request(unfiltered)))
  const plain = 't,u\n' + at(0) + ',4'
  expect(measuredSeries(plain, request(base)).settings).not.toHaveProperty('selection')
})

test('expose the same ordered source row mapping to review, including selected exclusions', () => {
  const rows = selectSeriesRows(data, selected)
  expect(rows.sourceRows).toEqual([2, 4, 5, 7, 9])
  expect(rows.records).toEqual(rows.sourceRows!.map(row => data.split('\r\n')[row]!))
  expect(selectSeriesRows(data, { ...selected, where: [...where].reverse() }).sourceRows).toEqual(rows.sourceRows)
  const single = 'station,t,u\n01,' + at(0) + ',4'
  const all = { ...base, where: where.slice(0, 1) }
  expect(selectSeriesRows(single, all).sourceRows).toBeUndefined()
  expect(summarizeSeries(single, all).selection).toEqual({ conditions: all.where, totalRows: 1, matchedRows: 1 })
})

test('window boundaries use selected timestamps even when an endpoint is missing', () => {
  const result = summarizeSeries(data, {
    ...selected, stamp: 'end', durationMinutes: 120, change: { from: at(1), to: at(5) },
  })
  expect(result.change).toMatchObject({
    status: 'unavailable', elapsedMinutes: 240,
    from: { status: 'missing', row: 4, start: '2025-01-01T23:00:00.000Z' },
    to: { status: 'ok', row: 9, start: '2025-01-02T03:00:00.000Z' },
    interior: { missing: 0, qualityRejected: 1, gaps: 1, missingSteps: 1 },
  })
})

test('ambiguous or unlabelled entity rows require explicit narrowing even if clocks are unique', () => {
  for (const name of [
    'station_id', 'site', '测站', '站点编号', 'member', 'ensembleMember', '集合成员',
    'level', 'pressure_level', '气压层', 'init_time', 'forecast_reference_time', '起报时间',
  ]) {
    const text = name + ',t,u\nprivate-A,' + at(0) + ',1\nprivate-B,' + at(1) + ',2'
    expect(() => summarizeSeries(text, base)).toThrow(/series\.where/)
    expect(() => summarizeSeries(text, base)).not.toThrow(/private-/)
    expect(summarizeSeries(text, { ...base, where: [{ column: name, equals: 'private-B' }] }).first.row).toBe(2)
  }
  const grouped = 'station,t,u\nA,' + at(0) + ',1\nB,' + at(1) + ',2'
  expect(() => summarizeSeries(grouped, { ...base, quality: { column: 'station', allow: ['A', 'B'] } }))
    .toThrow(/series\.where/)
  const stationOnly = { ...selected, where: where.slice(0, 1) }
  expect(() => summarizeSeries(data, stationOnly)).toThrow(/series\.where/)
})

test('an entirely unknown station remains unlocated for legacy series, never a station to select', () => {
  const row = (site: string, hour: number) => [site, String(hour), at(hour), hour + 1].join(',')
  const source = (a: string, b: string) => ['station,group,t,u', row(a, 0), row(b, 1)].join('\n')
  const expected = summarizeSeries('t,u\n' + at(0) + ',1\n' + at(1) + ',2', base)
  for (const label of ['', ' ', 'NA', 'N/A', 'null', 'NaN']) {
    expect(summarizeSeries(source('', label), base)).toEqual(expected)
    expect(() => summarizeSeries(source('A', label), base)).toThrow(/series\.where/)
    expect(() => summarizeSeries(source(label, 'A'), base)).toThrow(/series\.where/)
    const where = [{ column: 'group', equals: '0' }]
    expect(() => summarizeSeries(source(label, 'A'), { ...base, where })).toThrow(/series\.where/)
    expect(() => summarizeSeries(source('', label).replace('station', 'member'), base)).toThrow(/series\.where/)
  }
  expect(() => summarizeSeries(source('NA', 'NA'), { ...base, where: [{ column: 'station', equals: 'NA' }] }))
    .toThrow(/series\.where/)
})

test('explicit literals preserve case, padding, leading zeros and delimiters without interpreting expressions', () => {
  const labels = ['1', '01', 'x', 'X', ' X ', '.*']
  const text = ['group\tt\tu', ...labels.map((label, i) => label + '\t' + at(0) + '\t' + i)].join('\n')
  for (const [index, equals] of labels.entries()) {
    const result = summarizeSeries(text, { ...base, where: [{ column: 'group', equals }] })
    expect(result.min).toMatchObject({ value: index, first: { row: index + 1 } })
  }
  const path = { ...base, where: [{ column: 'group', equals: 'unknown' }] }
  expect(() => summarizeSeries(text, path)).toThrow(/no.*match/i)
  expect(() => summarizeSeries(text, { ...base, where: [{ column: 'Group', equals: '1' }] })).toThrow(/column/i)
  expect(() => summarizeSeries(data + '\n1,ctl', selected)).toThrow(/width/i)
  expect(() => summarizeSeries(data.replace(at(1), '2025-01-02T01:00+01:00'), selected)).toThrow(/duplicate/i)
  expect(() => summarizeSeries(data.replace(at(3), 'bad-time'), selected)).toThrow(/timestamp/i)
})

test('where has one to eight distinct literal conditions independent of clock, operands and flags', () => {
  const spec = { ...selected, at: [at(0)], combine: { column: 'v', operation: 'sum' } }
  const conditions = Array.from({ length: 9 }, (_, i) => ({ column: 'x' + i, equals: 'yes' }))
  expect(seriesSpec.safeParse({ ...spec, where: conditions.slice(1) }).success).toBe(true)
  for (const invalid of [
    [], conditions, [where[0], where[0]], [{ column: 'x', equals: 'yes', op: 'or' }],
    ...['t', 'u', 'v', 'q', '', 'x'.repeat(129)].map(column => [{ column, equals: 'a' }]),
    ...[1, null, '', ' ', 'a\nb', 'a\0b', 'x'.repeat(129)].map(equals => [{ column: 'x', equals }]),
  ]) expect(seriesSpec.safeParse({ ...spec, where: invalid }).success).toBe(false)
})

test('varying coordinates, generic ids and measured pressure alone do not imply different stations', () => {
  const text = 'id,lat,lon,pressure,t,u\n1,10,20,900,' + at(0) + ',2\n2,11,19,890,' + at(1) + ',3'
  const result = summarizeSeries(text, { ...base, change: { from: at(0), to: at(1) } })
  expect(result.change).toMatchObject({ status: 'computed', delta: 1 })
  expect(result).not.toHaveProperty('selection')
})
