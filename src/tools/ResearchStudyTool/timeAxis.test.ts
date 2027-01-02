import { expect, test } from 'bun:test'
import { groupTimeAxis, matchesCalendarSample, timeAxisSpec, type TimeAxis } from './timeAxis.js'

const monthly: TimeAxis = { column: 'time', cadence: 'month', aggregate: 'year', reduction: 'mean' }
const daily: TimeAxis = { ...monthly, cadence: 'day', aggregate: 'month' }
const hourly: TimeAxis = { ...daily, cadence: 'hour', aggregate: 'day', stamp: 'start', reduction: 'sum' }
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const months = (year: string) => range(12).map(i => year + '-' + String(i + 1).padStart(2, '0'))
const sequence = (start: string, n: number, hours = 1) =>
  range(n).map(i => new Date(Date.parse(start) + i * hours * 3_600_000).toISOString().slice(0, 16) + 'Z')
const days = (first: string, n: number) => sequence(first + 'T00:00Z', n, 24).map(d => d.slice(0, 10))

test('a single interval must be exactly one original calendar observation before replication', () => {
  const match = (axis: TimeAxis, start: string, end: string) => matchesCalendarSample(axis, { start, end })
  expect(match(hourly, '2021-01-01T00:00Z', '2021-01-01T01:00Z')).toBe(true)
  expect(match(hourly, '2021-01-01T00:00Z', '2021-01-01T02:00Z')).toBe(false)
  expect(match(hourly, '2021-01-01T00:30Z', '2021-01-01T01:30Z')).toBe(false)
  expect(match({ ...hourly, bucketOffset: '+05:30' }, '2021-01-01T00:30Z', '2021-01-01T01:30Z')).toBe(true)
  expect(match({ ...hourly, stamp: 'instant', reduction: 'mean' }, '2021-01-01T00:00Z', '2021-01-01T00:00Z')).toBe(true)
  expect(match(daily, '2020-02-29T08:00+08:00', '2020-03-01T00:00Z')).toBe(true)
  expect(match(daily, '2020-02-29T00:01Z', '2020-03-01T00:01Z')).toBe(false)
  expect(match(monthly, '2020-02-01T00:00Z', '2020-02-29T00:00Z')).toBe(false)
  expect(match(monthly, '2020-02-01T00:00Z', '2020-03-01T00:00Z')).toBe(true)
})

test('puts shuffled source indices into chronological, equally weighted month groups without mutating input', () => {
  const input = Object.freeze([...months('2020'), ...months('2019').reverse()])
  expect(groupTimeAxis(monthly, input)).toEqual({
    labels: ['2019', '2020'], groups: [range(12).map(i => 23 - i), range(12)],
    interval: 'equal months per calendar year', reduction: 'mean',
  })
  const byDay = groupTimeAxis({ ...daily, aggregate: 'year' }, days('2019-01-01', 731))
  expect(byDay.interval).toBe('equal days per calendar year')
  expect(byDay.groups.map(group => group.length)).toEqual([365, 366])
  expect(byDay.labels).toEqual(['2019', '2020'])
})

test('uses Gregorian month boundaries even for century leap days and four-digit years below 100', () => {
  const winter = groupTimeAxis(daily, days('1999-12-01', 91))
  expect(winter.labels).toEqual(['1999-12', '2000-01', '2000-02'])
  expect(winter.groups.map(group => group.length)).toEqual([31, 31, 29])
  expect(groupTimeAxis(daily, days('1900-02-01', 28)).groups[0]).toHaveLength(28)
  for (const year of ['0001', '0099', '9999']) expect(groupTimeAxis(monthly, months(year)).labels).toEqual([year])
  expect(() => groupTimeAxis(daily, ['1900-02-29'])).toThrow(/Gregorian/)
})

