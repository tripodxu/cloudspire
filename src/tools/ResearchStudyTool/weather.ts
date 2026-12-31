import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { knownInstant } from './timeAxis.js'
import { measurementSpec, type MeasurementSpec } from './measurements.js'
import { productTimeKey } from './measurementKeys.js'
import { columnSpec, parseSample, scoreSample, table, type TableSample } from './columns.js'

const field = measurementSpec.shape.left
export const eventSpec = z.strictObject({
  variable: field.shape.variable, unit: field.shape.unit, statistic: field.shape.statistic,
  durationHours: z.number().nonnegative().describe('One common verification interval per table, zero for instantaneous fields.'),
  validTime: z.string().trim().min(1).max(128).describe('Column containing the ISO end or instant with UTC offset on every row.'),
  operator: z.enum(['gte', 'gt', 'lte', 'lt']),
  threshold: z.number(),
  metric: z.enum(['csi', 'ets']).describe('Test whether the estimate improves this event score over the baseline.'),
}).refine(spec => (spec.statistic === 'instant') === (spec.durationHours === 0),
  'Use durationHours zero for an instant and positive for an interval.')
export type EventSpec = z.infer<typeof eventSpec>
type Columns = NonNullable<TableSample['columns']>

// All rows have the same valid instant. Two spellings of that UTC time
// must not turn one site into two keys or change the verification protocol.
export function eventColumns(columns: Columns, spec: EventSpec) {
  return { ...columns, keys: columns.keys?.filter(key => key !== spec.validTime && !productTimeKey(key, columns)) }
}

export function eventAlignment(spec: EventSpec, pair: MeasurementSpec | undefined, columns: Columns) {
  if (!pair || !columns.baseline || !eventColumns(columns, spec).keys?.length) {
    return 'Bind a comparison to the original table. Select the reference, estimate, baseline and unique station or cell keys.'
  }
  const { left, right } = pair
  if (!left.kind || left.kind === 'forecast' || right.kind !== 'forecast' || !right.issuedAt) {
    return 'Identify the verifying observation or analysis on the left. Use a shared forecast issue time, support and lead for both forecasts on the right.'
  }
  const end = knownInstant(left.end)
  const start = knownInstant(left.start ?? left.end)
  const issue = knownInstant(right.issuedAt)
  if (start === null || end === null || (end - start) / 3_600_000 !== spec.durationHours ||
      issue === null || issue > start || knownInstant(right.end) !== end || knownInstant(right.start ?? right.end) !== start ||
      (right.leadHours !== undefined && (end - issue) / 3_600_000 !== right.leadHours) ||
      [left, right].some(item => item.variable !== spec.variable || item.statistic !== spec.statistic || item.unit !== spec.unit)) {
    return 'Align both forecasts and reference to the planned variable, exact unit, statistic, time window and lead. Deaccumulate running totals before matching.'
  }
}

const divide = (n: number, d: number) => d ? n / d : null
const difference = (a: number | null, b: number | null) => a === null || b === null ? null : a - b
const counts = () => ({ hits: 0, misses: 0, falseAlarms: 0, correctNegatives: 0 })
type Counts = ReturnType<typeof counts>
function cell(observed: boolean, forecast: boolean): keyof Counts {
  if (observed) return forecast ? 'hits' : 'misses'
  return forecast ? 'falseAlarms' : 'correctNegatives'
}

// MET categorical verification. Scale the ETS numerator and denominator
// by N to avoid subtracting rounded expected hits in nearly perfect cases.
function scores(table: Counts, total: number) {
  const { hits, misses, falseAlarms } = table
  const observed = hits + misses, forecast = hits + falseAlarms
  const union = observed + falseAlarms, chance = observed * forecast
  return { ...table, pod: divide(hits, observed), far: divide(falseAlarms, forecast),
    frequencyBias: divide(forecast, observed), csi: divide(hits, union),
    ets: divide(hits * total - chance, union * total - chance) }
}

type Group = { estimate: keyof Counts, baseline: keyof Counts, size: number, row: number }

// Omitting any site with the same observed / estimate / baseline triplet
// produces identical counts. At most eight recalculations, even for a grid.
function leaveOneOut(groups: Iterable<Group>, candidate: Counts, control: Counts, total: number,
  metric: EventSpec['metric'], full: number | null) {
  let higher = 0, lower = 0, tied = 0, unavailable = 0, reversals = 0
  let minimum = Infinity, maximum = -Infinity
  let firstReversal: number | undefined
  for (const group of groups) {
    const a = { ...candidate }, b = { ...control }
    a[group.estimate]--
    b[group.baseline]--
    const delta = difference(scores(a, total - 1)[metric], scores(b, total - 1)[metric])
    if (delta === null || (!a.hits && !a.misses)) {
      unavailable += group.size
      continue
    }
    minimum = Math.min(minimum, delta)
    maximum = Math.max(maximum, delta)
    if (delta > 0) higher += group.size
    else if (delta < 0) lower += group.size
    else tied += group.size
    if (full !== null && delta * full < 0) {
      reversals += group.size
      firstReversal ??= group.row
    }
  }
  return { higher, lower, tied, unavailable, reversals, ...(firstReversal && { firstReversal }),
    minimum: Number.isFinite(minimum) ? minimum : null, maximum: Number.isFinite(maximum) ? maximum : null }
}

