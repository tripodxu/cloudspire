import { expect, test } from 'bun:test'
import { studyComponents } from './studyComponents'

type Row = [string, number, number, number]
type Snapshot = {
  variable: string, unit: string, day: string, available: [string, string]
  rows: Row[], examples: [number, number], counter: boolean
}

// Freeze the three CSVs, including their final LF, independently of ignored artifacts.
const wind: Snapshot = {
  variable: 'wind_speed', unit: 'kt', day: '2027-01-01', available: ['01:15:15', '04:08:46'],
  rows: [['PHKO', 5, 6, 4], ['PHLI', 13, 16, 17], ['PHMK', 15, 14, 14], ['PHNL', 10, 16, 13],
    ['PHNY', 8, 10, 12], ['PHOG', 11, 15, 13], ['PHTO', 4, 6, 9]],
  examples: [7, 4], counter: true,
}
const temperature: Snapshot = {
  variable: 'air_temperature', unit: 'degF', day: '2026-12-27', available: ['01:18:35', '04:08:22'],
  rows: [['PHLI', 72, 72, 72], ['PHMK', 70, 69, 70], ['PHNL', 71, 72, 72], ['PHOG', 72, 69, 69],
    ['PHTO', 65, 67, 68]],
  examples: [5, 2], counter: true,
}

// Examples and citation roles are fixed before scoring. Both proposals use
// identical time and decision thresholds. Only the second claims uniform gain.
function freeze({ rows, examples, counter, day, available, variable, unit }: Snapshot): Parameters<typeof studyComponents>[0] {
  const utc = (time: string) => day + 'T' + time + 'Z'
  const end = utc('12:00:00'), issuedAt = utc('00:00:00')
  const field = { variable, unit, statistic: 'instant' as const, end, space: { support: 'station' as const } }
  function csv(column: 1 | 2 | 3) {
    const header = 'station_id,' + variable + ',unit,valid_time'
    const forecast = column !== 1
    const tail = forecast ? [issuedAt, utc(available[column - 2]!), utc('06:00:00'), 12] : []
    return [header + (forecast ? ',init_time,available_at,decision_time,lead_hours' : ''),
      ...rows.map(row => [row[0], row[column], unit, end, ...tail].join(',')), ''].join('\n')
  }
  const proposal = (statement: string, measurement: string, uniform: boolean) => ({
    statement, difference: 'Compare absolute errors', assumption: 'Matched station observations',
    prediction: 'Error margin > 0', uncertainty: 'Single window', counterexample: 'A larger candidate error',
    plan: { measurement, baseline: 'Control', variable, data: 'Same stations', resources: '1 min',
      success: 'Margin > 0', falsification: 'Margin <= 0', stop: 'One pass' },
    citations: [{ id: 'E1', relation: 'supports' },
      ...(uniform ? [{ id: 'E2', relation: counter ? 'contradicts' : 'supports' }] : [])],
  })
  return { tables: [csv(1), csv(2), csv(3)],
    comparison: { left: { ...field, kind: 'observation' }, right: { ...field, kind: 'forecast', issuedAt, leadHours: 12 } },
    question: 'Does the candidate reduce station forecast errors consistently?',
    excerpts: examples.map(i => {
      const [site, obs, model, base] = rows[i - 1]!
      return `Row ${i} ${site}: observation ${obs}, candidate ${model}, baseline ${base} ${unit}.`
    }),
    proposals: JSON.stringify({ candidates: [
      proposal('At least one station improves', 'Maximum absolute error reduction', false),
      proposal('Every station improves', 'Minimum absolute error reduction', true),
    ] }) }
}