test('rejects missing, duplicated and partial periods, including completely missing buckets', () => {
  const full = months('2008')
  expect(() => groupTimeAxis(monthly, full.slice(1))).toThrow(/Incomplete/)
  expect(() => groupTimeAxis(monthly, full.slice(0, -1))).toThrow(/Incomplete/)
  expect(() => groupTimeAxis(monthly, [...full, ...months('2010')])).toThrow(/Missing/)
  expect(() => groupTimeAxis(monthly, [...full, full[5]!])).toThrow(/Duplicate/)
  expect(() => groupTimeAxis(daily, [...days('2020-02-01', 28), ...days('2020-03-01', 31)])).toThrow(/Missing/)
  expect(() => groupTimeAxis(hourly, sequence('2011-01-01T01:00Z', 24))).toThrow(/Incomplete/)
})

test('interprets explicitly end-labelled intervals across midnight and handles fixed-offset bucket dates', () => {
  const utc = sequence('2016-12-31T16:00Z', 24)
  expect(groupTimeAxis({ ...hourly, bucketOffset: '+08:00' }, utc)).toEqual({
    labels: ['2017-01-01'], groups: [range(24)], interval: 'equal hours per calendar day (UTC+08:00, start stamps)', reduction: 'sum',
  })
  expect(() => groupTimeAxis(hourly, utc)).toThrow(/Incomplete/)
  const end = groupTimeAxis({ ...hourly, stamp: 'end' }, sequence('2016-12-31T01:00Z', 24))
  expect(end.labels).toEqual(['2016-12-31'])
  expect(end.interval).toBe('equal hours per calendar day (UTC, end stamps)')
  const west = sequence('2004-03-01T05:00Z', 24)
  expect(groupTimeAxis({ ...hourly, stamp: 'instant', bucketOffset: '-05:00', reduction: 'mean' }, west).labels).toEqual(['2004-03-01'])
})

test('checks offsets using absolute instants and requires complete hour boundaries in the chosen clock', () => {
  const local = sequence('2022-07-01T00:00Z', 24).map(s => s.replace('Z', ':00+05:30'))
  const offset = { ...hourly, bucketOffset: '+05:30' }
  expect(() => groupTimeAxis(hourly, local)).toThrow(/bucketOffset/)
  expect(groupTimeAxis(offset, local).labels).toEqual(['2022-07-01'])
  expect(() => groupTimeAxis(offset, [...local, '2022-06-30T18:30Z'])).toThrow(/Duplicate/)
  expect(() => groupTimeAxis({ ...hourly, bucketOffset: 'Z' }, local)).toThrow(/hour boundary/)
  const utc = sequence('2018-01-01T00:00Z', 24)
  utc[4] = '2018-01-01T10:00:00+06:00'
  expect(groupTimeAxis({ ...hourly, bucketOffset: 'Z' }, utc).groups[0]).toEqual(range(24))
})

test('retains every hourly sample through leap days without reweighting by a monthly mean', () => {
  const labels = sequence('2012-01-01T00:00Z', 366 * 24)
  const axis = { ...hourly, stamp: 'instant' as const, reduction: 'mean' as const }
  const year = groupTimeAxis({ ...axis, aggregate: 'year' }, labels)
  const month = groupTimeAxis({ ...axis, aggregate: 'month', bucketOffset: '+00:00' }, labels)
  expect(year.groups[0]).toHaveLength(366 * 24)
  expect(month.groups).toHaveLength(12)
  expect(month.groups[1]).toHaveLength(29 * 24)
  expect(month.groups.flat()).toEqual(year.groups[0]!)
  expect(month.interval).toBe('equal hours per calendar month (UTC, instant stamps)')
})

test('a short or long civil day cannot stand in for a complete fixed-offset day', () => {
  const hours = sequence('2018-03-25T00:00Z', 24)
  const east = (s: string) => s.replace('Z', '+01:00')
  const shortDay = [...hours.slice(0, 2), ...hours.slice(3).map(east)]
  const longDay = [...hours.slice(0, 3).map(east), ...hours.slice(2)]
  expect(() => groupTimeAxis({ ...hourly, bucketOffset: 'Z' }, shortDay)).toThrow(/Incomplete/)
  expect(() => groupTimeAxis({ ...hourly, bucketOffset: '+01:00' }, longDay)).toThrow(/Incomplete/)
  expect(() => groupTimeAxis({ ...hourly, stamp: undefined }, hours)).toThrow(/stamp/)
  expect(() => groupTimeAxis({ ...hourly, bucketOffset: 'local' }, hours)).toThrow(/fixed offset/)
  expect(() => groupTimeAxis({ ...hourly, column: '' }, hours)).toThrow(/Invalid calendar/)
})

