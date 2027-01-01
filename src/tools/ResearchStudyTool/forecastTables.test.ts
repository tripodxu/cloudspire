import { expect, test } from 'bun:test'
import { ForecastTimeError, joinForecastTables } from './forecastTables.js'
import { scoreTable } from './columns.js'
import { forecastTableTiming } from './measurementKeys.js'
import type { MeasurementSpec } from './measurements.js'

const end = '2025-06-07T06:00Z'
const issuedAt = '2025-06-06T18:00Z'
const cutoff = '2025-06-07T00:00Z'
const left = { kind: 'observation', variable: 'air_temperature', unit: 'K', statistic: 'instant',
  end, space: { support: 'station' } } as const
const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt } }
const columns = { keys: ['station'], reference: 'value', estimate: 'value', baseline: 'value' }
const obs = { id: 'read-1', sourceHash: 'original-1',
  text: 'station,value,valid_time,unit\n009,289,' + end + ',K\n003,294,' + end + ',K' }
function product(id: string, sequence: string[]) {
  return { id, sourceHash: 'original-' + id,
    text: ['station,value,valid_time,unit,init_time,available_at,decision_time',
      ...sequence.map(row => [row, end, 'K', issuedAt, '2025-06-06T23:30Z', cutoff].join(','))].join('\n') }
}

test('standalone forecast tables preserve read identities, reordered ordinals and the original clocks', () => {
  const estimate = product('north', ['003,295', '009,290'])
  const baseline = product('south', ['009,292', '003,291'])
  const joined = joinForecastTables(obs, estimate, baseline, columns, pair)
  expect(joined.joined).toEqual({ keys: ['station'],
    reference: { source: obs.id, sourceHash: obs.sourceHash, column: 'value' },
    estimate: { source: estimate.id, sourceHash: estimate.sourceHash, column: 'value', rows: [2, 1] },
    baseline: { source: baseline.id, sourceHash: baseline.sourceHash, column: 'value', rows: [1, 2] } })
  expect(forecastTableTiming(joined.text, joined.columns, pair)).toEqual({ timing: 'source-cutoff', decisionLeadHours: 6 })
  expect(scoreTable(joined.text, joined.columns)).toMatchObject({ paired: { mae: 1 }, baseline: { mae: 3 } })
  const late = { ...baseline, text: baseline.text.replace('2025-06-06T23:30Z', '2025-06-07T00:01Z') }
  const changed = joinForecastTables(obs, estimate, late, columns, pair)
  expect(forecastTableTiming(changed.text, changed.columns, pair)).toHaveProperty('issue')
})

test('the common view never drops an extra row, merges duplicate IDs or coerces zero-padded keys', () => {
  for (const rows of [['009,291'], ['009,291', '009,295'], ['009,291', '3,295'], ['009,291', '003,295', '004,288']]) {
    expect(() => joinForecastTables(obs, product('a', rows), product('b', ['009,292', '003,291']), columns, pair)).toThrow()
  }
})

test('a separate verification file cannot discard its own forecast lead or substitute a late origin for arrival', () => {
  const estimate = product('one', ['003,295', '009,290'])
  const baseline = product('two', ['009,292', '003,291'])
  function join(header: string, a: string, b: string, kind: 'analysis' | 'observation' | 'reanalysis') {
    const text = obs.text.split('\n').map((row, i) => row + ',' + [header, a, b][i]).join('\n')
    return joinForecastTables({ ...obs, text }, estimate, baseline, columns, { ...pair, left: { ...left, kind } })
  }
  for (const header of ['lead_hours', 'value_lead_hours']) {
    expect(() => join(header, '0', '3', 'observation')).toThrow(ForecastTimeError)
    expect(() => join(header, 'NA', '0', 'analysis')).toThrow(ForecastTimeError)
  }
  const header = 'init_time,lead_hours,available_at'
  const same = '2025-06-07T14:00+08:00,0.0,2025-06-07T09:00Z'
  expect(() => join(header, same, same, 'observation')).toThrow(ForecastTimeError)
  for (const kind of ['analysis', 'reanalysis'] as const) {
    expect(() => join(header, same, issuedAt + ',0,' + end, kind)).toThrow(ForecastTimeError)
    const joined = join(header, same, same, kind)
    expect(forecastTableTiming(joined.text, joined.columns, { ...pair, left: { ...left, kind } }))
      .toEqual({ timing: 'source-cutoff', decisionLeadHours: 6 })
  }
  expect(join('available_at', end, end, 'observation').joined.keys).toEqual(['station'])
})

test('the in-memory view retains every ordinal even when the CLI receipt would require smaller groups', () => {
  const rows = Array.from({ length: 1700 }, (_, i) => String(i + 1))
  const observed = { ...obs, text: ['station,value,valid_time,unit', ...rows.map(id => id + ',289,' + end + ',K')].join('\n') }
  const estimate = product('one', rows.map(id => id + ',290').reverse())
  const baseline = product('two', rows.map(id => id + ',291'))
  const { joined } = joinForecastTables(observed, estimate, baseline, columns, pair)
  expect(joined.estimate.rows).toEqual(rows.map((_, i) => rows.length - i))
  expect(joined.baseline.rows).toEqual(rows.map(Number))
})
