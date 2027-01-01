import { z } from 'zod/v4'
import { researchIdSchema as id } from './research.js'

const site = id.max(80)
const jobId = id.max(128)
const timestamp = z.int().nonnegative().max(8_640_000_000_000_000)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const plain = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !/\p{Cs}/u.test(value))
const label = plain(256)
const method = z.enum(['regional-errors', 'classification', 'integer-program', 'counterexample'])
const allocation = z.strictObject({
  cpu: z.int().min(1).max(4096),
  gpu: z.int().min(0).max(1024),
  seconds: z.int().min(1).max(2_592_000),
  storageBytes: z.int().positive(),
})
const request = z.strictObject({
  site, mode: z.enum(['owned', 'external']), goal: plain(1024), deliverables: plain(512).optional(), resources: allocation,
})
const decision = request.extend({
  nodeId: id, requestedAt: timestamp, updatedAt: timestamp.optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'revoked']),
  grant: allocation.optional(), expiresAt: timestamp.optional(), reference: label.optional(),
})
const pool = decision.extend({ history: z.array(decision).optional() })

// This envelope travels to the compute site. No paths, raw observations, credentials or executable commands.
export const computePlanSchema = z.strictObject({
  version: z.literal(1), treeId: id, nodeId: id, ticketId: id, method, site, resources: allocation,
})
const environment = z.strictObject({
  engine: z.literal('cloudspire-compute-v1'), python: id.max(128), system: id.max(128), jobId,
})
const outcome = z.enum(['complete', 'incomplete', 'leakage', 'infeasible', 'counterexample', 'bounded'])
// The v1 worker emits aggregates only. Keep decimal strings exact, including the
// distinction between an error of zero and a group without measured pairs.
const groupLabel = z.string().min(1).max(160).refine(text => text.trim() === text &&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(text) && [...text].length <= 80)
const count = z.int().nonnegative()
const decimal = z.string().regex(/^\d{1,13}(?:\.\d{1,12})?$/)
const accuracy = z.string().regex(/^(?:1|0(?:\.\d{1,12})?)$/)
const scores = z.strictObject({
  count, missing: count, baselineMae: decimal.optional(), candidateMae: decimal.optional(),
  baselineRmse: decimal.optional(), candidateRmse: decimal.optional(),
  maeReduction: z.string().regex(/^-?\d{1,13}(?:\.\d{1,12})?$/).optional(),
})
function measured(row: z.infer<typeof scores>) {
  return row.count + row.missing > 0 &&
    [row.baselineMae, row.candidateMae, row.baselineRmse, row.candidateRmse, row.maeReduction]
      .every(value => (value !== undefined) === (row.count > 0))
}
const utc = z.iso.datetime({ precision: 0 })
const weight = z.string().regex(/^(0|[1-9]\d{0,37})$/)
const grid = z.strictObject({
  standardName: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/), validTime: utc,
  forecastReferenceTime: utc.optional(), xarray: z.string().regex(/^[A-Za-z0-9.+_-]{1,80}$/),
  decision: z.strictObject({ cutoff: utc, baselineAvailable: utc, candidateAvailable: utc }).optional(),
  weighting: z.enum(['cell_area', 'weatherbenchX']), weightingSource: digest.optional(),
  coverage: accuracy, matchedWeight: weight, totalWeight: weight,
  orderChanged: z.boolean(), byArea: scores.refine(measured),
})
const regional = z.strictObject({
  grid: grid.optional(),
  status: z.enum(['complete', 'incomplete']), unit: groupLabel, overall: scores.refine(measured),
  groups: z.array(scores.extend({ region: groupLabel, station: groupLabel, season: groupLabel }).refine(measured))
    .min(1).max(1024),
}).refine(({ groups, overall, status }) =>
  groups.reduce((sum, row) => sum + row.count, 0) === overall.count &&
  groups.reduce((sum, row) => sum + row.missing, 0) === overall.missing &&
  (status === 'incomplete') === (overall.missing > 0))
const split = z.strictObject({ train: z.int().positive(), test: z.int().positive() })
const classification = split.extend({
  status: z.literal('complete'), baselineAccuracy: accuracy, candidateAccuracy: accuracy,
  groups: z.array(z.strictObject({
    region: groupLabel, label: groupLabel, count: z.int().positive(),
    baselineCorrect: count, candidateCorrect: count, baselineErrors: count, candidateErrors: count,
  }).refine(row => row.baselineCorrect + row.baselineErrors === row.count &&
    row.candidateCorrect + row.candidateErrors === row.count)).min(1).max(1024),
}).refine(({ groups, test }) => groups.reduce((sum, row) => sum + row.count, 0) === test)
const leakage = split.extend({ status: z.literal('leakage'), leakedSamples: count, leakedBlocks: count })
  .refine(row => row.leakedSamples + row.leakedBlocks > 0 &&
    Math.max(row.leakedSamples, row.leakedBlocks) <= Math.min(row.train, row.test))
