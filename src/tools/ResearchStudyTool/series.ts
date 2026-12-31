import { z } from 'zod/v4'
import { columnSpec, observationNumber, sampleCounts } from './columns.js'
import { selectSeriesRows, seriesWhere } from './seriesSelection.js'
import { knownInstant } from './timeAxis.js'

const minute = 60_000
const minutes = z.int().positive().max(Math.floor(Number.MAX_SAFE_INTEGER / minute))
export const comparisons = {
  gt: (x: number, target: number) => x > target,
  gte: (x: number, target: number) => x >= target,
  lt: (x: number, target: number) => x < target,
  lte: (x: number, target: number) => x <= target,
  eq: (x: number, target: number) => x === target,
}
const endpoint = z.string().max(32).describe('Exact row label as an ISO time with Z or an explicit UTC offset')
const at = z.array(endpoint).min(1).max(12).refine(labels => {
  if (labels.length > 12) return false
  const instants = labels.map(knownInstant)
  return !instants.includes(null) && new Set(instants).size === labels.length
}, 'Use distinct, valid ISO instants with explicit UTC offsets')
  .describe('Exact labels in request order. Only an ok point has a value. Never interpolate.')
const change = z.strictObject({ from: endpoint, to: endpoint }).refine(({ from, to }) => {
  const start = knownInstant(from), end = knownInstant(to)
  return start !== null && end !== null && start < end
}, 'Use two valid, increasing ISO instants with explicit UTC offsets')
  .describe('Subtract the earlier observed value from the later one. Exact labels only, never interpolate or match by window overlap.')

const fields = {
  time: columnSpec.shape.reference,
  value: columnSpec.shape.reference,
  missing: columnSpec.shape.missing,
  quality: columnSpec.shape.quality,
}
export const pointOperation = z.enum(['difference', 'ratio', 'sum', 'product', 'magnitude', 'directionTo', 'directionFrom'])
const combine = z.strictObject({
  column: columnSpec.shape.reference,
  operation: pointOperation,
}).describe('For one exact instant only. Left operand is value, right is column. Use compatible units. For direction or magnitude use east then north components. Directions are degrees clockwise from north, to or from as named.')
export type PointOperation = z.infer<typeof combine>['operation']
const pointSpec = z.strictObject({
  ...fields, at: endpoint.refine(label => knownInstant(label) !== null), combine,
})
type PointSpec = z.infer<typeof pointSpec>

const labelSpec = z.strictObject({ ...fields, change })
type LabelSpec = z.infer<typeof labelSpec>

