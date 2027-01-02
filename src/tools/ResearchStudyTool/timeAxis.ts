import { z } from 'zod/v4'
import { trialInstant } from '../../shared/researchLocalTrial.js'

const hour = 3_600_000
const maxRows = 100_000
const stampAdvice = 'Specify stamp for hourly data. Use stamp and bucketOffset only for hourly data.'
const resolutionAdvice = 'Aggregate months to years, days to months or years, and hours to days, months or years.'

export function knownInstant(value?: string) {
  return value && !value.endsWith('-00:00') ? trialInstant(value) : null
}

// Local midnight at the Unix epoch maps to the negative of the fixed offset.
// Reuse the source validator, including its ±14:00 bound. -00:00 is unknown.
function offsetMillis(zone: string) {
  if (zone.length > 6 || zone === '-00:00') return null
  const midnight = trialInstant('1970-01-01T00:00:00' + zone)
  return midnight === null ? null : -midnight
}

export const timeAxisSpec = z.strictObject({
  column: z.string().trim().min(1).max(128),
  cadence: z.enum(['month', 'day', 'hour']).describe('One row per YYYY-MM, YYYY-MM-DD, or ISO hour with Z or explicit offset'),
  aggregate: z.enum(['year', 'month', 'day']).describe('Complete, consecutive Gregorian periods coarser than cadence'),
  reduction: z.enum(['mean', 'sum']).describe('Equal weight per source row, not duration-weighted months. Sum additive quantities only, never integrate rates.'),
  stamp: z.enum(['start', 'end', 'instant']).optional().describe('Required for hours. End stamps belong to the preceding hour.'),
  bucketOffset: z.string().max(6)
    .refine(zone => offsetMillis(zone) !== null, 'Use Z or a known fixed offset ±HH:MM for the bucket calendar').optional()
    .describe('Fixed calendar offset Z or ±HH:MM. Required for non-UTC hour labels. No daylight-saving calendar.'),
}).refine(axis => axis.cadence === 'hour' ? axis.stamp !== undefined : !axis.stamp && !axis.bucketOffset, stampAdvice)
  .refine(axis => axis.aggregate === 'year' || axis.cadence === 'hour' ||
    (axis.cadence === 'day' && axis.aggregate === 'month'), resolutionAdvice)
export type TimeAxis = z.infer<typeof timeAxisSpec>
export type TimeWindow = { start?: string; end: string }
export class TimeCoverageError extends Error {}

function sampleStart(axis: TimeAxis, label: string, shift: number) {
  if (typeof label !== 'string' || label.length > 32) throw Error('Expected a short calendar label in every row')
  if (axis.cadence !== 'hour') {
    const date = axis.cadence === 'month' ? label + '-01' : label
    const time = trialInstant(date + 'T00:00Z')
    if (time === null) throw Error('Expected Gregorian YYYY-MM for months or YYYY-MM-DD for days')
    return time
  }
  const time = knownInstant(label)
  if (time === null) throw Error('Expected an ISO hour with Z or a known offset')
  if (!axis.bucketOffset && !/(?:Z|\+00:00)$/.test(label)) {
    throw Error('Specify bucketOffset for non-UTC timestamps before calendar aggregation')
  }
  const start = time + shift
  if (start % hour) throw Error('Samples must align to an hour boundary in the selected calendar')
  const year = new Date(start).getUTCFullYear()
  if (year < 1 || year > 9999) throw Error('Bucket falls outside the supported calendar range')
  return start
}

function nextStart(start: number, cadence: TimeAxis['cadence']) {
  if (cadence !== 'month') return start + (cadence === 'day' ? 24 : 1) * hour
  const date = new Date(start)
  return date.setUTCMonth(date.getUTCMonth() + 1)
}

function boundary(start: number, aggregate: TimeAxis['aggregate']) {
  const date = new Date(start)
  return date.getUTCHours() === 0 && (aggregate === 'day' ||
    (date.getUTCDate() === 1 && (aggregate === 'month' || date.getUTCMonth() === 0)))
}

// Match a single raw row, not the span of the entire calendar table.
// Gregorian days and months use UTC, hourly data use the declared clock.
export function matchesCalendarSample(axis: TimeAxis, period: TimeWindow) {
  const start = knownInstant(period.start ?? period.end), end = knownInstant(period.end)
  const offset = offsetMillis(axis.bucketOffset ?? 'Z')
  if (start === null || end === null || offset === null || (start + offset) % hour !== 0) return false
  if (axis.cadence !== 'hour' && !boundary(start, axis.cadence)) return false
  return end === (axis.stamp === 'instant' ? start : nextStart(start, axis.cadence))
}

/** Return original zero-based row indices. The caller must reject missing values
 * on the common sample before reducing: dropping rows changes time support. */
export function groupTimeAxis(axis: TimeAxis, labels: readonly string[], expected?: TimeWindow) {
  const parsed = timeAxisSpec.safeParse(axis)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    throw Error(issue.code === 'custom' ? issue.message : 'Invalid calendar grouping options')
  }
  if (!labels.length || labels.length > maxRows) throw Error(`Expected 1 to ${maxRows} time rows`)
  const { cadence, aggregate, reduction, bucketOffset, stamp } = parsed.data
  if (stamp === 'instant' && reduction === 'sum') throw Error('Do not sum instantaneous point observations as interval amounts.')
  const offset = offsetMillis(bucketOffset ?? 'Z')!
  const shift = offset - (stamp === 'end' ? hour : 0)
  const rows = Array.from(labels, (label, index) => ({ start: sampleStart(parsed.data, label, shift), index }))
    .sort((a, b) => a.start - b.start)

  const groups: number[][] = []
  const buckets: string[] = []
  const width = { year: 4, month: 7, day: 10 }[aggregate]
  let previous: number | undefined
  for (const { start, index } of rows) {
    if (start === previous) throw Error('Duplicate time sample. Separate series before aggregating.')
    if (previous !== undefined && start !== nextStart(previous, cadence)) {
      throw Error('Missing time samples. Supply a continuous time axis without filling gaps.')
    }
    if (boundary(start, aggregate)) {
      buckets.push(new Date(start).toISOString().slice(0, width))
      groups.push([])
    }
    if (!groups.length) throw Error('Incomplete first calendar period. Supply all source samples.')
    groups[groups.length - 1]!.push(index)
    previous = start
  }
  if (!boundary(nextStart(previous!, cadence), aggregate)) {
    throw Error('Incomplete last calendar period. Supply all source samples.')
  }
  if (expected) {
    // Sorted starts are in the bucket clock. End labels were already
    // shifted to interval starts, so only undo the calendar offset here.
    const first = rows[0]!.start - offset
    const last = (stamp === 'instant' ? previous! : nextStart(previous!, cadence)) - offset
    if (knownInstant(expected.start) !== first || knownInstant(expected.end) !== last) {
      throw new TimeCoverageError(stamp === 'instant'
        ? 'Check time coverage against the first and last observed instants, including both endpoints.'
        : 'Check time coverage against the full [start,end) interval. Verify the stamp and offset. Day and month labels use UTC boundaries.')
    }
  }
  const zone = !bucketOffset || bucketOffset === 'Z' || bucketOffset === '+00:00' ? 'UTC' : 'UTC' + bucketOffset
  const clock = cadence === 'hour' ? ` (${zone}, ${stamp} stamps)` : ''
  const interval = `equal ${cadence}s per calendar ${aggregate}${clock}`
  return { groups, labels: buckets, interval, reduction }
}
