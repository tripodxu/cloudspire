import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { collectStudyReceipts } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const dataset = '/local/inputs.csv'
const program = '/local/analyze.py'
const open = { id: 'a', verdict: 'inconclusive', claim: 'Signal unclear.', limitation: 'No independent comparison.' }
const blocked = { ...open, verdict: 'blocked', limitation: 'A second period is missing.' }

function session(ids = ['a'], matchFields = false, metric?: string) {
  const messages: unknown[] = [{ type: 'user', uuid: 'request', message: { content: 'Assess the evidence.' } }]
  const rows = messages as Message[]
  function record(name: string, input: object, content: string, toolUseResult: object) {
    const id = String(rows.length)
    messages.push({ type: 'assistant', uuid: 'a' + id, message: { content: [{ type: 'tool_use', name, input, id }] } },
      { type: 'user', uuid: 'r' + id, sourceToolAssistantUUID: 'a' + id, toolUseResult,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })
  }
  function run(input: object) {
    const reply = runStudyAction(studyInput.parse(input), rows)
    record('ResearchStudy', input, JSON.stringify(reply), reply)
    return reply
  }
  const last = () => collectStudyReceipts(rows).receipts.at(-1)!.id
  function read(filePath: string, content: string) {
    const lines = content.split('\n')
    const file = { filePath, content, startLine: 1, numLines: lines.length, totalLines: lines.length }
    record('Read', { file_path: filePath }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'), { type: 'text', file })
    return last()
  }
  function command(stdout = 'private output: score 23', command = 'python3 ' + program) {
    record('Bash', { command }, stdout, { stdout, stderr: '', interrupted: false })
    return last()
  }
  const score = (data = '1,2\n4,7') => run({ action: 'analyze', source: read(dataset, 'private,estimate\n' + data),
    objective: 'a', columns: { reference: 'private', estimate: 'estimate' } })
  const review = (...assessments: object[]) => run({ action: 'review', assessments })
  run({ action: 'plan', purpose: 'analysis', objectives: ids.map(id => ({
    id, question: 'How large is the discrepancy?', test: 'Compare measurements.', alternative: 'Sampling noise.', matchFields,
    ...(metric && { criterion: { metric, op: 'lt', value: 3 } }),
  })) })
  return { read, command, score, review, run, record, rows }
}

test('a returned calculation link passes review without a quote and cannot survive a changed source', () => {
  const s = session()
  const data = 'when,q\n2024-07-01T00:00Z,1.25\n2024-07-01T01:00Z,-0.5'
  const series = { time: 'when', value: 'q', stamp: 'instant', stepMinutes: 60,
    change: { from: '2024-07-01T00:00Z', to: '2024-07-01T01:00Z' } }
  const result = s.run({ action: 'series', objective: 'a', source: s.read(dataset, data), series })
  expect(result.status).toBe('computed')
  expect(result.basisOptions).toEqual([{ id: result.id, metric: 'change.delta' }])
  const basis = (result.basisOptions as object[])[0]!
  expect(s.review({ ...open, basis })).toMatchObject({ status: 'partial', assessments: [
    { id: 'a', links: [{ via: 'calculation', metric: 'change.delta', value: -1.75 }] },
  ] })
  const revised = s.run({ action: 'series', objective: 'a', source: s.read(dataset, data.replace('-0.5', '2')), series })
  expect(revised.basisOptions).toEqual([{ id: revised.id, metric: 'change.delta' }])
  expect(revised.id).not.toBe(result.id)
  expect(s.review({ ...open, basis }).status).toBe('revise')
  expect(s.review({ ...open, basis: { ...basis, id: revised.id, value: -1.75 } }).status).toBe('revise')
})

test('a missing endpoint or a declared metric missing from the calculation cannot be filled with an unrelated outcome', () => {
  const s = session()
  const source = s.read(dataset, 'when,q\n2024-07-01T00:00Z,0\n2024-07-01T01:00Z,0')
  const series = { time: 'when', value: 'q', stamp: 'instant', stepMinutes: 60 }
  const query = (extra: object) => s.run({ action: 'series', objective: 'a', source, series: { ...series, ...extra } })
  const missing = query({ change: { from: '2024-07-01T00:00Z', to: '2024-07-01T02:00Z' } })
  expect(missing.status).toBe('computed')
  expect(missing).not.toHaveProperty('basisOptions')
  const zero = query({ threshold: { op: 'gt', value: 10 } })
  expect(zero.basisOptions).toContainEqual({ id: zero.id, metric: 'threshold.matches' })
  const other = session(['a'], false, 'paired.rmse')
  const first = other.score()
  expect(first.basisOptions).toEqual([{ id: first.id, metric: 'paired.rmse' }])
  const different = other.run({ action: 'series', objective: 'a', series,
    source: other.read('/local/other.csv', 'when,q\n2024-07-01T00:00Z,0\n2024-07-01T01:00Z,0') })
  expect(different.status).toBe('computed')
  expect(different).not.toHaveProperty('basisOptions')
})

test('one missing score gets one objective-specific repair and the caller can keep a qualified finding', () => {
  const s = session(['a', 'b'])
  const score = s.score()
  const b = { ...blocked, id: 'b' }
  const gap = s.review(open, b)
  // Older Bun can replace the stored metrics array with the asymmetric matcher.
  expect(structuredClone(gap)).toMatchObject({ status: 'revise', blocked: 1, issues: [{ objective: 'a', code: 'unlinked' }],
    repair: { keep: ['b'], replace: ['a'] },
    repairs: [{ objective: 'a', calculations: [{ id: score.id, metrics: expect.arrayContaining(['paired.mae']) }] }] })
  expect(JSON.stringify(gap)).not.toMatch(/private|inputs\.csv|Signal unclear|1,2/u)
  const resume = (gap.repair as { id: string }).id
  const fixed = s.run({ action: 'review', resume, assessments: [{ ...open, basis: { id: score.id, metric: 'paired.mae' } }] })
  expect(fixed).toMatchObject({ status: 'partial', assessments: [
    { id: 'a', verdict: 'inconclusive', links: [{ via: 'calculation', value: 2 }] },
    { id: 'b', verdict: 'blocked', links: [] },
  ] })
})

test('calculation receipts identify their objective even when two goals use the same input; legacy records still replay', () => {
  const s = session(['a', 'b'])
  const content = 'clock,actual,model\n2026-07-16T04:00Z,7,9\n2026-07-16T05:00Z,10,12'
  const source = s.read(dataset, content)
  const pairs = s.run({ action: 'analyze', objective: 'a', source, columns: { reference: 'actual', estimate: 'model' } })
  const times = s.run({ action: 'series', objective: 'b', source, series: {
    time: 'clock', value: 'model', stamp: 'instant', stepMinutes: 60,
  } })
  expect(pairs).toMatchObject({ objective: 'a', status: 'computed' })
  expect(times).toMatchObject({ objective: 'b', status: 'computed', sourceHash: pairs.sourceHash })
  const review = () => s.review({ ...open, basis: { id: pairs.id, metric: 'paired.mae' } },
    { ...open, id: 'b', basis: { id: times.id, metric: 'max.value' } })
  // Replay the same messages as an older receipt, then a contradictory one.
  const end = s.rows.length
  function replay(change: (result: Record<string, unknown>) => void) {
    s.rows.length = end
    const last = s.rows.at(-1)!
    if (last.type !== 'user' || !Array.isArray(last.message.content)) throw Error('Missing receipt')
    const block = last.message.content[0]!
    if (block.type !== 'tool_result') throw Error('Missing tool result')
    change(times)
    block.content = JSON.stringify(times)
    return review()
  }
  expect(review().status).toBe('partial')
  expect(replay(row => { delete row.objective }).status).toBe('partial')
  expect(replay(row => { row.objective = 'a' }).status).toBe('revise')
})

test('one verified measurement survives a dependent comparison as a qualified finding without restating numbers', () => {
  const s = session()
  const source = s.read(dataset, 'clock,signal\n2025-05-03T02:00Z,4\n2025-05-03T03:00Z,6')
  const { id } = s.run({ action: 'series', objective: 'a', source, series: {
    time: 'clock', value: 'signal', stamp: 'instant', stepMinutes: 60, at: ['2025-05-03T02:00Z', '2025-05-03T03:00Z'],
  } })
  const point = (utc: string, value: number) => ({ id, observation: { column: 'signal', utc, value } })
  const first = point('2025-05-03T02:00Z', 4), second = point('2025-05-03T03:00Z', 6)
  const ticket = s.review({ ...open, verdict: 'supported', basis: first, check: second })
  expect(ticket).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }],
    repair: { keep: [], replace: ['a'], reuse: [{ id: 'a', link: 'basis' }] } })
  expect(JSON.stringify(ticket.repair)).not.toMatch(/2025|signal|"value"|Signal unclear/)
  const change = { action: 'review', resume: (ticket.repair as { id: string }).id, assessments: [{ ...open, reuse: 'basis' }] }
  expect(s.run(change)).toMatchObject({ status: 'partial', assessments: [{ verdict: 'inconclusive',
    links: [{ via: 'observation', id, row: 1, value: 4 }] }] })
  expect(s.run(change)).toMatchObject({ status: 'revise', restart: { reason: 'resume' } })
})