export const seriesSpec = z.strictObject({
  ...fields,
  where: seriesWhere.optional(),
  zone: z.string().trim().max(6)
    .refine(zone => knownInstant('1970-01-01T00:00:00' + zone) !== null, 'Use Z or a known fixed offset ±HH:MM')
    .optional().describe('Documented fixed offset only when all timestamps lack an offset. Never infer a local time zone.'),
  stepMinutes: minutes.describe('Nominal sampling cadence, independent of the observation window'),
  stamp: z.enum(['instant', 'start', 'end']).describe('Instantaneous observation or the documented edge of each window'),
  durationMinutes: minutes.optional().describe('Required for start and end only. Use the actual fixed window duration.'),
  threshold: z.strictObject({ op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']), value: z.number() }).optional(),
  change: change.optional(),
  at: at.optional(),
  combine: combine.optional(),
}).refine(spec => spec.time !== spec.value, 'Select distinct time and value columns')
  .refine(spec => !spec.quality || ![spec.time, spec.value].includes(spec.quality.column), 'Use a separate quality column')
  .refine(spec => !spec.where?.some(({ column }) =>
    [spec.time, spec.value, spec.quality?.column, spec.combine?.column].includes(column)),
    'Use separate series.where columns, distinct from the time, observations and quality flag')
  .refine(spec => !spec.combine || (spec.at?.length === 1 && spec.stamp === 'instant' &&
    ![spec.time, spec.value, spec.quality?.column].includes(spec.combine.column)),
    'Combine two distinct value columns at one exact instant. Do not reuse a time or quality column.')
  .refine(spec => (spec.stamp === 'instant') === (spec.durationMinutes === undefined),
    'Specify durationMinutes for windowed observations only')
export type SeriesSpec = z.infer<typeof seriesSpec>

// Validate every time label, even when its observation is missing. Count
// missing steps arithmetically, never by allocating a gap-filled timeline.
function readAxis(text: string, spec: SeriesSpec | LabelSpec | PointSpec) {
  const { quality } = spec
  const selected = selectSeriesRows(text, spec)
  const { fields, records, cells } = selected
  const column = fields.indexOf(spec.time)
  // The desktop point-only API reads numbers at just the requested instant.
  // For a timeline collect the sample now, without reparsing the source table.
  const valueColumn = 'stepMinutes' in spec || 'change' in spec ? fields.indexOf(spec.value) : -1
  const sample: Parameters<typeof sampleCounts>[0] = {
    rows: records.length, reference: [], ordinals: [], estimate: [], baseline: [],
  }
  const flag = quality ? fields.indexOf(quality.column) : -1
  const rejected = quality && new Uint8Array(records.length)
  const times: number[] = []
  const step = 'stepMinutes' in spec ? spec.stepMinutes * minute : undefined
  const zone = 'zone' in spec ? spec.zone ?? '' : ''
  let gaps = 0, missingSteps = 0, qualityRejected = 0
  for (const record of records) {
    const row = cells(record)
    const label = row[column]!.trim()
    const time = label.length > 32 ? null : knownInstant(label.replace(/^(\d{4}-\d\d-\d\d) /, '$1T') + zone)
    if (time === null) throw Error('Expected valid timestamps with known offsets, or all without offsets plus a documented zone')
    const previous = times[times.length - 1]
    if (previous !== undefined) {
      const delta = time - previous
      if (delta === 0) throw Error('Duplicate UTC timestamp')
      if (delta < 0) throw Error('Timestamps must be in ascending UTC order')
      if (step !== undefined && delta % step) throw Error('Time difference is not a whole multiple of stepMinutes')
      if (step !== undefined && delta > step) {
        gaps++
        missingSteps += delta / step - 1
      }
    }
    times.push(time)
    if (quality && rejected && !quality.allow.includes(row[flag]!)) {
      rejected[times.length - 1] = 1
      qualityRejected++
    } else if (valueColumn !== -1) {
      const value = observationNumber(row[valueColumn]!, spec.missing)
      if (value !== null) {
        sample.ordinals.push(times.length)
        sample.reference.push(value)
      }
    }
  }
  if (valueColumn !== -1 && !sample.reference.length) throw Error('No usable rows on the common sample')
  if (quality) sample.qualityRejected = qualityRejected
  return { ...selected, times, gaps, missingSteps, rejected, sample }
}

function iso(ms: number) {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  if (!(year >= 1 && year <= 9999)) throw Error('Observation window falls outside the supported calendar range')
  return date.toISOString()
}

// Both timestamps and valid row ordinals are strictly increasing. Look up
// each point without building a row map or scanning the series again.
function exactIndex(sorted: readonly number[], target: number) {
  let lo = 0, hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid]! < target) lo = mid + 1
    else hi = mid
  }
  return sorted[lo] === target ? lo : -1
}

type CombinedPoint =
  | (Combination & { utc: string, row: number })
  | { status: 'absent' | 'missing' | 'qualityRejected', utc: string, row?: number }

