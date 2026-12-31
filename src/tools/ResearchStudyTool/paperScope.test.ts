import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { studyPublicationFilter } from './publications.js'
import { runStudyAction, studyInput } from './study.js'

const definition = 'For each station we selected the largest storm total within a 4-day window.'
const result = 'The maximum single-event rainfall was 82.4 mm.'

function comparison(first = result, second = 'A peak storm total of 74 mm was observed.', method = definition, excerpt = first) {
  const rows = [{ type: 'user', uuid: 'human', message: { content: 'Compare observations.' } }] as Message[]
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
  run({ action: 'plan', purpose: 'literature', objectives: [
    { id: 'a', question: 'Which measurement?', test: 'Check definitions', alternative: 'Different scope' },
  ] })
  function original(author: string, passage: string, quote = passage) {
    const paper = { title: 'Observations by ' + author, doi: '10.1234/site-' + author[0], author, year: 2022 }
    const text = [paper.title, author, '2022', paper.doi, 'Methods', method, 'Results', passage].join('\n')
    pair('mcp__test__read', { name: author }, {
      name: author, sha256: createHash('sha256').update(text).digest('hex'), offset: 0, next: null, text,
    })
    const receipts = run({ action: 'inspect' }).receipts as { id: string }[]
    return { id: receipts[0]!.id, quote, scopeQuote: method || undefined, paper }
  }
  const basis = original('A. Field', first, excerpt)
  const check = original('B. Reader', second)
  const review = (claim: string, fields = {}) => run({ action: 'review', assessments: [
    { id: 'a', verdict: 'supported', claim, basis, check, ...fields },
  ] })
  function report(content: string) {
    const filePath = '/fixtures/reading.md'
    pair('Write', { file_path: filePath, content }, { filePath, content, type: 'create' }, 'Saved.')
    pair('Read', { file_path: filePath }, { type: 'text', file: {
      filePath, content, startLine: 1, numLines: 1, totalLines: 1,
    } }, '1\t' + content)
    return review('The studies report measurements for individual events.')
  }
  return { basis, check, review, report, display: () => studyPublicationFilter(rows)! }
}

test('the review cannot reassign an event maximum to the entire reporting window', () => {
  const s = comparison()
  const wrong = '4 天累计降水量为 82.4 mm。'
  const rejected = s.review(wrong)
  expect(rejected).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(JSON.stringify(rejected)).not.toMatch(/82\.4|Field|Reader|station|storm total/i)
  expect(s.review('4 天内最大单场降水量分别为 82.4 mm 和 74 mm。').status).toBe('reviewed')
  expect(s.review('The two reported storm maxima ranged from 74 to 82.4 mm.').status).toBe('reviewed')
  expect(s.review('无法将 82.4 mm 视为 4 天累计降水量。', {
    verdict: 'inconclusive', limitation: 'No complete record.',
  }).status).toBe('partial')
})

test('a valid review does not license a rewritten number in the answer', () => {
  const s = comparison()
  expect(s.review('The papers use individual events.').status).toBe('reviewed')
  const show = s.display()
  expect(show('Field (2022) reports a 4-day total rainfall of 82.4 mm.')).toContain('unverified')
  for (const text of [
    'Field (2022) reports a maximum single-event rainfall of 82.4 mm.',
    'The maximum storm total was 82.4 mm, not a four-day rainfall total.',
    'The 4-day rainfall total is unknown. The maximum storm total was 82.4 mm.',
    '不能从 82.4 mm 推断 4 天累计降水量。',
    '文中报告 82.4 毫米，未说明全期累计量。',
    '假设 4 天累计降水量为 82.4 mm，仍需检验。',
    '若按 4 天累计雨量 82.4 mm 计算，会产生误差。',
    '没有证据表明 4 天累计雨量为 82.4 mm。',
    'The evidence does not establish a total rainfall of 82.4 mm.',
  ]) expect(show(text), text).toBe(text)
})

test('a quoted passage carries its actual receipt lines in the answer', () => {
  const s = comparison()
  expect(s.review('The papers use individual events.').status).toBe('reviewed')
  const show = s.display()
  const quote = '“' + result + '”'
  expect(show(quote + ' (L36–40)')).toBe(quote + ' (L8)')
  expect(show(quote + ' (L8)')).toBe(quote + ' (L8)')
  expect(show(quote + ' (Field, 2022, lines 32-35)')).toBe(quote + ' (Field, 2022, L8)')
  expect(show(quote + '（第 8 行）')).toBe(quote + '（第 8 行）')
  expect(show('“' + definition + '” (L8)')).toContain('unverified line')
  expect(show('“' + definition + '” (Field, 2022, L8)')).toContain('L6')
  expect(show('“A different result in another version.” (L400)')).not.toContain('400')
})