test('a retained measurement is rechecked, never decisive and never a replacement for new evidence', () => {
  for (const mode of ['valid', 'missing', 'decisive', 'repeat', 'side', 'changed', 'wrong', 'foreign']) {
    const s = session(mode === 'foreign' ? ['a', 'b'] : ['a'])
    const score = s.score()
    const basis = { id: score.id, metric: 'paired.mae', value: mode === 'wrong' ? 99 : 2 }
    const check = { id: score.id, metric: 'paired.rmse' }
    const rejected = { ...open, verdict: 'refuted', basis, check }
    const failure = mode === 'foreign' ? s.review(open, { ...rejected, id: 'b' }) : s.review(rejected)
    const ticket = failure.repair as { id: string, reuse?: unknown } | undefined
    if (mode === 'wrong' || mode === 'foreign') {
      expect(ticket?.reuse).toBeUndefined()
      continue
    }
    expect(ticket?.reuse).toEqual([{ id: 'a', link: 'basis' }])
    if (mode === 'changed') s.read(dataset, 'private,estimate\n1,2\n4,9')
    const patch = { ...open, reuse: mode === 'side' ? 'check' : 'basis',
      ...(mode === 'missing' && { limitation: undefined }),
      ...(mode === 'decisive' && { verdict: 'supported' }),
      ...(mode === 'repeat' && { check }) }
    const fixed = s.run({ action: 'review', resume: ticket!.id, assessments: [patch] })
    if (mode === 'valid') {
      expect(fixed).toMatchObject({ status: 'partial', assessments: [{ links: [{ via: 'calculation', metric: 'paired.mae', value: 2 }] }] })
    } else expect(fixed.status).toBe('revise')
  }
})

