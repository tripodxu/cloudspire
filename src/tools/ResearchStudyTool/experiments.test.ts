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
  function command(value: number) {
    const stdout = JSON.stringify({ sourceHash: score.sourceHash, metric, value })
    record('Bash', { command: 'python3 ' + script + ' ' + table }, stdout, { interrupted: false, stdout, stderr: '' })
    return { id: collectStudyReceipts(rows).receipts.at(-1)!.id, quote: stdout }
  }
  const control = (source: string) => run({ action: 'trial', objective: 'a', source, step: 'control', reproduce })
  const repair = (source: string, parent: string) => run({ action: 'trial', objective: 'a', source, step: 'repair',
    parent, change: 'Correct the error formula in the program.' })
  const inspect = () => run({ action: 'inspect' })
  const review = (basis: object, check?: object) => run({ action: 'review', assessments: [
    { id: 'a', claim: 'Observed forecast errors.', verdict: check ? 'supported' : 'inconclusive',
      basis, check, limitation: 'Check another sample.' },
  ] })
  return { rows, read, write, command, control, repair, inspect, review, reproduce }
}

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