test('rejects ambiguous or impossible labels, malformed axes and excessive input without echoing the source', () => {
  for (const label of ['2024-01-01T00:00', '2024-01-01T25:00Z', '2024-01-01T00:00-00:00',
    '2024-01-01T00:00+14:30', '2024-01-01T00:00:01Z', '0000-01-01T00:00Z', 'NA']) {
    expect(() => groupTimeAxis(hourly, [label])).toThrow(/ISO|hour boundary/)
  }
  for (const label of ['2024-2', '2004-02-01', '2004-13', 'N/A']) {
    expect(() => groupTimeAxis(monthly, [label])).toThrow(/Gregorian/)
  }
  for (const bad of [
    { ...monthly, aggregate: 'day' }, { ...daily, aggregate: 'day' }, { ...hourly, stamp: undefined },
    { ...monthly, stamp: 'end' }, { ...daily, bucketOffset: 'Z' }, { ...hourly, bucketOffset: '+14:01' },
    { ...hourly, bucketOffset: '-00:00' }, { ...daily, fill: 0 }, { ...daily, column: ' ' },
  ]) expect(timeAxisSpec.safeParse(bad).success).toBe(false)
  expect(() => groupTimeAxis(hourly, [])).toThrow(/rows/)
  expect(() => groupTimeAxis(hourly, Array(100_001))).toThrow(/rows/)
  expect(() => groupTimeAxis(daily, ['private-source'.repeat(500)])).toThrow(/^((?!private-source).)+$/)
  expect(() => groupTimeAxis({ ...hourly, stamp: 'end' }, ['0001-01-01T00:00Z'])).toThrow(/calendar range/)
})

test('checks both physical boundaries after end stamping, calendar shifts and chronological sorting', () => {
  const axis = { ...hourly, stamp: 'end' as const, bucketOffset: '+05:30' }
  const labels = sequence('2024-02-29T19:30Z', 24).reverse()
  const local = { start: '2024-03-01T00:00+05:30', end: '2024-03-02T00:00+05:30' }
  expect(groupTimeAxis(axis, labels, local).labels).toEqual(['2024-03-01'])
  expect(groupTimeAxis(axis, labels, { start: '2024-02-29T18:30Z', end: '2024-03-01T18:30Z' }).labels).toEqual(['2024-03-01'])
  for (const bounds of [
    { ...local, start: '2024-03-01T00:00Z' }, { ...local, end: '2024-03-02T00:00Z' }, { end: local.end },
  ]) expect(() => groupTimeAxis(axis, labels, bounds)).toThrow(/coverage/i)
  const points = { ...hourly, stamp: 'instant' as const, reduction: 'mean' as const }
  const utc = sequence('2024-03-01T00:00Z', 24)
  const first = utc[0]!
  expect(() => groupTimeAxis({ ...points, reduction: 'sum' }, utc)).toThrow(/instant/i)
  expect(() => groupTimeAxis(points, utc, { start: first.replace('Z', '-00:00'), end: utc[23]! })).toThrow(/coverage/i)
  expect(groupTimeAxis(points, utc, { start: first, end: utc[23]! }).groups[0]).toHaveLength(24)
  expect(() => groupTimeAxis(points, utc, { start: first, end: '2024-03-02T00:00Z' })).toThrow(/coverage/i)
})

test('calendar support includes variable month lengths and the complete leap day', () => {
  const year = { start: '2024-01-01T00:00Z', end: '2025-01-01T00:00Z' }
  expect(groupTimeAxis(monthly, months('2024'), year).labels).toEqual(['2024'])
  expect(() => groupTimeAxis(monthly, months('2023'), year)).toThrow(/coverage/i)
  const leap = days('2024-02-01', 29)
  const february = { start: '2024-02-01T00:00Z', end: '2024-03-01T00:00Z' }
  expect(groupTimeAxis(daily, leap, february).labels).toEqual(['2024-02'])
  expect(() => groupTimeAxis(daily, leap, { ...february, end: '2024-02-29T00:00Z' })).toThrow(/coverage/i)
})