test('repeated units keep their own variables, statistic, population and interval', () => {
  const s = comparison('Mean air temperature was 14 °C and mean soil temperature was 17 °C.',
    'The 12-hour rainfall at one station was 26 mm. The regional average was 15 mm.', '')
  for (const claim of ['平均土壤温度为 14 ℃。', 'Daily rainfall was 26 mm.',
    '区域平均降雨量为 26 mm。', 'The maximum air temperature was 14 °C.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['平均土壤温度为 17 ℃。', 'A station recorded 26 mm in 0.5 days.',
    'The regional mean was 15 mm.', 'The papers report 14 °C and 17 °C.']) {
    expect(s.review(claim).status, claim).toBe('reviewed')
  }
})

test('a matching number and nominal duration cannot switch between event, daily and rolling maxima', () => {
  const s = comparison('The maximum event rainfall was 31.6 mm and the maximum daily rainfall was 22 mm.',
    'The maximum rolling 24-hour rainfall was 27 mm.', '')
  for (const claim of [
    '最大日降水量为 31.6 mm。', '最大单场降水量为 22 mm。', '最大逐小时降水量为 31.6 mm。',
    '最大滚动24小时降雨量为 22 mm。', 'The maximum daily rainfall was 27 mm.',
    'The maximum rolling 24-hour rainfall was 22 mm.',
  ]) expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  for (const claim of [
    '最大单场降雨量为 31.6 mm。', '最大日降水量为 22 mm。', '最大滑动 24 小时降水量为 27 mm。',
    '24 小时降水量最大为 27 mm。', 'The maximum daily rainfall was 22 mm.',
  ]) expect(s.review(claim).status, claim).toBe('reviewed')
  const show = s.display()
  expect(show('Field (2022) reports a daily maximum rainfall of 31.6 mm.')).toContain('unverified')
  expect(show('最大单场降水量为 22 毫米（Field, 2022）。')).toContain('量值口径未核验')
})

