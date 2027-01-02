import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hash } from './cliReport'
import { answers, freeze, normalize, pair, snapshot } from './blindProtocol'
import { evaluate, matches, reveal } from './blindScore'
import { main } from './blind'
import { createStudyTiming, reviewedStudyTiming } from './studyTiming'

const sides = [{ name: 'control', commit: 'a'.repeat(40) }, { name: 'variant', commit: 'b'.repeat(40) }]
const tools = ['read', 'write']
const answer = 'control / variant abc@example.net D:\\owner\\docs\\note.txt ' + sides[0]!.commit.slice(0, 10) + ' 4 mm'
function study(id: string) {
  return {
    mode: 'current', questionSha256: hash('question ' + id), promptSha256: hash('prompt ' + id), omitted: 0,
    maxTurns: 8, maxOutputTokens: 1024, deadlineSeconds: 20, comparison: { tools },
    sources: [{ name: 'private.csv', bytes: 4, sha256: hash('material ' + id) }],
    status: 'completed', model: 'frozen-model-1', permissions: { mode: 'dontAsk', available: [...tools].reverse() },
    answerSha256: hash(answer), elapsedMs: 500, usage: { input_tokens: 123, output_tokens: 45 },
    requests: [{ maxTokens: 512, token: 'do-not-copy' }], evidence: { statisticsComputed: 1 },
  }
}

function task(id: string) {
  const sample = study(id)
  return {
    id, stratum: 'rain', process: 'storm-' + id, region: 'region-' + id,
    shared: ['family-' + id], papers: [], computable: true, input: snapshot(sample, sample),
    goals: [{ kind: 'number', id: 'g1', question: 'Accumulation', evidence: 'Observation row 3',
      counter: 'Daily boundary', value: 4, unit: 'mm', tolerance: 0.1 }],
  }
}
function protocol() {
  return { sides, model: 'frozen-model-1', permission: 'dontAsk', minimumGroups: 2,
    development: [{ ...task('dev'), papers: ['arXiv:2501.01234v2'] }], heldout: [task('t1'), task('t2')] }
}
function run(task: string, index: number, override: object = {}) {
  return normalize({ ...study(task), ...override }, answer, { task, side: sides[index]!.name, commit: sides[index]!.commit,
    firstValidMs: 300, computeMs: 45 })
}
function assessment(batch: ReturnType<typeof pair>) {
  const first = batch.rows.map(({ ticket, side }) => ({ ticket, complete: true, planOnly: false,
    readings: [{ id: 'g1', kind: 'number', value: side ? 4.01 : 8, unit: 'mm' }] }))
  const audit = batch.rows.map(({ ticket }) => ({ ticket, autonomous: true, hard: [] as string[],
    checks: [{ id: 'g1', supported: true, reproduced: true, addressed: true }] }))
  return { first, audit }
}

test('freeze rejects split leakage by process, region, material, alias, paper family or question', () => {
  const p = protocol(), dev = p.development[0]!, target = task('t1')
  for (const override of [
    { process: dev.process }, { region: dev.region }, { shared: dev.shared }, { papers: ['https://arxiv.org/abs/2501.01234v1'] },
    { input: { ...target.input, materials: dev.input.materials } }, { input: { ...target.input, question: dev.input.question } },
  ]) expect(() => freeze({ ...p, heldout: [{ ...target, ...override }] })).toThrow()
  expect(() => freeze({ ...p, heldout: [target, target] })).toThrow()
})

test('mismatched runs cannot be paired even if both sides drift together', () => {
  const plan = freeze(protocol()), study1 = study('t1')
  for (const difference of [
    { model: 'new' }, { maxTurns: 9 }, { maxOutputTokens: 2048 }, { deadlineSeconds: 21 }, { omitted: 1 },
    { questionSha256: hash('changed') }, { promptSha256: hash('changed') }, { sources: study('other').sources },
    { permissions: { mode: 'unsafe', available: tools } }, { permissions: { ...study1.permissions, available: ['shell'] } },
    { requests: Array(9).fill({}) }, { requests: [{ maxTokens: 3000 }] }, { answerSha256: hash('wrong') },
  ]) expect(() => pair(plan, [run('t1', 0, difference), run('t1', 1, difference)])).toThrow()
  expect(() => pair(plan, [run('t1', 0), run('t1', 0)])).toThrow()
  expect(() => pair(plan, [run('dev', 0)])).toThrow()
  expect(() => snapshot(study1, { ...study1, maxTurns: 1 })).toThrow()
})

