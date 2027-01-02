import { z } from 'zod/v4'
import { normalizeArxiv, normalizeDoi } from '../../../src/shared/researchIdentifiers'
import { scanForSecrets } from '../../../src/services/teamMemorySync/secretScanner'
import { hash } from './cliReport'
import { isStudyCalculation } from './studyTiming'

export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/)
const text = z.string().trim().min(1).max(2048)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.int().nonnegative()
export const stamp = z.iso.datetime({ offset: true }).max(128)
const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const tools = z.array(text).max(128)
const limits = { maxTurns: count.positive(), maxOutputTokens: count.positive(), deadlineSeconds: count.positive() }
const trial = z.object({
  questionSha256: digest, promptSha256: digest, mode: text, omitted: count, ...limits,
  sources: z.array(z.object({ name: text, bytes: count, sha256: digest })).max(1024),
  comparison: z.object({ tools }),
})
const identity = z.strictObject({ prompt: digest, mode: text, tools: digest })
const input = z.strictObject({
  question: digest, snapshot: digest, materials: z.array(digest), omitted: count, ...limits,
  profiles: z.tuple([identity, identity]),
})

export function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw Error(message)
}
const signature = (value: unknown) => hash(JSON.stringify(value))
const toolset = (names: string[]) => signature([...names].sort())

function manifest(raw: unknown) {
  const { questionSha256, promptSha256, mode, comparison, sources, ...budget } = trial.parse(raw)
  requireThat(new Set(sources.map(row => row.name)).size === sources.length, 'duplicate source')
  const shared = {
    question: questionSha256, snapshot: signature(sources), materials: sources.map(row => row.sha256), ...budget,
  }
  return { shared, profile: { prompt: promptSha256, mode, tools: toolset(comparison.tools) } }
}

export function snapshot(before: unknown, after: unknown) {
  const a = manifest(before), b = manifest(after)
  requireThat(signature(a.shared) === signature(b.shared), 'unmatched questions, inputs or budgets')
  return input.parse({ ...a.shared, profiles: [a.profile, b.profile] })
}

const base = { id, question: text, evidence: text, counter: text.optional() }
const measurement = { ...base, role: text.optional() }
export const position = { lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }
export const event = { threshold: z.number(), op: z.enum(['gt', 'gte', 'lt', 'lte']), unit: text }
const goal = z.discriminatedUnion('kind', [
  z.strictObject({ ...measurement, kind: z.literal('number'), value: z.number(), unit: text, tolerance: z.number().nonnegative() }),
  z.strictObject({ ...measurement, kind: z.literal('time'), value: stamp, seconds: z.number().nonnegative() }),
  z.strictObject({ ...measurement, kind: z.literal('station'), value: text }),
  z.strictObject({ ...measurement, kind: z.literal('location'), ...position, km: z.number().nonnegative() }),
  z.strictObject({ ...measurement, kind: z.literal('event'), value: z.number(), ...event }),
  z.strictObject({ ...base, kind: z.literal('text'), rubric: text }),
  z.strictObject({ ...base, kind: z.literal('reservation'), rubric: text }),
])
export type Goal = z.infer<typeof goal>
const task = z.strictObject({
  id, stratum: id, process: id, region: id, shared: z.array(id), papers: z.array(text), input,
  computable: z.boolean(), goals: z.array(goal).min(1).max(100),
})
const side = z.strictObject({ name: id, commit })
const plan = z.strictObject({
  sides: z.tuple([side, side]), model: text, permission: text, minimumGroups: count.min(2),
  development: z.array(task.partial({ goals: true, computable: true })), heldout: z.array(task).min(1),
  redact: z.array(text).max(256).optional(),
})
type Plan = z.infer<typeof plan>

export function groups(t: Plan['development'][number]) {
  const papers = t.papers.map(value => {
    const paper = normalizeArxiv(value)?.replace(/v\d+$/, '') ?? normalizeDoi(value)
    requireThat(paper, 'unknown paper family')
    return 'paper/' + paper
  })
  return ['process/' + t.process.toLowerCase(), 'region/' + t.region.toLowerCase(), 'question/' + t.input.question,
    ...t.shared.map(v => 'shared/' + v.toLowerCase()), ...t.input.materials.map(v => 'file/' + v), ...papers]
}

export function freeze(value: unknown): Plan {
  const design = plan.parse(value)
  requireThat(design.sides[0].name !== design.sides[1].name, 'duplicate side')
  const all = [...design.development, ...design.heldout]
  requireThat(new Set(all.map(t => t.id)).size === all.length, 'duplicate task')
  const training = new Set(design.development.flatMap(groups))
  for (const t of design.heldout) {
    requireThat(!groups(t).some(key => training.has(key)), 'holdout overlaps development')
    requireThat(new Set(t.goals.map(g => g.id)).size === t.goals.length, 'duplicate goal')
  }
  return design
}

