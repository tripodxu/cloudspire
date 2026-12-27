import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { compareWork } from './analysis.js'
import { runInput } from './contracts.js'

function compare(...quotes: string[]) {
  const materials = quotes.map((text, i) => ({ title: 'study-' + i, text }))
  const input = runInput.parse({
    requestId: 'compare', language: 'zh', question: '这些资料给出哪些结果？', materials,
    chosen: { online: false }, budget: { calls: 0, tokens: 0, concurrency: 1, seconds: 10 }, strategy: 'batch',
  })
  const evidence = materials.map(({ title, text }) => ({
    title, quote: text, upstream: title,
    ref: createEvidenceRef({
      kind: 'artifact', scopeId: 'scope', sourceId: title, revision: 'r1', unitId: 'p1', text,
    }, 0, text.length),
  }))
  return compareWork(input, [], evidence, [])
}

test('extracts weather measurements without changing passages or their evidence anchors', () => {
  const rain = '资料 A 使用 ERA5，24 小时降水 RMSE 为 12 mm，FSS 为 0.52。'
  const wind = '资料 B 的 850 hPa 气温偏差为 -2 °C，风速偏差为 3 m/s。'
  const { works, evidence } = compare(rain, wind)
  expect(works[0]!.datasets).toEqual(['ERA5'])
  expect(works[0]!.conditions).toContain('24 小时')
  expect(works[0]!.metrics).toEqual(['RMSE 为 12 mm', 'FSS 为 0.52'])
  expect(works[1]!.conditions).toContain('850 hPa')
  expect(works[1]!.metrics).toEqual(['气温偏差为 -2 °C', '风速偏差为 3 m/s'])
  expect(works.map(work => work.text)).toEqual([rain, wind])
  expect(works.map(work => work.links[0]!.ref)).toEqual(evidence.map(item => item.ref))
})

test('keeps levels, dates and time windows out of effect measurements', () => {
  const { works } = compare('ERA5-Land 在 2023-07-01 00 UTC 的 850 hPa、500 hPa 场，预报时效 6 h。')
  expect(works[0]!.datasets).toEqual(['ERA5-Land'])
  expect(works[0]!.metrics).toEqual([])
})

test('retains a named product release and a rate without guessing a rain amount', () => {
  const { works } = compare('IMERG V07B estimates a rain rate of 2.5 mm/h.')
  expect(works[0]!.datasets).toContain('IMERG')
  expect(works[0]!.versions).toContain('V07B')
  expect(works[0]!.metrics.join(' ')).toContain('2.5 mm/h')
})

test('groups only verbatim repeats and keeps case, signs, exponents and releases attached to their own anchors', () => {
  const distinct = [
    '功率 1 mW。', '功率 1 MW。', '测量值 1 Pa。', '测量值 1 pA。', '经度 -12°。', '经度 +12°。',
    '发布 V07B。', '发布 V07b。', '面积 1 m²。', '面积 1 m2。',
  ]
  const { works, evidence } = compare(...distinct, distinct[0]!)
  expect(works.map(work => work.text)).toEqual(distinct)
  for (const work of works) {
    expect(work.links.map(link => link.ref)).toEqual(evidence.filter(e => e.quote === work.text).map(e => e.ref))
  }
})

test('distinguishes quantities measured at the same level and levels of the same quantity', () => {
  const { conflicts } = compare(
    'ERA5 850 hPa 气温 RMSE 下降。', 'ERA5 850 hPa 风速 RMSE 提高。', 'ERA5 500 hPa 气温 RMSE 提高。',
  )
  expect(conflicts).toEqual([])
})

test('respects weather windows even when a product and physical unit are not supplied', () => {
  const { conflicts } = compare('集合方案的 24 小时降水预报准确率提高。', '集合方案的 6 小时降水预报准确率下降。')
  expect(conflicts).toEqual([])
})

