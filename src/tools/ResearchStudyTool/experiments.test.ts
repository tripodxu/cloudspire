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
  return { rows, read, write, command, control, repair, inspect, review, reproduce, attempt, run }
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