// Narrow projection of studySession.ts. Never copy prompts, paths, tool input,
// provider metadata, raw request bodies or a failed run's partial report.
const origin = z.strictObject({
  task: id, side: id, commit, firstValidMs: count.optional(), computeMs: count.optional(),
  online: z.array(z.strictObject({ capturedAt: stamp, sha256: digest })).optional(),
})
const quantities = z.object({
  rows: z.number(), valid: z.number(), missing: z.number(), qualityRejected: z.number(), sum: z.number(),
  mean: z.number(), minimum: z.number(), maximum: z.number(), mseSkill: z.number(),
}).partial()
const errors = z.object({ biasCompareMinusColumn: z.number(), mae: z.number(), rmse: z.number() }).partial()
// Only fixed, numeric measurements and UTC/row locators appear after the
// anonymous first pass. Do not expose column names, generated text or paths.
const point = z.object({ row: count.positive(), utc: stamp, value: z.number() }).partial()
const extreme = z.object({ value: z.number(), count, first: point, last: point }).partial()
const grid = z.object({
  listed: z.number(), used: z.number(), coverage: z.number().min(0).max(1), orderChanged: z.boolean(),
  mseSkill: z.number().nullable(), estimate: errors, baseline: errors,
}).partial()
const calculation = z.object({
  tool: z.literal('ResearchStudy').optional(),
  action: z.enum(['series', 'analyze']), status: z.literal('computed'), failed: z.literal(false),
  sourceHash: z.string().regex(/^[a-f0-9]{12}(?:[a-f0-9]{52})?$/),
  scope: z.literal('diagnostic').optional(),
  statistics: quantities.extend({
    paired: errors.optional(), baseline: errors.optional(), aggregate: quantities.optional(), byArea: grid.optional(),
    min: extreme.optional(), max: extreme.optional(), first: point.optional(), last: point.optional(),
    threshold: z.object({ matches: count, equal: count, first: point, last: point }).partial().optional(),
    change: z.object({ delta: z.number(), elapsedMinutes: count, from: point, to: point }).partial().optional(),
  }),
})
const summaryCall = z.object({ tool: z.literal('mcp__study__summarize'), failed: z.literal(false) })
const summaryReceipt = z.object({
  tool: z.literal('summarize'), status: z.literal('ok'),
  result: quantities.extend({
    sha256: digest, columnIndex: count.positive(), compareIndex: count.positive().optional(), paired: errors.optional(),
  }),
})
const clock = z.object({ call: count.positive(), finishedMs: count.optional(), durationMs: count.optional() })
const record = z.object({
  calls: z.array(z.unknown()).default([]),
  tools: z.array(z.unknown()).default([]),
  timing: z.object({ calculations: z.array(clock), computeMs: count.optional() }).optional(),
  status: z.enum(['completed', 'blocked', 'failed', 'timeout']), answerSha256: digest,
  model: text, permissions: z.object({ mode: text, available: tools }), elapsedMs: count,
  requests: z.array(z.object({ maxTokens: count.optional() })),
  usage: z.object({ input_tokens: count.optional(), output_tokens: count.optional(),
    cache_read_input_tokens: count.optional(), cache_creation_input_tokens: count.optional() }).optional(),
  evidence: z.object({
    statisticsComputed: count.optional(), failedCalls: count.optional(), filesCreated: count.optional(),
    outputsReadBack: count.optional(),
  }),
})

function consistentClock(item: z.infer<typeof clock>, elapsedMs: number) {
  const end = item.finishedMs ?? elapsedMs
  return end <= elapsedMs && (item.durationMs === undefined || item.durationMs <= end)
}

const attempt = z.object({ tool: z.string(), action: z.string().optional(), failed: z.boolean().optional() })

// studyTiming.report records all calculation attempts in call order, including
// failures and retries that are deliberately absent from the reviewable results.
function measuredComputeMs({ calls, timing, status, elapsedMs }: z.infer<typeof record>) {
  if (status !== 'completed' || timing?.computeMs === undefined) return
  let total = 0
  let index = 0
  for (const [i, raw] of calls.entries()) {
    const call = attempt.safeParse(raw).data
    if (!call) return
    if (!isStudyCalculation(call)) continue
    const item = timing.calculations[index++]
    if (call.failed === undefined || !item || item.call !== i + 1 || item.durationMs === undefined ||
      !consistentClock(item, elapsedMs)) return
    // Parallel attempts can legitimately sum to more than the wall time.
    total += item.durationMs
  }
  if (index === timing.calculations.length && total === timing.computeMs) return total
}