type Values = { reference: number[], estimate: number[], baseline: number[], rows: number, ordinals?: number[] }
export function scoreEventTable(text: string, columns: Columns, spec: EventSpec, end: string) {
  const selected = eventColumns(columnSpec.parse(columns), spec)
  if (!selected.baseline || !selected.keys?.length) throw Error('Select a baseline and unique station or cell keys.')
  const { sample, timestamps } = parseSample(text, selected, { column: spec.validTime })
  const event = scoreEvents(sample, timestamps, spec, end)
  return { ...scoreSample(sample, selected), aggregate: undefined, event }
}

export function scoreEvents(sample: Values, stamps: string[], spec: EventSpec, end: string) {
  const { reference, estimate, baseline, rows: total } = sample
  const valid = knownInstant(end)
  const timeError = 'Check every UTC valid time against the common end. Split different verification windows into separate cases.'
  if (valid === null || stamps.length !== total) throw Error(timeError)
  if (!total || [reference, estimate, baseline].some(values => values.length !== total) ||
      (sample.ordinals && sample.ordinals.length !== total)) {
    throw Error('Provide a complete common sample of observations and both forecasts.')
  }
  if (/^(?:(?:precipitation|rainfall)(?:[ _-](?:amount|rate|flux))?|降水量|降雨量)$/i.test(spec.variable) &&
      (spec.threshold < 0 || [reference, estimate, baseline].some(values => values.some(value => value < 0)))) {
    throw Error('Negative precipitation. Check fill values, units and accumulation resets before scoring.')
  }
  const { threshold, operator } = spec
  function occurs(value: number) {
    switch (operator) {
      case 'gte': return value >= threshold
      case 'gt': return value > threshold
      case 'lte': return value <= threshold
      case 'lt': return value < threshold
    }
  }
  const candidate = counts(), control = counts()
  const groups = new Map<string, Group>()
  const changes = { recoveredMisses: 0, lostHits: 0, removedFalseAlarms: 0, newFalseAlarms: 0 }
  for (let i = 0; i < total; i++) {
    if (knownInstant(stamps[i]) !== valid) throw Error(timeError)
    if (!Number.isFinite(reference[i]) || !Number.isFinite(estimate[i]) || !Number.isFinite(baseline[i])) {
      throw Error('Provide finite observations and both forecasts on every row.')
    }
    const obs = occurs(reference[i]!), exp = occurs(estimate[i]!), base = occurs(baseline[i]!)
    const a = cell(obs, exp), b = cell(obs, base)
    candidate[a]++
    control[b]++
    const key = a + ':' + b
    const group = groups.get(key)
    if (group) group.size++
    else groups.set(key, { estimate: a, baseline: b, size: 1, row: sample.ordinals?.[i] ?? i + 1 })
    if (base === exp) continue
    if (obs) changes[exp ? 'recoveredMisses' : 'lostHits']++
    else changes[exp ? 'newFalseAlarms' : 'removedFalseAlarms']++
  }
  const a = scores(candidate, total), b = scores(control, total)
  const observed = a.hits + a.misses
  const delta = { csi: difference(a.csi, b.csi), ets: difference(a.ets, b.ets) }
  return { operator, threshold, unit: spec.unit, durationHours: spec.durationHours, metric: spec.metric, validTime: end,
    total, observed, baseRate: observed / total, estimate: a, baseline: b, changes, delta,
    leaveOneOut: leaveOneOut(groups.values(), a, b, total, spec.metric, delta[spec.metric]) }
}

export function eventAdvice(score: ReturnType<typeof scoreEvents>) {
  const delta = score.delta[score.metric]
  if (!score.observed) return 'No observed events. Report false alarms separately. This window cannot test detection. Retain it and seek a case with observed events.'
  if (delta === null) return 'The planned score difference is undefined. Inspect the denominators and event counts. Keep the result inconclusive.'
  if (delta === 0) return 'The planned scores tie. Compare paired losses and recoveries. Retain the tie and avoid claiming a consistent gain.'
  return [
    delta > 0 ? 'Estimate beats baseline on this window.' : 'Estimate trails baseline on this window. Keep this negative result.',
    score.changes.lostHits && 'Check events detected only by the baseline, even if RMSE fell.',
    score.leaveOneOut.reversals && 'Omitting one location can reverse the result. Inspect firstReversal (one-based data row) and report sensitivity.',
    score.leaveOneOut.tied && 'Omitting one location can erase the score difference. Report these ties.',
    score.leaveOneOut.unavailable && 'Some location omissions leave no observed events or an undefined score. Report the unavailable count and limit the claim to the observed sample.',
    'Repeat with the same sites and lead. Separate windows do not establish independent weather systems. Review both with event.delta.' + score.metric + '.',
  ].filter(Boolean).join(' ')
}

