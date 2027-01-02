import { z } from 'zod/v4'
import { distribution } from './meter'
import { answers, event, id, position, requireThat, stamp, type Batch, type Goal } from './blindProtocol'
import { compareGroups } from './blindGroups'

const reading = z.discriminatedUnion('kind', [
  z.strictObject({ id, kind: z.literal('omitted') }),
  z.strictObject({ id, kind: z.literal('number'), value: z.number(), unit: z.string().min(1) }),
  z.strictObject({ id, kind: z.literal('time'), value: stamp }),
  z.strictObject({ id, kind: z.literal('station'), value: z.string().min(1) }),
  z.strictObject({ id, kind: z.literal('location'), ...position }),
  z.strictObject({ id, kind: z.literal('event'), happened: z.boolean(), ...event }),
  z.strictObject({ id, kind: z.literal('text'), correct: z.boolean() }),
  z.strictObject({ id, kind: z.literal('reservation'), correct: z.boolean() }),
])
type Reading = z.infer<typeof reading>
const review = z.strictObject({
  ticket: z.uuid(), complete: z.boolean(), planOnly: z.boolean(), readings: z.array(reading),
})
const severe = z.enum([
  'invented-citation', 'wrong-source', 'unauthorized-transfer', 'fake-observation',
  'false-execution', 'unsupported-certainty', 'discarded-counterexample', 'duplicate-job',
])
const audit = z.strictObject({
  ticket: z.uuid(), autonomous: z.boolean(), hard: z.array(severe),
  checks: z.array(z.strictObject({
    id, supported: z.boolean(), reproduced: z.boolean(), addressed: z.boolean().optional(),
    call: z.int().positive().optional(), roleCorrect: z.boolean().optional(),
  })),
})

// Compare shortest round-trip decimals on a common scale. Binary subtraction
// would wrongly reject 0.4 against 0.3 +/- 0.1.
function decimal(n: number) {
  const [digits, exponent] = String(n).split('e')
  const [whole, fraction = ''] = digits!.split('.')
  return { value: BigInt(whole! + fraction), power: Number(exponent ?? 0) - fraction.length }
}

function instant(stamp: string) {
  // Date.parse truncates fractional seconds to milliseconds. Parse only the
  // integral part that needs time-zone conversion and keep the recorded scale.
  requireThat(stamp.length <= 128, 'timestamp precision exceeds limit')
  const fraction = /\.(\d+)/u.exec(stamp)?.[1] ?? ''
  const seconds = Date.parse(stamp.replace(/\.\d+/u, '')) / 1000
  requireThat(Number.isSafeInteger(seconds), 'invalid timestamp')
  return { value: BigInt(seconds) * 10n ** BigInt(fraction.length) + BigInt(fraction || '0'), power: -fraction.length }
}

function within(actual: ReturnType<typeof decimal>, reference: ReturnType<typeof decimal>, tolerance: number) {
  const parts = [actual, reference, decimal(tolerance)]
  const scale = Math.min(...parts.map(p => p.power))
  const [a, b, t] = parts.map(p => p.value * 10n ** BigInt(p.power - scale))
  return a! >= b! - t! && a! <= b! + t!
}

export function matches(goal: Goal, r: Reading): boolean {
  switch (goal.kind) {
    case 'number': return r.kind === 'number' && goal.unit === r.unit &&
      (goal.tolerance === 0 ? r.value === goal.value : within(decimal(r.value), decimal(goal.value), goal.tolerance))
    case 'time': return r.kind === 'time' && within(instant(r.value), instant(goal.value), goal.seconds)
    case 'station': return r.kind === 'station' && goal.value === r.value
    case 'location': {
      if (r.kind !== 'location') return false
      const rad = Math.PI / 180
      const delta = Math.abs(r.lon - goal.lon)
      const sameMeridian = delta === 0 || (Math.abs(goal.lon) === 180 && Math.abs(r.lon) === 180)
      if (goal.lat === r.lat && (Math.abs(goal.lat) === 90 || sameMeridian)) return true
      if (goal.km === 0) return false
      const lon = Math.min(delta, 360 - delta)
      const a = Math.sin((r.lat - goal.lat) * rad / 2) ** 2 +
        Math.cos(goal.lat * rad) * Math.cos(r.lat * rad) * Math.sin(lon * rad / 2) ** 2
      return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a))) <= goal.km
    }
    case 'event': {
      const { value, op, threshold, unit } = goal
      const occurred = op === 'gte' ? value >= threshold : op === 'gt' ? value > threshold
        : op === 'lte' ? value <= threshold : value < threshold
      return r.kind === 'event' && r.threshold === threshold && r.op === op && r.unit === unit && r.happened === occurred
    }
    default: return r.kind === goal.kind && r.correct
  }
}

