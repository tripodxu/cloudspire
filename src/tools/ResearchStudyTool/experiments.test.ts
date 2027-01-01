import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { collectStudyReceipts } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const table = '/data/surface.csv'
const script = '/work/score.py'

function experiment(reference: string, estimate: string, data: string, metric: string) {
  const messages: unknown[] = [{ uuid: 'human', type: 'user', message: { content: 'Check forecast errors.' } }]
  const rows = messages as Message[]
  function record(name: string, input: object, content: string, toolUseResult: object) {
    const id = String(messages.length)
    messages.push({ uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })
  }
  function run(input: object) {
    const result = runStudyAction(studyInput.parse(input), rows)
    record('ResearchStudy', input, JSON.stringify(result), result)
    return result
  }
  function read(filePath: string, content: string) {
    const lines = content.split('\n')
    record('Read', { file_path: filePath }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'),
      { type: 'text', file: { filePath, content, startLine: 1, numLines: lines.length, totalLines: lines.length } })
    return collectStudyReceipts(rows).receipts.at(-1)!.id
  }
  const write = (content: string) => record('Write', { file_path: script, content }, 'Saved program',
    { type: 'update', filePath: script, content })
  run({ action: 'plan', purpose: 'analysis', objectives: [
    { id: 'a', question: 'How large are the errors?', test: 'Compare paired values', alternative: 'Sampling bias' },
  ] })
  const source = read(table, [reference + ',' + estimate, data].join('\n'))
  const score = run({ action: 'analyze', objective: 'a', source, columns: { reference, estimate } })
  const reproduce = { id: score.id, metric }
  function command(value: number, invocation = 'python3 ' + script + ' ' + table, sourceHash = score.sourceHash) {
    const stdout = JSON.stringify({ sourceHash, metric, value })
    record('Bash', { command: invocation }, stdout, { interrupted: false, stdout, stderr: '' })
    return { id: collectStudyReceipts(rows).receipts.at(-1)!.id, quote: stdout }
  }
  function attempt(file: string, calculation: Record<string, unknown>, value: number, label: string,
    step: 'control' | 'sensitivity' | 'replication', parent?: string) {
    expect(calculation.status).toBe('computed')
    const source = command(value, 'python3 ' + script + ' ' + file + ' --variant ' + label, calculation.sourceHash).id
    const reply = run({ action: 'trial', objective: 'a', source, step,
      ...(parent && { parent, change: 'Test ' + label }), reproduce: { id: calculation.id, metric } })
    return { source, reply }
  }
  const control = (source: string) => run({ action: 'trial', objective: 'a', source, step: 'control', reproduce })
  const repair = (source: string, parent: string) => run({ action: 'trial', objective: 'a', source, step: 'repair',
    parent, change: 'Correct the error formula in the program.' })
  const inspect = () => run({ action: 'inspect' })
  const review = (basis: object, check?: object) => run({ action: 'review', assessments: [
    { id: 'a', claim: 'Observed forecast errors.', verdict: check ? 'supported' : 'inconclusive',
      basis, check, limitation: 'Check another sample.' },
  ] })
  return { rows, read, write, command, control, repair, inspect, review, reproduce, attempt, run, record }
}

test('before the first program run both study tool views describe how to obtain a linked result', async () => {
  const { ResearchStudyTool, openingStudyTool } = await import('./ResearchStudyTool.js')
  for (const tool of [openingStudyTool(), ResearchStudyTool]) {
    const prompt = await tool.prompt({ agents: [], tools: [],
      getToolPermissionContext: async () => { throw Error('Unexpected permission request') },
    })
    expect(prompt).toMatch(/Write.*separate full Read.*absolute.*stdout.*inspect.*programRead.*trial/i)
    expect(prompt).toMatch(/PowerShell for Windows.*Bash for POSIX/i)
    expect(prompt).toMatch(/no .*(?:pipes|redirection)/i)
  }
})

