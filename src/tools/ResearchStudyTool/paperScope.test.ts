import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { studyPublicationFilter } from './publications.js'
import type { StudyRow } from './receipts.js'
import { runStudyAction, studyInput } from './study.js'

const definition = 'For each station we selected the largest storm total within a 4-day window.'
const result = 'The maximum single-event rainfall was 82.4 mm.'

function comparison(first = result, second = 'A peak storm total of 74 mm was observed.', method = definition,
  excerpt = first, secondMethod = method, notice?: string) {
  const rows: StudyRow[] = [{ type: 'user', uuid: 'human', message: { content: 'Compare observations.' } }]
  function pair(name: string, input: object, output: object, content = JSON.stringify(output)) {
    const id = String(rows.length)
    rows.push(
      { uuid: 'a' + id, type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input }] } },
      { uuid: 'r' + id, type: 'user', sourceToolAssistantUUID: 'a' + id, toolUseResult: output,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } },
    )
  }
  function run(input: object) {
    const output = runStudyAction(studyInput.parse(input), rows)
    pair('ResearchStudy', input, output)
    return output
  }
  run({ action: 'plan', purpose: 'literature', objectives: [
    { id: 'a', question: 'Which measurement?', test: 'Check definitions', alternative: 'Different scope' },
  ] })
  function original(author: string, passage: string, quote = passage, doi = '10.1234/site-' + author[0], reader = 'mcp__test__read') {
    const paper = { title: 'Observations by ' + author, doi, author, year: 2022 }
    const scope = author === 'B. Reader' ? secondMethod : method
    const status = notice && author === 'A. Field' ? [notice] : []
    const text = [paper.title, author, '2022', paper.doi, ...status, 'Methods', scope, 'Results', passage].join('\n')
    if (reader.startsWith('mcp__')) {
      pair(reader, { name: author }, {
        name: author, sha256: createHash('sha256').update(text).digest('hex'), offset: 0, next: null, text,
      })
    } else {
      const lines = text.split('\n')
      pair('Read', { file_path: reader }, { type: 'text', file: {
        filePath: reader, content: text, startLine: 1, numLines: lines.length, totalLines: lines.length,
      } }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'))
    }
    const receipts = run({ action: 'inspect' }).receipts as { id: string }[]
    return { id: receipts[0]!.id, quote, scopeQuote: scope || undefined, paper }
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
  const replace = (passage: string, quote = passage, doi?: string, reader?: string) => original('A. Field', passage, quote, doi, reader)
  return { basis, check, review, report, replace, original, display: () => studyPublicationFilter(rows)! }
}

function findings(s: ReturnType<typeof comparison>) {
  return { papers: [s.basis, s.check].map(link => ({ ...link, relation: 'supports' })), basis: undefined, check: undefined }
}

test('an explicit withdrawal keeps the source for inspection but cannot support a scientific finding', () => {
  const s = comparison(undefined, undefined, undefined, undefined, undefined, 'Publication status: Retracted')
  expect(s.review(result)).toMatchObject({ status: 'revise', issues: [{ code: 'identity', link: 'basis' }] })
  expect(s.review(result, { ...findings(s) })).toMatchObject({ status: 'revise', issues: [{ code: 'identity', link: 'papers[0]' }] })
  expect(s.review(result, { verdict: 'inconclusive', limitation: 'Check the withdrawal notice.' })).toMatchObject({
    status: 'partial', assessments: [{ links: [{ notice: { kind: 'withdrawn', line: 5 } }, { section: 'body' }] }],
  })
  const show = s.display()
  expect(show(s.basis.paper.doi)).not.toContain(s.basis.paper.doi)
  expect(show(s.check.paper.doi)).toBe(s.check.paper.doi)
})

test('a withdrawn original may still be listed as historical background beside independent current work', () => {
  const study = comparison(undefined, undefined, undefined, undefined, undefined, 'Status: Withdrawn')
  const other = study.original('C. Author', 'The rain gauge recorded 13 mm of rainfall.')
  const papers = [{ ...study.basis, relation: 'background' },
    { ...study.check, relation: 'supports' }, { ...other, relation: 'supports' }]
  expect(study.review('Both studies report measured precipitation.', { papers, basis: undefined, check: undefined }))
    .toMatchObject({ status: 'reviewed', assessments: [{ synthesis: { supports: 2 } }] })
})

test('a correction carries a printed locator and the corrected body remains reviewable', () => {
  const s = comparison(undefined, undefined, undefined, undefined, undefined, '文章状态：已更正')
  expect(s.review(result)).toMatchObject({ status: 'reviewed', assessments: [{
    links: [{ notice: { kind: 'correction', line: 5 } }, { section: 'body' }],
  }] })
  expect(s.display()(s.basis.paper.doi)).toBe(s.basis.paper.doi)
  expect(s.review('《' + s.basis.paper.title + '》报告单场降水为 11 毫米。').status).toBe('revise')
})

test('allocating a pooled sample to each region requires an explicit denominator in that source', () => {
  const a = 'We used 42 stations across six regions. Each region had the same total number of records.'
  const b = 'The network includes 31 stations with daily records.'
  for (const claim of ['每个区域有 7 个观测站。', 'There were 7 stations per region.', 'Each group contained 6 sites.']) {
    const s = comparison(a, b)
    expect(s.review(claim)).toMatchObject({ status: 'revise' })
    expect(s.report(claim).status).toBe('revise')
    expect(s.display()(claim)).not.toEqual(claim)
  }
  const s = comparison('We sampled 7 stations per region.', b)
  expect(s.review('每个区域有 7 个观测站。').status).toBe('reviewed')
  const display = s.display()
  for (const statement of ['每个区域有 7 个观测站。', 'We plan to sample 5 sites per region.',
    '不能断定每组有 8 个站点。', '假设每组有 6 个事件。', '每组气温下降 1 K。']) {
    expect(display(statement), statement).toBe(statement)
  }
  expect(display('每年有 7 个观测站。')).not.toContain('7 个观测站')
})

test('checks spelled counts on either side without taking the last digit of a range or composite number', () => {
  const source = 'We selected one gauge per basin. Each gauge reported three observations.'
  const other = 'Independent validation used the national monitoring network.'
  const c = comparison(source, other)
  expect(c.review('每个流域只选用 1 个测站，每个测站有 3 个观测值。').status).toBe('reviewed')
  const display = c.display()
  for (const good of ['每流域 1 个测站。', '每个测站三条记录。', 'Each basin had one station.']) {
    expect(display(good)).toBe(good)
  }
  for (const wrong of ['每个流域均选用 2 个站点。', '每个测站有两条记录。', 'Two stations per basin.',
    'Each year had three observations.', '每个站点只考虑 **4 条记录**。']) {
    expect(display(wrong), wrong).not.toBe(wrong)
  }
  for (const unproved of ['We observed twenty one events per year.', 'We observed two to three events per year.',
    '每年有十一场事件。', '每年有二到三场事件。']) {
    const view = comparison(unproved, other).display()
    for (const claim of ['每年有 1 次事件。', '每年有 3 次事件。']) expect(view(claim), unproved).not.toBe(claim)
  }
})

test('one subgroup count does not establish within-group composition or a count in a different paper', () => {
  const p = 'The sample includes 40 events in 4 strata.'
  const s = comparison(p, 'Independent validation covered 10 events per group.')
  expect(s.review('《Observations by A. Field》每组有 10 次事件。').status).toBe('revise')
  const other = comparison(p, 'Independent verification used alternate stations.')
  const display = other.display()
  const result = display('总数相等，则每组 6 个模式、每组 4 个成员。')
  expect(result).not.toContain('6 个模式')
  expect(result).not.toContain('4 个成员')
  expect(display('Each station had 30 samples.')).not.toContain('30 samples')
})

test('matching sample descriptions in located body passages cannot become independent by omitting or relabelling cohorts', () => {
  for (const method of [
    'We used the same ERA5 hourly rainfall sample at station K from 2001 to 2010.',
    '两项分析使用同一批气象站逐小时观测样本，站号 K-201，时段 1985 至 2001 年。',
    'The observations were drawn from sample ID S-R148.',
  ]) {
    const s = comparison(undefined, undefined, method)
    const fields = findings(s)
    const claim = 'Both studies reported storm totals.'
    for (const links of [{}, fields, { ...fields, papers: fields.papers.map((p, i) => ({ ...p, cohort: 'data-' + i })) }]) {
      expect(s.review(claim, links), method).toMatchObject({ status: 'revise', issues: [{ code: 'dependent' }] })
    }
    const scoped = s.review(claim, { ...fields, verdict: 'inconclusive', limitation: 'Same observations.' })
    expect(scoped).toMatchObject({ status: 'partial', assessments: [{ synthesis: { groups: [[0, 1]], supports: 1 } }] })
    expect(JSON.stringify(scoped)).not.toContain(method)
  }
})

test('shared measurement conventions, a provider or a station alone are insufficient to infer shared samples', () => {
  const first = 'We used the hourly rainfall observations at station K from 2001 to 2010.'
  for (const [left, right] of [
    [definition, definition],
    ['The precipitation estimates are based on satellite data.', 'The precipitation estimates are based on satellite data.'],
    [first, first.replace('2001 to 2010', '2011 to 2020')],
    [first, first.replace('station K', 'station Y')],
  ] as const) {
    const s = comparison(undefined, undefined, left, undefined, right)
    expect(s.review('The studies report single-event amounts.', findings(s)).status).toBe('reviewed')
  }
})

test('a fabricated amount or incompatible check cannot pass as a common multi-paper result', () => {
  const s = comparison('Maximum daily rainfall was 62 mm.', 'Maximum hourly rainfall was 62 mm.', '')
  for (const claim of ['Both papers report maximum daily rainfall of 62 mm.', '两篇研究均报告最大日降水为 62 毫米。',
    'The reviewed rainfall maximum is 999 mm.', '研究报告的降雨量为 999 毫米。']) {
    for (const fields of [findings(s), {}]) {
      expect(s.review(claim, fields), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
    }
  }
  expect(s.review('Daily and hourly rainfall had different definitions.', findings(s)).status).toBe('reviewed')
  const show = s.display()
  expect(show('Reader (2022) measured rainfall of 999 mm.')).toContain('unverified measurement scope')
  expect(show('Both papers report maximum daily rainfall of 62 mm.')).toContain('unverified measurement scope')
  expect(show('两篇研究均报告最大日降水为 62 毫米。')).toContain('量值口径未核验')
  const actual = 'Field (2022) reports maximum daily rainfall of 62 mm.'
  expect(show(actual)).toBe(actual)
})

test('a number from a real but different paper fails even with a valid title, DOI or linked source', () => {
  const s = comparison()
  expect(s.review('The reported rainfall maxima depend on the sample.').status).toBe('reviewed')
  const show = s.display()
  const title = s.basis.paper.title
  for (const lead of ['《' + title + '》', s.basis.paper.doi, '[' + title + '](https://doi.org/' + s.basis.paper.doi + ')']) {
    const correct = lead + ' reports a maximum event rainfall of 82.4 mm.'
    expect(show(correct)).toBe(correct)
    expect(show(lead + ' reports a maximum event rainfall of 74 mm.')).toContain('unverified measurement scope')
  }
  const trailing = '最大单场降水为 74 毫米（' + s.basis.paper.doi + '）。'
  expect(show(trailing)).toContain('量值口径未核验')
  expect(s.report(trailing)).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
  const independent = 'Field (2022) reports a maximum of 82.4 mm. Reader (2022) reports 74 mm.'
  expect(show(independent)).toBe(independent)
})

test('a review binds a measurement to its explicit title before checking or indexing the sentence', () => {
  const s = comparison()
  const title = s.basis.paper.title
  for (const claim of [
    '《' + title + '》报告最大单场降水为 74 毫米。',
    '“' + title + '” reports a maximum single-event rainfall of 74 mm.',
    '＂' + title + '＂报告最大单场降水为 74 毫米。',
    'A peak storm total of 74 mm was observed (『' + title + '』).',
  ]) {
    for (const fields of [{}, findings(s)]) {
      expect(s.review(claim, fields), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
    }
    const qualified = comparison().review(claim, { verdict: 'inconclusive', limitation: 'The readings need checking.' })
    expect(qualified).toMatchObject({ status: 'partial', assessments: [{ statements: {
      checks: [{ sentence: 1, kind: 'unlocated', links: [] }], unlocated: [1],
    } }] })
  }
  // A period in an author's initial is part of the title, not a sentence break.
  const correct = '《' + title + '》报告最大单场降水为 82.4 毫米。另一组最大单场降水为 74 毫米。'
  expect(s.review(correct, { basis: s.check, check: s.basis })).toMatchObject({
    status: 'reviewed', assessments: [{ statements: { checks: [
      { sentence: 1, kind: 'measurement', links: [1] }, { sentence: 2, kind: 'measurement', links: [0] },
    ] } }],
  })
  expect(s.review('《' + title + ' revised》报告最大单场降水为 82.4 毫米。')).toMatchObject({
    status: 'revise', issues: [{ code: 'citation' }],
  })
})

test('multiple titles in one sentence cannot exchange results or borrow a joint finding', () => {
  const s = comparison()
  const first = '《' + s.basis.paper.title + '》'
  const second = '《' + s.check.paper.title + '》'
  const paired = (a: number, b: number) => first + '报告最大单场降水为 ' + a + ' mm，' + second + '报告为 ' + b + ' mm。'
  expect(s.review(paired(74, 82.4))).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review(paired(82.4, 74))).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
    checks: [{ sentence: 1, kind: 'synthesis', links: [] }],
  } }] })
  expect(s.review(first + '和' + second + '均报告单场降水为 74 mm。')).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
  const same = comparison(result, result, '')
  expect(same.review(first + '和' + second + '两项研究均报告单场降水为 82.4 mm。').status).toBe('reviewed')
  expect(same.review(second + '报告单场降水为 82.4 mm。')).toMatchObject({
    status: 'reviewed', assessments: [{ statements: { checks: [{ sentence: 1, kind: 'measurement', links: [1] }] } }],
  })
})