test('paired method intervals are not event durations or additional observations', () => {
  const s = comparison('The rainfall amount was 11.7 mm.', 'The maximum event total was 7 mm.',
    'We selected the highest single-event rainfall. Events were separated by a 90-minute dry gap.')
  for (const claim of ['整个过程累计降水量为 11.7 mm。', '降雨持续 1.5 小时。']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  expect(s.review('The separation gap was 1.5 hours.').status).toBe('reviewed')
  expect(s.review('单场降水量最高为 11.7 mm。').status).toBe('reviewed')
})

for (const [scope, original, wrong, right] of [
  ['origin', 'The estimated rainfall was 31.5 mm.', '实测降雨量为 31.5 毫米。', '推算降雨量为 31.5 毫米。'],
  ['product', 'The reanalysis air temperature was 10 °C.', '预报气温为 10 ℃。', '再分析气温为 10 ℃。'],
  ['spatial support', 'A station recorded rainfall of 9.2 mm.', '区域平均降水量为 9.2 mm。', '该站降水量为 9.2 mm。'],
  ['temporal support', 'Instantaneous runoff was 5.8 mm.', '累计径流量为 5.8 mm。', '瞬时径流量为 5.8 mm。'],
  ['model role', 'The baseline forecast wind speed was 6.2 m/s.', '候选模型预报风速为 6.2 m/s。', '基线模型预报风速为 6.2 m/s。'],
  ['level', 'The wind speed at 850 hPa was 13 m/s.', '700 hPa 层风速为 13 m/s。', '85000 Pa 层风速为 13 m/s。'],
  ['valid time', 'The air temperature at 2021-03-02T17:00Z was 4 °C.',
    '2021-03-02T17:00+08:00 的气温为 4 ℃。', '2021-03-03T01:00+08:00 的气温为 4 ℃。'],
  ['calendar interval', 'Rainfall from 2018-06-01 to 2018-06-08 totaled 52 mm.',
    '2018-06-02 至 2018-06-09 累计降水 52 mm。', '2018-06-01 至 2018-06-08 累计降水 52 mm。'],
  ['calendar day', 'On 2017-08-12, rainfall totaled 9 mm.',
    '2017年8月13日，累计降水量为 9 毫米。', '2017年8月12日，累计降水量为 9 毫米。'],
  ['issue and valid times', 'The forecast issued at 2024-08-03T00:00Z had a wind speed of 16 m/s.',
    '有效时刻为 2024-08-03T00:00Z 的预报风速为 16 m/s。', '起报时间为 2024-08-03T08:00+08:00 的预报风速为 16 m/s。'],
] as const) {
  test('the same value cannot transfer between explicit descriptions of ' + scope, () => {
    const s = comparison(original, undefined, '')
    const rejected = s.review(wrong)
    expect(rejected).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
    expect(JSON.stringify(rejected)).not.toContain(original)
    expect(s.review(right).status).toBe('reviewed')
    const show = s.display()
    expect(show(wrong)).toContain('量值口径未核验')
    expect(show(right)).toBe(right)
  })
}

test('an unspecified duplicate value does not resolve contradictory provenance', () => {
  const s = comparison('The model estimated 1.8 mm of rainfall.', 'The rainfall was 1.8 mm.', '')
  expect(s.review('The observed rainfall was 1.8 mm.')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review('The rainfall was 1.8 mm.').status).toBe('reviewed')
  expect(s.review('The estimated rainfall was 1.8 mm.').status).toBe('reviewed')
})

test('unrelated or unanchored labels cannot manufacture time conflicts', () => {
  const s = comparison('Rainfall at 2020-02-29T01:00Z was 11 mm.', undefined, '')
  for (const claim of [
    'Rainfall at 2020-02-29T02:00-00:00 was 11 mm.',
    'Rainfall at 2020-02-29T01:00 was 11 mm.',
    'The 2020-03-01 summary was incomplete. Rainfall was 11 mm.',
  ]) expect(s.review(claim).status, claim).toBe('reviewed')
})

test('a method qualifies a short passage without making nearby measurements or limitations interchangeable', () => {
  const s = comparison('Rainfall was 18 mm. The observed rainfall was 21 mm.', 'Observed rainfall was 22 mm.',
    'Rainfall was estimated from radar.', 'Rainfall was 18 mm.')
  expect(s.review('Observed rainfall was 18 mm.')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review('The estimate was 18 mm. The observed rainfall was 22 mm.').status).toBe('reviewed')
  const show = s.display()
  for (const claim of [
    'We cannot treat 18 mm as a direct observation.',
    '无法将 18 mm 解释为实测降水。',
    'Observed and estimated rainfall differ. Rainfall was 18 mm.',
  ]) expect(show(claim)).toBe(claim)
})

test('a range endpoint, rate, or signed measurement cannot be silently redefined', () => {
  const s = comparison('Gusts ranged from 8–15 m/s. The peak rainfall rate was 6.3 mm/h.',
    'The minimum air temperature was −2.5 °C.', '')
  for (const claim of ['Mean gust speed was 15 m/s.', 'Gusts ranged from 8 to 20 m/s.',
    '降雨累计为 6.3 mm。', 'The minimum air temperature was 2.5 °C.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['Gusts reached a maximum of 15 m/s.', '阵风风速为 8 至 15 m/s。',
    'Peak rainfall rate was 6.3 mm h⁻¹.', '最低气温为 -2.5 ℃。']) {
    expect(s.review(claim).status, claim).toBe('reviewed')
  }
})

test('a shared numeric value cannot transfer an attributed statistic from a different paper', () => {
  const s = comparison(result, 'The 4-day rainfall total was 82.4 mm.', '')
  expect(s.review('One study reports a 4-day rainfall total of 82.4 mm.').status).toBe('reviewed')
  const show = s.display()
  const wrong = 'Field (2022) reports a 4-day rainfall total of 82.4 mm.'
  const valid = wrong.replace('Field', 'Reader')
  expect(show(wrong)).toContain('unverified measurement scope')
  expect(show(valid)).toBe(valid)
  expect(show('4 天累计降水量为 82.4 mm（Field, 2022）。')).toContain('量值口径未核验')
  expect(show(wrong + ' Findings differ.')).toContain('unverified measurement scope')
})

test('a short quote cannot hide the original qualifier or borrow a different finding on that line', () => {
  const s = comparison('The 4-day total rainfall was 96 mm. ' + result, 'The storm total was 67 mm.',
    '', 'rainfall was 82.4 mm.')
  const papers = [s.basis, s.check].map(link => ({ ...link, relation: 'supports' }))
  const fields = { papers, basis: undefined, check: undefined }
  expect(s.review('The 4-day total rainfall was 82.4 mm.', fields)).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  expect(s.review('The maximum single-event rainfall was 82.4 mm.', fields).status).toBe('reviewed')
  expect(s.display()('The 4-day total rainfall was 82.4 mm.')).toContain('unverified measurement scope')
})

test('a discharge duration range cannot become the duration of every event', () => {
  const s = comparison('Peak discharge lasted 2–9 hours.', 'High flow persisted for 14 hours.', '')
  expect(s.review('The peak discharge lasted 9 hours.')).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  expect(s.review('The peak discharge lasted up to 9 hours.').status).toBe('reviewed')
  expect(s.review('The maximum peak discharge duration was 540 minutes.').status).toBe('reviewed')
  expect(s.review('峰值流量持续 2 至 9 小时。').status).toBe('reviewed')
})

test('a saved literature report must correct the actual text and line range before it clears review', () => {
  const s = comparison()
  const quoted = 'Field (2022) reported “' + result + '” (L8)'
  for (const text of [quoted.replace('L8', 'L400'), 'Field (2022) reports a total rainfall of 82.4 mm over 4 days.']) {
    const failed = s.report(text)
    expect(failed).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
    expect(JSON.stringify(failed)).not.toMatch(/82\.4|Field|reading\.md|L400/u)
  }
  expect(s.report(quoted)).toMatchObject({ status: 'reviewed', readBack: 1 })
})