test('a missing program receipt is repairable only by a fresh checked run, without upgrading the old output', () => {
  const s = experiment('wind', 'model', '1,3\n2,4', 'paired.mae')
  const early = s.command(2)
  const stale = s.command(2)
  const first = s.run({ action: 'trial', objective: 'a', step: 'control', source: early.id })
  expect(first).toMatchObject({ status: 'recorded', trial: { state: 'observed' } })
  expect(s.repair(stale.id, early.id)).toMatchObject({ status: 'revise' })
  expect(s.repair(s.command(2).id, early.id)).toMatchObject({ status: 'revise' })
  const programRead = s.read(script, 'from scores import mae')
  expect(s.repair(s.command(2, 'python3 score.py').id, early.id)).toMatchObject({ status: 'revise' })
  const fresh = s.command(2)
  expect(s.repair(fresh.id, early.id)).toMatchObject({ status: 'recorded', trial: {
    source: fresh.id, step: 'repair', parent: early.id, programRead, state: 'observed',
  } })
  expect(s.repair(s.command(2).id, early.id)).toMatchObject({ status: 'revise' })
  expect(s.inspect()).toMatchObject({ trials: [
    { source: early.id }, { source: fresh.id, programRead },
  ], receipts: expect.arrayContaining([
    expect.objectContaining({ id: early.id, usable: false }), expect.objectContaining({ id: fresh.id, usable: true }),
  ]) })
  expect(first.next).toMatch(/programRead.*repair/i)
})

test('a second column or projected sample can test sensitivity, not replicate the same observations', () => {
  const s = experiment('rain', 'estimate', '3,5\n4,6', 'paired.mae')
  s.read(script, 'from scores import mae')
  const full = '/data/full.csv'
  const columns = (file: string, csv: string, estimate = 'estimate') =>
    s.run({ action: 'analyze', objective: 'a', source: s.read(file, csv), columns: { reference: 'rain', estimate } })
  const rows = 'rain,estimate,alt\n3,5,4\n4,6,5\n6,8,7'
  const first = columns(full, rows)
  const root = s.attempt(full, first, 2, 'reference', 'control')
  expect(root.reply).toMatchObject({ trial: { verification: 'matched' } })
  const alternate = columns(full, rows, 'alt')
  const subset = columns('/data/subset.csv', 'estimate,rain\n6,4\n5,3')
  for (const [file, score, value, label] of [[full, first, 2, 'renamed'], [full, alternate, 1, 'alt'],
    ['/data/subset.csv', subset, 2, 'subset']] as const) {
    expect(s.attempt(file, score, value, label, 'replication', root.source).reply).toMatchObject({ status: 'revise' })
  }
  expect(s.attempt(full, alternate, 1, 'alt', 'sensitivity', root.source).reply)
    .toMatchObject({ trial: { verification: 'matched' } })
  expect(s.attempt('/data/subset.csv', subset, 2, 'subset', 'sensitivity', root.source).reply)
    .toMatchObject({ trial: { verification: 'matched' } })
  const second = columns('/data/held.csv', 'rain,estimate\n7,8\n8,9')
  expect(s.attempt('/data/held.csv', second, 1, 'new', 'sensitivity', root.source).reply)
    .toMatchObject({ status: 'revise' })
  expect(s.attempt('/data/held.csv', second, 1, 'new', 'replication', root.source).reply)
    .toMatchObject({ trial: { step: 'replication', verification: 'matched' } })
  expect(s.inspect()).toMatchObject({ trials: [
    { step: 'control' }, { step: 'sensitivity' }, { step: 'sensitivity' }, { step: 'replication' },
  ] })
})

test.each(['instant', 'end'])('disjoint windows in one series can be separate trials but cannot certify independent evidence: %s', stamp => {
  const s = experiment('cloud', 'model', '1,2\n2,3', 'change.delta')
  const file = '/data/series.csv'
  const time = (hour: number) => '2022-04-01T0' + hour + ':00Z'
  const source = s.read(file, 'stamp,cloud\n' + [0, 1, 2, 3].map(h => time(h) + ',' + (h + 5)).join('\n'))
  s.read(script, 'from scores import change')
  const quote = 'cloud describes the previous 60 minutes.'
  const windowProof = stamp === 'end' ? { id: s.read('/data/metadata.txt', quote), quote } : undefined
  const window = (hour: number) => s.run({ action: 'series', objective: 'a', source, windowProof, series: {
    time: 'stamp', value: 'cloud', stamp, stepMinutes: 60, durationMinutes: windowProof && 60,
    change: { from: time(hour), to: time(hour + 1) },
  } })
  const before = window(0)
  const root = s.attempt(file, before, 1, 'early', 'control')
  expect(root.reply).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.attempt(file, window(1), 1, 'shared', 'replication', root.source).reply).toMatchObject({ status: 'revise' })
  const after = window(2)
  expect(s.attempt(file, after, 1, 'late', 'replication', root.source).reply)
    .toMatchObject({ trial: { step: 'replication', verification: 'matched' } })
  const link = (id: unknown) => ({ id, metric: 'change.delta' })
  expect(s.review(link(before.id), link(after.id))).toMatchObject({ status: 'revise',
    issues: expect.arrayContaining([expect.objectContaining({ code: 'dependent' })]) })
})