test('recognizes the same time window and rain rate in equivalent notation', () => {
  const { conflicts } = compare('IMERG V07 24 小时降水 RMSE 下降了 1 mm h-1。', 'IMERG V07 24h 降水 RMSE 提高了 2 mm/h。')
  expect(conflicts.map(group => group.links.map(link => link.ref.sourceId))).toEqual([['study-0', 'study-1']])
})

for (const [first, swapped, same] of [
  [
    'ERA5 预报时效 24 小时，6 小时累计降水 RMSE 下降了 1 mm。',
    'ERA5 预报时效 6 小时，24 小时累计降水 RMSE 增加了 1 mm。',
    'ERA5 6 小时累计降水，预报时效 24 小时，RMSE 增加了 1 mm。',
  ],
  [
    'ERA5 rainfall RMSE decreased for a 6-hour accumulation at 24-hour lead time.',
    'ERA5 rainfall RMSE increased for a 24-hour accumulation at 6-hour lead time.',
    'At a lead time of 24h, ERA5 rainfall RMSE increased for a 6-hour accumulation.',
  ],
] as const) {
  test('binds lead time and accumulation to their own durations in ' + first, () => {
    const report = compare(first, swapped)
    expect(report.works.map(work => work.text)).toEqual([first, swapped])
    expect(report.works.map(work => work.links[0]!.ref)).toEqual(report.evidence.map(row => row.ref))
    expect(report.conflicts).toEqual([])
    expect(report.gaps.join(' ')).toContain('口径')
    const matched = compare(first, same)
    expect(matched.conflicts).toHaveLength(1)
    expect(matched.gaps.join(' ')).not.toContain('口径')
  })
}

test('does not assume a shared duration establishes the same lead and accumulation', () => {
  for (const condition of ['预报时效 24 小时', '预报时效 24 小时，24 小时累计']) {
    const report = compare('ERA5 ' + condition + '降水 RMSE 下降。', 'ERA5 24 小时累计降水 RMSE 增加。')
    expect(report.conflicts).toEqual([])
    expect(report.gaps.join(' ')).toContain('口径')
  }
})

test('equivalent lead time and accumulation abbreviations preserve real opposition', () => {
  expect(compare(
    'ERA5 6 小时累计降水，预报时效 24 小时，RMSE 下降。',
    'ERA5 时效 24h，累计 6h 降水 RMSE 增加。',
  ).conflicts).toHaveLength(1)
  expect(compare(
    'ERA5 rainfall RMSE decreased for a 6-hour accumulation at 24-hour lead time.',
    'At a 24-h forecast lead time, ERA5 rainfall RMSE increased for a 6-h accumulation.',
  ).conflicts).toHaveLength(1)
})