const model = z.strictObject({
  variables: z.array(id).min(1).max(16).refine(items => new Set(items).size === items.length),
  sense: z.enum(['min', 'max']),
})
const integer = z.int().min(-1_000_000).max(1_000_000)
const solution = model.extend({
  status: z.literal('complete'), baselineObjective: z.int().optional(), candidateObjective: z.int().optional(),
  objective: z.int(), solution: z.array(integer).min(1).max(16),
}).refine(row => row.variables.length === row.solution.length &&
  [row.baselineObjective, row.candidateObjective].every(value =>
    value === undefined || (row.sense === 'max' ? row.objective >= value : row.objective <= value)))
const checked = z.int().min(1).max(1_000_000)
const resultSchema = z.union([
  regional, classification, leakage, solution, model.extend({ status: z.literal('infeasible') }),
  z.strictObject({ status: z.literal('counterexample'), checked, witness: integer,
    value: z.string().max(256).regex(/^-?\d+$/) }),
  z.strictObject({ status: z.literal('bounded'), checked, lower: integer, upper: integer })
    .refine(row => row.upper - row.lower + 1 === row.checked),
])

// The worker rounds to 12 decimal places. Never convert these values to
// floating point: large readings can differ only in the last reported digit.
const scale = 1_000_000_000_000n
// The v1 worker accepts measurements with at most six decimal places.
// Use half a printed unit here so that rounding intervals have integer endpoints.
const residualStep = 2n * scale / 1_000_000n
const squaredStep = residualStep ** 2n
export function metricUnits(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(12, '0'))
}
function distance(a: bigint, b: bigint) { return a > b ? a - b : b - a }

function agreesWithGrid({ grid, overall, groups }: z.infer<typeof regional>) {
  if (!grid) return true
  const { byArea, decision, validTime, forecastReferenceTime: init } = grid
  if (groups.length !== 1 || groups[0]!.region !== grid.standardName || groups[0]!.station !== 'grid' ||
    groups[0]!.season !== validTime || byArea.count !== overall.count || byArea.missing !== overall.missing ||
    (grid.weighting === 'weatherbenchX') !== !!grid.weightingSource || (init && init > validTime)) return false
  if (decision && (!init || decision.cutoff >= validTime || [decision.baselineAvailable, decision.candidateAvailable]
    .some(at => at < init || at > decision.cutoff))) return false
  const part = BigInt(grid.matchedWeight)
  const total = BigInt(grid.totalWeight)
  const rate = metricUnits(grid.coverage)
  const delta = 2n * distance(rate * total, part * scale)
  if (!total || part > total || (part > 0n) !== !!overall.count || (part < total) !== !!overall.missing ||
      delta > total || (delta === total && rate % 2n !== 0n)) return false
  if (!overall.count) return !grid.orderChanged
  const mae = metricUnits(byArea.baselineMae!) - metricUnits(byArea.candidateMae!)
  if (distance(mae, metricUnits(byArea.maeReduction!)) > 1n) return false
  for (const key of ['baseline', 'candidate'] as const) {
    const mean = metricUnits(byArea[`${key}Mae`]!)
    const rms = metricUnits(byArea[`${key}Rmse`]!)
    if (mean > rms || (overall.count === 1 && (mean !== rms || mean !== metricUnits(overall[`${key}Mae`]!)))) return false
  }
  return grid.orderChanged === (['Mae', 'Rmse'] as const).some(suffix => {
    const diff = (row: typeof overall) => metricUnits(row[`baseline${suffix}`]!) - metricUnits(row[`candidate${suffix}`]!)
    return diff(overall) * diff(byArea) < 0n
  })
}