test('a named background paper cannot borrow support from the two other papers', () => {
  const s = comparison(result, result, '')
  const background = s.original('C. Forecaster', 'A peak storm total of 74 mm was observed.')
  const fields = findings(s)
  fields.papers.push({ ...background, relation: 'background' })
  expect(s.review('Both studies report a maximum event rainfall of 82.4 mm.', fields).status).toBe('reviewed')
  expect(s.review('《' + background.paper.title + '》报告单场降水为 82.4 mm。', fields)).toMatchObject({
    status: 'revise', issues: [{ code: 'alignment' }],
  })
})

test('each statement in a synthesis distinguishes body matches from interpretation without repeating text', () => {
  const s = comparison()
  const output = s.review('最大单场降水为 82.4 毫米。另一组最大单场降水为 74 毫米。差异可能源于抽样。', findings(s))
  expect(output).toMatchObject({ status: 'reviewed', assessments: [{ statements: { checks: [
    { sentence: 1, kind: 'measurement', links: [0] },
    { sentence: 2, kind: 'measurement', links: [1] },
    { sentence: 3, kind: 'interpretation', links: [] },
  ] } }] })
  expect(JSON.stringify(output)).not.toContain('差异可能源于抽样')
  const swapped = s.review('The maximum single-event rainfall was 82.4 mm. A peak storm total of 74 mm was observed.',
    { basis: s.check, check: s.basis })
  expect(swapped).toMatchObject({ assessments: [{ statements: { checks: [
    { sentence: 1, kind: 'verbatim', links: [1] }, { sentence: 2, kind: 'verbatim', links: [0] },
  ] } }] })
})