for (const [first, different, same] of [
  [
    '以1981–2010年为基准，ERA5 气温距平 MAE 下降。',
    '以1991–2020年为基准，ERA5 气温距平 MAE 增加。',
    '参考期为 1981 至 2010 年，ERA5 气温距平 MAE 增加。',
  ],
  [
    'Using 1981–2010 climate normals, ERA5 temperature MAE decreased.',
    'Using 1991–2020 climate normals, ERA5 temperature MAE increased.',
    'ERA5 temperature MAE increased for the reference period 1981-2010.',
  ],
  [
    'ERA5 temperature MAE decreased using climate normals (1981–2010).',
    'ERA5 temperature MAE increased using climate normals (1991–2020).',
    'ERA5 temperature MAE increased using 1981–2010 climate normals.',
  ],
  [
    '采用1981—2010年气候平均值，ERA5 气温 MAE 增加。',
    '采用1991—2020年气候平均值，ERA5 气温 MAE 降低。',
    '参考期（1981～2010年），ERA5 气温 MAE 降低。',
  ],
  [
    '验证期为 2001—2010 年，ERA5 降水 FSS 提高。',
    '验证期为 2011—2020 年，ERA5 降水 FSS 下降。',
    'ERA5 降水 FSS 下降，检验期 2001年至2010年。',
  ],
  [
    '参考期 1981–2010 年，验证期 1991–2020 年，ERA5 气温 MAE 下降。',
    '参考期 1991–2020 年，验证期 1981–2010 年，ERA5 气温 MAE 提高。',
    '验证期 1991-2020 年，参考期 1981‑2010 年，ERA5 气温 MAE 提高。',
  ],
  [
    'ERA5 MAE decreased. Reference period: 1981-2010. Validation period: 1991-2020.',
    'ERA5 MAE increased. Reference period: 1991-2020. Validation period: 1981-2010.',
    'ERA5 MAE increased. Verification period 1991 to 2020. Reference period 1981–2010.',
  ],
  [
    'ERA5 年尺度 Rx1day 降水偏差下降了 1 mm。',
    'ERA5 月尺度 Rx1day 降水偏差增加了 1 mm。',
    'ERA5 年度 Rx1day 降水偏差增加了 1 mm。',
  ],
  ['ERA5 annual Rx1day increased.', 'ERA5 monthly Rx1day decreased.', 'ERA5 yearly Rx1day decreased.'],
  ['聚合期为月度，ERA5 Rx1day 增加。', '聚合期为年度，ERA5 Rx1day 下降。', 'ERA5 Rx1day 按月聚合，数值下降。'],
  ['ERA5 monthly rainfall FSS increased.', 'ERA5 annual rainfall FSS decreased.', 'ERA5 monthly rainfall FSS decreased.'],
] as const) {
  test('calendar roles distinguish conditions in ' + first, () => {
    const report = compare(first, different)
    expect(report.conflicts).toHaveLength(0)
    expect(report.gaps.join(' ')).toContain('口径')
    expect(report.works.map(work => work.text)).toEqual([first, different])
    expect(report.works.map(work => work.links[0]!.ref)).toEqual(report.evidence.map(item => item.ref))
    expect(report.works.every(work => work.conditions.length > 0 && !work.conditions.includes('1day'))).toBe(true)
    const control = compare(first, same)
    expect(control.conflicts).toHaveLength(1)
    expect(control.gaps.join(' ')).not.toContain('口径')
  })
}

test('calendar roles exclude publication metadata, release digits and the Rx1day name', () => {
  const report = compare(
    'Published in 2010, ERA5 Rx1day increased.',
    'Published in 2020, ERA5 Rx1day decreased.',
  )
  expect(report.conflicts).toHaveLength(1)
  for (const work of report.works) expect(work.conditions).toEqual([])
  for (const text of [
    'ERA5 Rx1day increased in papers published during 1981–2010.',
    'ERA5 Rx1day increased in release v1981-2010.',
    'ERA5 Rx1day increased. Reference period v1981-2010.',
    'ERA5 Rx1day annual report published in 2020 states an increase.',
    'ERA5 Rx1day 年度报告发表于 2020 年。',
    'ERA5 年度报告发表于 2020 年，Rx1day 提高。',
  ]) expect(compare(text).works[0]!.conditions).toEqual([])
})

test('calendar roles still constrain comparison when eight other conditions fill the display', () => {
  const prefix = Array.from({ length: 8 }, (_, i) => '条件: A' + i + '。').join('')
  const report = compare(prefix + '验证期 2001–2010，ERA5 降水 FSS 提高。', prefix + 'ERA5 降水 FSS 下降。')
  expect(report.works[0]!.conditions).toHaveLength(8)
  expect(report.conflicts).toHaveLength(0)
  expect(report.gaps.join(' ')).toContain('口径')
})

for (const [difference, text] of [
  ['rate versus amount', 'IMERG V07 24 小时降水 RMSE 提高了 2 mm/h。'],
  ['different duration', 'IMERG V07 6 小时降水 RMSE 提高了 2 mm。'],
  ['different release', 'IMERG V06 24 小时降水 RMSE 提高了 2 mm。'],
  ['different metric', 'IMERG V07 24 小时降水 FSS 提高了 0.05。'],
  ['different dataset', 'ERA5 V07 24 小时降水 RMSE 提高了 2 mm。'],
  ['unspecified measure', 'IMERG V07 24 小时降水预报提高了。'],
] as const) {
  test('does not infer opposition from ' + difference, () => {
    const report = compare('IMERG V07 24 小时降水 RMSE 下降了 1 mm。', text)
    expect(report.works).toHaveLength(2)
    expect(report.conflicts).toEqual([])
  })
}