// A shared network name and sample size do not establish common sites.
// Keep the digest in replay state only. Preserve literal IDs and ignore row order.
function siteDigest(text: string, keys: string[]) {
  const { fields, records, cells } = table(text, keys)
  const indices = keys.map(key => fields.indexOf(key))
  const sites = records.map(row => {
    const fields = cells(row)
    return JSON.stringify(indices.map(index => fields[index]!.trim()))
  })
  return createHash('sha256').update(JSON.stringify(sites.sort())).digest('hex')
}

// Only use aligned, replayed metadata. Distinct windows are a necessary
// check for replication, not proof of independent weather systems.
export function eventCase(pair: MeasurementSpec, columns: Columns, score: ReturnType<typeof scoreEvents>, digest: string,
  text?: string, decisionLeadHours?: number) {
  const { left, right } = pair
  const end = knownInstant(left.end)!
  const start = knownInstant(left.start ?? left.end)!
  const leadHours = (end - knownInstant(right.issuedAt)!) / 3_600_000
  const { missing, reference, baseline, estimate, quality } = columns
  const keys = columns.keys?.toSorted()
  const sites = text && keys?.length ? siteDigest(text, keys) : undefined
  const controls = JSON.stringify([reference, baseline, keys, missing?.toSorted(), quality?.column, quality?.allow.toSorted(),
    left.kind, left.variable, left.unit, left.statistic, left.space, left.level, right.space, right.level, leadHours,
    score.metric, score.operator, score.threshold, score.durationHours, decisionLeadHours])
  const delta = score.delta[score.metric]
  const { reversals, tied, unavailable } = score.leaveOneOut
  return { table: digest, start, end, controls, estimate, sites, decisionLeadHours, summary: {
    scope: 'observed-window' as const, independence: 'unverified' as const,
    metric: score.metric, delta, observed: score.observed, total: score.total, leadHours,
    validTime: left.end, reversals, tied, unavailable,
  } }
}
export type EventCase = ReturnType<typeof eventCase>

export function eventBranch(a: EventCase, b: EventCase, step: 'sensitivity' | 'replication') {
  const sameTable = a.table === b.table
  if (a.decisionLeadHours !== b.decisionLeadHours) return 'Compare event scores at the same source decision horizon. Separate retrospective scores.'
  if (a.controls !== b.controls) return 'Keep the same event definition, reference, baseline, level, footprint, keys, fill and quality policies and lead.'
  if (a.summary.total !== b.summary.total || a.sites !== b.sites) return 'Repeat on the same set of verified stations or cells.'
  if (step === 'sensitivity') {
    if (!sameTable || a.start !== b.start || a.end !== b.end || a.estimate === b.estimate) {
      return 'For a sensitivity run use the same aligned table and change only the forecast column.'
    }
  } else if (sameTable || a.estimate !== b.estimate || a.end === b.end || (a.start < b.end && b.start < a.end)) {
    return 'Repeat the same forecast on another table with a non-overlapping window. Check that the weather systems are independent.'
  }
}

export function eventReview(spec: EventSpec, cases: EventCase[], a: EventCase | undefined, b: EventCase | undefined,
  basisMetric: string | undefined, checkMetric: string | undefined, supported: boolean) {
  const metric = 'event.delta.' + spec.metric
  if (!a || !b || basisMetric !== metric || checkMetric !== metric ||
      a.summary.metric !== spec.metric || b.summary.metric !== spec.metric) {
    return 'Use two verified ' + metric + ' values from this objective. Logs and alternate metrics cannot substitute for the planned comparison.'
  }
  const issue = eventBranch(a, b, 'replication')
  if (issue) return issue
  if (!a.sites || !b.sites) return 'Replay both source tables to verify the same stations or cells.'
  const matches = (item: EventCase) => item.summary.observed > 0 && item.summary.delta !== null &&
    (supported ? item.summary.delta > 0 : item.summary.delta < 0)
  if (!matches(a) || !matches(b)) {
    return 'Require observed events and consistent nonzero score differences in the claimed direction. Report ties or inconclusive evidence explicitly.'
  }
  if (a.summary.reversals || b.summary.reversals) {
    return 'Omitting one location reverses the result. Report the sample scores and sensitivity, and keep the comparison inconclusive.'
  }
  if (cases.some(item => item.controls === a.controls && item.estimate === a.estimate &&
      item.summary.observed && item.summary.delta !== null && !matches(item))) {
    return 'Another recorded case disagrees or ties. Preserve the cases, compare weather regimes and report inconclusive.'
  }
}