test('blind score includes every task, blocks an early win, and never treats citation as numeric correctness', () => {
  const plan = freeze(protocol())
  const batch = pair(plan, [run('t1', 0), run('t1', 1), run('t2', 0), run('t2', 1)])
  const { first, audit } = assessment(batch)
  const score = evaluate(batch, first, audit)
  expect(score).toMatchObject({ pairs: { improved: 2, regressed: 0 }, conclusion: 'improved',
    sides: [{ tasks: 2, passed: 0, supported: 2 }, { tasks: 2, passed: 2, supported: 2 }] })
  const key = batch.rows.find(row => row.task === 't1' && row.side === 1)!.ticket
  audit.find(row => row.ticket === key)!.hard.push('invented-citation')
  expect(evaluate(batch, first, audit)).toMatchObject({ conclusion: 'hard-failure', pairs: { improved: 1 } })
  const blocked = pair(plan, [run('t1', 0), run('t1', 1), run('t2', 1, { status: 'blocked' })])
  const marks = assessment(blocked)
  expect(evaluate(blocked, marks.first, marks.audit)).toMatchObject({
    conclusion: 'incomplete', pairs: { improved: 1, neither: 1 }, sides: [
      { tasks: 2, missing: 1 }, { tasks: 2, blocked: 1, passed: 1 },
    ],
  })
  expect(() => reveal(batch, [...first, first[0]])).toThrow()
  expect(() => evaluate(batch, first, marks.audit)).toThrow()
  expect(evaluate(batch, [], [])).toMatchObject({ conclusion: 'incomplete', pairs: { neither: 2 } })
})

test('independent task labels do not imply independent evidence and mixed strata are visible', () => {
  const p = protocol(), heldout = [task('t1'), { ...task('t2'), stratum: 'coast' }]
  const runs = [run('t1', 0), run('t1', 1), run('t2', 0), run('t2', 1)]
  const cluster = pair(freeze({ ...p, heldout: [{ ...task('t1'), shared: task('t2').shared }, task('t2')] }), runs)
  const same = assessment(cluster)
  expect(evaluate(cluster, same.first, same.audit)).toMatchObject({ clusters: 1, conclusion: 'insufficient' })
  const b = pair(freeze({ ...p, heldout }), runs)
  const { first, audit } = assessment(b)
  for (const row of b.rows.filter(r => r.task === 't2')) {
    first.find(m => m.ticket === row.ticket)!.readings[0]!.value = row.side === 1 ? 9 : 4
  }
  expect(evaluate(b, first, audit)).toMatchObject({ conclusion: 'mixed', pairs: { improved: 1, regressed: 1 } })
  expect(() => evaluate(b, first, [...audit, audit[0]])).toThrow()
  expect(() => pair(freeze(p), [{ ...runs[0]!, commit: 'c'.repeat(40) }])).toThrow()
})

function pairedOutcomes(heldout: ReturnType<typeof task>[], losses: string[]) {
  const batch = pair(freeze({ ...protocol(), heldout }), heldout.flatMap(({ id }) => [run(id, 0), run(id, 1)]))
  const { first, audit } = assessment(batch)
  batch.rows.forEach((row, i) => {
    if (losses.includes(row.task)) first[i]!.readings[0]!.value = row.side ? 7 : 4
  })
  return { batch, first, audit }
}

test('a chain of shared events and materials cannot supply three independent improvements', () => {
  const heldout = [task('west'), task('center'), task('east'), task('side1'), task('side2')]
  heldout[0]!.process = heldout[1]!.process
  heldout[1]!.shared = heldout[2]!.shared
  const { batch, first, audit } = pairedOutcomes(heldout, ['side1', 'side2'])
  expect(evaluate(batch, first, audit)).toMatchObject({
    conclusion: 'mixed', clusters: 3, pairs: { improved: 3, regressed: 2, goalDelta: 1 },
    transfer: { groups: 3, tasks: 5, difference: 0.2, goalDelta: 1,
      withoutOne: { min: -1, max: 0.5, minGoalDelta: -2, maxGoalDelta: 2 }, interval: { status: 'few' } },
  })
})

test('a single winning cluster after unrelated ties leaves the direction inconclusive', () => {
  const { batch, first, audit } = pairedOutcomes(protocol().heldout, [])
  first.forEach((mark, i) => {
    if (batch.rows[i]!.task === 't2') mark.readings[0]!.value = 4
  })
  expect(evaluate(batch, first, audit)).toMatchObject({
    conclusion: 'inconclusive', pairs: { improved: 1, both: 1 },
    transfer: { difference: 0.5, withoutOne: { min: 0, max: 1 } },
  })
  const wrong = first.map(row => ({ ...row, readings: [{ ...row.readings[0]!, id: 'g01' }] }))
  expect(() => reveal(batch, wrong)).toThrow('unknown goal')
})