test('a statement on a rejected finding cannot borrow a matching value from a different claim', () => {
  const s = comparison()
  const review = s.review('The event maximum was 999 mm. Another study measured 74 mm.',
    { verdict: 'inconclusive', limitation: 'No common domain.' })
  expect(review).toMatchObject({ status: 'partial', assessments: [{ statements: { checks: [
    { sentence: 1, kind: 'unlocated', links: [] }, { sentence: 2, kind: 'measurement', links: [1] },
  ] } }] })
})

test('equivalent pressure, distance and rate prefixes preserve the measurement and its denominator', () => {
  const s = comparison('The station measured rainfall of 1.27 cm.', 'The peak rainfall rate was 2.1 cm/h.', '')
  expect(s.review('The station measured rainfall of 12.7 mm.').status).toBe('reviewed')
  expect(s.review('The peak rainfall rate was 21 mm/h.').status).toBe('reviewed')
  for (const claim of ['The peak rainfall rate was 21 mm/d.', 'The rainfall was 12.7 cm.', 'The peak rainfall was 21 mm.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
})

test('agreement requires a compatible reading per work while a comparison can retain different values', () => {
  const s = comparison()
  const fields = findings(s)
  expect(s.review('Both papers agree on an event rainfall maximum of 82.4 mm.', fields)).toMatchObject({ status: 'revise' })
  for (const claim of [
    '两篇论文分别报告单场雨量 82.4 mm 和 74 mm。',
    'One paper reports 82.4 mm for the maximum storm total.',
    'Reported single-event amounts ranged from 74 to 82.4 mm.',
  ]) expect(s.review(claim, fields).status, claim).toBe('reviewed')
  const shared = comparison('The peak daily rainfall was 62 mm.', 'Peak daily precipitation was 62 mm.', '')
  expect(shared.review('Both studies report daily rainfall maxima of 62 mm.', findings(shared)).status).toBe('reviewed')
})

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

test('a station code and its reading stay together through review, display and report read-back', () => {
  const s = comparison('At station 001, observed rainfall was 13 mm.', 'Station 1 recorded rainfall of 7 mm.', '')
  const right = '站号 001 的实测降水为 13 mm，站号 1 的实测降水为 7 mm。'
  const swapped = '站号 1 的实测降水为 13 mm，站号 001 的实测降水为 7 mm。'
  expect(s.review(swapped)).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review(right)).toMatchObject({ status: 'reviewed' })
  const show = s.display()
  expect(show(right)).toBe(right)
  expect(show(swapped).match(/量值口径未核验/gu)).toHaveLength(2)
  expect(s.report('Field (2022) reported 13 mm of rainfall at station 1.')).toMatchObject({
    status: 'revise', issues: [{ code: 'citation' }],
  })
})

test('an explicit station assignment requires an exact code in the cited result or its linked method', () => {
  const s = comparison('The measured wind speed was 12 m/s.', 'The wind speed was 12 m/s.',
    'Wind speed was measured at station ID Ab-071.', undefined, '')
  for (const claim of [
    'Station ID AB-071 recorded wind speed of 12 m/s.',
    '《' + s.check.paper.title + '》报告站号 Ab-071 的风速为 12 m/s。',
    'Station ID Ab-071 recorded wind speed of 12 m/s at station ID QQ-071.',
  ]) expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review('测站编号 Ab-071 的风速为 12 m/s。')).toMatchObject({ status: 'reviewed',
    assessments: [{ statements: { checks: [{ kind: 'measurement', links: [0] }] } }] })
  expect(s.review('Wind speed was 12 m/s.').status).toBe('reviewed')
})