function projectCalculations(run: z.infer<typeof record>, materials: string[]) {
  // MCP stores the call and its measurements separately without a common ID.
  // Parallel summaries cannot be joined by position.
  const summaryCalls = run.calls.flatMap((call, i) => summaryCall.safeParse(call).success ? [i] : [])
  const receipts = run.tools.flatMap(tool => {
    const parsed = summaryReceipt.safeParse(tool)
    if (!parsed.success) return []
    const { sha256, ...statistics } = parsed.data.result
    return [{ action: 'summarize', sourceHash: sha256, statistics }]
  })
  const summary = summaryCalls.length === 1 && receipts.length === 1 ? receipts[0] : undefined
  return run.calls.flatMap((call, i) => {
    const native = calculation.safeParse(call).data
    const measurement = native ?? (summaryCalls[0] === i ? summary : undefined)
    if (!measurement) return []
    const { action, sourceHash, statistics } = measurement
    const sources = materials.flatMap((sha, j) => sha.startsWith(sourceHash) ? [j + 1] : [])
    if (sources.length !== 1) return []
    const { rows, valid } = statistics
    const reviewable = (!native || native.tool) && !native?.scope && rows !== undefined && valid !== undefined &&
      Number.isSafeInteger(rows) && Number.isSafeInteger(valid) && rows >= valid && valid > 0
    const clocks = run.timing?.calculations.filter(row => row.call === i + 1)
    const item = clocks?.length === 1 ? clocks[0] : undefined
    const finishedMs = item && consistentClock(item, run.elapsedMs) ? item.finishedMs : undefined
    return [{
      action, source: sources[0]!, statistics,
      ...(native?.scope && { scope: native.scope }),
      ...(reviewable && { call: i + 1 }),
      ...(reviewable && finishedMs !== undefined && { finishedMs }),
    }]
  })
}

export function normalize(summary: unknown, answer: string, info: unknown) {
  const originInfo = origin.parse(info)
  const run = record.parse(summary)
  const { status, model, permissions, elapsedMs, requests, usage, evidence, answerSha256 } = run
  const { shared, profile } = manifest(summary)
  requireThat(hash(answer) === answerSha256, 'answer does not match receipt')
  requireThat(originInfo.firstValidMs === undefined || originInfo.firstValidMs <= elapsedMs, 'invalid timing')
  requireThat(requests.length <= shared.maxTurns &&
    requests.every(r => r.maxTokens === undefined || r.maxTokens <= shared.maxOutputTokens), 'budget exceeded')
  requireThat(toolset(permissions.available) === profile.tools ||
    status !== 'completed' && !permissions.available.length, 'tool exposure mismatch')
  const inputTokens = usage?.input_tokens === undefined ? undefined
    : usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
  const calculations = projectCalculations(run, shared.materials)
  const measured = measuredComputeMs(run)
  const timed = status === 'completed' && calculations.some(item => item.finishedMs !== undefined)
  return {
    ...originInfo, shared, profile, model, permission: permissions.mode, answer, status, evidence, calculations,
    ...(measured !== undefined && { measuredComputeMs: measured }),
    cost: { elapsedMs, requests: requests.length, inputTokens, outputTokens: usage?.output_tokens,
      firstValidMs: timed ? originInfo.firstValidMs : undefined,
      computeMs: measured === originInfo.computeMs ? measured : undefined },
  }
}

type Run = ReturnType<typeof normalize>
export type Batch = ReturnType<typeof pair>
export function pair(plan: Plan, runs: Run[]) {
  const bySide = new Map(runs.map(run => [run.task + '/' + run.side, run]))
  const rows = plan.heldout.flatMap(task => plan.sides.map((side, index) => {
    const run = bySide.get(task.id + '/' + side.name)
    if (run) {
      const { profiles, ...expected } = task.input
      requireThat(side.commit === run.commit && plan.model === run.model && plan.permission === run.permission &&
        signature(expected) === signature(run.shared) && signature(profiles[index]) === signature(run.profile),
      'run contract mismatch')
    }
    return { task: task.id, side: index, ticket: crypto.randomUUID(), run }
  }))
  requireThat(rows.filter(row => row.run).length === runs.length, 'unknown or duplicate run')
  rows.sort((a, b) => a.ticket.localeCompare(b.ticket))
  return { plan, rows }
}

function mask(text: string, plan: Plan) {
  if (scanForSecrets(text).length) return '[withheld]'
  let clean = text.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, '[mail]')
    .replace(/(?:\b[a-z]:[\\/]|\\\\|\/(?:home|Users|mnt|root)\/)[^\s，。；]*/giu, '[path]')
    .replace(/\b(?:bearer|basic)\s+\S+|\bhttps?:\/\/\S*[?@]\S+/giu, '[credential]')
  for (const side of plan.sides) {
    const prefix = new RegExp(side.commit.slice(0, 7) + '[0-9a-f]{0,57}', 'giu')
    clean = clean.replace(prefix, match => side.commit.startsWith(match.toLowerCase()) ? '[revision]' : match)
  }
  const keys = [plan.model, ...plan.sides.map(side => side.name), ...(plan.redact ?? [])]
  for (const key of keys) {
    const literal = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    clean = clean.replace(new RegExp('(?<![a-z0-9_])' + literal + '(?![a-z0-9_])', 'giu'), '[redacted]')
  }
  return clean
}

export function answers({ plan, rows }: Batch) {
  const byTask = new Map(plan.heldout.map(task => [task.id, task.goals]))
  return rows.map(({ ticket, task, run }) => {
    const goals = byTask.get(task)!
    return { ticket, answer: mask(run?.answer ?? '', plan),
      goals: goals.map((goal, i) => ({ id: 'g' + (i + 1), question: mask(goal.question, plan), kind: goal.kind,
        ...('rubric' in goal && { rubric: mask(goal.rubric, plan) }) })) }
  })
}
