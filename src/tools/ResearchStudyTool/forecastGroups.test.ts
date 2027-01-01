import { expect, test } from 'bun:test'
import { scoreTable } from './columns.js'
import { reviewBaseline } from './pairReview.js'
import { forecastGroupKind, reviewForecastGroups } from './forecastGroups.js'

const columns = { reference: 'o', estimate: 'm', baseline: 'b', keys: ['time'] }

test('keeping each entire event together exposes a reversal missed by every individual deletion', () => {
  const text = 'event_id,time,o,m,b\n01,a,0,0,2\n1,b,0,3,0\n01,c,0,0,2\n01,d,0,0,2'
  const check = reviewBaseline(text, columns, scoreTable(text, columns), true)
  expect(check?.absolute?.leaveOneOut).toEqual({ positive: 4, negative: 0, zero: 0 })
  const result = reviewForecastGroups(text, columns, 'event_id', 'time')
  expect(result).toMatchObject({
    status: 'reviewed', kind: 'event', listed: 2, valid: 2, paired: 4,
    mae: { change: 1, delta: 0.75 }, mse: { change: 1, delta: 0.75 },
    interval: { status: 'few' },
    groups: [
      { row: 1, usable: 3, total: 3, mae: { baseline: 2, estimate: 0, without: -3 } },
      { row: 2, usable: 1, total: 1, mse: { baseline: 0, estimate: 9, without: 4 } },
    ],
  })
})

test('cohort sizes, QC rejects and decimal ties use the actual joint sample', () => {
  const text = [
    'station_id,time,o,m,b,qc',
    'west,a,0.1,0.3,-0.1,01',
    'east,a,bad,bad,bad,1',
    'east,b,1,3,-1,01',
    'east,c,0,NA,9,01',
    'highlands,a,0,2,-999,01',
  ].join('\n')
  const spec = { ...columns, keys: ['station_id', 'time'], missing: [-999], quality: { column: 'qc', allow: ['01'] } }
  const result = reviewForecastGroups(text, spec, 'station_id', 'time')
  expect(result).toMatchObject({
    status: 'reviewed', kind: 'station', listed: 3, valid: 2, paired: 2, interval: { status: 'spatial' },
    mae: { change: 0, delta: 0 }, mse: { change: 0, delta: 0 },
    groups: [
      { row: 1, usable: 1, total: 1, mae: { estimate: 0.2, baseline: 0.2, without: 0 } },
      { row: 2, usable: 1, total: 3, mse: { estimate: 4, baseline: 4, without: 0 } },
      { row: 5, usable: 0, total: 1 },
    ],
  })
  expect(JSON.stringify(result)).not.toContain('highlands')
})

const instant = (i: number) => new Date(Date.UTC(2024, 0, 1, i)).toISOString().replace('.000Z', 'Z')
const headline = 'time_block,time,o,m,b'
const records = Array.from({ length: 12 }, (_, i) => [
  [i, instant(2 * i), 0, i < 6 ? 0 : 1, i < 6 ? 1 : 0],
  ...i < 6 ? [[i, instant(2 * i + 1), 0, 0, 1]] : [],
]).flat().map(row => row.join(','))
const sample = (rows = records) => [headline, ...rows].join('\n')

test('resamples whole disjoint blocks as paired units with fixed row weights and reproducible endpoints', () => {
  const result = reviewForecastGroups(sample(), columns, 'time_block', 'time')
  const permuted = reviewForecastGroups(sample([...records].reverse()), columns, 'time_block', 'time')
  if (result.status !== 'reviewed' || result.interval.status !== 'paired' || permuted.status !== 'reviewed') {
    throw Error('Expected a paired distribution for dated blocks')
  }
  expect(result.paired).toBe(18)
  expect(result.valid).toBe(12)
  expect(result.mae.delta).toBeCloseTo(1 / 3, 12)
  expect(result.interval).toEqual(permuted.interval)
  expect(result.interval.draws).toBe(1000)
  expect(result.interval.mae).toEqual(result.interval.mse)
  // If K of the 12 resampled blocks have two rows, the numerator is
  // 2K - (12-K), and the row-weighted denominator is 2K + (12-K).
  const possible = Array.from({ length: 13 }, (_, k) => (3 * k - 12) / (12 + k))
  for (const limit of result.interval.mae) expect(possible).toContain(limit)
  // With seed 1 exactly 25 draws have K <= 2, and 22 have K > 9.
  // Check the lower endpoint at the exact nearest-rank boundary.
  expect(result.interval.mae).toEqual([-3 / 7, 5 / 7])
})

test('refuses an interval for overlapping or undated events, including unknown time zones', () => {
  for (const data of [
    sample([...records, '0,' + instant(30) + ',0,0,2']),
    sample().replace(instant(0), 'opaque'),
    sample().replace(instant(0), '2024-01-01T00:00-00:00'),
  ]) expect(reviewForecastGroups(data, columns, 'time_block', 'time')).toMatchObject({
    status: 'reviewed', interval: { status: 'timing' },
  })
  expect(reviewForecastGroups(sample(), columns, 'time_block')).toMatchObject({
    status: 'reviewed', interval: { status: 'timing' },
  })
  expect(reviewForecastGroups(sample().replace('time_block', 'region'), columns, 'region', 'time')).toMatchObject({
    status: 'reviewed', interval: { status: 'spatial' },
  })
})

test('never interprets a missing label, role, area or single group as independent evidence', () => {
  const only = sample(records.slice(0, 2))
  expect(reviewForecastGroups(only, columns, 'time_block', 'time')).toMatchObject({
    status: 'reviewed', valid: 1, interval: { status: 'few' }, groups: [{ usable: 2 }],
  })
  for (const result of [
    reviewForecastGroups(sample().replace('\n0,', '\nNA,'), columns, 'time_block'),
    reviewForecastGroups(sample(), columns, 'region'),
    reviewForecastGroups(sample(), { ...columns, estimate: 'time_block' }, 'time_block'),
    reviewForecastGroups(sample(), { ...columns, estimate: ' time_block ' }, 'time_block'),
    reviewForecastGroups(sample(), { ...columns, cellArea: 'time_block' }, 'time_block'),
    reviewForecastGroups(sample(), columns, 'o'),
  ]) expect(result.status).toBe('blocked')
  expect(forecastGroupKind('站点编号')).toBe('station')
  expect(forecastGroupKind('过程编号')).toBe('event')
  expect(forecastGroupKind('時間塊')).toBe('block')
  expect(forecastGroupKind('model_id')).toBeUndefined()
  expect(forecastGroupKind('station_name')).toBeUndefined()
  expect(forecastGroupKind('sensor_id')).toBe('station')
  expect(forecastGroupKind('站')).toBe('station')
  for (const name of ['weather_event_id', 'episode_id', 'storm_id']) expect(forecastGroupKind(name)).toBe('event')
  for (const name of ['event_flag', 'event', '事件']) expect(forecastGroupKind(name)).toBeUndefined()
})

test('limits work for very many blocks and never rounds an unrepresentable margin to a tie', () => {
  const many = sample(Array.from({ length: 600 }, (_, i) => [i, instant(i), 1, 2, 3].join(',')))
  expect(reviewForecastGroups(many, columns, 'time_block', 'time')).toMatchObject({ status: 'blocked', reason: 'budget' })
  const extreme = sample(['a,1,0,2e-300,1e-300', 'b,2,0,1e-300,2e-300'])
  expect(reviewForecastGroups(extreme, columns, 'time_block', 'time')).toMatchObject({ status: 'blocked', reason: 'range' })
})