test('station codes also constrain duration and point support without turning prose into a station', () => {
  const duration = comparison('The storm duration at station 510 was 6 hours.', undefined, '')
  expect(duration.review('站点 505 的风暴持续 6 小时。')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(duration.review('站点 510 的风暴持续 6 小时。').status).toBe('reviewed')
  const speed = comparison('Station 510 recorded a wind speed of 12 m/s.', undefined, '')
  expect(speed.review('区域平均风速为 12 m/s。')).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(speed.review('Station 510 recorded a wind speed of 12 m/s.').status).toBe('reviewed')
  const airport = comparison('At station code KSEA, wind speed was 12 m/s.', undefined, '')
  expect(airport.review('Station ID = KSEA recorded a wind speed of 12 m/s.').status).toBe('reviewed')
  expect(airport.review('Station ID = KSEA recorded a wind speed of 12 m/s at station 003.').status).toBe('revise')
  const prose = comparison('The wind speed was 12 m/s.', undefined, '')
  expect(prose.review('A station identifier was available for the wind speed of 12 m/s.').status).toBe('reviewed')
})

test('a measurement next to a generic site label cannot become an identifier', () => {
  const s = comparison('The wind speed at the station was 12 m/s.', undefined, '')
  for (const claim of ['At the station 12 m/s was recorded.', 'At the site, wind speed was 12 m/s.', '该站风速为 12 m/s。']) {
    expect(s.review(claim).status, claim).toBe('reviewed')
  }
})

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

test('knots and Fahrenheit readings require the cited paper, retaining Unicode unit spellings and section numbers', () => {
  const s = comparison('The wind speed was 12 kt. The air temperature was −4 ℉.',
    'The wind speed was 14 knots. The air temperature was 6 °F.', '')
  for (const claim of ['The wind speed was 99 kn.', 'The air temperature was 4 °F.',
    '风速为 19 节。', '气温为 8 华氏度。']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['The wind speed was 12 knots.', 'The air temperature was −4 degrees Fahrenheit.',
    '第 2 节报告风速为 12 节。', '第 3 節的風速為 14 節。', '气温为 -4 华氏度。']) {
    expect(s.review(claim).status, claim).toBe('reviewed')
  }
  const show = s.display()
  for (const wrong of ['Field (2022) reports a wind speed of 14 kt.', 'Reader (2022) reports −4 ℉.']) {
    expect(show(wrong)).toContain('unverified measurement scope')
  }
  for (const good of ['Reader (2022) reports a wind speed of 14 kn.', 'Field (2022) reports −4 °F.',
    'Field (2022) 第 2 节报告风速为 12 节。']) expect(show(good)).toBe(good)
})

test('surface energy and flux keep square metres, SI case and the attributed paper', () => {
  const s = comparison('The flux was 123 W m−2. The accumulated energy was 1.25 MJ m⁻².',
    'The flux was 118 W/m². The accumulated energy was 129 J/m^2.', '')
  for (const claim of ['Flux reached 124 W/m².', 'The energy was 1.25 J m-2.', 'The flux was 123 J/m2.',
    'The energy was 1.25 mJ/m².', 'The flux was 123 mW m⁻².', 'Energy reached 129 MJ m^-2.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['辐射通量是 123 W/m²。', 'Energy reached 1250000 J/m2.', 'Flux was 118 W·m⁻².',
    'The energy was 1.25 MJ / m^2.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
      checks: [{ kind: 'measurement' }],
    } }] })
  }
  const show = s.display()
  expect(show('Field (2022) reported 118 W m-2.')).not.toContain('118 W m-2')
  const cited = 'Reader (2022) reported 118 W m-2.'
  expect(show(cited)).toBe(cited)
})