function agreesWithGroups(result: z.infer<typeof resultSchema>) {
  if (!('groups' in result)) return true
  const { groups } = result
  const keys = groups.map(row => JSON.stringify('label' in row
    ? [row.region, row.label] : [row.region, row.station, row.season]))
  if (new Set(keys).size !== groups.length) return false
  if ('train' in result) {
    const count = BigInt(result.test)
    return (['baseline', 'candidate'] as const).every(side => {
      const correct = result.groups.reduce((n, row) => n + BigInt(row[`${side}Correct`]), 0n)
      const rate = metricUnits(result[`${side}Accuracy`])
      const error = 2n * distance(rate * count, correct * scale)
      return error < count || (error === count && rate % 2n === 0n)
    })
  }
  if (!agreesWithGrid(result)) return false
  const { overall } = result
  const measured = result.groups.filter(row => row.count)
  if (!overall.count) return true
  for (const row of [overall, ...measured]) {
    const reduction = metricUnits(row.baselineMae!) - metricUnits(row.candidateMae!)
    if (distance(reduction, metricUnits(row.maeReduction!)) > 1n) return false
  }
  return (['baseline', 'candidate'] as const).every(side => {
    // A printed metric x represents [x - 0.5, x + 0.5] in scaled units.
    // Sum squared intervals for RMSE, not a weighted mean of group RMSEs.
    let absolute = 0n
    let low = 0n
    let high = 0n
    for (const row of [...measured, overall]) {
      const n = BigInt(row.count)
      const mae = metricUnits(row[`${side}Mae`]!)
      const rmse = metricUnits(row[`${side}Rmse`]!)
      if (rmse < mae || (n === 1n && rmse !== mae)) return false
      const min = rmse ? n * (2n * rmse - 1n) ** 2n : 0n
      const max = n * (2n * rmse + 1n) ** 2n
      // Sum of squares cannot exceed the squared sum of absolute errors.
      // Round both bounds inward to multiples of the worker's respective steps.
      // A printed zero MAE can still hide one small error in a large sample.
      const upper = n * (2n * mae + 1n)
      const largestSum = upper - upper % residualStep
      const smallestSquares = ((min + squaredStep - 1n) / squaredStep) * squaredStep
      if (smallestSquares > max || smallestSquares > largestSum ** 2n) return false
      if (row === overall) return distance(absolute, n * mae) <= n && low <= max && high >= min
      absolute += n * mae
      low += min
      high += max
    }
    return false
  })
}

const receiptHeader = z.strictObject({
  sourceDigest: digest, outputDigest: digest, environment,
  summary: z.string().min(1).max(2000).refine(value => !!value.trim() && !/\p{Cs}/u.test(value)),
})
export const computeReceiptSchema = receiptHeader.extend({
  plan: computePlanSchema,
  // Only pass fully validated numbers to the exact arithmetic above.
  result: resultSchema.transform((value, ctx) => {
    if (!agreesWithGroups(value)) ctx.addIssue({ code: 'custom', message: 'Inconsistent group totals' })
    return value
  }),
}).refine(({ plan, result }) => plan.method === ('overall' in result ? 'regional-errors' : 'train' in result ?
  'classification' : 'variables' in result ? 'integer-program' : 'counterexample'))
// Terminal evidence travels with the import only. The project keeps its
// existing receipt header and usage record, never the full site result.
const accountingSchema = z.strictObject({
  jobId: z.string().regex(/^[1-9][0-9]{0,18}$/), state: z.literal('COMPLETED'),
  exitCode: z.literal(0), signal: z.literal(0), actualSeconds: z.int().nonnegative().max(2_592_000),
  outputDigest: digest, checksum: digest,
})
export const slurmHandoff = z.strictObject({
  format: z.literal('cloudspire-slurm-v1'), receipt: computeReceiptSchema, accounting: accountingSchema,
})
export function accountingPayload(row: z.infer<typeof accountingSchema>, file: z.infer<typeof computeReceiptSchema>) {
  if (row.jobId !== file.environment.jobId || row.outputDigest !== file.outputDigest) return
  const { checksum: _, ...accounting } = row
  return new TextEncoder().encode(JSON.stringify(sorted(accounting)))
}

const tracking = z.enum(['submitted', 'unknown'])
const terminal = z.enum(['finished', 'failed', 'cancelled'])
const usage = z.strictObject({
  actualSeconds: z.int().nonnegative().max(2_592_000), exitCode: z.int().optional(), reference: label,
})
const ticket = z.strictObject({
  plan: computePlanSchema, createdAt: timestamp, updatedAt: timestamp,
  status: z.enum(['planned', ...tracking.options, ...terminal.options]),
  jobId: jobId.optional(), usage: usage.optional(),
  // Keep the receipt locator and operator-selected summary. The full result stays at its site.
  receipt: receiptHeader.extend({ outcome }).optional(),
})
const asset = z.strictObject({
  site, kind: z.enum(['data', 'code', 'intermediate', 'result']),
  locator: label, revision: label, bytes: z.int().positive(), chunkBytes: z.int().positive().optional(),
})

export const RESOURCE_RECEIPT_BYTES = 512 * 1024
export const resourceStateSchema = z.strictObject({
  version: z.literal(1),
  pools: z.array(pool).max(32), tickets: z.array(ticket).max(4096),
  assets: z.array(asset.extend({ nodeId: id })).max(4096),
})
export const resourceActionSchema = z.discriminatedUnion('type', [
  request.extend({ type: z.literal('request') }),
  z.strictObject({
    type: z.literal('decide'), site, status: z.enum(['approved', 'rejected']), reference: label,
    grant: allocation.optional(), expiresAt: timestamp.optional(),
  }),
  z.strictObject({ type: z.literal('revoke'), site }),
  z.strictObject({ type: z.literal('reserve'), site, ticketId: id, method, resources: allocation }),
  z.strictObject({ type: z.literal('release'), ticketId: id }),
  z.strictObject({ type: z.literal('track'), ticketId: id, jobId: jobId.optional(), status: tracking })
    .refine(row => row.status === 'unknown' || !!row.jobId),
  z.strictObject({ type: z.literal('receipt'), ticketId: id, receipt: computeReceiptSchema, accounting: accountingSchema.optional() }),
  usage.extend({ type: z.literal('finish'), ticketId: id, jobId, status: terminal }),
  asset.extend({ type: z.literal('index') }),
])