test('separates opposing measurements and keeps a third unrelated condition out of both', () => {
  const { conflicts } = compare(
    'ERA5 24 小时降水 RMSE 下降了 1 mm。', 'ERA5 24 小时降水 RMSE 提高了 2 mm。',
    'ERA5 24 小时降水 FSS 提高了 0.1。', 'ERA5 24 小时降水 FSS 下降了 0.2。',
    'ERA5 6 小时降水 RMSE 提高了 1 mm。',
  )
  expect(conflicts.map(group => group.links.map(link => link.ref.sourceId).sort())).toEqual([
    ['study-0', 'study-1'], ['study-2', 'study-3'],
  ])
  expect(new Set(conflicts.flatMap(group => group.links.map(link => link.claimId))).size).toBe(2)
})

test('keeps independent software disputes separate, including negative findings in other releases', () => {
  const { conflicts } = compare(
    'Raster caching improves frame rate on static scenes in v1.0.',
    'Raster caching does not improve frame rate on static scenes in v2.0.',
    'Delta encoding reduces transfer time on archive chunks.',
    'Delta encoding does not reduce transfer time on archive chunks.',
  )
  expect(conflicts.map(group => group.links.map(link => [link.ref.sourceId, link.relation]))).toEqual([
    [['study-0', 'supports'], ['study-1', 'contradicts']],
    [['study-2', 'supports'], ['study-3', 'contradicts']],
  ])
})

for (const [one, other] of [
  ['降水阈值 10 mm', '降水阈值 25 mm'],
  ['降水 ≥ 10 mm', '降水 > 10 mm'],
  ['10 mm 阈值', '25 mm 阈值'],
  ['5 km 邻域', '15 km 邻域'],
  ['5×5 邻域', '9×9 邻域'],
  ['00 UTC 起报', '12 UTC 起报'],
  ['00:00 UTC+08:00 起报', '00:00 UTC+00:00 起报'],
] as const) {
  test('requires matching event definitions for ' + one + ' and ' + other, () => {
    const result = compare('ERA5 24 小时降水预报 ' + one + ' FSS 提高。', 'ERA5 24 小时降水预报 ' + other + ' FSS 下降。')
    expect(result.conflicts).toEqual([])
    expect(result.gaps.join(' ')).toContain('口径')
    const equal = compare('ERA5 24 小时降水预报 ' + one + ' FSS 提高。', 'ERA5 24 小时降水预报 ' + one + ' FSS 下降。')
    expect(equal.conflicts).toHaveLength(1)
    expect(equal.gaps.join(' ')).not.toContain('口径')
  })
}

test('a matched error improvement agrees with falling error and disagrees with rising error', () => {
  const { conflicts } = compare(
    'ERA5 temperature RMSE improved.', 'ERA5 temperature RMSE decreased.', 'ERA5 temperature RMSE increased.',
  )
  expect(conflicts).toHaveLength(1)
  expect(conflicts[0]!.links.map(l => [l.ref.sourceId, l.relation])).toEqual([
    ['study-0', 'supports'], ['study-1', 'supports'], ['study-2', 'contradicts'],
  ])
})

for (const [one, other] of [
  ['降水超过 25 mm', '降水超过 50 mm'],
  ['降水超过 25 mm', '降水不少于 25 mm'],
  ['降水低于 25 mm', '降水不超过 25 mm'],
  ['降水超过 25 mm', '降水超过 25 mm/h'],
  ['rainfall above 25 mm', 'rainfall at least 25 mm'],
  ['rainfall below 25 mm', 'rainfall below 50 mm'],
] as const) {
  test('rainfall event wording distinguishes ' + one + ' from ' + other, () => {
    const report = /\p{Script=Han}/u.test(one)
      ? compare('ERA5 24 小时' + one + ' 的 FSS 提高。', 'ERA5 24 小时' + other + ' 的 FSS 下降。')
      : compare('ERA5 FSS increased for ' + one + '.', 'ERA5 FSS decreased for ' + other + '.')
    expect(report.conflicts).toHaveLength(0)
    expect(report.gaps.join(' ')).toContain('口径')
  })
}