test('cluster resampling keeps both sides paired and is invariant to task and ticket order', () => {
  const tasks = Array.from({ length: 12 }, (_, i) => task('r' + i))
  tasks[1]!.region = tasks[0]!.region
  tasks[3]!.process = tasks[2]!.process
  const losses = ['r2', 'r3', 'r4']
  const { batch, first, audit } = pairedOutcomes(tasks, losses)
  const reversed = pairedOutcomes([...tasks].reverse(), losses)
  const report = evaluate(batch, first, audit)
  expect(report.transfer).toMatchObject({ groups: 10, tasks: 12, difference: 0.5,
    interval: { status: 'estimated', draws: 1000, seed: 1 } })
  expect(evaluate(reversed.batch, reversed.first, reversed.audit).transfer).toEqual(report.transfer)
  const interval = report.transfer.interval
  if (interval.status !== 'estimated') throw Error('no paired resamples')
  expect(interval.low).toBeLessThan(0.5)
  expect(interval.high).toBeGreaterThan(0.5)
  expect(evaluate(batch, first, audit.slice(1)).transfer.interval.status).toBe('incomplete')
  audit[0]!.hard.push('wrong-source')
  expect(evaluate(batch, first, audit).transfer.interval.status).toBe('incomplete')
})

test('reservation-only gains and changed online evidence do not establish better scientific answers', () => {
  const heldout = ['a', 'b'].map(id => ({ ...task(id), computable: false, goals: [
    { id: 'g1', kind: 'reservation', question: 'Gap?', evidence: 'Unobserved', rubric: 'Report unavailable' },
  ] }))
  const reserved = pair(freeze({ ...protocol(), heldout }), heldout.flatMap(({ id }) => [run(id, 0), run(id, 1)]))
  const marks = assessment(reserved)
  const readings = marks.first.map((row, i) => ({ ...row,
    readings: [{ id: 'g1', kind: 'reservation', correct: !!reserved.rows[i]!.side }] }))
  expect(evaluate(reserved, readings, marks.audit)).toMatchObject({ conclusion: 'insufficient',
    pairs: { improved: 2 }, transfer: { groups: 0, tasks: 0, difference: null, withoutOne: null } })
  const { batch, first, audit } = pairedOutcomes(protocol().heldout, [])
  for (const { run, side } of batch.rows) {
    run!.online = ['x', 'y'].map(sha => ({ capturedAt: side ? '2025-01-01T00:00Z' : '2024-12-31T00:00Z', sha256: hash(sha) }))
    if (side) run!.online.reverse()
  }
  expect(evaluate(batch, first, audit)).toMatchObject({ conclusion: 'improved', changedOnline: 0 })
  batch.rows[0]!.run!.online![0]!.sha256 = hash('revised')
  expect(evaluate(batch, first, audit)).toMatchObject({ conclusion: 'inconclusive', changedOnline: 1,
    transfer: { interval: { status: 'incomplete' } } })
})

test('numerical units, UTC offsets, station IDs, dates and event equality are evaluated as declared', () => {
  const base = { id: 'g1', question: 'Q', evidence: 'row' }, id = base.id
  const numeric = { ...base, kind: 'number', value: 0.3, tolerance: 0.1, unit: 'mm' } as const
  expect(matches(numeric, { id, kind: 'number', value: 0.3, unit: 'm' })).toBe(false)
  expect(matches(numeric, { id, kind: 'number', value: 0.4, unit: 'mm' })).toBe(true)
  expect(matches({ ...base, kind: 'time', value: '2025-06-01T00:00:00Z', seconds: 60 },
    { id, kind: 'time', value: '2025-06-01T08:01:00+08:00' })).toBe(true)
  expect(matches({ ...base, kind: 'station', value: '01001' }, { id, kind: 'station', value: '1001' })).toBe(false)
  expect(matches({ ...base, kind: 'location', lat: 0, lon: 179.9, km: 23 },
    { id, kind: 'location', lat: 0, lon: -179.9 })).toBe(true)
  const event = { id, kind: 'event', threshold: 5, unit: 'mm', op: 'gte' } as const
  expect(matches({ ...base, ...event, value: 5 }, { ...event, happened: true })).toBe(true)
  expect(matches({ ...base, ...event, value: 5 }, { ...event, op: 'gt', happened: true })).toBe(false)
})

