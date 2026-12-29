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
const change = z.strictObject({ from: endpoint, to: endpoint }).refine(({ from, to }) => {
  const start = knownInstant(from), end = knownInstant(to)
  return start !== null && end !== null && start < end
}, 'Use two valid, increasing ISO instants with explicit UTC offsets')
  .describe('Subtract the earlier observed value from the later one. Exact labels only, never interpolate or match by window overlap.')

export const seriesSpec = z.strictObject({
  time: columnSpec.shape.reference,
  value: columnSpec.shape.reference,
  missing: columnSpec.shape.missing,
  quality: columnSpec.shape.quality,
  zone: z.string().trim().max(6)
    .refine(zone => knownInstant('1970-01-01T00:00:00' + zone) !== null, 'Use Z or a known fixed offset ±HH:MM')
    .optional().describe('Documented fixed offset only when all timestamps lack an offset. Never infer a local time zone.'),
  stepMinutes: minutes.describe('Nominal sampling cadence, independent of the observation window'),
  stamp: z.enum(['instant', 'start', 'end']).describe('Instantaneous observation or the documented edge of each window'),
  durationMinutes: minutes.optional().describe('Required for start and end only. Use the actual fixed window duration.'),
  threshold: z.strictObject({ op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']), value: z.number() }).optional(),
  change: change.optional(),
}).refine(spec => spec.time !== spec.value, 'Select distinct time and value columns')
  .refine(spec => !spec.quality || ![spec.time, spec.value].includes(spec.quality.column), 'Use a separate quality column')
  .refine(spec => (spec.stamp === 'instant') === (spec.durationMinutes === undefined),
    'Specify durationMinutes for windowed observations only')
export type SeriesSpec = z.infer<typeof seriesSpec>

// Validate every time label, even when its observation is missing. Count
// missing steps arithmetically, never by allocating a gap-filled timeline.
function timeline(text: string, spec: SeriesSpec) {
  if (text.length > 4_194_304) throw Error('Series exceeds the table size limit')
  if (text.includes('\0') || /\r(?!\n)/.test(text)) throw Error('Expected plain CSV or TSV with LF or CRLF line endings')
  const quality = spec.change && spec.quality
  const { fields, records, cells } = table(text, [spec.time, spec.value, ...quality ? [quality.column] : []])
  if (records.length > 100_000) throw Error('Series exceeds the 100000 row limit')
  const column = fields.indexOf(spec.time)
  // Retain only exclusion bits, never raw quality labels. The sample parser
  // still decides which observations can contribute a numeric value.
  const flag = quality ? fields.indexOf(quality.column) : -1
  const rejected = quality && new Uint8Array(records.length)
  const times: number[] = []
  const step = spec.stepMinutes * minute
  let gaps = 0, missingSteps = 0
  for (const record of records) {
    const row = cells(record)
    if (quality && rejected && !quality.allow.includes(row[flag]!)) rejected[times.length] = 1
    const label = row[column]!.trim()
    const time = label.length > 32 ? null : knownInstant(label.replace(/^(\d{4}-\d\d-\d\d) /, '$1T') + (spec.zone ?? ''))
    if (time === null) throw Error('Expected valid timestamps with known offsets, or all without offsets plus a documented zone')
    const previous = times[times.length - 1]
    if (previous !== undefined) {
      const delta = time - previous
      if (delta === 0) throw Error('Duplicate UTC timestamp')
      if (delta < 0) throw Error('Timestamps must be in ascending UTC order')
      if (delta % step) throw Error('Time difference is not a whole multiple of stepMinutes')
      if (delta > step) {
        gaps++
        missingSteps += delta / step - 1
      }
    }
    times.push(time)
  }
  return { times, gaps, missingSteps, rejected }
}

function iso(ms: number) {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  if (!(year >= 1 && year <= 9999)) throw Error('Observation window falls outside the supported calendar range')
  return date.toISOString()
}

/** Rows are one-based data ordinals, excluding the header. First/last matches
 * are observed samples only, never inferred onset or completion of an event. */
export function summarizeSeries(text: string, input: SeriesSpec) {
  const spec = seriesSpec.parse(input)
  const { times, gaps, missingSteps, rejected } = timeline(text, spec)
  const { sample } = parseSample(text, { reference: spec.value, missing: spec.missing, quality: spec.quality })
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

  function observed(label: string) {
    const index = times.indexOf(knownInstant(label)!)
    if (index < 0) return { status: 'absent' } as const
    const row = index + 1
    const sampleIndex = ordinals.indexOf(row)
    if (sampleIndex < 0) return { ...point(row), status: rejected?.[index] ? 'qualityRejected' : 'missing' } as const
    return { ...point(row), status: 'ok', value: values[sampleIndex]! } as const
  }

  function difference(request: NonNullable<SeriesSpec['change']>) {
    const from = observed(request.from), to = observed(request.to)
    if (from.status === 'absent' || to.status === 'absent') return { status: 'unavailable', from, to } as const

    // Both labels were observed. Count absent ticks between them separately
    // from present but invalid rows. A valid endpoint difference is not a trend.
    const elapsedMinutes = (times[to.row - 1]! - times[from.row - 1]!) / minute
    const missingSteps = elapsedMinutes / stepMinutes - (to.row - from.row)
    let gaps = 0, qualityRejected = 0
    for (let i = from.row; i < to.row; i++) {
      if (times[i]! - times[i - 1]! > stepMinutes * minute) gaps++
      if (i < to.row - 1 && rejected?.[i]) qualityRejected++
    }
    const valid = ordinals.reduce((count, row) => count + Number(row > from.row && row < to.row), 0)
    const missing = to.row - from.row - 1 - valid - qualityRejected
    const interior = { gaps, missingSteps, missing, qualityRejected }
    if (from.status !== 'ok' || to.status !== 'ok') {
      return { status: 'unavailable', from, to, elapsedMinutes, interior } as const
    }
    const delta = to.value - from.value
    if (!Number.isFinite(delta)) throw Error('Numeric overflow in endpoint difference')
    return { status: 'computed', from, to, elapsedMinutes, delta, interior } as const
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
  }
}
