import { createHash } from 'node:crypto'
import {
  localTrialResultSchema, MAX_TRIAL_MAGNITUDE, nonnegativeTrialValues, trialInstant,
  type LocalTrial, type LocalTrialResult,
} from '../../../../shared/researchLocalTrial.js'

type Issue = LocalTrialResult['issues'][number]
type Row = { line: number; lead: number; values: number[] }

const hour = 3_600_000
const header = {
  'rain-24h': ['end_time', 'amount_mm'],
  'paired-mae': ['issue_time', 'valid_time', 'unit', 'obs', 'baseline', 'candidate'],
}

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0)
}

function rmse(errors: number[]) {
  // A single squared error in thousandths can exceed Number.MAX_SAFE_INTEGER.
  // Keep the entire sum exact so a large error cannot erase smaller ones.
  let squares = 0n
  for (const error of errors) {
    const scaled = BigInt(error)
    squares += scaled * scaled
  }
  return Math.sqrt(Number(squares) / errors.length) / 1000
}

// Decimal input is limited to six integer digits and three fractional digits.
// All sums and threshold comparisons stay exact in integer thousandths.
function score(spec: LocalTrial, rows: Row[]): Pick<LocalTrialResult, 'status' | 'rain' | 'paired'> {
  const threshold = Math.round(spec.threshold * 1000)
  if (spec.method === 'rain-24h') {
    const total = sum(rows.map(row => row.values[0]!))
    return { status: total >= threshold ? 'met' : 'not-met', rain: { totalMm: total / 1000 } }
  }
  const errors = (index: number) => rows.map(({ values }) => Math.abs(values[index]! - values[0]!))
  const baseline = errors(1)
  const candidate = errors(2)
  const reduction = sum(baseline) - sum(candidate)
  const n = rows.length
  return {
    status: reduction >= threshold * n ? 'met' : 'not-met',
    paired: {
      leadHours: rows[0]!.lead,
      baselineMae: sum(baseline) / (n * 1000), candidateMae: sum(candidate) / (n * 1000),
      reduction: reduction / (n * 1000), baselineRmse: rmse(baseline), candidateRmse: rmse(candidate),
    },
  }
}

/** A single already verified evidence fragment. No paths, expressions or external readers. */
export function evaluateLocalTrial(spec: LocalTrial, text: string): LocalTrialResult {
  const columns = header[spec.method]
  const paired = spec.method === 'paired-mae'
  const expectedRows = paired ? spec.count : 24
  const step = (paired ? spec.stepHours : 1) * hour
  const end = Date.parse(spec.endTime)
  const issues = new Map<Issue['code'], Issue>()
  function problem(code: Issue['code'], line?: number, count = 1) {
    const prior = issues.get(code)
    if (prior) prior.count += count
    else issues.set(code, { code, count, ...(line && { line }) })
  }

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const delimiter = [',', '\t'].find(separator => lines[0] === columns.join(separator))
  if (!delimiter) problem('header', 1)
  const slots = new Map<number, Row | null>()
  let outsideRows = 0
  const nonnegative = nonnegativeTrialValues(spec)
  for (let i = 1; delimiter && i < lines.length; i++) {
    const line = i + 1
    const raw = lines[i]!
    const cells = raw.split(delimiter).map(field => field.trim())
    if (cells.length !== columns.length || /["\r]/.test(raw)) {
      problem('row', line)
      continue
    }
    if (cells.some(field => /^(?:|NA|NaN|null|N\/A)$/i.test(field))) {
      problem('missing', line)
      continue
    }
    const time = trialInstant(cells[paired ? 1 : 0]!)
    const origin = paired ? trialInstant(cells[0]!) : time
    if (time === null || origin === null) { problem('timestamp', line); continue }
    const lead = (time - origin) / hour
    if (!Number.isInteger(lead) || lead < 0 || lead > 720) { problem('lead', line); continue }
    if (paired && cells[2] !== spec.unit) { problem('unit', line); continue }
    const fields = cells.slice(paired ? 3 : 1)
    if (fields.some(field => !/^[+-]?\d{1,6}(?:\.\d{1,3})?$/.test(field) || Math.abs(Number(field)) > MAX_TRIAL_MAGNITUDE)) {
      problem('number', line)
      continue
    }
    const values = fields.map(field => Math.round(Number(field) * 1000))
    if (nonnegative && values.some(value => value < 0)) { problem('negative', line); continue }
    const delta = end - time
    if (delta < 0 || delta >= expectedRows * step) { outsideRows++; continue }
    if (delta % step) { problem('step', line); continue }
    if (slots.has(time)) {
      // Neither copy counts, even if the time strings use different offsets.
      slots.set(time, null)
      problem('duplicate', line)
    } else slots.set(time, { line, lead, values })
  }

  const rows: Row[] = []
  for (let i = expectedRows - 1; i >= 0; i--) {
    const row = slots.get(end - i * step)
    if (!row) continue
    if (rows.length && rows[0]!.lead !== row.lead) problem('lead', row.line)
    else rows.push(row)
  }
  if (delimiter && rows.length < expectedRows) problem('coverage', undefined, expectedRows - rows.length)
  return localTrialResultSchema.parse({
    spec, sourceDigest: createHash('sha256').update(text).digest('hex'),
    expectedRows, validRows: rows.length, outsideRows, issues: [...issues.values()],
    ...(issues.size ? { status: 'insufficient' } : score(spec, rows)),
  })
}