test('changing a point alongside a whole-series score cannot turn the same rows into another case', () => {
  const s = experiment('wind', 'model', '1,2\n2,3', 'threshold.matches')
  const file = '/data/station.csv'
  const source = s.read(file, 'time,obs\n2020-04-01T00:00Z,7\n2020-04-01T01:00Z,9')
  s.read(script, 'from scores import count')
  const score = (hour: string) => s.run({ action: 'series', objective: 'a', source, series: {
    time: 'time', value: 'obs', stamp: 'instant', stepMinutes: 60,
    threshold: { op: 'gt', value: 8 }, at: ['2020-04-01T' + hour + ':00Z'],
  } })
  const root = s.attempt(file, score('00'), 1, 'first', 'control')
  expect(root.reply).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.attempt(file, score('01'), 1, 'later', 'replication', root.source).reply).toMatchObject({ status: 'revise' })
})

const hour = (n: number) => '2024-04-15T0' + n + ':00Z'
const change = (from: number, to: number) => ({ change: { from: hour(from), to: hour(to) } })

function seriesStudy(metric: string) {
  const s = experiment('rain', 'forecast', '1,2\n2,3', metric)
  const programRead = s.read(script, 'from scores import measure')
  function series(file: string, start: number, values: number[], options: object, site = 'A') {
    const data = values.map((value, index) => [hour(start + index), site, value, 2].join(','))
    const source = s.read(file, ['time,station,x,y', ...data].join('\n'))
    const result = s.run({ action: 'series', source, objective: 'a', series: {
      stamp: 'instant', stepMinutes: 60, time: 'time', value: 'x', ...options,
    } })
    expect(result.status).toBe('computed')
    const [group, field] = metric.split('.')
    const value = (result.statistics as Record<string, Record<string, number>>)[group!]![field!]!
    const link = { id: result.id, metric }
    const program = s.command(value, 'python3 ' + script + ' ' + file + ' --case ' + result.id, result.sourceHash)
    const trial = (parent?: string, step = parent ? 'replication' : 'control') => ({
      action: 'trial', objective: 'a', source: program.id, step, reproduce: link,
      ...(parent && { parent, change: 'Check another period or setting.' }),
    })
    return { link, program, trial }
  }
  return { ...s, series, programRead }
}

test.each([false, true])('rolling exports cannot replicate the same two observations, including old trials (legacy=%s)', legacy => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [4, 5, 7], change(1, 2))
  expect(s.run(first.trial())).toMatchObject({ trial: { verification: 'matched' } })
  const next = s.series('/data/b.csv', 1, [5, 7, 11], change(1, 2))
  const request = next.trial(first.program.id)
  if (legacy) {
    const result = { action: 'trial', status: 'recorded', trial: {
      objective: 'a', source: next.program.id, step: 'replication', parent: first.program.id, repairs: 0,
      state: 'observed', programRead: s.programRead, reproduce: next.link, verification: 'matched',
    } }
    s.record('ResearchStudy', request, JSON.stringify(result), result)
  } else expect(s.run(request)).toMatchObject({ status: 'revise' })
  expect(s.inspect().trials).toEqual([expect.objectContaining({ step: 'control' })])
  for (const [basis, check] of [[first.link, next.link], [first.program, next.link],
    [first.link, next.program], [first.program, next.program]] as const) {
    expect(s.review(basis, check)).toMatchObject({ status: 'revise' })
  }
  expect(s.review(next.link)).toMatchObject({ status: 'partial' })
  expect(s.run(next.trial(first.program.id, 'sensitivity'))).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.review(next.program)).toMatchObject({ status: 'partial' })
  expect(s.review(first.program, next.program)).toMatchObject({ status: 'revise' })
  const fresh = s.series('/data/later.csv', 3, [9, 12, 15], change(3, 4))
  expect(s.run(fresh.trial(first.program.id))).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.run({ ...next.trial(first.program.id), source: fresh.program.id })).toMatchObject({ status: 'revise' })
  expect(s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'supported', claim: 'Both changes are positive.',
    change: 'A new run on a separate period is available.', basis: next.program, check: fresh.program }] }))
    .toMatchObject({ status: 'reviewed' })
})