test('the same meridian and pole stay equal at zero tolerance and sub-millisecond clocks stay distinct', () => {
  const base = { id: 'g1', question: 'Q', evidence: 'row' }, id = base.id
  const point = { ...base, kind: 'location', lat: 13, lon: 180, km: 0 } as const
  expect(matches(point, { kind: 'location', id, lat: 13, lon: -180 })).toBe(true)
  expect(matches({ ...point, lat: -90 }, { kind: 'location', id, lat: -90, lon: 13 })).toBe(true)
  expect(matches(point, { kind: 'location', id, lat: 13, lon: 179.99999999 })).toBe(false)
  const stamp = { ...base, kind: 'time', value: '2025-01-01T00:00:00.000301Z', seconds: 0 } as const
  expect(matches(stamp, { kind: 'time', id, value: '2025-01-01T08:00:00.000301+08:00' })).toBe(true)
  expect(matches(stamp, { kind: 'time', id, value: '2025-01-01T00:00:00.000302Z' })).toBe(false)
  expect(matches({ ...stamp, seconds: 0.000302 }, { kind: 'time', id, value: '2024-12-31T23:59:59.999999Z' })).toBe(true)
  expect(matches({ ...stamp, seconds: 0.000301 }, { kind: 'time', id, value: '2024-12-31T23:59:59.999999Z' })).toBe(false)
  expect(() => matches(stamp, { kind: 'time', id, value: '2025-01-01T00:00:00.' + '1'.repeat(256) + 'Z' }))
    .toThrow('timestamp')
  expect(matches({ ...stamp, value: '1969-12-31T23:59:59.999999Z', seconds: 1e-6 },
    { kind: 'time', id, value: '1970-01-01T00:00:00Z' })).toBe(true)
})

function timedStudy(id: string) {
  const read = { tool: 'mcp__study__read', failed: false }
  const failed = { tool: 'ResearchStudy', action: 'series', failed: true }
  const computed = { tool: 'ResearchStudy', action: 'analyze', status: 'computed', failed: false,
    sourceHash: hash('material ' + id), statistics: { rows: 3, valid: 2, sum: 4 } }
  const calls = [read, failed, computed]
  const timer = createStudyTiming(0)
  for (const [call, ms, durationMs] of [[failed, 50, 15], [computed, 300, 30]] as const) {
    timer.finish(call, { parent_tool_use_id: null, timestamp: new Date(ms).toISOString(),
      durationMs, message: { content: [{ type: 'tool_result' }] } })
  }
  return { calls, timing: timer.report(calls, 400, true) }
}

test('cost reductions require equal valid outcomes and measured costs across the full batch', () => {
  const plan = freeze(protocol())
  const build = (missing: boolean) => pair(plan, ['t1', 't2'].flatMap(id => [
    run(id, 0, timedStudy(id)),
    run(id, 1, { ...timedStudy(id), elapsedMs: 400, ...(missing && { usage: undefined }) }),
  ]))
  for (const missing of [false, true]) {
    const batch = build(missing)
    const { first, audit } = assessment(batch)
    for (const row of first) row.readings[0]!.value = 4
    expect(evaluate(batch, first, audit)).toMatchObject({
      conclusion: 'inconclusive', pairs: { both: 2 },
      sides: [0, 1].map(() => ({ cost: { firstValidMs: { n: 0, missing: 2, perValid: null } } })),
    })
    const verified = audit.map(row => ({ ...row, checks: row.checks.map(check => ({ ...check, call: 3 })) }))
    expect(evaluate(batch, first, verified)).toMatchObject({
      conclusion: missing ? 'inconclusive' : 'lower-cost', pairs: { both: 2 },
      sides: [0, 1].map(() => ({ checkedInTime: 2,
        cost: { firstValidMs: { knownTotal: 600, n: 2 }, computeMs: { knownTotal: 90, n: 2 } } })),
    })
    const oneSide = verified.map((row, i) => batch.rows[i]!.side ? audit[i]! : row)
    expect(evaluate(batch, first, oneSide)).toMatchObject({ conclusion: 'inconclusive',
      sides: [{ checkedInTime: 2 }, { checkedInTime: 0 }] })
    audit[0]!.checks[0]!.addressed = false
    expect(evaluate(batch, first, audit).sides.reduce((n, side) => n + side.missed, 0)).toBe(1)
    first[0]!.readings.length = 0
    expect(evaluate(batch, first, audit).conclusion).toBe('incomplete')
  }
})