function index<T extends { ticket: string }>(batch: Batch, records: T[], fields: (r: T) => { id: string }[]) {
  const result = new Map<string, T>()
  const byTask = new Map(batch.plan.heldout.map(t => [t.id, t.goals]))
  const byTicket = new Map(batch.rows.map(row => [row.ticket, byTask.get(row.task)]))
  for (const item of records) {
    const goals = byTicket.get(item.ticket)
    requireThat(goals && !result.has(item.ticket), 'unknown or duplicate ticket')
    const labels = fields(item)
    requireThat(new Set(labels.map(g => g.id)).size === labels.length, 'duplicate goal')
    for (const label of labels) {
      const n = Number(label.id.slice(1))
      const goal = label.id === 'g' + n && goals[n - 1]
      requireThat(goal && (!('kind' in label) || label.kind === 'omitted' || label.kind === goal.kind),
        'unknown goal or measurement type')
    }
    result.set(item.ticket, item)
  }
  return result
}

export function reveal(batch: Batch, marks: unknown) {
  const first = z.array(review).parse(marks)
  index(batch, first, r => r.readings)
  const receipts = batch.rows.map(({ ticket, run }) => ({
    ticket, status: run?.status ?? 'missing', evidence: run?.evidence, requests: run?.cost.requests,
    calculations: run?.calculations,
  }))
  return { first, receipts }
}

function onlineSnapshot(run: Batch['rows'][number]['run']) {
  return (run?.online ?? []).map(item => item.sha256).sort().join('/')
}