test.each(['NW', ''])('a lone shared endpoint needs a station identity to establish reuse (station=%s)', site => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [6, 2, 0], change(1, 2), site)
  expect(s.run(first.trial())).toMatchObject({ trial: { verification: 'matched' } })
  const next = s.series('/data/b.csv', 2, [0, 1, 8], change(2, 3), site)
  expect(s.run(next.trial(first.program.id)).status).toBe(site ? 'revise' : 'recorded')
  expect(s.review(first.link, next.link).status).toBe(site ? 'revise' : 'reviewed')
})

test('equal observations at distinct stations and disjoint endpoints are separate cases', () => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [4, 5, 7], change(1, 2))
  expect(s.run(first.trial())).toMatchObject({ trial: { verification: 'matched' } })
  for (const next of [s.series('/data/b.csv', 0, [4, 5, 7], change(1, 2), 'B'),
    s.series('/data/later.csv', 2, [7, 9, 12], change(3, 4))]) {
    expect(s.run(next.trial(first.program.id))).toMatchObject({ trial: { verification: 'matched' } })
    expect(s.review(first.link, next.link)).toMatchObject({ status: 'reviewed' })
    expect(s.review(first.program, next.program)).toMatchObject({ status: 'reviewed' })
  }
})

test('point differences on equal elapsed windows remain comparable despite a different reporting cadence', () => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [4, 5, 7], change(0, 2))
  const second = s.series('/data/b.csv', 3, [8, 9, 11], { ...change(3, 5), stepMinutes: 30 })
  expect(s.review(first.link, second.link)).toMatchObject({ status: 'reviewed' })
})

test('equal aggregate counts at explicitly distinct stations do not turn one table into a copy', () => {
  const s = seriesStudy('threshold.matches')
  const criterion = { threshold: { op: 'gt', value: 4 } }
  const first = s.series('/data/a.csv', 0, [4, 5, 7], criterion, '001')
  const second = s.series('/data/b.csv', 0, [4, 5, 7], criterion, '1')
  expect(s.review(first.link, second.link)).toMatchObject({ status: 'reviewed' })
})

test.each([
  ['combined.value', { at: [hour(0)], combine: { column: 'y', operation: 'sum' } },
    { at: [hour(4)], combine: { column: 'y', operation: 'difference' } }],
  ['threshold.matches', { threshold: { op: 'gt', value: 2 } }, { threshold: { op: 'gt', value: 5 } }],
  ['max.value', {}, { stepMinutes: 30 }],
  ['threshold.matches', { threshold: { op: 'gt', value: 2 } }, { threshold: { op: 'gt', value: 2 }, stepMinutes: 30 }],
  ['change.delta', change(0, 1), change(3, 5)],
] as const)('replication keeps the actual definition of %s across separate files', (metric, before, after) => {
  const s = seriesStudy(metric)
  const first = s.series('/data/a.csv', 0, [4, 5, 7], before)
  expect(s.run(first.trial())).toMatchObject({ trial: { verification: 'matched' } })
  const next = s.series('/data/b.csv', 3, [3, 8, 11], after)
  // Bun 1.4 can write asymmetric matchers back into the retained tool result.
  expect(structuredClone(s.run(next.trial(first.program.id)))).toMatchObject({ status: 'revise',
    issues: [expect.objectContaining({ advice: expect.stringMatching(/align/i) })] })
  for (const basis of [first.link, first.program]) {
    expect(structuredClone(s.review(basis, next.link))).toMatchObject({ status: 'revise',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'alignment' })]) })
    expect(s.review(basis, next.program)).toMatchObject({ status: 'revise' })
  }
  expect(s.review(next.link)).toMatchObject({ status: 'partial' })
})