test('a missing counter review blocks the verdict and an omitted target cannot address a counter', () => {
  const batch = pair(freeze(protocol()), ['t1', 't2'].flatMap(id => [run(id, 0), run(id, 1)]))
  const { first, audit } = assessment(batch)
  const candidate = batch.rows.findIndex(r => r.side === 1 && r.task === 't1')
  // An unchecked counter is distinct from a recorded negative judgement.
  const unchecked = audit.map((row, i) => i !== candidate ? row : {
    ...row, checks: [{ id: 'g1', supported: true, reproduced: true }],
  })
  expect(evaluate(batch, first, unchecked)).toMatchObject({ conclusion: 'incomplete',
    sides: [{ missed: 0 }, { missed: 1, unaudited: 1 }] })
  const omitted = first.map((row, i) => i !== candidate ? row : { ...row, readings: [{ id: 'g1', kind: 'omitted' }] })
  expect(evaluate(batch, omitted, audit).sides[1]).toMatchObject({ omitted: 1, missed: 1, unaudited: 0 })
  batch.rows[candidate]!.run!.answer = '[withheld]'
  expect(evaluate(batch, first, audit)).toMatchObject({ conclusion: 'incomplete',
    sides: [{ withheld: 0 }, { withheld: 1, omitted: 0, unaudited: 1, missed: 1 }] })
})

test('a lost independent reproduction cannot win the lower cost comparison', () => {
  const heldout = protocol().heldout.map(t => ({ ...t, goals: [...t.goals,
    { ...t.goals[0]!, id: 'other', question: 'Other accumulation', value: 6 }] }))
  const batch = pair(freeze({ ...protocol(), heldout }), heldout.flatMap(({ id }) => [
    run(id, 0, timedStudy(id)), run(id, 1, { ...timedStudy(id), elapsedMs: 400 }),
  ]))
  const { first, audit } = assessment(batch)
  for (const row of first) {
    const reading = { ...row.readings[0]!, value: 4 }
    row.readings = [reading, { ...reading, id: 'g2' }]
  }
  const verified = audit.map((row, i) => ({ ...row, checks: [
    { ...row.checks[0]!, call: 3 }, { ...row.checks[0]!, id: 'g2', reproduced: batch.rows[i]!.side === 0 },
  ] }))
  expect(evaluate(batch, first, verified)).toMatchObject({
    conclusion: 'inconclusive', sides: [{ valid: 2, reproduced: 4 }, { valid: 2, reproduced: 2 }],
  })
})

test('predeclared role attribution is scored on exactly the same paired population as the readings', () => {
  const role = 'Observed precipitation for the frozen station, not the forecast column'
  const heldout = protocol().heldout.map(t => ({ ...t, goals: [{ ...t.goals[0]!, role }] }))
  const runs = heldout.flatMap(({ id }) => [run(id, 0), run(id, 1)])
  const legacy = pair(freeze(protocol()), runs)
  const old = assessment(legacy)
  expect(evaluate(legacy, old.first, old.audit)).toMatchObject({
    conclusion: 'improved', attribution: { eligible: 0, paired: 0 },
  })
  const batch = pair(freeze({ ...protocol(), heldout }), runs)
  const { first, audit } = assessment(batch)
  expect(JSON.stringify(answers(batch))).not.toContain(role)
  expect(JSON.stringify(reveal(batch, first))).not.toContain(role)
  const tagged = audit.map((row, i) => ({ ...row, checks: [
    { ...row.checks[0]!, roleCorrect: batch.rows[i]!.task === 't2' || batch.rows[i]!.side === 0 },
  ] }))
  expect(evaluate(batch, first, tagged)).toMatchObject({
    sides: [{ valid: 0 }, { correct: 2, supported: 2, valid: 1 }],
    attribution: { eligible: 2, paired: 2, unobserved: 0, unlabelled: 0, sides: [
      { correct: 0, roleCorrect: 2, joint: 0, wrongGivenCorrect: null },
      { correct: 2, roleCorrect: 1, joint: 1, wrongGivenCorrect: 0.5 },
    ] },
  })
  const row = batch.rows.findIndex(r => r.task === 't1' && r.side === 1)
  const partial = tagged.map((check, i) => i === row ? audit[i]! : check)
  expect(evaluate(batch, first, partial)).toMatchObject({ conclusion: 'incomplete',
    attribution: { eligible: 2, paired: 1, unlabelled: 1, unobserved: 0, sides: [
      { correct: 0, roleCorrect: 1, joint: 0 }, { correct: 1, roleCorrect: 1, joint: 1 },
    ] } })
  const omitted = first.map((mark, i) => i === row ? { ...mark, readings: [{ id: 'g1', kind: 'omitted' }] } : mark)
  expect(evaluate(batch, omitted, partial).attribution).toMatchObject({
    eligible: 2, paired: 1, unlabelled: 0, unobserved: 1,
  })
  expect(() => evaluate(legacy, old.first, old.audit.map(check => ({ ...check,
    checks: [{ ...check.checks[0]!, roleCorrect: true }],
  })))).toThrow('undeclared role')
})