for (const [words, symbol] of [
  ['超过', '>'], ['不少于', '≥'], ['低于', '<'], ['不超过', '<='],
  ['exceeding', '>'], ['at least', '>='], ['no less than', '≥'], ['lower than', '<'], ['at most', '≤'],
] as const) {
  test('rainfall event wording ' + words + ' is equivalent to ' + symbol, () => {
    const statements = /[a-z]/.test(words)
      ? ['ERA5 FSS increased for rainfall ' + words + ' 25 mm.', 'ERA5 FSS decreased for rainfall ' + symbol + ' 25 mm.']
      : ['ERA5 24 小时降水' + words + ' 25 mm 的 FSS 提高。', 'ERA5 24 小时降水 ' + symbol + ' 25 mm 的 FSS 下降。']
    const report = compare(...statements)
    expect(report.works[0]!.text).toBe(statements[0])
    expect(report.works[0]!.conditions.join(' ')).toContain(words + ' 25 mm')
    expect(report.conflicts).toHaveLength(1)
    expect(report.gaps.join(' ')).not.toContain('口径')
  })
}

test('rainfall event wording does not negate the claimed change or hide real negation', () => {
  const first = 'ERA5 FSS increased for rainfall no less than 25 mm.'
  expect(compare(first, 'ERA5 FSS increased for rainfall >= 25 mm.').conflicts).toHaveLength(0)
  expect(compare(first, 'ERA5 FSS did not increase for rainfall >= 25 mm.').conflicts).toHaveLength(1)
})

test('rainfall event wording accepts equivalent rates and conditional clauses', () => {
  expect(compare(
    'ERA5 降水超过 25 mm 时，FSS 提高。', 'ERA5 降水 > 25 mm 的 FSS 下降。',
  ).conflicts).toHaveLength(1)
  for (const first of [
    'When rainfall exceeds 25 mm/h, ERA5 FSS increased.',
    'ERA5 FSS increased when rainfall exceeded 25 mm/h.',
    'ERA5 FSS increased when rainfall was above 25 mm/h.',
    'ERA5 FSS increased for a rainfall threshold above 25 mm/h.',
  ]) {
    const report = compare(first, 'ERA5 FSS decreased for rainfall > 25 mm h-1.')
    expect(report.conflicts).toHaveLength(1)
    expect(report.gaps.join(' ')).not.toContain('口径')
  }
})

test('rainfall event wording excludes measured amounts, forecast results and error reductions', () => {
  for (const text of [
    'ERA5 降水 RMSE 降低了 1 mm。', 'ERA5 rainfall RMSE decreased by more than 1 mm.',
    '实测降水超过 25 mm，ERA5 的 FSS 提高。', '预报雨量不少于 25 mm，ERA5 的 FSS 提高。',
    '实测降水 > 25 mm，ERA5 的 FSS 提高。', '预报雨量 ≥ 25 mm，ERA5 的 FSS 提高。',
    'Observed rainfall exceeded 25 mm. ERA5 FSS increased.',
    'Measured rainfall > 25 mm. ERA5 FSS increased.',
    'Forecast rainfall was at least 25 mm and ERA5 FSS increased.',
  ]) expect(compare(text).works[0]!.conditions).toEqual([])
})

test('rainfall event wording keeps the condition display bounded', () => {
  const text = Array.from({ length: 8 }, (_, i) => '条件: A' + i + '。').join('') + '降水超过 25 mm 的 FSS 提高。'
  expect(compare(text).works[0]!.conditions).toHaveLength(8)
})

test('declining errors do not oppose a finding that they did not increase', () => {
  const { conflicts } = compare('ERA5 temperature RMSE decreased.', 'ERA5 temperature RMSE did not increase.')
  expect(conflicts).toEqual([])
  const opposed = compare('ERA5 temperature RMSE decreased.', 'ERA5 temperature RMSE did not decrease.')
  expect(opposed.conflicts).toHaveLength(1)
})