function replay(sample: Snapshot) {
  const input = freeze(sample)
  const result = studyComponents(input)
  const { full, summary, reordered, experiment } = result
  const { diagnostics, ordering, ...retained } = full.page.calculation.statistics
  expect(diagnostics).toBeDefined()
  expect(ordering).toBeDefined()
  expect(summary.page.calculation).toEqual({ ...full.page.calculation, statistics: retained })
  expect(summary.page.omitted).toEqual(['diagnostics', 'ordering'])
  expect(summary.pageBytes).toBeLessThan(full.pageBytes)
  expect(summary.review).toEqual(full.review)
  expect(reordered.page).toEqual(summary.page)
  expect(experiment.review).toEqual(reordered.review)
  expect(experiment.page).toEqual(reordered.page)
  expect(full.review.id).toBe('hypothesis.1')
  expect(full.review.counter).toEqual([])
  expect(reordered.review.id).toBe(sample.counter ? 'hypothesis.2' : 'hypothesis.1')
  expect(reordered.review.counter).toEqual(sample.counter ? ['E2'] : [])
  expect(full.review.evidence.map(row => row.text)).toEqual(input.excerpts)
  expect(reordered.review.evidence).toEqual(full.review.evidence)
  const { joined, support, statistics } = experiment.page.calculation
  expect(support).toMatchObject({ unit: sample.unit, end: sample.day + 'T12:00:00Z', decisionLeadHours: 6 })
  expect(statistics).toMatchObject({ valid: sample.rows.length, missing: 0,
    baselineReview: { verified: true, independent: false } })
  expect([joined?.reference, joined?.estimate, joined?.baseline].map(row => row?.sourceHash))
    .toEqual(result.sourceHashes.map(hash => hash.slice(0, 12)))
  console.log(JSON.stringify({ input: result.inputHash, pages: [full.pageBytes, summary.pageBytes],
    review: [full.review.contentBytes, reordered.review.contentBytes], noteBytes: experiment.noteBytes,
    selected: reordered.review.id, counter: reordered.review.counter, mae: experiment.absolute,
    estimate: statistics.paired, baseline: statistics.baseline }))
  return result
}

test('wind retains three original row mappings, including the adverse station, under one review slot', () => {
  const { sourceHashes, experiment } = replay(wind)
  expect(sourceHashes).toEqual([
    '27ab83a8033a46572b8cc0d19c0a085065f4aff76b2fd84f1d3a1804cc81b7b2',
    '2b4dc003d2b6425fcf0cbd4e0d6c0e4ea33ca1c364388ebeb3d4bb41ae651de3',
    'e65796cbba719c8890e16f292ee8827609b44d383929c653843f3cefe9400af9',
  ])
  const { joined, statistics } = experiment.page.calculation
  expect(joined?.estimate.rows).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(joined?.baseline.rows).toEqual(joined?.estimate.rows)
  expect(statistics).toMatchObject({ paired: { mae: 19 / 7 }, baseline: { mae: 20 / 7 },
    baselineReview: { improved: 3, worsened: 2, tied: 2 } })
  expect(experiment.absolute).toEqual({ direction: 'positive',
    leaveOneOut: { positive: 4, negative: 2, zero: 1, firstChangedRow: 2 } })
  expect(experiment.note).toContain('2 reversals and 1 tie, first change at data row 2')
})

test('temperature retains the MAE tie and opposite outcomes after a single omission', () => {
  const { sourceHashes, experiment } = replay(temperature)
  expect(sourceHashes).toEqual([
    '86da7cbb29ee9b47ebebb945a8dcd99b62315c28954c7f535fb8105fb2706de7',
    '374396d845c9824bce5fb91c5612f91d4dfc24e9aa8ed86b3a17a21af8d49a06',
    '11d882372c4d5d1926334cbca7567215f21b46ed12525ffeaa8ea64295e578bd',
  ])
  expect(experiment.page.calculation.statistics).toMatchObject({ paired: { mae: 1.4 }, baseline: { mae: 1.4 } })
  expect(experiment.absolute).toEqual({ direction: 'zero',
    leaveOneOut: { positive: 1, negative: 1, zero: 3, firstChangedRow: 2 } })
  expect(experiment.note).toContain('break the MAE tie, first change at data row 2')
})

test('opposite rankings survive summary and the branch identifies the first MAE reversal', () => {
  const { experiment } = replay({ ...wind, rows: [['A', 10, 16, 7], ['B', 10, 10, 13], ['C', 10, 10, 8]], examples: [2, 1] })
  expect(experiment.page.calculation.statistics).toMatchObject({ paired: { mae: 2 }, baseline: { mae: 8 / 3 },
    baselineReview: { skillSign: 'negative' } })
  expect(experiment.absolute).toEqual({ direction: 'positive',
    leaveOneOut: { positive: 1, negative: 1, zero: 1, firstChangedRow: 2 } })
  expect(experiment.opposite).toBe(true)
  expect(experiment.note).toContain('Retain both rankings')
})

test('uncontested proposals retain their order and stable forecasts have no deletion warning', () => {
  const { experiment } = replay({ ...wind, rows: [['A', 10, 11, 13], ['B', 12, 12, 14], ['C', 15, 16, 20]],
    examples: [1, 2], counter: false })
  expect(experiment.absolute).toEqual({ direction: 'positive', leaveOneOut: { positive: 3, negative: 0, zero: 0 } })
  expect(experiment.opposite).toBe(false)
  expect(experiment.note).not.toContain('first change')
})

test('a late forecast blocks evaluation before any priority comparison', () => {
  expect(() => studyComponents(freeze({ ...wind, available: ['06:00:01', '04:08:46'] }))).toThrow('Forecast cutoff')
})