test.each(['missing', 'cleared', 'metadata mismatch', 'erased reason'])(
  'a trial cannot revert to independent command evidence after response damage (%s)', damage => {
    const s = seriesStudy('change.delta')
    const first = s.series('/data/a.csv', 0, [4, 5, 7], change(0, 1))
    expect(s.run(first.trial()).status).toBe('recorded')
    const next = s.series('/data/b.csv', 3, [3, 8, 11], change(3, 4))
    const correct = next.trial(first.program.id)
    // A complete program run outside a trial can still stand on its own.
    expect(s.review(first.program, next.program).status).toBe('reviewed')
    const request = damage === 'missing' ? correct : {
      ...correct, reproduce: { ...next.link, metric: 'threshold.matches' },
    }
    const reply = s.run(request)
    expect(reply.status).toBe(damage === 'missing' ? 'recorded' : 'revise')
    if (damage === 'missing') s.rows.pop()
    else if (damage === 'metadata mismatch') reply.issues = []
    else {
      s.rows.splice(-2)
      const changed = { ...reply, issues: [] }
      s.record('ResearchStudy', request, damage === 'cleared' ? '' : JSON.stringify(changed), changed)
    }
    const review = s.review(first.program, next.program)
    expect(review.status).toBe('revise')
    expect(review.issues).toMatchObject([{ code: 'execution', link: 'check' }])
    expect(s.review(first.link, next.link).status).toBe('reviewed')
    // Registering the same command against the correct metric restores its role.
    expect(s.run(correct).status).toBe('recorded')
    expect(s.review(first.program, next.program).status).toBe('reviewed')
  },
)

test.each(['live', 'replayed'])('dropping reproduce cannot relabel an unfinished control as a raw run (%s)', mode => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [4, 5, 7], change(0, 1))
  const bare = { action: 'trial', objective: 'a', source: first.program.id, step: 'control' }
  // Preserve an otherwise valid native registration for replay from an older client.
  const native = s.run(bare)
  expect(native.status).toBe('recorded')
  s.rows.splice(-2)
  expect(s.run(first.trial()).status).toBe('recorded')
  s.rows.pop()
  if (mode === 'live') {
    expect(s.run(bare)).toMatchObject({ status: 'revise', issues: [{ code: 'execution' }] })
  } else {
    s.record('ResearchStudy', bare, JSON.stringify(native), native)
  }
  const next = s.series('/data/b.csv', 3, [3, 8, 11], change(3, 4))
  expect(s.review(first.program, next.link).status).toBe('revise')
  expect(s.run(first.trial()).status).toBe('recorded')
  expect(s.review(first.program, next.link).status).toBe('reviewed')
})

test('a rejected later target cannot withdraw an already recorded native control', () => {
  const s = seriesStudy('change.delta')
  const first = s.series('/data/a.csv', 0, [4, 5, 7], change(0, 1))
  const bare = { action: 'trial', objective: 'a', source: first.program.id, step: 'control' }
  expect(s.run(bare).status).toBe('recorded')
  expect(s.run(first.trial()).status).toBe('revise')
  const next = s.series('/data/b.csv', 3, [3, 8, 11], change(3, 4))
  expect(s.review(first.program, next.link).status).toBe('reviewed')
})

test('a changed threshold on the same sample can be a sensitivity check', () => {
  const s = seriesStudy('threshold.matches')
  const criterion = (value: number) => ({ threshold: { op: 'gt', value } })
  const first = s.series('/data/a.csv', 0, [4, 5, 7], criterion(4))
  expect(s.run(first.trial())).toMatchObject({ trial: { verification: 'matched' } })
  const next = s.series('/data/a.csv', 0, [4, 5, 7], criterion(5))
  expect(s.run(next.trial(first.program.id, 'sensitivity'))).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.review(first.program, next.program)).toMatchObject({ status: 'revise' })
})