for (const qualified of [
  'ERA5 降水 RMSE 降低了，但差异不显著。',
  'ERA5 降水 RMSE 没有显著降低。',
  '没有足够证据表明 ERA5 降水 RMSE 降低。',
  'ERA5 降水 RMSE 降低的证据不足。',
  '没有缺测时，ERA5 降水 RMSE 降低。',
  '无缺测时，ERA5 降水 RMSE 降低。',
  '如果没有偏差校正，ERA5 降水 RMSE 会降低。',
  'ERA5 rainfall RMSE decreased, but the difference was not statistically significant.',
  'ERA5 rainfall RMSE decreased. The difference was not statistically significant.',
  'ERA5 rainfall RMSE did not significantly decrease.',
  'There is no evidence that ERA5 rainfall RMSE decreased.',
  'There is insufficient evidence of a decrease in ERA5 rainfall RMSE.',
  'ERA5 rainfall RMSE decreased without calibration.',
  'If calibration is applied, ERA5 rainfall RMSE would decrease.',
]) {
  test('leaves unresolved directions out of both sides of a real dispute: ' + qualified, () => {
    const [down, up] = /\p{Script=Han}/u.test(qualified)
      ? ['ERA5 降水 RMSE 降低。', 'ERA5 降水 RMSE 增加。']
      : ['ERA5 rainfall RMSE decreased.', 'ERA5 rainfall RMSE increased.']
    expect(compare(down, qualified).conflicts).toHaveLength(0)
    expect(compare(up, qualified).conflicts).toHaveLength(0)
    const report = compare(down, up, qualified)
    expect(report.conflicts.map(group => group.links.map(link => link.ref.sourceId))).toEqual([['study-0', 'study-1']])
    expect(report.gaps.join(' ')).toContain('核对原文')
    expect(report.works[2]!.text).toBe(qualified)
    expect(report.works[2]!.links).toEqual([
      { claimId: report.works[2]!.id, relation: 'background', ref: report.evidence[2]!.ref },
    ])
  })
}

test('retains explicit negative and unchanged outcomes alongside significant changes', () => {
  for (const opposite of ['没有改善', '没有降低', '保持不变', '显著上升']) {
    expect(compare('ERA5 降水 RMSE 显著降低。', 'ERA5 降水 RMSE ' + opposite + '。').conflicts).toHaveLength(1)
  }
  for (const opposite of ['did not decrease', "didn't decrease", 'showed no improvement', 'remained unchanged', 'increased significantly']) {
    expect(compare('ERA5 rainfall RMSE significantly decreased.', 'ERA5 rainfall RMSE ' + opposite + '.').conflicts).toHaveLength(1)
  }
})

test('distinguishes missing software evidence from a measured negative result', () => {
  const improve = 'Raster caching improves frame rate on static scenes.'
  const unclear = 'There is no evidence that raster caching improves frame rate on static scenes.'
  expect(compare(improve, unclear).conflicts).toHaveLength(0)
  expect(compare(improve, 'Raster caching does not improve frame rate on static scenes.').conflicts).toHaveLength(1)
})

test('keeps an unrelated release note in another sentence from suppressing a genuine regression', () => {
  const source = 'Raster caching improves frame rate on static scenes.'
  const regression = 'Raster caching does not improve frame rate on static scenes.'
  for (const note of ['No restart needed. ' + source, source + ' No restart needed.']) {
    expect(compare(note, regression).conflicts).toHaveLength(1)
  }
  expect(compare('无需重启。栅格缓存的渲染速度没有改善。', '栅格缓存的渲染速度改善。').conflicts).toHaveLength(1)
})

test('a mixed-direction excerpt does not assign one direction to all its metrics', () => {
  const { conflicts } = compare(
    'ERA5 temperature RMSE decreased and FSS increased.',
    'ERA5 temperature RMSE increased and FSS increased.',
  )
  expect(conflicts).toEqual([])
})