test('a failed cross-check can keep a verified metric for the right objective without asserting independence', () => {
  const s = session(['a', 'b'])
  const score = s.score()
  const metric = { id: score.id, metric: 'paired.mae' }
  const same = { ...metric, metric: 'paired.rmse' }
  const review = s.review({ ...open, verdict: 'supported', basis: metric, check: same }, { ...blocked, id: 'b' })
  expect(review).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }],
    repair: { keep: ['b'], replace: ['a'] }, repairs: [{ objective: 'a', checkedMetric: metric }] })
  expect(review.next).toMatch(/inconclusive.*limitation.*omit check/i)
  expect(JSON.stringify(review.repairs)).not.toMatch(/private|Signal unclear|"value"|inputs\.csv/)
  const ticket = (review.repair as { id: string }).id
  const basis = (review.repairs as { checkedMetric: typeof metric }[])[0]!.checkedMetric
  expect(s.run({ action: 'review', resume: ticket, assessments: [{ ...open, basis }] }))
    .toMatchObject({ status: 'partial', assessments: [
      { id: 'a', verdict: 'inconclusive', links: [{ metric: 'paired.mae', value: 2 }] },
      { id: 'b', verdict: 'blocked', links: [] },
    ] })
})

test('repair advice never recycles a wrong value, stale score or metric from a different objective', () => {
  const s = session(['a', 'b'])
  const score = s.score()
  const metric = { id: score.id, metric: 'paired.mae' }
  const other = { ...open, id: 'b' }
  for (const response of [
    s.review({ ...open, verdict: 'supported', basis: { ...metric, value: 999 } }, other),
    s.review(blocked, { ...other, verdict: 'supported', basis: metric }),
  ]) {
    expect(response.status).toBe('revise')
    expect(JSON.stringify(response)).not.toContain('checkedMetric')
  }
  s.read(dataset, 'private,estimate\n3,8\n5,9')
  const stale = s.review({ ...open, verdict: 'supported', basis: metric }, other)
  expect(stale.status).toBe('revise')
  expect(JSON.stringify(stale)).not.toContain('checkedMetric')
})

test('an omitted calculation can be declined honestly, but a corrected input has its own evidence', () => {
  const s = session()
  const old = s.score()
  expect(s.review(blocked).status).toBe('revise')
  s.run({ action: 'inspect' })
  expect(s.review(blocked)).toMatchObject({ status: 'partial', blocked: 1,
    assessments: [{ links: [] }], next: expect.stringMatching(/stop.*repeat|do not resubmit/iu) })
  expect(s.review({ ...open, limitation: 'The timing is wrong for this question.' })).toMatchObject({ status: 'partial' })
  s.read(dataset, 'private,estimate\n1,2\n4,9')
  expect(s.review(blocked)).toMatchObject({ status: 'partial' })
  const fresh = s.score('1,2\n4,9')
  const next = s.review(open)
  expect(next).toMatchObject({ status: 'revise', repairs: [{ calculations: [{ id: fresh.id }] }] })
  expect(JSON.stringify(next)).not.toContain(String(old.id))
})