test('water mass, mass flux and mixing ratio retain their complete denominators', () => {
  const s = comparison('Precipitation was 2 kg m-2. Specific humidity was 7.5 g kg⁻¹.',
    'Precipitation was 3 kg m−2 s⁻¹. Specific humidity was 0.006 kg/kg.', '')
  for (const claim of ['Precipitation was 3 kg/m².', 'Precipitation was 2 kg m⁻² s⁻¹.',
    '比湿为 6.1 g/kg。', 'Specific humidity was 7.5 kg/kg.', 'Precipitation was 3 kg/m²/h.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['降水量为 2 kg/m²。', 'Precipitation was 3 kg/m^2/s.', 'The flux was 3 kg·m⁻²·s⁻¹.',
    'Specific humidity was 0.0075 kg/kg.', '比湿为 6 g/kg。']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
      checks: [{ kind: 'measurement' }],
    } }] })
  }
})

test('pressure tendencies cannot stand in for a pressure level, even before a line-end qualifier', () => {
  const s = comparison('Wind speed at 85 kPa was 36 kph. The pressure tendency was −2 Pa s⁻¹.',
    'The air pressure was 991 mb. The pressure tendency was 0.8 hPa/s.', '')
  for (const claim of ['The air pressure was −2 Pa.', 'Air pressure was 80 Pa.', 'Pressure tendency was 991 mb/s.',
    'The pressure tendency was 0.8 hPa h−1.', '700 hPa 层风速为 36 km/h。', 'The wind speed was 72 kph.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['850 hPa 层风速为 36 km/h。', 'Air pressure was 99.1 kPa.', 'Pressure was 991 mbar.',
    'The pressure tendency was -2 Pa/s.', 'Pressure tendency was 80 Pa s^-1.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
      checks: [{ kind: 'measurement' }],
    } }] })
  }
})