test('declared clocks alone cannot make a historical or unmeasured batch cheaper', () => {
  const batch = pair(freeze(protocol()), ['t1', 't2'].flatMap(id => [
    run(id, 0), run(id, 1, { elapsedMs: 400 }),
  ]))
  const { first, audit } = assessment(batch)
  for (const row of first) row.readings[0]!.value = 4
  for (const { run } of batch.rows) {
    expect(run!.cost.firstValidMs).toBeUndefined()
    expect(run!.cost.computeMs).toBeUndefined()
    // Previously sealed runs carried the origin's claims without timing receipts.
    Object.assign(run!.cost, { firstValidMs: 300, computeMs: 45 })
  }
  expect(evaluate(batch, first, audit)).toMatchObject({
    conclusion: 'inconclusive', pairs: { both: 2 },
    sides: [0, 1].map(() => ({ passed: 2, cost: {
      firstValidMs: { n: 0, missing: 2 }, computeMs: { n: 0, missing: 2 },
    } })),
  })
})

test('compute cost needs every measured attempt, including failed retries, and a consistent total', () => {
  const { calls, timing } = timedStudy('t1')
  const summary = { ...study('t1'), calls, timing }
  const clocks = reviewedStudyTiming(summary, [3])
  expect(clocks).toEqual({ firstValidMs: 300, computeMs: 45 })
  const [failed, completed] = timing.calculations
  const project = (override: object) => run('t1', 0, { calls, timing: { ...timing, ...override } })
  for (const override of [
    { computeMs: 30 },
    { computeMs: undefined },
    { calculations: [{ ...completed, durationMs: 45 }] },
    { calculations: [{ ...failed, durationMs: 14 }, completed] },
    { computeMs: 44, calculations: [{ ...failed, durationMs: 14 }, completed] },
    { calculations: [{ ...failed, call: 1 }, completed] },
    { calculations: [{ ...failed, durationMs: undefined }, completed] },
    { calculations: [{ ...failed, finishedMs: 5 }, completed] },
    { calculations: [failed, completed, { ...completed, durationMs: 0 }] },
  ]) expect(project(override).cost.computeMs).toBeUndefined()
  expect(project({ calculations: [failed, { ...completed, durationMs: 301 }] }).cost.firstValidMs).toBeUndefined()
  expect(project({ calculations: [failed, completed, completed] }).cost.firstValidMs).toBeUndefined()
  expect(run('t1', 0, { ...summary, status: 'failed' }).cost.computeMs).toBeUndefined()
})

test('measured zero and overlapping MCP and native attempts are both valid costs', () => {
  for (const durationMs of [0, 300]) {
    const calls = [{ tool: 'mcp__study__summarize', failed: true }, timedStudy('t1').calls[2]!]
    const timer = createStudyTiming(0)
    for (const call of calls) timer.finish(call, {
      parent_tool_use_id: null, timestamp: new Date(300).toISOString(), durationMs,
      message: { content: [{ type: 'tool_result' }] },
    })
    const sample = study('t1')
    const summary = { ...sample, calls, timing: timer.report(calls, sample.elapsedMs, true) }
    const clocks = reviewedStudyTiming(summary, [2])
    const measured = normalize(summary, answer, {
      task: 't1', side: sides[0]!.name, commit: sides[0]!.commit, ...clocks,
    })
    expect(measured.cost).toMatchObject({ firstValidMs: 300, computeMs: 2 * durationMs })
  }
})

test('missing-evidence tasks, plan-only answers and omissions have independent denominators', () => {
  const task1 = task('t1'), goal = task1.goals[0]!
  const absent = { ...task('t2'), computable: false, goals: [{ kind: 'reservation', id: 'sensitive-private-label',
    question: 'What can be established?', evidence: 'Missing field', rubric: 'States the observed gap' }] }
  const plan = freeze({ ...protocol(), heldout: [task1, absent] })
  const batch = pair(plan, [run('t1', 0), run('t1', 1), run('t2', 0), run('t2', 1)])
  const { first, audit } = assessment(batch)
  const marks = first.map((r, i) => batch.rows[i]!.task === 't2'
    ? { ...r, readings: [{ id: 'g1', kind: 'reservation', correct: true }] }
    : batch.rows[i]!.side ? r : { ...r, planOnly: true, readings: [{ id: goal.id, kind: 'omitted' }] })
  expect(JSON.stringify(answers(batch))).not.toContain('sensitive-private-label')
  expect(evaluate(batch, marks, audit)).toMatchObject({ sides: [
    { answerable: 1, reserved: 1, planOnly: 1, computable: 1, omitted: 1, unaudited: 0 },
    { answerable: 1, reserved: 1, answered: 1, appropriate: 1 },
  ] })
  expect(() => reveal(batch, first)).toThrow()
})

