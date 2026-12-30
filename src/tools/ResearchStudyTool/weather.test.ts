import { expect, test } from 'bun:test'
import type { MeasurementSpec } from './measurements.js'
import {
  eventAdvice, eventAlignment, eventBranch, eventCase, eventReview, scoreEvents, scoreEventTable,
  type EventCase, type EventSpec,
} from './weather.js'

const plan: EventSpec = {
  variable: 'precipitation_amount', unit: 'mm', statistic: 'accumulation', durationHours: 24,
  validTime: 'valid', operator: 'gte', threshold: 25, metric: 'csi',
}
const columns = { reference: 'obs', estimate: 'exp', baseline: 'ctl', keys: ['site'] }
const first = '2025-07-01T00:00Z', second = '2025-07-02T00:00Z', third = '2025-07-03T00:00Z'

// Independent reference: count events, forecasts and intersections directly.
// Bits 1, 2 and 4 denote observed, estimate and baseline events respectively.
function direct(rows: number[], forecastBit: number) {
  const observed = rows.filter(row => row & 1)
  const predicted = rows.filter(row => row & forecastBit)
  const hits = predicted.filter(row => row & 1).length
  const union = rows.filter(row => row & (forecastBit | 1)).length
  const chance = observed.length * predicted.length / rows.length
  return {
    hits, misses: observed.length - hits, falseAlarms: predicted.length - hits,
    correctNegatives: rows.length - union,
    pod: observed.length ? hits / observed.length : null,
    far: predicted.length ? (predicted.length - hits) / predicted.length : null,
    frequencyBias: observed.length ? predicted.length / observed.length : null,
    csi: union ? hits / union : null,
    ets: union === chance ? null : (hits - chance) / (union - chance),
  }
}

function checkNumber(actual: number | null, expected: number | null) {
  if (expected === null) expect(actual).toBeNull()
  else expect(actual).toBeCloseTo(expected, 12)
}

test('three-site contingency tables and all single-site omissions match direct recounts', () => {
  for (let mask = 0; mask < 8 ** 3; mask++) {
    const rows = [mask & 7, (mask >> 3) & 7, (mask >> 6) & 7]
    const values = (bit: number) => rows.map(row => row & bit ? 25 : 0)
    const sample = { rows: 3, reference: values(1), estimate: values(2), baseline: values(4) }
    const stamps = rows.map(() => second)
    const result = scoreEvents(sample, stamps, plan, second)
    for (const [name, bit] of [['estimate', 2], ['baseline', 4]] as const) {
      const { ets, ...rest } = direct(rows, bit)
      expect(result[name]).toMatchObject(rest)
      checkNumber(result[name].ets, ets)
    }
    for (const metric of ['csi', 'ets'] as const) {
      const score = metric === 'csi' ? result : scoreEvents(sample, stamps, { ...plan, metric }, second)
      function difference(selected: number[]) {
        const a = direct(selected, 2)[metric], b = direct(selected, 4)[metric]
        return a === null || b === null ? null : a - b
      }
      const full = difference(rows)
      checkNumber(score.delta[metric], full)
      const changes = rows.flatMap((_, index) => {
        const remaining = rows.filter((_, i) => i !== index)
        const delta = difference(remaining)
        return delta === null || !remaining.some(row => row & 1) ? [] : [delta]
      })
      expect(score.leaveOneOut).toMatchObject({
        higher: changes.filter(value => value > 0).length,
        lower: changes.filter(value => value < 0).length,
        tied: changes.filter(value => value === 0).length,
        reversals: changes.filter(value => full !== null && full * value < 0).length,
        unavailable: rows.length - changes.length,
      })
      checkNumber(score.leaveOneOut.minimum, changes.length ? Math.min(...changes) : null)
      checkNumber(score.leaveOneOut.maximum, changes.length ? Math.max(...changes) : null)
    }
  }
})

test('one UTC window needs unique locations, finite values and complete quality coverage', () => {
  const selection = { ...columns, keys: ['valid', 'site'], quality: { column: 'qc', allow: ['00'] } }
  const body = 'valid,site,obs,exp,ctl,qc\n2025-07-02T08:00+08:00,001,26,25,24,00\n' + second + ',1,2,0,6,00'
  const score = (text: string) => scoreEventTable(text, selection, plan, second)
  expect(score(body)).toMatchObject({ valid: 2, qualityRejected: 0, event: { observed: 1, delta: { csi: 1 } } })
  expect(() => score(body.replace(',1,2,', ', 001 ,2,'))).toThrow(/duplicate/)
  expect(() => score(body.replace('+08:00', '-00:00'))).toThrow(/UTC/)
  expect(() => score(body.replace('+08:00', '+07:00'))).toThrow(/UTC/)
  expect(() => score(body.replace(',6,00', ',6,0'))).toThrow(/quality/)
  expect(() => score(body.replace(',6,00', ',NA,00'))).toThrow(/missing/)
  expect(() => score(body.replace(',6,00', ',-999,00'))).toThrow(/Negative precipitation/)
  expect(() => scoreEventTable(body, { ...columns, keys: ['valid'] }, plan, second)).toThrow(/keys/)
  expect(() => scoreEvents({ rows: 1, reference: [NaN], estimate: [0], baseline: [0] }, [second], plan, second))
    .toThrow(/finite/)
})

