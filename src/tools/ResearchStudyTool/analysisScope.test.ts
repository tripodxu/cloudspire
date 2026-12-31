import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { createStudyDisplay } from '../../query/studyDisplay.js'
import type { AssistantMessage, Message } from '../../types/message.js'
import { studyPublicationFilter } from './publications.js'
import { runStudyAction, studyInput } from './study.js'

function measurements(purpose = 'analysis') {
  const rows = [{ type: 'user', uuid: 'human', message: { content: 'Check both records.' } }] as Message[]
  function pair(name: string, input: object, output: object, content = JSON.stringify(output)) {
    const id = String(rows.length)
    rows.push(...[
      { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult: output,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } },
    ] as Message[])
  }
  function run(input: object) {
    const output = runStudyAction(studyInput.parse(input), rows)
    pair('ResearchStudy', input, output)
    return output
  }
  run({ action: 'plan', purpose, objectives: [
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
  function review(basis: object | undefined, check: object | undefined, claim: string, fields = {}) {
    return run({ action: 'review', assessments: [
      { id: 'a', verdict: 'supported', basis, check, claim, ...fields },
    ] })
  }
  function report(content: string) {
    const filePath = '/fixtures/results.md'
    const lines = content.split('\n')
    pair('Write', { file_path: filePath, content }, { filePath, content, type: 'create' }, 'Saved.')
    pair('Read', { file_path: filePath }, { type: 'text', file: {
      filePath, content, startLine: 1, numLines: lines.length, totalLines: lines.length,
    } }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'))
  }
  return { series, review, read, report, rows, run, pair, show: () => studyPublicationFilter(rows)! }
}

function windRecords() {
  const s = measurements()
  const utc = '2032-04-01T03:00Z'
  const text = [
    '\uFEFFwind\twhen\tgust',
    '14\t2032-04-01T01:00Z\t17',
    'NA\t2032-04-01T02:00Z\t12',
    '11\t' + utc + '\t19',
    '10\t2032-04-01T04:00Z\t16',
  ].join('\r\n')
  const source = s.read('sensor', text).id
  const series = { time: 'when', value: 'wind', stamp: 'instant', stepMinutes: 60,
    at: ['2032-04-01T04:00Z', utc] }
  const sample = s.run({ action: 'series', source, objective: 'a', series })
  expect(sample).toMatchObject({ status: 'computed', statistics: { points: { p1: { row: 3, value: 11 } } } })
  const point = { id: sample.id, observation: { column: 'wind', value: 11, utc } }
  return { ...s, point, utc, text, source, spec: series, sample }
}

test('a verified instant distinguishes source lines, data ordinals and zero-based positions', () => {
  const s = windRecords()
  const check = s.series('control', ['10', '11', '12'])
  const prefix = '`when=' + s.utc + '` 这一行；'
  for (const claim of [
    prefix + '按 0 起算的数据行是第 3 行，含表头为第 4 行。',
    prefix + '按 0 起算的数据行是第 2 行，含表头为第 3 行。',
    'At 2032-04-01T11:00+08:00, zero-based data index 3, file line 4.',
    'At ' + s.utc + ', one-based data row 2, file line 4.',
    'At ' + s.utc + ', data row 3, file line 5.',
  ]) expect(s.review(s.point, check, claim), claim).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  for (const claim of [
    prefix + '按 0 起算的数据行是第 2 行，含表头为第 4 行。',
    'At 2032-04-01T11:00+08:00, zero-based data index 2, file line 4.',
    'At ' + s.utc + ', one-based data row 3, file line 4.',
  ]) expect(s.review(s.point, check, claim).status, claim).toBe('reviewed')
})

test('source row checks also follow exact paired calculations but cannot borrow another observation', () => {
  const s = windRecords()
  const check = s.series('control', ['10', '11', '12'])
  const combined = s.run({ action: 'series', source: s.source, objective: 'a',
    series: { ...s.spec, at: [s.utc], combine: { column: 'gust', operation: 'sum' } } })
  expect(combined).toMatchObject({ status: 'computed', statistics: { combined: { value: 30 } } })
  const pair = { id: combined.id, metric: 'combined.value' }
  expect(s.review(pair, check, s.utc + ' 对应文件第 3 行。')).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  expect(s.review(pair, check, s.utc + ' 对应文件第 4 行。').status).toBe('reviewed')
  // The other point in this receipt is outside the scope of the linked observation.
  expect(s.review(s.point, check, s.spec.at[0] + ' 对应文件第 4 行。').status).toBe('reviewed')
})

test('delivery preserves the instant and correct line even before a review succeeds', () => {
  const s = windRecords()
  const prefix = '**原表定位**：`when=' + s.utc + '` 这一行；'
  const suffix = '，含表头为第 4 行。'
  const wrong = prefix + '按 0 起算的数据行是第 3 行' + suffix
  const guarded = prefix + '〔行号未核验〕' + suffix
  const correct = wrong.replace('第 3 行', '第 2 行')
  const show = s.show()
  expect(show(wrong)).toBe(guarded)
  expect(show(guarded)).toBe(guarded)
  expect(show(correct)).toBe(correct)
  expect(show('At ' + s.utc + ', data row 3, file line 3.')).toBe('At ' + s.utc + ', data row 3, 〔unverified row〕.')
  const fenced = '~~~txt\n' + wrong + '\n~~~'
  expect(show(fenced)).toBe(fenced)
  const check = s.series('control', ['10', '11', '12'])
  expect(s.review(s.point, check, wrong).status).toBe('revise')
  expect(s.show()(wrong)).toBe(guarded)
  expect(s.review(s.point, check, correct).status).toBe('reviewed')
  expect(s.show()(wrong)).toBe(guarded)
})

test('a read-back report cannot silently change the row convention after point verification', () => {
  const s = windRecords()
  const check = s.series('control', ['10', '11', '12'])
  const claim = 'The wind reading was 11 at ' + s.utc + '.'
  const added = 'At ' + s.utc + ', zero-based data index 3, file line 4.'
  s.report(claim + '\n' + added)
  const failure = s.review(s.point, check, claim)
  expect(failure).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
  expect(JSON.stringify(failure)).not.toContain(added)
  const repaired = claim + '\n' + added.replace('index 3', 'index 2')
  expect(s.show()(repaired)).toBe(repaired)
  s.report(repaired)
  expect(s.review(s.point, check, claim)).toMatchObject({ status: 'reviewed', readBack: 1 })
})

test('no station is inferred from a shared instant, and retired or forged receipts do not anchor rows', () => {
  const s = windRecords()
  const text = 'At ' + s.utc + ', data row 2, file line 3.'
  const other = s.read('second-station', [
    'when,wind', '2032-04-01T02:00Z,7', s.utc + ',18', '2032-04-01T04:00Z,11',
  ].join('\n'))
  expect(s.run({ action: 'series', source: other.id, objective: 'a',
    series: { ...s.spec, at: [s.utc] } })).toMatchObject({ status: 'computed' })
  expect(s.show()(text)).toBe(text)
  const changed = windRecords()
  changed.read('sensor', changed.text.replace('11\t', '12\t'))
  expect(changed.show()(text)).toBe(text)
  const fake = windRecords()
  fake.rows.splice(-2)
  fake.pair('ResearchStudy', { action: 'series', objective: 'a', source: fake.source, series: fake.spec }, {
    ...fake.sample, statistics: { points: { p0: { status: 'ok', utc: fake.utc, value: 11, row: 8 } } },
  })
  expect(fake.show()(text)).toBe(text)
  const blank = measurements()
  const input = blank.read('sparse', s.text.replace('\r\n', '\r\n\r\n'))
  expect(blank.run({ action: 'series', objective: 'a', source: input.id, series: s.spec }).status).toBe('revise')
  expect(blank.show()(text)).toBe(text)
})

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

test('the visible analysis cannot append an exclusion or causal conclusion to reviewed scores', () => {
  const s = measurements()
  const a = s.series('sample-a', ['1', '3', '4'])
  const b = s.series('sample-b', ['1', '5', '6'])
  const supported = '两组峰值分别为 4 和 6。'
  expect(s.review(a, b, supported).status).toBe('reviewed')
  const show = s.show()
  for (const clause of ['因此可排除异常。', '**已证实因果关系**。', '降温导致峰值差异。', '二者的因果关系已被证实。']) {
    const guarded = show(supported + clause)
    expect(guarded).toBe(supported + '〔证据不足〕。')
    expect(show(guarded)).toBe(guarded)
  }
  expect(show('The maxima were 4 and 6, so we ruled out all outliers.')).toBe('The maxima were 4 and 6, 〔insufficient evidence〕.')
  expect(show('The maxima were 4 and 6. Cooling caused the difference.')).toBe('The maxima were 4 and 6. 〔insufficient evidence〕.')
  const stream = createStudyDisplay(show)
  for (const [i, text] of [supported + '据此排', '除异', '常。'].entries()) {
    expect(stream.push({ type: 'assistant', uuid: String(i),
      message: { content: [{ type: 'text', text }] } } as AssistantMessage)).toEqual([])
  }
  const visible = stream.finish().flatMap(row => row.type === 'assistant' ? row.message.content : [])
  expect(visible.map(block => block.type === 'text' && block.text).join('')).toBe(supported + '〔证据不足〕。')
  for (const safe of [
    supported + '这不足以证实因果关系，尚不能排除异常。',
    '原文写道“已排除异常。”这一说法缺少独立检验。',
    '反方原文：“降温导致了差异。”',
    'The claim “Cooling caused the difference” remains untested.',
    'Can we rule out anomalies?',
    'Cooling may have caused the difference.',
    '尚不清楚是否为异常。降温可能导致差异。',
    '排除异常的证据不足。',
    'It remains unclear whether warming caused the difference.',
    '~~~txt\nThe change was caused by cooling.\n~~~',
  ]) expect(show(safe), safe).toBe(safe)
})

test('a read-back analysis document needs repair even when its underlying review is sound', () => {
  const s = measurements()
  const a = s.series('sample-a', ['1', '3', '4'])
  const b = s.series('sample-b', ['1', '5', '6'])
  const claim = 'The maxima were 4 and 6.'
  for (const added of ['The difference was caused by warming.', '已排除所有异常值。']) {
    s.report(claim + '\n' + added)
    const failure = s.review(a, b, claim)
    expect(failure, added).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
    expect(JSON.stringify(failure)).not.toContain(added)
  }
  s.report(claim + '\nThe observations cannot rule out anomalies.')
  expect(s.review(a, b, claim)).toMatchObject({ status: 'reviewed', readBack: 1 })
})

test('absence of a detectable signal alone cannot establish a negative mechanism, even on independent sites', () => {
  const s = measurements()
  const a = s.series('one', ['2', '3', '4'])
  const b = s.series('two', ['2', '3', '5'])
  const invalid = [
    ['置信区间跨零，', '因此该机制已被证伪。'],
    ['估计差异不显著，', '所以这个效应不存在。'],
    ['The confidence interval includes zero, ', 'therefore there is no effect.'],
    ['The difference was not statistically significant, ', 'so we ruled out the mechanism.'],
  ] as const
  for (const [observation, conclusion] of invalid) {
    const review = s.review(a, b, observation + conclusion)
    expect(review, conclusion).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
    expect(JSON.stringify(review)).toContain('inconclusive')
  }
  expect(s.review(a, b, 'Two maxima differed by one.').status).toBe('reviewed')
  const show = s.show()
  for (const [observation, conclusion] of invalid) {
    const notice = observation.includes('，') ? '〔证据不足〕。' : '〔insufficient evidence〕.'
    expect(show(observation + conclusion)).toBe(observation + notice)
  }
  for (const safe of [
    '差异不显著，不能据此证伪该机制。',
    '置信区间跨零，因此无法排除该机制。',
    '置信区间跨零，所以该机制被证伪了吗？',
    '置信区间跨零，且完全落入预先规定的等效界限，故可排除预设大小的效应。',
    'The interval excludes zero, so the predicted sign is contradicted.',
    'The difference was not significant, so we cannot rule out the mechanism.',
    'The confidence interval includes zero, therefore there is no evidence for the proposed effect.',
    'The interval includes zero and lies inside the equivalence bounds. A meaningful effect is excluded.',
    '原作者认为“差异不显著，所以这个效应不存在。”这推论缺乏依据。',
  ]) expect(show(safe), safe).toBe(safe)
})

test('a blocked study can explain the missing test without teaching an invalid stop rule', () => {
  const s = measurements()
  const gap = { verdict: 'blocked', limitation: 'Need site coverage and uncertainty estimates.' }
  const review = () => s.review(undefined, undefined, 'No measurements available.', gap)
  expect(review().status).toBe('partial')
  const sentence = '如果置信区间包含零，则可以否定该机制。'
  expect(s.show()(sentence)).toBe('如果置信区间包含零，〔证据不足〕。')
  s.report(sentence)
  expect(review()).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
  s.report('如果置信区间包含零，报告不确定性并检查样本的辨别能力。')
  expect(review()).toMatchObject({ status: 'partial', readBack: 1 })
})

test('the delivery guard is specific to current analysis receipts and also applies to qualified reviews', () => {
  const claim = 'We ruled out all anomalies.'
  const s = measurements()
  expect(s.show()(claim)).toBe(claim)
  const a = s.series('sample-a', ['1', '3', '4'])
  expect(s.show()(claim)).toBe(claim)
  expect(s.review(a, undefined, 'One record only.', {
    verdict: 'inconclusive', limitation: 'No independent sample.',
  }).status).toBe('partial')
  expect(s.show()(claim)).toBe('〔insufficient evidence〕.')
  const next = [...s.rows, { type: 'user', uuid: 'next', message: { content: 'Ordinary chat.' } } as Message]
  expect(studyPublicationFilter(next)).toBeUndefined()
  const design = measurements('design')
  const left = design.series('one', ['2', '3', '5'])
  const right = design.series('two', ['1', '4', '7'])
  design.report(claim)
  expect(design.review(left, right, 'Describe the planned comparison.')).toMatchObject({ status: 'reviewed', readBack: 1 })
  expect(design.show()(claim)).toBe(claim)
})
