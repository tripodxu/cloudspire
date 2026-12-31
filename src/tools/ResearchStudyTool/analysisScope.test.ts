import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { runStudyAction, studyInput } from './study.js'

function measurements() {
  const rows = [{ type: 'user', uuid: 'human', message: { content: 'Check both records.' } }] as Message[]
  function pair(name: string, input: object, output: object) {
    const id = String(rows.length)
    rows.push(...[
      { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult: output,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(output) }] } },
    ] as Message[])
  }
  function run(input: object) {
    const output = runStudyAction(studyInput.parse(input), rows)
    pair('ResearchStudy', input, output)
    return output
  }
  run({ action: 'plan', purpose: 'analysis', objectives: [
    { id: 'a', question: 'Which records crossed the limit?', test: 'Count exceedances', alternative: 'Missing rows' },
  ] })
  function read(name: string, text: string) {
    pair('mcp__test__read', { name }, {
      name, sha256: createHash('sha256').update(text).digest('hex'), offset: 0, next: null, text,
    })
    const receipts = run({ action: 'inspect' }).receipts as { id: string }[]
    return { id: receipts[0]!.id, quote: text }
  }
  function series(name: string, values: string[], threshold?: { op: string, value: number }, at?: string) {
    const text = ['stamp,reading', ...values.map((v, i) => '2025-01-01T0' + i + ':00Z,' + v)].join('\n')
    const output = run({ action: 'series', source: read(name, text).id, objective: 'a', series: {
      time: 'stamp', value: 'reading', stamp: 'instant', stepMinutes: 60, threshold, at: at && [at],
    } })
    expect(output.status).toBe('computed')
    return { id: output.id, metric: threshold ? 'threshold.matches' : 'max.value' }
  }
  function review(basis: object, check: object, claim: string, fields = {}) {
    return run({ action: 'review', assessments: [
      { id: 'a', verdict: 'supported', basis, check, claim, ...fields },
    ] })
  }
  return { series, review, read }
}

test('two reproduced extremes cannot establish a cause or exclude anomalies', () => {
  const s = measurements()
  const a = s.series('sample-a', ['1', '3', '4'])
  const b = s.series('sample-b', ['1', '5', '6'])
  for (const claim of [
    '两组峰值分别为 4 和 6，故可排除异常。',
    'No outliers were present in either record.',
    'The difference was caused by radiative cooling.',
    '峰值差异证实降温导致了变化。',
    'All outliers were ruled out.',
    '没有证据证明仪器故障，但可排除全部异常值。',
  ]) {
    const result = s.review(a, b, claim)
    expect(result, claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
    expect(JSON.stringify(result)).not.toContain(claim)
  }
  for (const claim of [
    '两组峰值分别为 4 和 6，尚不能排除异常。',
    'The maxima do not establish that cooling caused the change.',
    'Cooling may have caused this difference.',
    'The peak temperature anomalies were 4 and 6.',
    '尚无证据表明降温导致了变化。',
  ]) expect(s.review(a, b, claim).status, claim).toBe('reviewed')
  expect(s.review(a, b, '是否存在异常仍需检查。', {
    verdict: 'inconclusive', limitation: 'No predeclared rule.',
  }).status).toBe('partial')
})

test('an unrelated excerpt cannot turn a descriptive metric into an attribution test', () => {
  const s = measurements()
  const a = s.series('sample-a', ['1', '3', '4'])
  const b = s.read('note', 'The change was caused by drying.')
  expect(s.review(a, b, b.quote)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review(a, b, 'Drying is a possible explanation.').status).toBe('reviewed')
})

test('a verified point cannot be moved to another instant in the conclusion', () => {
  const s = measurements()
  const utc = '2025-01-01T01:00Z'
  const sample = s.series('sample-a', ['1', '3', '4'], undefined, utc)
  const point = { id: sample.id, observation: { column: 'reading', value: 3, utc } }
  const check = s.series('sample-b', ['1', '5', '6'])
  const valid = '2025-01-01T09:00+08:00 的气温为 3 ℃。'
  expect(s.review(point, check, valid)).toMatchObject({ status: 'reviewed' })
  expect(s.review(point, check, valid.replace('09:00', '10:00'))).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  expect(s.review(point, check, 'The air temperature at 2025-01-01T02:00:00.000Z was 3 °C.')).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
})

test('zero threshold hits support only the tested inequality and not an absolute exclusion', () => {
  const s = measurements()
  const threshold = { op: 'gt', value: 6 }
  const a = s.series('sample-a', ['2', '3', '4'], threshold)
  const b = s.series('sample-b', ['1', '5', '6'], threshold)
  const claim = '按阈值 > 6 检验，两组记录均未超限。'
  expect(s.review(a, b, claim).status).toBe('reviewed')
  expect(s.review(a, b, 'No readings exceeded the threshold of 6.').status).toBe('reviewed')
  for (const wrong of [
    claim.replace('> 6', '≥ 6'), claim.replace('> 6', '> 5'),
    claim + ' 因此已排除所有异常。', 'The records had no anomalies.', 'No readings exceeded the threshold of 5.',
  ]) expect(s.review(a, b, wrong), wrong).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  const incomplete = s.series('sample-d', ['1', 'NA', '4'], threshold)
  expect(s.review(a, incomplete, claim.replace('记录', '有效记录')).status).toBe('reviewed')
  for (const other of [
    s.series('sample-c', ['1', '7', '8'], threshold),
    incomplete,
    s.series('sample-e', ['1', '4', '5'], { op: 'gt', value: 8 }),
    s.series('sample-f', ['2', '4', '6']),
  ]) expect(s.review(a, other, claim)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
})