test('a raw diagnostic stays a diagnostic and is offered without disclosing the cells', () => {
  const s = session(['a'], true)
  const source = s.read(dataset, 'clock,x,y\n2024-03-02T11:00Z,5,9\n2024-03-02T12:00Z,7,2')
  const point = s.run({ action: 'series', objective: 'a', source, series: {
    time: 'clock', stamp: 'instant', stepMinutes: 60, value: 'x', at: ['2024-03-02T11:00Z'],
    combine: { column: 'y', operation: 'difference' },
  } })
  const basis = { id: point.id, metric: 'combined.value' }
  const gap = s.review(open)
  expect(gap).toMatchObject({ status: 'revise', repairs: [{ calculations: [], diagnostics: [{ link: basis }] }] })
  expect(JSON.stringify(gap)).not.toMatch(/clock|2024-03|5,9/u)
  expect(s.review({ ...open, basis })).toMatchObject({ status: 'partial', assessments: [{ links: [{ scope: 'diagnostic' }] }] })
})

test('unregistered checked programs are leads only, while a recorded trial is scoped to its objective', () => {
  const s = session(['a', 'b'])
  const b = { ...open, id: 'b' }
  const programRead = s.read(program, 'from local import verify\nverify()')
  const id = s.command()
  const first = s.review(open, b)
  expect(first).toMatchObject({ status: 'partial', unregisteredRuns: [{ id, programRead }],
    next: expect.stringContaining('trial') })
  expect(JSON.stringify(first)).not.toMatch(/private|analyze\.py/u)
  expect(s.run({ action: 'inspect' })).toMatchObject({ unregisteredRuns: [{ id, programRead }] })
  expect(s.run({ action: 'inspect', offset: 32 })).not.toHaveProperty('unregisteredRuns')
  expect(s.run({ action: 'trial', objective: 'a', source: id, step: 'control' })).toMatchObject({ status: 'recorded' })
  const gap = s.review(open, b)
  expect(gap).toMatchObject({ status: 'revise', repairs: [{ objective: 'a', runs: [{ id, programRead }] }],
    next: expect.stringContaining('quote') })
  expect(gap).not.toHaveProperty('unregisteredRuns')
  expect(JSON.stringify(gap)).not.toContain('private output')
  expect(s.review({ ...open, basis: { id, quote: 'private output: score 23' } }, b))
    .toMatchObject({ status: 'partial', assessments: [{ links: [{ via: 'program' }] }, { links: [] }] })
  s.read(program, 'from local import revise\nrevise()')
  expect(s.review(open, b)).toMatchObject({ status: 'partial' })
  expect(s.run({ action: 'inspect' })).not.toHaveProperty('unregisteredRuns')
})

test('plain shell output is not a verified run and repeated empty reviews do not advance the study', () => {
  const s = session()
  s.command('private output: score 23', 'echo private')
  const first = s.review(open)
  expect(first).toMatchObject({ status: 'partial', assessments: [{ links: [] }] })
  expect(first).not.toHaveProperty('unregisteredRuns')
  const duplicate = s.review(open)
  expect(duplicate).toMatchObject({ status: 'partial', next: expect.stringMatching(/stop.*repeat|do not resubmit/iu) })
  expect(JSON.stringify(duplicate)).not.toContain('private')
})

test('an accepted legacy partial already declined the old calculation, even with reordered JSON fields', () => {
  const s = session()
  s.score()
  const prior = { action: 'review', status: 'partial', blocked: 0, readBack: 0,
    assessments: [{ id: 'a', verdict: 'inconclusive', links: [] }] }
  s.record('ResearchStudy', { action: 'review', assessments: [{ limitation: open.limitation, claim: open.claim,
    verdict: open.verdict, id: open.id }] }, JSON.stringify(prior), prior)
  expect(s.review(open)).toMatchObject({ status: 'partial', next: expect.stringContaining('Do not resubmit') })
})

test('a qualified review cannot silently transfer a recorded program to another objective', () => {
  const s = session(['a', 'b'])
  s.read(program, 'from local import verify\nverify()')
  const quote = 'private output: score 23'
  const id = s.command(quote)
  s.run({ action: 'trial', objective: 'a', source: id, step: 'control' })
  const result = s.review({ ...open, basis: { id, quote } }, { ...open, id: 'b', basis: { id, quote } })
  expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'objective', objective: 'b', link: 'basis' }] })
  expect(JSON.stringify(result)).not.toContain(quote)
})