test('revising a script keeps an unresolved disagreement and its repair on the original input', () => {
  const s = experiment('wind', 'forecast', '1,2\n3,6', 'paired.biasCompareMinusColumn')
  const check = { id: s.read('/data/report.txt', 'Errors were positive at both stations.'),
    quote: 'Errors were positive at both stations.' }
  s.read(script, 'from verify import reversed_bias')
  const wrong = s.command(-2)
  expect(s.control(wrong.id)).toMatchObject({ trial: { state: 'mismatch', reason: 'value' } })
  s.read(script, 'from verify import corrected_bias')
  expect(s.review(s.reproduce, check)).toMatchObject({ status: 'revise',
    issues: expect.arrayContaining([expect.objectContaining({ code: 'conflict' })]) })
  const fixed = s.command(2)
  expect(s.repair(fixed.id, wrong.id)).toMatchObject({ status: 'recorded', trial: {
    state: 'observed', parent: wrong.id, reproduce: s.reproduce, verification: 'matched',
  } })
  expect(s.inspect()).toMatchObject({ trials: [
    { source: wrong.id, state: 'mismatch' }, { source: fixed.id, step: 'repair' },
  ] })
  expect(s.review(s.reproduce, check)).toMatchObject({ status: 'reviewed', assessments: [
    { links: [expect.objectContaining({ sameInputRun: fixed.id }), expect.anything()] },
  ] })
})

test('an obsolete matched command stays in the ledger without authorizing its output or a new control', () => {
  const s = experiment('humidity', 'predicted', '57,56\n40,46', 'paired.mae')
  s.read(script, 'from verify import mae')
  const prior = s.command(3.5)
  expect(s.control(prior.id)).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.repair(s.command(3.5).id, prior.id)).toMatchObject({ status: 'revise' })
  s.read(script, 'from verify import revised_mae')
  expect(s.inspect()).toMatchObject({ trials: [{ source: prior.id }], receipts: expect.arrayContaining([
    expect.objectContaining({ id: prior.id, usable: false }),
  ]) })
  expect(s.review(prior)).toMatchObject({ status: 'revise' })
  const afterEdit = s.review(s.reproduce)
  expect(afterEdit).toMatchObject({ status: 'partial', assessments: [{ links: [s.reproduce] }] })
  expect(afterEdit).not.toHaveProperty('assessments.0.links.0.sameInputRun')
  const rerun = s.command(3.5)
  expect(s.control(rerun.id)).toMatchObject({ status: 'revise' })
  expect(s.repair(rerun.id, prior.id)).toMatchObject({ trial: { parent: prior.id, verification: 'matched' } })
  expect(s.review(s.reproduce)).toMatchObject({ assessments: [{ links: [{ sameInputRun: rerun.id }] }] })
})

test('an interrupted rewrite cannot retroactively verify an early run or reuse a replaced table', () => {
  const s = experiment('pressure', 'model', '1001,1002\n1000,995', 'paired.mae')
  const original = 'from verify import signed_error'
  s.write(original)
  s.read(script, original)
  const wrong = s.command(-2)
  expect(s.control(wrong.id)).toMatchObject({ trial: { state: 'mismatch' } })

  const revision = 'from verify import absolute_error'
  s.write(revision)
  const early = s.command(3)
  expect(s.repair(early.id, wrong.id)).toMatchObject({ status: 'revise' })
  s.read(script, revision)
  expect(s.repair(early.id, wrong.id)).toMatchObject({ status: 'revise' })
  const fresh = s.command(3)
  expect(s.repair(fresh.id, wrong.id)).toMatchObject({ trial: { verification: 'matched' } })
  expect(s.review(s.reproduce)).toMatchObject({ assessments: [{ links: [{ sameInputRun: fresh.id }] }] })

  s.read(table, 'pressure,model\n1001,1002\n1000,999')
  expect(s.review(s.reproduce)).toMatchObject({ status: 'revise' })
  expect(s.review(fresh)).toMatchObject({ status: 'revise' })
})

test('a later read cannot recover a lost program receipt for a historical trial', () => {
  const s = experiment('observed', 'model', '5,4\n10,9', 'paired.mae')
  const before = s.rows.length
  s.read(script, 'from verify import absolute_error')
  const command = s.command(1)
  expect(s.control(command.id)).toMatchObject({ trial: { verification: 'matched' } })
  s.read(script, 'from verify import updated_error')
  s.rows.splice(before, 2)
  const replay = s.inspect()
  expect(replay).not.toHaveProperty('trials')
  expect(replay.receipts).toContainEqual(expect.objectContaining({ id: command.id, usable: false }))
})