export type ResourceState = z.infer<typeof resourceStateSchema>
export type ResourceAction = z.infer<typeof resourceActionSchema>
export type ResourceAmount = z.infer<typeof allocation>
export type ComputePlan = z.infer<typeof computePlanSchema>
export type ComputeReceipt = z.infer<typeof computeReceiptSchema>
export type ResourceTicket = ResourceState['tickets'][number]
export type ResourcePool = ResourceState['pools'][number]

// Match the Python worker's sorted, compact JSON. All keys are fixed ASCII
// names, numbers are safe integers and strings are well formed.
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== 'object') return value
  const fields = value as Record<string, unknown>
  return Object.fromEntries(Object.keys(fields).sort().map(key => [key, sorted(fields[key])]))
}

// A leaking split has no usable scores. Derive the note from its counts
// so a free-form summary cannot reintroduce scores in exports or branches.
export function receiptSummary(file: ComputeReceipt) {
  const { result } = file
  return result.status === 'leakage'
    ? `Train/test overlap (samples ${result.leakedSamples}, blocks ${result.leakedBlocks}). Scores withheld.`
    : file.summary
}

/** Returns the bytes to hash after binding the parsed file to the exact ticket and any saved receipt. */
export function receiptPayload(ticket: ResourceTicket, file: ComputeReceipt) {
  const { outputDigest, ...body } = file
  const saved = ticket.receipt
  if (JSON.stringify(sorted(ticket.plan)) !== JSON.stringify(sorted(file.plan)) ||
    ticket.jobId && ticket.jobId !== file.environment.jobId ||
    saved && (saved.sourceDigest !== file.sourceDigest || saved.outputDigest !== outputDigest ||
      (saved.summary !== file.summary && saved.summary !== receiptSummary(file)) || saved.outcome !== file.result.status ||
      JSON.stringify(sorted(saved.environment)) !== JSON.stringify(sorted(file.environment)))) return
  const encoder = new TextEncoder()
  if (encoder.encode(JSON.stringify(file)).length + 1 >
    Math.min(RESOURCE_RECEIPT_BYTES, ticket.plan.resources.storageBytes)) return
  return encoder.encode(JSON.stringify(sorted(body)))
}

export function emptyResources(): ResourceState {
  return { version: 1, pools: [], tickets: [], assets: [] }
}

const zero = () => ({ cpu: 0, gpu: 0, seconds: 0, storageBytes: 0 })

export function reservedTicket(ticket: ResourceTicket) {
  return ticket.status === 'planned' || ticket.status === 'submitted' || ticket.status === 'unknown'
}

/** CPU/GPU slots are concurrent. Wall time is cumulative, and indexed versions occupy space across runs. */
export function resourceLedger(state: ResourceState, site: string, now: number) {
  const pool = state.pools.find(row => row.site === site)
  const reserved = zero()
  const used = { seconds: 0, storageBytes: 0 }
  for (const item of state.assets) {
    if (item.site === site) used.storageBytes += item.bytes
  }
  for (const ticket of state.tickets) {
    if (ticket.plan.site !== site) continue
    if (reservedTicket(ticket)) {
      const amount = ticket.plan.resources
      reserved.cpu += amount.cpu
      reserved.gpu += amount.gpu
      reserved.seconds += amount.seconds
      reserved.storageBytes += amount.storageBytes
    } else if (ticket.usage) used.seconds += ticket.usage.actualSeconds
  }
  const expired = pool?.expiresAt !== undefined && pool.expiresAt <= now
  const grant = !expired && pool?.status === 'approved' ? pool.grant : undefined
  if (!grant) return { reserved, used, expired, available: zero(), startWindow: 0 }
  const remaining = grant.seconds - used.seconds - reserved.seconds
  const window = pool?.expiresAt ? Math.floor((pool.expiresAt - now) / 1000) : grant.seconds
  const available = {
    cpu: grant.cpu - reserved.cpu, gpu: grant.gpu - reserved.gpu,
    seconds: Math.min(remaining, window),
    storageBytes: grant.storageBytes - used.storageBytes - reserved.storageBytes,
  }
  const overdrawn = Object.values(available).some(value => value < 0)
  return { reserved, used, expired, available: overdrawn ? zero() : available, startWindow: overdrawn ? 0 : window }
}