test('percent is a percentage and identifiers, byte sizes and ordinary English are not weather quantities', () => {
  const s = comparison('Relative humidity was 82 percent.', 'The other site had relative humidity of 75%.', '')
  expect(s.review('相对湿度为 82％。').status).toBe('reviewed')
  expect(s.review('Relative humidity was 83 percent.').status).toBe('revise')
  expect(s.review('Humidity rose by 82 percentage points.').status).toBe('revise')
  const show = s.display()
  for (const text of ['Field (2022) used 32 MB files.', 'Reader (2022) lists 7 papers and 9 percentiles.',
    'Field (2022) used 12 kN.', 'Field (2022) references row_25 and 11 members.']) {
    expect(show(text), text).toBe(text)
  }
})

test('spelled time denominators, compact rates and percentage points keep their own scales', () => {
  const s = comparison('The tendency was 8 Pa per second. The air pressure was 90 Pa.',
    'The rate was 7 kg m−2 day−1. Humidity rose by 6 percentage points.', '')
  for (const claim of ['The pressure was 8 Pa.', 'The rate was 7 kg/m².', 'Humidity rose by 6 percent.',
    'Pressure fell by 90 Pa min⁻¹.', 'The rate was 7 kg/m²/s.']) {
    expect(s.review(claim).status, claim).toBe('revise')
  }
  for (const claim of ['The rate was 8 Pas-1.', 'The rate was 7 kg/m²/day.', '湿度上升了 6 个百分点。']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
      checks: [{ kind: 'measurement' }],
    } }] })
  }
})

test('rates retain their Chinese, calendar and inverse denominators from review to delivery', () => {
  const s = comparison('The rainfall was 10 mm. The air temperature was 2 °C.',
    'The rainfall was 25 mm. The reference value was 6 kg/m².', '')
  const wrong = [
    '降水强度为 10 毫米每小时。', '降水强度为 999 毫米/小时。', '降水率为 999 mm/年。',
    'Rainfall was 10 mm per year.', 'Rainfall was 10 mm yr⁻¹.', 'Rainfall was 999 mm/year.',
    'Air temperature rose 2 °C per year.', '升温为 2 摄氏度每十年。', '降水率为 6 kg/m²/秒。',
    '气温每年上升 2 ℃。', 'Rainfall ranged from 10 mm/year to 25 mm/day.',
    'Rainfall was 10 mm/fortnight.', 'Rainfall was 10 mm per fortnight.', 'The flux was 6 kg m⁻² fortnight⁻¹.',
  ]
  for (const claim of wrong) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  expect(s.review('The two studies report different rainfall values.').status).toBe('reviewed')
  const show = s.display()
  for (const claim of wrong) {
    const byline = claim.includes('kg') ? 'Reader' : 'Field'
    expect(show(byline + ' (2022) reports ' + claim), claim).toMatch(/量值口径未核验|unverified measurement scope/u)
  }
})