function combineAt(axis: ReturnType<typeof readAxis>, spec: PointSpec): CombinedPoint {
  const ms = knownInstant(spec.at)!
  const utc = iso(ms)
  const index = exactIndex(axis.times, ms)
  if (index < 0) return { status: 'absent', utc }
  const row = axis.sourceRows?.[index] ?? index + 1
  if (axis.rejected?.[index]) return { status: 'qualityRejected', utc, row }
  const cells = axis.cells(axis.records[index]!)
  const read = (column: string) => observationNumber(cells[axis.fields.indexOf(column)]!, spec.missing)
  const left = read(spec.value), right = read(spec.combine.column)
  if (left === null || right === null) return { status: 'missing', utc, row }

  return { row, utc, ...combineValues(left, right, spec.combine.operation) }
}

type Combination =
  | { status: 'computed', left: number, right: number, value: number }
  | { status: 'zeroDivisor' | 'zeroVector' | 'overflow' }

export function combineValues(left: number, right: number, operation: PointOperation): Combination {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return { status: 'overflow' }
  let value: number
  switch (operation) {
    case 'sum':
      value = left + right
      break
    case 'difference':
      value = left - right
      break
    case 'product':
      value = left * right
      break
    case 'ratio':
      if (right === 0) return { status: 'zeroDivisor' }
      value = left / right
      break
    case 'magnitude':
      value = Math.hypot(left, right)
      break
    case 'directionTo':
    case 'directionFrom': {
      if (left === 0 && right === 0) return { status: 'zeroVector' }
      // atan2(east, north) gives the heading of the vector. A "from"
      // direction describes the opposite ray, using the same reference axis.
      const sign = operation === 'directionFrom' ? -1 : 1
      const degrees = Math.atan2(sign * left, sign * right) * (180 / Math.PI)
      value = (degrees < 0 ? degrees + 360 : degrees) % 360
      break
    }
  }
  if (!Number.isFinite(value) || (value === 0 && left !== 0 && right !== 0 &&
      (operation === 'product' || operation === 'ratio'))) return { status: 'overflow' }
  return { status: 'computed', left, right, value: value === 0 ? 0 : value }
}

// The desktop can check a single labelled row without asserting a cadence,
// assigning a zone, or interpreting the record as an accumulation window.
export function combineSeriesPoint(text: string, input: PointSpec) {
  const spec = pointSpec.parse(input)
  return combineAt(readAxis(text, spec), spec)
}

function observed<P extends { row: number, utc: string }>(
  { rejected, sample }: ReturnType<typeof readAxis>,
  index: number,
  point: (row: number) => P,
) {
  if (index < 0) return { status: 'absent' } as const
  const row = index + 1
  const sampleIndex = exactIndex(sample.ordinals, row)
  if (sampleIndex < 0) return { ...point(row), status: rejected?.[index] ? 'qualityRejected' : 'missing' } as const
  return { ...point(row), status: 'ok', value: sample.reference[sampleIndex]! } as const
}

function endpointDifference<P extends { row: number, utc: string }>(
  data: ReturnType<typeof readAxis>,
  request: LabelSpec['change'],
  point: (row: number) => P,
  stepMinutes?: number,
) {
  const { times, rejected, sample: { ordinals } } = data
  const start = exactIndex(times, knownInstant(request.from)!)
  const end = exactIndex(times, knownInstant(request.to)!)
  const from = observed(data, start, point)
  const to = observed(data, end, point)
  if (from.status === 'absent' || to.status === 'absent') return { status: 'unavailable', from, to } as const

  // The endpoint rows shown to the caller are original table ordinals.
  // Distances and exclusion counts use only the selected timeline.
  const elapsedMinutes = (times[end]! - times[start]!) / minute
  let qualityRejected = 0, gaps = 0
  for (let i = start + 1; i <= end; i++) {
    if (i < end && rejected) qualityRejected += rejected[i]!
    if (stepMinutes && times[i]! - times[i - 1]! > stepMinutes * minute) gaps++
  }
  const valid = ordinals.reduce((count, row) => count + Number(row > start + 1 && row < end + 1), 0)
  const missing = end - start - 1 - valid - qualityRejected
  const interior = {
    ...(stepMinutes && { gaps, missingSteps: elapsedMinutes / stepMinutes - (end - start) }),
    missing, qualityRejected,
  }
  if (from.status !== 'ok' || to.status !== 'ok') {
    return { status: 'unavailable', from, to, elapsedMinutes, interior } as const
  }
  const delta = to.value - from.value
  if (!Number.isFinite(delta)) throw Error('Numeric overflow in endpoint difference')
  return { status: 'computed', from, to, elapsedMinutes, delta, interior } as const
}