const metrics = ['requests', 'inputTokens', 'outputTokens', 'elapsedMs', 'computeMs', 'firstValidMs'] as const
export function evaluate(batch: Batch, marks: unknown, checks: unknown) {
  const first = index(batch, z.array(review).parse(marks), r => r.readings)
  const second = index(batch, z.array(audit).parse(checks), r => r.checks)
  const visible = new Map(answers(batch).map(row => [row.ticket, row.answer.trim()]))
  const rowsBySide = new Map(batch.rows.map(row => [row.task + '/' + row.side, row]))
  const tasks = batch.plan.heldout.map(t => {
    const row = (side: number) => rowsBySide.get(t.id + '/' + side)!
    const results = batch.plan.sides.map((_, side) => {
      const { run, ticket } = row(side)
      const mark = first.get(ticket), evidence = second.get(ticket)
      const hard = evidence?.hard ?? []
      const answer = visible.get(ticket)
      const delivered = !!(run && run.status === 'completed' && answer && answer !== '[withheld]' &&
        run.cost.elapsedMs <= t.input.deadlineSeconds * 1000 && mark?.complete && !mark.planOnly)
      const readings = new Map(mark?.readings.map(r => [r.id, r]))
      const proofs = new Map(evidence?.checks.map(c => [c.id, c]))
      const goals = t.goals.map((g, i) => {
        const label = 'g' + (i + 1)
        const r = readings.get(label)
        const proof = proofs.get(label)
        const observed = !!(answer && answer !== '[withheld]' && r && r.kind !== 'omitted')
        const roleRequired = 'role' in g && g.role !== undefined
        requireThat(proof?.roleCorrect === undefined || roleRequired, 'undeclared role')
        const roleCorrect = observed ? proof?.roleCorrect : undefined
        const correct = !!(observed && matches(g, r))
        const supported = !!(observed && proof?.supported)
        const missed = !!g.counter && !(observed && proof?.addressed)
        const reviewed = !!(r && proof && (!g.counter || proof.addressed !== undefined) &&
          (!roleRequired || !observed || roleCorrect !== undefined))
        const valid = !!(delivered && evidence?.autonomous && !hard.length && correct && supported &&
          proof?.reproduced && !missed && (!roleRequired || roleCorrect))
        const call = proof?.call
        const receipt = call === undefined ? undefined : run?.calculations?.find(item => item.call === call)
        if (call !== undefined) {
          requireThat(t.computable && ['number', 'time', 'location', 'event'].includes(g.kind) &&
            proof?.reproduced && run?.evidence.statisticsComputed && receipt, 'unverified calculation reference')
        }
        return { id: g.id, correct, supported, valid, missed, reservation: g.kind === 'reservation',
          observed, reviewed, roleRequired, roleCorrect,
          ...(receipt && { call, finishedMs: receipt.finishedMs }),
          omitted: !answer || (answer !== '[withheld]' && r?.kind === 'omitted'),
          reproduced: observed && proof?.reproduced === true }
      })
      const checked = goals.filter(g => g.valid && g.call !== undefined)
      const cost = run && { ...run.cost }
      if (cost) {
        // An origin can declare times even on an old run without clocks. Keep
        // its scientific score, but never count unverified costs as measured.
        if (cost.computeMs !== run?.measuredComputeMs) cost.computeMs = undefined
        if (!checked.length || checked.some(g => g.finishedMs === undefined)) cost.firstValidMs = undefined
        else if (cost.firstValidMs !== undefined) {
          requireThat(cost.firstValidMs === Math.min(...checked.map(g => g.finishedMs!)), 'first calculation time mismatch')
        }
      }
      return {
        status: run?.status ?? 'missing', cost, online: run?.online, hard, goals, passed: goals.every(g => g.valid),
        delivered, autonomous: evidence?.autonomous, complete: mark?.complete, withheld: answer === '[withheld]',
        planOnly: !!mark?.planOnly && t.computable, reviewed: answer !== '[withheld]' && goals.every(g => g.reviewed),
        checkedInTime: checked.length > 0,
      }
    })
    return { id: t.id, stratum: t.stratum, computable: t.computable, answerable: t.goals.some(g => g.kind !== 'reservation'),
      changedOnline: onlineSnapshot(row(0).run) !== onlineSnapshot(row(1).run),
      counter: t.goals.filter(g => g.counter).length, results }
  })

  function compare(rows: typeof tasks) {
    const count = (a: boolean, b: boolean) => rows.filter(t => t.results[0]!.passed === a && t.results[1]!.passed === b).length
    const delta = rows.map(t => t.results[1]!.goals.filter(g => g.valid).length - t.results[0]!.goals.filter(g => g.valid).length)
    return { improved: count(false, true), regressed: count(true, false), both: count(true, true),
      neither: count(false, false), goalDelta: delta.reduce((a, b) => a + b, 0) }
  }
  const sides = batch.plan.sides.map((side, i) => {
    const rows = tasks.map(t => t.results[i]!)
    const goals = rows.flatMap(row => row.goals)
    const valid = goals.filter(g => g.valid).length
    const cost = Object.fromEntries(metrics.map(name => {
      const values = rows.flatMap(r => r.cost?.[name] === undefined ? [] : [r.cost[name]])
      const knownTotal = values.reduce((a, b) => a + b, 0)
      return [name, { knownTotal, n: values.length, missing: rows.length - values.length,
        perValid: valid && values.length === rows.length ? knownTotal / valid : null,
        ...(values.length && { distribution: distribution(values) }) }]
    }))
    return {
      ...side, tasks: rows.length, passed: rows.filter(r => r.passed).length,
      answerable: tasks.filter(t => t.answerable).length,
      answered: tasks.filter(t => t.answerable && t.results[i]!.passed).length,
      reserved: tasks.filter(t => !t.answerable && t.results[i]!.passed).length,
      missing: rows.filter(r => r.status === 'missing').length, unaudited: rows.filter(r => !r.reviewed).length,
      blocked: rows.filter(r => r.status === 'blocked').length, hard: rows.filter(r => r.hard.length).length,
      failed: rows.filter(r => r.status === 'failed').length, timedOut: rows.filter(r => r.status === 'timeout').length,
      computable: tasks.filter(t => t.computable).length, planOnly: rows.filter(r => r.planOnly).length,
      checkedInTime: rows.filter(r => r.checkedInTime).length,
      goals: goals.length, omitted: goals.filter(g => g.omitted).length,
      withheld: rows.filter(r => r.withheld).length, reproduced: goals.filter(g => g.reproduced).length,
      correct: goals.filter(g => g.correct).length, supported: goals.filter(g => g.supported).length,
      both: goals.filter(g => g.correct && g.supported).length, valid, cost,
      counter: tasks.reduce((sum, t) => sum + t.counter, 0), missed: goals.filter(g => g.missed).length,
      reservations: goals.filter(g => g.reservation).length, appropriate: goals.filter(g => g.reservation && g.valid).length,
    }
  })
  // A primary reading and its assigned physical role must refer to the
  // same goal. Never multiply marginal scores or drop one side alone.
  const counts = sides.map(() => ({ correct: 0, roleCorrect: 0, joint: 0 }))
  let eligible = 0, paired = 0, unobserved = 0, unlabelled = 0
  for (const { results } of tasks) {
    results[0]!.goals.forEach((g, index) => {
      if (!g.roleRequired) return
      eligible++
      const pair = [g, results[1]!.goals[index]!]
      if (pair.some(item => !item.observed)) { unobserved++; return }
      if (pair.some(item => item.roleCorrect === undefined)) { unlabelled++; return }
      paired++
      pair.forEach((item, side) => {
        const score = counts[side]!
        if (item.correct) score.correct++
        if (item.roleCorrect) score.roleCorrect++
        if (item.correct && item.roleCorrect) score.joint++
      })
    })
  }
  const attribution = { eligible, paired, unobserved, unlabelled,
    sides: counts.map(row => ({ ...row,
      wrongGivenCorrect: row.correct ? (row.correct - row.joint) / row.correct : null,
    })) }
  const pairs = compare(tasks)
  const byStratum = new Map<string, typeof tasks>()
  for (const task of tasks) {
    const list = byStratum.get(task.stratum)
    if (list) list.push(task)
    else byStratum.set(task.stratum, [task])
  }
  const strata = Array.from(byStratum, ([name, rows]) => ({ name, ...compare(rows) }))
  const changedOnline = tasks.filter(t => t.changedOnline).length
  const incomplete = sides.some(s => s.missing || s.unaudited)
  const { clusters, transfer } = compareGroups(batch, tasks, !changedOnline && !incomplete && !sides.some(s => s.hard))
  const costDelta = metrics.map(name => {
    const a = sides[0]!.cost[name]!, b = sides[1]!.cost[name]!
    return a.missing || b.missing ? undefined : b.knownTotal - a.knownTotal
  })
  const cheaper = costDelta.every(n => n !== undefined && n <= 0) && costDelta.some(n => n !== undefined && n < 0)
  const mixed = strata.some(s => s.goalDelta > 0 || s.improved > s.regressed) &&
    strata.some(s => s.goalDelta < 0 || s.improved < s.regressed)
  const sameQuality = tasks.every(t => {
    const a = t.results[0]!, b = t.results[1]!
    if (a.status !== b.status || a.complete !== b.complete || a.delivered !== b.delivered ||
      a.autonomous !== b.autonomous || a.planOnly !== b.planOnly) return false
    return a.checkedInTime === b.checkedInTime && a.goals.every((g, i) => {
      const other = b.goals[i]!
      return g.valid === other.valid && g.correct === other.correct && g.supported === other.supported &&
        g.missed === other.missed && g.reproduced === other.reproduced && g.omitted === other.omitted &&
        g.roleCorrect === other.roleCorrect && (g.call !== undefined) === (other.call !== undefined)
    })
  })
  const range = transfer.withoutOne
  const gain = pairs.improved > pairs.regressed && pairs.goalDelta > 0 && (transfer.difference ?? 0) > 0 && transfer.goalDelta > 0
  const loss = pairs.improved < pairs.regressed && pairs.goalDelta < 0 && (transfer.difference ?? 0) < 0 && transfer.goalDelta < 0
  // A result reversing on one omitted cluster is mixed. A tie leaves the
  // direction unresolved. The descriptive interval never selects a winner.
  const reversed = range && ((gain && (range.min < 0 || range.minGoalDelta < 0)) ||
    (loss && (range.max > 0 || range.maxGoalDelta > 0)))
  const conclusion = sides.some(s => s.hard) ? 'hard-failure'
    : incomplete ? 'incomplete' : changedOnline ? 'inconclusive'
    : transfer.groups < batch.plan.minimumGroups ? 'insufficient' : mixed || reversed ? 'mixed'
    : gain && range && range.min > 0 && range.minGoalDelta > 0 ? 'improved'
    : loss && range && range.max < 0 && range.maxGoalDelta < 0 ? 'regressed'
    : sameQuality && sides[0]!.valid && cheaper ? 'lower-cost'
    : 'inconclusive'
  return { conclusion, clusters, sides, pairs, strata, tasks, attribution, transfer, changedOnline }
}