test('rates in different notations agree without exchanging calendar intervals or SI prefixes', () => {
  const s = comparison('Rainfall was 10 毫米每小时. Annual warming was 0.1 °C/yr. The gust was 8 米/秒.',
    'Warming was 0.3 K decade⁻¹. Rainfall was 30 mm per month. The flux was 4 kg/m²/s.', '')
  for (const claim of [
    '降雨量为 10 毫米。', 'Annual warming was 0.1 °C/decade.', '降水量为 30 毫米每年。',
    'Warming was 0.3 K/year.', '气温为 0.3 K。', '阵风为 8 米/小时。', 'The flux was 4 kg/m²/yr.',
  ]) expect(s.review(claim), claim).toMatchObject({ status: 'revise' })
  for (const claim of [
    'Rainfall was 1 cm/h.', '年升温率为 0.1 摄氏度/年。', 'Warming was 0.3 K per decade.',
    '变暖趋势为 0.3 K/10年。', '气温每年上升 0.1 ℃。', 'Warming was 0.3 K (10 yr)⁻¹.',
    '升温趋势为 0.3 K/(10 a)。', '降水率为 30 毫米/月。', 'Wind gusts reached 8 m s⁻¹.',
    'The flux was 4 kg m-2 per second.', '降水率为 4 kg/m²/秒。',
  ]) {
    expect(s.review(claim), claim).toMatchObject({ status: 'reviewed', assessments: [{ statements: {
      checks: [{ kind: 'measurement' }],
    } }] })
  }
  const show = s.display()
  for (const claim of ['Field (2022) reports 10 mm h⁻¹.', 'Reader (2022) reports 0.3 K per decade.',
    'Field (2022) used 32 MB files.', 'Reader (2022) describes changes per year.']) {
    expect(show(claim), claim).toBe(claim)
  }
})

test('temperature differences and absolute readings cannot trade Fahrenheit values', () => {
  const s = comparison('The air temperature anomaly was 2 °F. The temperature difference was 3 Δ°C.',
    'The air temperature was 8 °F. The soil temperature was 7 ℃.', '')
  for (const claim of ['The air temperature was 2 ℉.', 'The anomaly was 8 Δ°F.', '气温距平为 8 华氏度。',
    'The air temperature was 3 ℃.', 'The soil temperature difference was 7 delta_degC.',
    'The temperature difference was 2 Δ°C.', 'The temperature difference was 3 Δ°F.', 'The event lasted 2 days.']) {
    expect(s.review(claim), claim).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  }
  for (const claim of ['The temperature difference was 2 delta_degF.', '气温距平为 2 ℉。',
    '气温为 8 degF。', '温差为 3 ℃。']) expect(s.review(claim).status, claim).toBe('reviewed')
})