const earlier = ['A,35,32,18', 'B,39,34,12', 'C,27,29,28', 'D,5,9,28', 'E,0,4,30', 'F,8,7,8']
const later = ['F,6,4,3', 'E,1,4,26', 'D,3,6,31', 'C,26,30,27', 'B,36,35,11', 'A,32,29,15']

function windowCase(start: string, end: string, rows: string[], allow = ['00', '01']) {
  const left: MeasurementSpec['left'] = {
    variable: plan.variable, statistic: plan.statistic, unit: plan.unit, start, end, kind: 'observation',
    level: { type: 'surface' }, space: { support: 'station', id: 'network' },
    coverage: { valid: rows.length, expected: rows.length },
  }
  const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt: start, leadHours: 24 } }
  const selected = { ...columns, quality: { column: 'qc', allow } }
  const text = ['site,obs,exp,ctl,valid,qc', ...rows.map(row => row + ',' + end + ',00')].join('\n')
  const score = scoreEventTable(text, selected, plan, end).event
  const record = eventCase(pair, selected, score, 'table-' + end, text)
  return { pair, score, record }
}

function review(a: EventCase, b: EventCase, supported = true, rest: EventCase[] = []) {
  return eventReview(plan, [a, b, ...rest], a, b, 'event.delta.csi', 'event.delta.csi', supported)
}

test('consistent improvements on reordered sites describe the observed windows only', () => {
  const a = windowCase(first, second, earlier)
  const b = windowCase(second, third, later, ['01', '00'])
  expect(eventAlignment(plan, a.pair, columns)).toBeUndefined()
  expect(a.score.leaveOneOut).toMatchObject({ higher: 6, tied: 0, reversals: 0, unavailable: 0 })
  expect(b.record.summary).toMatchObject({
    delta: .8, observed: 3, total: 6, scope: 'observed-window', independence: 'unverified',
  })
  expect(b.record.summary).not.toHaveProperty('sites')
  expect(review(a.record, b.record)).toBeUndefined()
  expect(review(a.record, b.record, false)).toBeDefined()
  expect(review(a.record, windowCase(second, third, [...later.slice(1), 'G,6,4,3']).record)).toMatch(/stations/)
  expect(review(a.record, windowCase(second, third, later, ['00']).record)).toMatch(/quality/)
  const { left, right } = a.pair
  for (const changed of [{ start: second }, { end: third }, { issuedAt: second }, { leadHours: 12 }, { unit: 'cm' }]) {
    expect(eventAlignment(plan, { left, right: { ...right, ...changed } }, columns)).toBeDefined()
  }
  expect(eventAlignment(plan, a.pair, { ...columns, keys: ['valid'] })).toBeDefined()
})

test('leave-one-site reversals block decisive claims, while ties and omissions are visible limitations', () => {
  const fragile = ['A,25,25,21', 'B,30,23,25', 'C,2,0,28', 'D,1,3,4']
  const a = windowCase(first, second, fragile)
  const b = windowCase(second, third, fragile)
  expect(eventBranch(a.record, b.record, 'replication')).toBeUndefined()
  expect(review(a.record, b.record)).toMatch(/reverses/)
  expect(a.record.summary).toMatchObject({ reversals: 1, tied: 1, unavailable: 0 })
  expect(eventAdvice(a.score)).toMatch(/ties/)
  const ordinals = [6, 8, 9, 12]
  const withOrdinals = scoreEvents({
    rows: 4, reference: [25, 30, 2, 1], estimate: [25, 23, 0, 3], baseline: [21, 25, 28, 4], ordinals,
  }, ordinals.map(() => second), plan, second)
  expect(withOrdinals.leaveOneOut.firstReversal).toBe(6)
  const small = windowCase(first, second, ['A,30,25,23', 'D,0,0,0'])
  const next = windowCase(second, third, ['D,5,1,0', 'A,28,26,18'])
  expect(small.record.summary).toMatchObject({ unavailable: 1, reversals: 0, independence: 'unverified' })
  expect(eventAdvice(small.score)).toMatch(/unavailable/)
  expect(review(small.record, next.record)).toBeUndefined()
})

test('dry windows, overlapping windows and conflicting results cannot establish a consistent gain', () => {
  const dry = windowCase(first, second, ['A,20,26,10', 'B,8,0,26'])
  const next = windowCase(second, third, ['A,30,25,10', 'B,7,0,1'])
  expect(dry.score).toMatchObject({ observed: 0, estimate: { far: 1, csi: 0, pod: null }, leaveOneOut: { unavailable: 2 } })
  expect(eventAdvice(dry.score)).toMatch(/No observed events/)
  expect(review(dry.record, next.record)).toBeDefined()
  const overlap = windowCase('2025-07-01T12:00Z', '2025-07-02T12:00Z', ['A,33,25,2', 'B,6,0,4'])
  expect(review(overlap.record, next.record)).toMatch(/non-overlapping/)
  const positive = windowCase(first, second, ['A,25,32,24', 'B,0,8,5'])
  const adverse = windowCase(third, '2025-07-04T00:00Z', ['A,25,24,30', 'B,0,8,5'])
  expect(review(positive.record, next.record, true, [adverse.record])).toMatch(/disagrees/)
})