/** Compare exact, offset-bearing labels without assuming a cadence or window.
 * Row numbers are one-based data ordinals. A difference alone is not a trend. */
export function compareSeriesLabels(text: string, input: LabelSpec) {
  const spec = labelSpec.parse(input)
  const data = readAxis(text, spec)
  const change = endpointDifference(data, spec.change, row => ({ row, utc: iso(data.times[row - 1]!) }))
  return { ...sampleCounts(data.sample), change }
}

/** Rows are one-based data ordinals, excluding the header. First/last matches
 * are observed samples only, never inferred onset or completion of an event. */
export function summarizeSeries(text: string, input: SeriesSpec) {
  const spec = seriesSpec.parse(input)
  const data = readAxis(text, spec)
  const { times, gaps, missingSteps, sample } = data
  const { rows, reference: values, ordinals } = sample
  const { stamp, stepMinutes, durationMinutes, threshold } = spec
  const duration = (durationMinutes ?? 0) * minute
  function point(ordinal: number) {
    const row = data.sourceRows?.[ordinal - 1] ?? ordinal
    const ms = times[ordinal - 1]!
    const utc = iso(ms)
    if (stamp === 'instant') return { row, utc }
    const start = stamp === 'start' ? ms : ms - duration
    return { row, utc, start: iso(start), end: iso(start + duration) }
  }

  function requested(label: string) {
    const ms = knownInstant(label)!
    const result = observed(data, exactIndex(times, ms), point)
    return result.status === 'absent' ? { ...result, utc: iso(ms) } : result
  }

  function select(match: (value: number) => boolean) {
    let count = 0, first = -1, last = -1
    for (let i = 0; i < values.length; i++) {
      if (!match(values[i]!)) continue
      if (!count) first = i
      last = i
      count++
    }
    return { count, first, last }
  }
  function extreme(value: number) {
    const { count, first, last } = select(x => x === value)
    return { value, count, first: point(ordinals[first]!), last: point(ordinals[last]!) }
  }
  function hit(index: number) {
    return index < 0 ? null : { ...point(ordinals[index]!), value: values[index]! }
  }
  function matches({ op, value }: NonNullable<SeriesSpec['threshold']>) {
    const result = select(x => comparisons[op](x, value))
    return {
      op, value, matches: result.count, equal: select(x => x === value).count,
      first: hit(result.first), last: hit(result.last),
    }
  }
  return {
    ...sampleCounts(sample), gaps, missingSteps,
    ...(spec.where && { selection: { conditions: spec.where, totalRows: data.totalRows, matchedRows: rows } }),
    stamp, stepMinutes, ...(durationMinutes !== undefined && { durationMinutes }),
    first: point(1), last: point(rows),
    min: extreme(values.reduce((a, b) => Math.min(a, b))),
    max: extreme(values.reduce((a, b) => Math.max(a, b))),
    ...(threshold && { threshold: matches(threshold) }),
    ...(spec.change && { change: endpointDifference(data, spec.change, point, stepMinutes) }),
    ...(spec.combine && { combined: combineAt(data, { ...spec, at: spec.at![0]!, combine: spec.combine }) }),
    ...(spec.at && { points: Object.fromEntries(spec.at.map((label, i) => ['p' + i, requested(label)] as const)) }),
  }
}
