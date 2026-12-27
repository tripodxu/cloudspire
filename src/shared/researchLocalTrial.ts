import { z } from 'zod/v4'

// Require a real calendar date and an explicit offset. Fractional seconds and
// normalized rollover dates cannot be rounded into an adjacent sample bin.
const timeFormat = z.iso.datetime({ offset: true })
  .regex(/T\d\d:\d\d(?::\d\d)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/)

export function trialInstant(text: string): number | null {
  // Python datetime must be able to represent both the supplied calendar
  // date and the UTC instant after applying its offset.
  if (!timeFormat.safeParse(text).success || text.startsWith('0000-')) return null
  const ms = Date.parse(text)
  const year = new Date(ms).getUTCFullYear()
  return year >= 1 && year <= 9999 ? ms : null
}

const base = {
  version: z.literal(1),
  endTime: z.string().refine(text => {
    const instant = trialInstant(text)
    return instant !== null && instant % 3_600_000 === 0
  }),
  threshold: z.number().positive().max(100_000).refine(n => Number(n.toFixed(3)) === n),
}

export const localTrialSchema = z.discriminatedUnion('method', [
  z.strictObject({ ...base, method: z.literal('rain-24h') }),
  z.strictObject({
    ...base, method: z.literal('paired-mae'),
    stepHours: z.literal([1, 3, 6, 12, 24]), count: z.int().min(2).max(48),
    unit: z.enum(['K', 'degC', 'mm', 'm/s', 'hPa', '1']),
  }),
])
export type LocalTrial = z.infer<typeof localTrialSchema>

const issue = z.object({
  code: z.enum(['header', 'row', 'timestamp', 'missing', 'number', 'negative',
    'duplicate', 'step', 'unit', 'lead', 'coverage']),
  line: z.int().positive().optional(),
  count: z.int().positive(),
})
const errorSize = z.number().nonnegative()
const paired = z.object({
  baselineMae: errorSize, candidateMae: errorSize, reduction: z.number(),
  leadHours: z.int().min(0).max(720), baselineRmse: errorSize, candidateRmse: errorSize,
})

// Re-validate at the desktop export boundary. No free text is part of a result.
export const localTrialResultSchema = z.object({
  spec: localTrialSchema,
  sourceDigest: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(['met', 'not-met', 'insufficient']),
  validRows: z.int().nonnegative(),
  expectedRows: z.int().positive(),
  outsideRows: z.int().nonnegative(),
  issues: z.array(issue).max(11),
  rain: z.object({ totalMm: errorSize }).optional(),
  paired: paired.optional(),
}).refine(result => {
  const { spec, validRows, expectedRows, issues, status, rain, paired } = result
  if (expectedRows !== (spec.method === 'rain-24h' ? 24 : spec.count) || validRows > expectedRows) return false
  if (status === 'insufficient') return issues.length > 0 && !rain && !paired
  if (issues.length || validRows !== expectedRows) return false
  if (spec.method === 'rain-24h' ? !rain || paired : !paired || rain) return false
  const metric = rain?.totalMm ?? paired!.reduction
  return (status === 'met') === (metric >= spec.threshold)
})
export type LocalTrialResult = z.infer<typeof localTrialResultSchema>
