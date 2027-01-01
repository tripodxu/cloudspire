import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hash } from './cliReport'
import { answers, freeze, normalize, pair, snapshot } from './blindProtocol'
import { evaluate, matches, reveal } from './blindScore'
import { main } from './blind'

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

test('cost reductions require equal valid outcomes and measured costs across the full batch', () => {
  const plan = freeze(protocol())
  const build = (unknown: boolean) => pair(plan, ['t1', 't2'].flatMap(id => [run(id, 0),
    run(id, 1, { elapsedMs: 400, ...(unknown && { usage: undefined }) })]))
  for (const missing of [false, true]) {
    const batch = build(missing)
    const { first, audit } = assessment(batch)
    for (const row of first) row.readings[0]!.value = 4
    expect(evaluate(batch, first, audit)).toMatchObject({
      conclusion: missing ? 'inconclusive' : 'lower-cost', pairs: { both: 2 },
    })
    audit[0]!.checks[0]!.addressed = false
    expect(evaluate(batch, first, audit).sides.reduce((n, side) => n + side.missed, 0)).toBe(1)
    first[0]!.readings.length = 0
    expect(evaluate(batch, first, audit).conclusion).toBe('incomplete')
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