test('wind and temperature intervals can repeat the same scale in different notation', () => {
  const s = comparison('Wind speed ranged from 8 kt to 11 knots.',
    'Air temperature ranges from 42 ℉ to 51 °F.', '')
  for (const claim of ['Wind speed ranged from 8 to 11 kn.', 'Air temperature was 42–51 °F.']) {
    expect(s.review(claim).status, claim).toBe('reviewed')
  }
  for (const claim of ['Wind speed ranged from 8 kt to 13 knots.', 'The temperature difference was 42–51 Δ°F.']) {
    expect(s.review(claim).status, claim).toBe('revise')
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

test('re-reading a correction invalidates that numeric result even with a fresh paper link', () => {
  const old = 'The measured rainfall was 9.5 mm.'
  const current = 'The measured rainfall was 12.7 mm.'
  const s = comparison(old, 'The measured rainfall was 14.25 mm.', '')
  expect(s.review(old).status).toBe('reviewed')
  const basis = s.replace(current)
  expect(s.review(old)).toMatchObject({ status: 'revise', issues: [{ code: 'source' }] })
  const rejected = s.review('实测降水为 9.5 毫米。', { basis })
  expect(rejected).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(JSON.stringify(rejected)).not.toMatch(/9\.5|12\.7|Field/u)
  expect(s.review(current, { basis }).status).toBe('reviewed')
  const show = s.display()
  expect(show('Field (2022) reported measured rainfall of 9.5 mm.')).toContain('unverified measurement scope')
  expect(show('实测降水为 9.5 毫米（Field, 2022）。')).toContain('量值口径未核验')
  const history = 'The previous version of Field (2022) reported measured rainfall of 9.5 mm.'
  expect(show(history)).toBe(history)
  // These were never identified as corrections. They are still not
  // supported by either cited body passage.
  for (const claim of ['The independent runoff record was 9.5 mm.', 'The rainfall in another experiment was 28 mm.']) {
    expect(s.review(claim, { basis })).toMatchObject({ status: 'revise', issues: [{ advice: expect.stringContaining('unlocated reading') }] })
    expect(show(claim)).toBe(claim)
  }
  for (const claim of [
    current, 'The measured rainfall was 14.25 mm.',
    'The previous version reported rainfall of 9.5 mm. The corrected rainfall is 12.7 mm.',
    'Rainfall was corrected from 9.5 mm to 12.7 mm.',
    '旧版实测降水为 9.5 毫米，更正后为 12.7 毫米。',
    '实测降水从 9.5 毫米修订为 12.7 毫米。',
  ]) {
    expect(s.review(claim, { basis }).status, claim).toBe('reviewed')
    expect(show(claim), claim).toBe(claim)
  }
})

test('a different paper at the same path is not a correction, even with a matching byline and title', () => {
  const old = 'The measured rainfall was 8.1 mm.'
  const s = comparison(old, 'The measured rainfall was 13 mm.', '')
  const updated = old.replace('8.1', '11.8')
  const basis = s.replace(updated, updated, '10.1234/different')
  expect(s.review(old, { basis })).toMatchObject({
    status: 'revise', issues: [{ advice: expect.stringContaining('unlocated reading') }],
  })
  expect(s.review(updated, { basis }).status).toBe('reviewed')
  expect(s.display()(old)).toContain('unverified measurement scope')
})

test('the same document can change readers without merging two unrelated connectors', () => {
  const old = 'The wind speed was 3 m/s.'
  const current = 'The wind speed was 8 m/s.'
  for (const [reader, reason] of [['mcp__test__refresh', 'superseded reading'], ['mcp__other__read', 'unlocated reading']] as const) {
    const s = comparison(old, 'The wind speed was 5 m/s.', '')
    const basis = s.replace(current, current, undefined, reader)
    expect(s.review(old, { basis }), reader).toMatchObject({ status: 'revise', issues: [{ advice: expect.stringContaining(reason) }] })
    if (reader === 'mcp__other__read') expect(s.review(old).status).toBe('reviewed')
  }
})

test('a correction at an equivalent Windows path also retires a reading in the same paper', () => {
  const s = comparison('The rainfall was 2 mm.', 'The wind speed was 7 m/s.', '')
  const old = 'The wind speed was 5 m/s.'
  const current = 'The wind speed was 10 m/s.'
  const before = s.replace(old, old, undefined, 'C:\\Studies\\wind.txt')
  expect(s.review(old, { basis: before }).status).toBe('reviewed')
  const basis = s.replace(current, current, undefined, 'c:/studies/./Wind.txt')
  expect(s.review(old, { basis })).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review(current, { basis }).status).toBe('reviewed')
  expect(s.display()('Field (2022) reports a wind speed of 5 m/s.')).toContain('unverified measurement scope')
})

test('a revised reading belongs to its passage and paper, not another number on the same line', () => {
  const original = 'The estimated rainfall was 18 mm. The observed runoff was 11 mm.'
  const s = comparison(original, 'The estimated rainfall was 18 mm.', '', 'rainfall was 18 mm.')
  const updated = original.replace('18 mm', '21 mm')
  const basis = s.replace(updated, 'rainfall was 21 mm.')
  expect(s.review('The estimated rainfall was 18 mm.', { basis }).status).toBe('reviewed')
  const show = s.display()
  const wrong = 'Field (2022) reported estimated rainfall of 18 mm.'
  expect(show(wrong)).toContain('unverified measurement scope')
  for (const claim of [wrong.replace('Field', 'Reader'),
    'Field (2022) reported estimated rainfall of 21 mm.']) expect(show(claim), claim).toBe(claim)
  const runoff = 'Field (2022) reported observed runoff of 11 mm.'
  expect(show(runoff)).toContain('unverified measurement scope')
  expect(s.review('Observed runoff was 11 mm.', { basis: { ...basis, quote: updated } }).status).toBe('reviewed')
  expect(s.display()(runoff)).toBe(runoff)
})

test('a number retained at a second location cannot be treated as globally withdrawn', () => {
  const before = 'The measured rainfall at the first site was 8 mm.'
  const after = 'The measured rainfall at the first site was 17 mm.'
  const other = 'The measured rainfall at the second site was 8 mm.'
  const s = comparison(before + '\n' + other, 'The measured rainfall was 13 mm.', '', before)
  const basis = s.replace(after + '\n' + other, after)
  expect(s.review(before, { basis })).toMatchObject({ status: 'revise', issues: [{ code: 'alignment' }] })
  expect(s.review(after, { basis }).status).toBe('reviewed')
  const current = 'Field (2022) measured rainfall of 8 mm at the second site.'
  expect(s.display()(current)).toContain('unverified measurement scope')
  expect(s.review(other, { basis: { ...basis, quote: other } }).status).toBe('reviewed')
  expect(s.display()(current)).toBe(current)
})

test('an unchanged reread preserves the correction and a later rollback uses the immediately prior version', () => {
  const before = 'The wind speed was 15 m/s.'
  const after = 'The wind speed was 23 m/s.'
  const s = comparison(before, 'The wind speed was 11 m/s.', '')
  s.replace(after)
  const same = s.replace(after)
  expect(s.review(before, { basis: same }).status).toBe('revise')
  expect(s.review(after, { basis: same }).status).toBe('reviewed')
  const restored = s.replace(before)
  expect(s.review(after, { basis: restored }).status).toBe('revise')
  expect(s.review(before, { basis: restored }).status).toBe('reviewed')
})