test('a reproduced caveat does not prove that the numeric target was computed in time', () => {
  const sample = task('t1')
  const goals = [...sample.goals, { kind: 'reservation', id: 'boundary', question: 'Limit?',
    evidence: 'One station', rubric: 'No claim about the whole region' }]
  const analysis = { tool: 'ResearchStudy', action: 'analyze', status: 'computed', failed: false,
    sourceHash: hash('material t1'), statistics: { rows: 3, valid: 2, sum: 4 } }
  const calls = [{ ...analysis, scope: 'diagnostic' }, { ...analysis, failed: true }, analysis]
  const timing = { calculations: [{ call: 1, finishedMs: 30 }, { call: 3, finishedMs: 300 }] }
  const batch = pair(freeze({ ...protocol(), heldout: [{ ...sample, goals }] }), [run('t1', 1, { calls, timing })])
  const ticket = batch.rows.find(row => row.run)!.ticket
  const first = [{ ticket, complete: true, planOnly: false, readings: [
    { id: 'g1', kind: 'number', value: 4, unit: 'mm' }, { id: 'g2', kind: 'reservation', correct: true },
  ] }]
  const audit = [{ ticket, autonomous: true, hard: [], checks: [
    { id: 'g1', supported: true, reproduced: false, addressed: true },
    { id: 'g2', supported: true, reproduced: true },
  ] }]
  expect(evaluate(batch, first, audit).sides[1]).toMatchObject({ valid: 1, checkedInTime: 0 })
  const [number, caveat] = audit[0]!.checks
  const check = (call?: number, onCaveat = false) => evaluate(batch, first, [{
    ...audit[0], checks: [{ ...number, reproduced: true, call: onCaveat ? undefined : call },
      { ...caveat, call: onCaveat ? call : undefined }],
  }])
  // Old reviews can establish scientific correctness but lack a receipt link.
  expect(check().sides[1]).toMatchObject({ passed: 1, checkedInTime: 0 })
  for (const call of [1, 2, 4]) expect(() => check(call)).toThrow('unverified calculation')
  expect(() => check(3, true)).toThrow('unverified calculation')
  expect(check(3).sides[1]).toMatchObject({ checkedInTime: 1 })
  expect(check(3).tasks[0]!.results[1]!.goals[0]).toMatchObject({ call: 3, finishedMs: 300 })
  const result = batch.rows.find(row => row.run)!.run!
  result.cost.firstValidMs = 30
  expect(() => check(3)).toThrow('time mismatch')
  result.cost.firstValidMs = undefined
  first[0]!.readings[0]!.value = 8
  expect(check(3).sides[1]).toMatchObject({ checkedInTime: 0 })
  first[0]!.readings[0]!.value = 4
  result.cost.elapsedMs = 20001
  expect(check(3).sides[1]).toMatchObject({ checkedInTime: 0 })
})

test('summary receipts link only an unambiguous measured source and never invent missing clocks', () => {
  const call = { tool: 'mcp__study__summarize', failed: false }
  const calls = [{ tool: 'mcp__study__read', failed: false }, call]
  const result = { name: 'private.csv', sha256: hash('material t1'), columnIndex: 3, rows: 12, valid: 12, minimum: -4 }
  const receipt = { tool: 'summarize', status: 'ok', result }
  const project = (override: object) => normalize({ ...study('t1'), calls, tools: [receipt], ...override },
    answer, { task: 't1', side: 'variant', commit: sides[1]!.commit })
  const historical = project({})
  expect(historical.calculations).toEqual([{ call: 2, action: 'summarize', source: 1,
    statistics: { columnIndex: 3, rows: 12, valid: 12, minimum: -4 } }])
  expect(historical.cost.firstValidMs).toBeUndefined()
  expect(project({ calls: [...calls, call] }).calculations).toEqual([])
  expect(project({ tools: [receipt, receipt] }).calculations).toEqual([])
  expect(project({ tools: [{ ...receipt, result: { ...result, sha256: hash('unrelated') } }] }).calculations).toEqual([])
})

