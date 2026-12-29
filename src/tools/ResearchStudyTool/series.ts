import { z } from 'zod/v4'
import { columnSpec, parseSample, sampleCounts, table } from './columns.js'
import { knownInstant } from './timeAxis.js'

const minute = 60_000
const minutes = z.int().positive().max(Math.floor(Number.MAX_SAFE_INTEGER / minute))
const comparisons = {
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
const labelSpec = z.strictObject({ ...fields, change })
type LabelSpec = z.infer<typeof labelSpec>

export const seriesSpec = z.strictObject({
  ...fields,
  zone: z.string().trim().max(6)
    .refine(zone => knownInstant('1970-01-01T00:00:00' + zone) !== null, 'Use Z or a known fixed offset ±HH:MM')
    .optional().describe('Documented fixed offset only when all timestamps lack an offset. Never infer a local time zone.'),
  stepMinutes: minutes.describe('Nominal sampling cadence, independent of the observation window'),
  stamp: z.enum(['instant', 'start', 'end']).describe('Instantaneous observation or the documented edge of each window'),
  durationMinutes: minutes.optional().describe('Required for start and end only. Use the actual fixed window duration.'),
  threshold: z.strictObject({ op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']), value: z.number() }).optional(),
  change: change.optional(),
  at: at.optional(),
}).refine(spec => spec.time !== spec.value, 'Select distinct time and value columns')
  .refine(spec => !spec.quality || ![spec.time, spec.value].includes(spec.quality.column), 'Use a separate quality column')
  .refine(spec => (spec.stamp === 'instant') === (spec.durationMinutes === undefined),
    'Specify durationMinutes for windowed observations only')
export type SeriesSpec = z.infer<typeof seriesSpec>

// Validate every time label, even when its observation is missing. Count
// missing steps arithmetically, never by allocating a gap-filled timeline.
function timeline(text: string, spec: SeriesSpec | LabelSpec) {
  if (text.length > 4_194_304) throw Error('Series exceeds the table size limit')
  if (text.includes('\0') || /\r(?!\n)/.test(text)) throw Error('Expected plain CSV or TSV with LF or CRLF line endings')
  const quality = spec.change || ('at' in spec && spec.at) ? spec.quality : undefined
  const { fields, records, cells } = table(text, [spec.time, spec.value, ...quality ? [quality.column] : []])
  if (records.length > 100_000) throw Error('Series exceeds the 100000 row limit')
  const column = fields.indexOf(spec.time)
  // Retain only exclusion bits, never raw quality labels. The sample parser
  // still decides which observations can contribute a numeric value.
  const flag = quality ? fields.indexOf(quality.column) : -1
  const rejected = quality && new Uint8Array(records.length)
  const times: number[] = []
  const step = 'stepMinutes' in spec ? spec.stepMinutes * minute : undefined
  const zone = 'zone' in spec ? spec.zone ?? '' : ''
  let gaps = 0, missingSteps = 0
  for (const record of records) {
    const row = cells(record)
    if (quality && rejected && !quality.allow.includes(row[flag]!)) rejected[times.length] = 1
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
  }
  const { sample } = parseSample(text, { reference: spec.value, missing: spec.missing, quality: spec.quality })
  return { times, gaps, missingSteps, rejected, sample }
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

function observed<P extends { row: number, utc: string }>(
  { times, rejected, sample }: ReturnType<typeof timeline>,
  ms: number,
  point: (row: number) => P,
) {
  const index = exactIndex(times, ms)
  if (index < 0) return { status: 'absent' } as const
  const row = index + 1
  const sampleIndex = exactIndex(sample.ordinals, row)
  if (sampleIndex < 0) return { ...point(row), status: rejected?.[index] ? 'qualityRejected' : 'missing' } as const
  return { ...point(row), status: 'ok', value: sample.reference[sampleIndex]! } as const
}

function endpointDifference<P extends { row: number, utc: string }>(
  data: ReturnType<typeof timeline>,
  request: LabelSpec['change'],
  point: (row: number) => P,
) {
  const { times, rejected, sample: { ordinals } } = data
  const from = observed(data, knownInstant(request.from)!, point)
  const to = observed(data, knownInstant(request.to)!, point)
  if (from.status === 'absent' || to.status === 'absent') return { status: 'unavailable', from, to } as const

  // Count exclusions only among existing records strictly between the endpoints.
  const elapsedMinutes = (times[to.row - 1]! - times[from.row - 1]!) / minute
  let qualityRejected = 0
  if (rejected) {
    for (let i = from.row; i < to.row - 1; i++) qualityRejected += rejected[i]!
  }
  const valid = ordinals.reduce((count, row) => count + Number(row > from.row && row < to.row), 0)
  const missing = to.row - from.row - 1 - valid - qualityRejected
  const interior = { missing, qualityRejected }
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
  const data = timeline(text, spec)
  const change = endpointDifference(data, spec.change, row => ({ row, utc: iso(data.times[row - 1]!) }))
  return { ...sampleCounts(data.sample), change }
}

/** Rows are one-based data ordinals, excluding the header. First/last matches
 * are observed samples only, never inferred onset or completion of an event. */
export function summarizeSeries(text: string, input: SeriesSpec) {
  const spec = seriesSpec.parse(input)
  const data = timeline(text, spec)
  const { times, gaps, missingSteps, sample } = data
  const { rows, reference: values, ordinals } = sample
  const { stamp, stepMinutes, durationMinutes, threshold } = spec
  const duration = (durationMinutes ?? 0) * minute
  function point(row: number) {
    const ms = times[row - 1]!
    const utc = iso(ms)
    if (stamp === 'instant') return { row, utc }
    const start = stamp === 'start' ? ms : ms - duration
    return { row, utc, start: iso(start), end: iso(start + duration) }
  }

  function requested(label: string) {
    const ms = knownInstant(label)!
    const result = observed(data, ms, point)
    return result.status === 'absent' ? { ...result, utc: iso(ms) } : result
  }

  function difference(request: NonNullable<SeriesSpec['change']>) {
    const result = endpointDifference(data, request, point)
    if (!result.interior) return result
    const { from, to, elapsedMinutes } = result
    const missingSteps = elapsedMinutes / stepMinutes - (to.row - from.row)
    let gaps = 0
    for (let i = from.row; i < to.row; i++) {
      if (times[i]! - times[i - 1]! > stepMinutes * minute) gaps++
    }
    return { ...result, interior: { gaps, missingSteps, ...result.interior } } as const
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
    stamp, stepMinutes, ...(durationMinutes !== undefined && { durationMinutes }),
    first: point(1), last: point(rows),
    min: extreme(values.reduce((a, b) => Math.min(a, b))),
    max: extreme(values.reduce((a, b) => Math.max(a, b))),
    ...(threshold && { threshold: matches(threshold) }),
    ...(spec.change && { change: difference(spec.change) }),
    ...(spec.at && { points: Object.fromEntries(spec.at.map((label, i) => ['p' + i, requested(label)] as const)) }),
  }
}