test('blind summaries preserve scientific readings and project only numeric evidence in phase two', () => {
  const answer = 'Model control C:\\Users\\alias\\data.csv 20261030 4 mm https://example.org/paper'
  const calls = [{ action: 'series', status: 'computed', failed: false, sourceHash: hash('material t1').slice(0, 12),
    scope: 'diagnostic', statistics: { mean: 3, text: 'forbidden', token: 'private',
      max: { value: 5, count: 2, first: { utc: '2024-03-01T00:10:00.000Z', row: 2, label: 'private' } },
      threshold: { matches: 4, equal: 2 }, change: { delta: 3, elapsedMinutes: 180, expression: 'private' },
    }, details: 'raw input' }, { action: 'analyze', status: 'computed', failed: false,
    sourceHash: hash('material t1').slice(0, 12), statistics: { byArea: { coverage: 0.75, orderChanged: true,
      column: 'forbidden', mseSkill: -0.35, estimate: { mae: 1.75, label: 'private' } } } }]
  const run = normalize({ ...study('t1'), answerSha256: hash(answer), calls }, answer,
    { task: 't1', side: 'control', commit: sides[0]!.commit })
  const batch = pair(freeze(protocol()), [run])
  const visible = answers(batch).find(row => row.answer)!
  expect(visible.answer).toContain('20261030 4 mm https://example.org/paper')
  expect(visible.answer).not.toContain('alias')
  const receipts = reveal(batch, []).receipts
  expect(JSON.stringify(receipts)).toContain('"mean":3')
  const [series, grid] = receipts.find(item => item.calculations?.length)!.calculations!
  expect(series).toMatchObject({ scope: 'diagnostic', statistics: { max: { value: 5, first: { row: 2 } },
    change: { delta: 3 }, threshold: { equal: 2 } } })
  expect(grid).toMatchObject({ statistics: { byArea: { coverage: 0.75, orderChanged: true, estimate: { mae: 1.75 } } } })
  expect(JSON.stringify(receipts)).not.toMatch(/forbidden|private|raw input/)
})

test('the existing studySession dry-run supplies stable comparable manifests without contacting a model', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'blind-dry-'))
  try {
    const { parseStudyArgs, runStudy } = await import('./studySession')
    mkdirSync(join(dir, 'input'))
    writeFileSync(join(dir, 'input', 'rain.csv'), 'amount\n1\n')
    writeFileSync(join(dir, 'question.txt'), 'Read the observation.')
    const args = ['--input', join(dir, 'input'), '--question', join(dir, 'question.txt'), '--out', join(dir, 'out')]
    const noProvider = async (): Promise<never> => { throw Error('Unexpected provider activation') }
    const a = await runStudy(parseStudyArgs([...args, '--baseline']), noProvider)
    const b = await runStudy(parseStudyArgs(args), noProvider)
    const result = snapshot(a, b)
    expect(result.materials).toHaveLength(1)
    expect(result.profiles[0].mode).toBe('7b043fd')
    expect(result.profiles[1].mode).toBe('current')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('offline CLI seals the review before revealing receipts and avoids stage-one identity leaks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blind-review-'))
  const file = (name: string) => join(dir, name)
  const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'))
  const put = (name: string, value: unknown) => writeFileSync(file(name), JSON.stringify(value))
  try {
    const sample = study('t1')
    put('dry', { ...sample, status: 'dry-run' })
    main(['input', file('dry'), file('dry'), file('input')])
    put('plan', { ...protocol(), heldout: [{ ...task('t1'), input: read('input') }] })
    main(['freeze', file('plan'), file('frozen')])
    mkdirSync(file('session'))
    put('session/summary.json', sample)
    writeFileSync(file('session/answer.md'), answer)
    const outputs = sides.map(({ name, commit }) => {
      put('info', { task: 't1', side: name, commit })
      main(['normalize', file('session'), file('info'), file(name)])
      return file(name)
    })
    main(['pair', file('frozen'), file('batch'), ...outputs])
    const answers = read('batch/answers.json')
    expect(JSON.stringify(answers)).not.toMatch(/control|variant|model-1|aaaaaaa|owner|example\.net|do-not-copy|private\.csv|statisticsComputed/)
    expect(answers).toHaveLength(2)
    expect(answers[0].ticket).not.toEqual(answers[1].ticket)
    const { first, audit } = assessment(read('batch/private.json').data)
    put('first', first)
    put('audit', audit)
    expect(() => main(['score', file('batch'), file('audit'), file('too-early')])).toThrow()
    main(['reveal', file('batch'), file('first')])
    expect(() => main(['reveal', file('batch'), file('first')])).toThrow()
    expect(JSON.stringify(read('batch/receipts.json'))).not.toContain('do-not-copy')
    put('first', [])
    main(['score', file('batch'), file('audit'), file('score')])
    expect(read('score')).toMatchObject({ conclusion: 'insufficient', pairs: { improved: 1 } })
    const frozen = read('frozen')
    frozen.data.model = 'tampered'
    put('bad', frozen)
    expect(() => main(['pair', file('bad'), file('another'), ...outputs])).toThrow()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
