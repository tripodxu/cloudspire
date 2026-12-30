import { describe, expect, it } from 'vitest'
import { inspectLocalTable } from './localTable'

const sample = 'date,station_id,reference,estimate\n2021-06-01,12,0,2\n2021-06-02,12,NA,3\n2021-06-03,12,4,5\n2021-06-04,12,9,'
const three = 'time\talpha\tbeta\talpha_2\n0\t1\t4\t8\n1\t2\t5\t9'

describe('local observation quality and exact time labels', () => {
  const lines = [
    'time,obs,sim,QC',
    '2022-03-01T00:00Z,3,4,01',
    '2022-03-01T00:20Z,100,1,1',
    '2022-03-01T01:00Z,5,7,G',
    '2022-03-01T01:30Z,6,6,g',
  ]
  const text = lines.join('\n')
  it('preserves flag spelling and applies the same selection to ranges, means and paired checks', () => {
    for (const ask of [
      '只保留 QC 为 01、G，比较 obs 和 sim',
      '比较 obs 和 sim\nQC=01 或 G',
      'compare obs and sim, keep only QC = 01 or G',
      'QC=01,G, compare obs and sim',
      '比较 obs 和 sim，QC="01", "G"',
      '只保留 QC 为 01、G，提出并检验假设',
    ]) {
      const result = inspectLocalTable(text, ask)
      expect(result.issue, ask).toBeUndefined()
      expect(result).toMatchObject({
        quality: { column: 'QC', allow: ['01', 'G'] }, rows: 4, qualityRejected: 2,
        pair: { reference: 'obs', estimate: 'sim', statistics: { valid: 2, missing: 0, paired: { mae: 1.5 } },
          review: { pairedRows: 2, excludedRows: 2, verified: true } },
      })
      expect(result.columns[1]).toMatchObject({ valid: 2, missing: 0, min: 3, max: 5, mean: 4 })
      expect(result.columns[3]?.numeric).toBe(false)
    }
    const initial = inspectLocalTable(text, '只保留 QC 为 01')
    expect(initial.qualityRejected).toBe(3)
    expect(initial.pair).toBeUndefined()
    expect(inspectLocalTable(text, '只保留 QC 为 ０１').qualityRejected).toBe(4)
    const bad = text.replace('100,1,1', 'error,bad,1')
    expect(inspectLocalTable(bad, 'QC=G，计算 MAE').pair?.statistics.valid).toBe(1)
  })
  it('refuses to ignore an unknown, contradictory or under-specified quality request', () => {
    for (const ask of [
      '比较 obs 和 sim，仅纳入质控合格记录', '只保留 flag 为 A，比较 obs 和 sim',
      '比较 obs 和 sim，QC=01，QC=G', '只保留 QC 为 01 且 obs > 5，比较 obs 和 sim',
      '比较 obs 和 sim，QC=01，清除质量筛选', '比较 obs 和 sim，QC=',
      '比较 obs 和 sim，QC ≠ 01', '只保留 QC 为 NA，比较 obs 和 sim',
      '比较 obs 和 sim，QC=01 或', '比较 obs 和 sim，QC=01 或 01',
      '只保留 QC 为 01 且 obs > 5，提出并检验假设',
    ]) {
      const result = inspectLocalTable(text, ask)
      expect(result.issue, ask).toBe('quality')
      expect(result.pair, ask).toBeUndefined()
      expect(result.change, ask).toBeUndefined()
    }
    expect(inspectLocalTable(text, '只保留 QC 为 01，年度平均比较 obs 和 sim').calendar).toBeUndefined()
  })
  it('matches a single requested variable at exact instants and leaves missing endpoints unfilled', () => {
    for (const ask of [
      '比较 obs 从 2022-03-01T00:00Z 到 2022-03-01T01:00Z 的变化',
      'change in obs from 2022-03-01T00:00Z to 2022-03-01T09:00+08:00',
    ]) {
      const result = inspectLocalTable(text, ask)
      expect(result.issue, ask).toBeUndefined()
      expect(result.pair).toBeUndefined()
      expect(result.change).toMatchObject({ value: 'obs', time: 'time', result: { change: {
        status: 'computed', from: { row: 1, value: 3 }, to: { row: 3, value: 5 }, elapsedMinutes: 60, delta: 2,
      } } })
    }
    const ask = 'obs 从 2022-03-01T00:00Z 到 2022-03-01T00:20Z 的变化'
    const filtered = inspectLocalTable(text, 'QC=01，' + ask)
    expect(filtered.change?.result.change).toMatchObject({ status: 'unavailable', to: { status: 'qualityRejected' } })
    expect(filtered.change?.result.change).not.toHaveProperty('delta')
    expect(inspectLocalTable(text, ask.replace('00:20Z', '00:21Z')).change?.result.change)
      .toMatchObject({ status: 'unavailable', to: { status: 'absent' } })
    expect(inspectLocalTable(text, '缺测码为 100，' + ask).change?.result.change)
      .toMatchObject({ status: 'unavailable', to: { status: 'missing' } })
  })
  it('does not infer a time zone or return a paired score for an ambiguous time question', () => {
    const ask = '比较 obs 从 2022-03-01T00:00Z 到 2022-03-01T01:00Z 的变化'
    for (const [table, question] of [
      [text.replaceAll('Z,', ','), ask], [text, ask.replace('00:00Z', '00:00')],
      [text, ask.replace('obs', 'obs 和 sim')], [text, ask.replace('比较', '不要比较')],
      [text, ask + '，按站点分组'], [text, ask.replace('的变化', '的累计量')],
    ] as const) {
      const result = inspectLocalTable(table, question)
      expect(result.issue, question).toBeTruthy()
      expect(result.pair).toBeUndefined()
      expect(result.change).toBeUndefined()
    }
  })
})

describe('two literal columns at one exact timestamp', () => {
  const data = [
    'time,north,east,QC,station_id',
    '2024-01-01T00:00Z,4,3,01,9',
    '2024-01-01T00:13Z,0,-3,1,9',
    '2024-01-01T03:05Z,4,-999,01,9',
    '2024-01-01T04:00Z,0,0,01,9',
  ].join('\n')
  const at = '2024-01-01T00:00Z'
  it.each([
    ['在 2024-01-01T08:00+08:00，计算 east 减去 north', 'difference', -1],
    ['What is east minus north at ' + at + '?', 'difference', -1],
    ['求 ' + at + ' 时 east 除以 north', 'ratio', 0.75],
    ['Calculate the ratio of east to north at ' + at, 'ratio', 0.75],
    ['At ' + at + ', calculate east + north', 'sum', 7],
    [at + ' 时 east 与 north 的乘积是多少？', 'product', 12],
    ['在 ' + at + ' 求 east 与 north 的模长', 'magnitude', 5],
    ['What is the vector magnitude of east and north at ' + at + '?', 'magnitude', 5],
    ['在 ' + at + '，求东向分量 east 和北向分量 north 的去向方位角', 'directionTo', 36.86989764584402],
    ['Direction of origin for eastward east and northward north at ' + at, 'directionFrom', 216.86989764584402],
  ] as const)('uses the requested operand order for %s', (question, operation, expected) => {
    const answer = inspectLocalTable(data, question)
    expect(answer.issue).toBeUndefined()
    expect(answer.point).toMatchObject({
      time: 'time', value: 'east', combine: { operation, column: 'north' },
      result: { status: 'computed', row: 1, utc: '2024-01-01T00:00:00.000Z', left: 3, right: 4 },
    })
    const point = answer.point?.result
    if (point?.status !== 'computed') throw new Error('Expected one computed point')
    expect(point.value).toBeCloseTo(expected, 10)
    expect(answer.pair || answer.calendar || answer.change).toBeUndefined()
  })

  it('distinguishes missing, excluded, absent and undefined arithmetic without substituting a nearby row', () => {
    for (const [text, status] of [
      ['QC="01"，2024-01-01T00:13Z，east 减 north', 'qualityRejected'],
      ['缺测码为 -999，2024-01-01T03:05Z，east 加 north', 'missing'],
      ['east divided by north at 2024-01-01T00:13Z', 'zeroDivisor'],
      ['2024-01-01T04:00Z，东向 east 和北向 north 的来向方位角', 'zeroVector'],
      ['At 2024-01-01T00:14Z, east times north', 'absent'],
    ] as const) {
      const answer = inspectLocalTable(data, text)
      expect(answer.point?.result.status, text).toBe(status)
      expect(answer.point?.result).not.toHaveProperty('value')
      expect(answer.pair).toBeUndefined()
    }
    const zero = inspectLocalTable(data, '求 2024-01-01T04:00Z 时 east 和 north 的模长')
    expect(zero.point?.result).toMatchObject({ status: 'computed', value: 0 })
  })

  it('does not turn an incomplete or mixed expression into a whole-table score', () => {
    for (const question of [
      'east minus north at 2024-01-01T00:00', 'east minus north at 2024-02-30T00:00Z',
      'east minus east at ' + at, 'east minus north2 at ' + at, 'station_id minus north at ' + at,
      'QC minus east at ' + at, '在 ' + at + ' 计算 east 与 north 的方位角',
      '方位角：东向 east 和北向 north 在 ' + at, 'direction of travel for northward north and eastward east at ' + at,
      'compare east and north at ' + at, '求 ' + at + ' 时 east 和 north 的差值',
      '在 ' + at + ' 求 east 减 north，按站点分组', 'east minus north at ' + at + ' for station 9',
      'east minus north at ' + at + ', also calculate MAE', 'east minus north at ' + at + ' + 4',
      'east minus north at ' + at + ' and 2024-01-01T00:13Z', 'QC=01，QC=1，' + at + '，east 减 north',
    ]) {
      const result = inspectLocalTable(data, question)
      expect(result.issue, question).toBeTruthy()
      expect(result.point || result.change || result.pair || result.calendar, question).toBeUndefined()
    }
    for (const table of [
      data.replace('station_id', 'EAST'), data.replace('station_id', 'valid_time'),
      data.replace('00:13Z', '08:00+08:00'), data.replaceAll('Z,', ','),
    ]) {
      const result = inspectLocalTable(table, 'east minus north at ' + at)
      expect(result.issue, table).toBe('point')
      expect(result.point || result.pair).toBeUndefined()
    }
  })
})

describe('an on-device consistency check with a known column direction', () => {
  const input = 'time,sim,obs\np,6,1\nq,1,3\nr,2,4\ns,3,1'
  it('tests whether an individual pair changes the bias direction and reports input-order halves', () => {
    for (const text of ['先提出假设，然后执行、复核并交付报告', '基于刚才的数据提出假设并复核', 'Propose a testable hypothesis and look for counterevidence']) {
      const result = inspectLocalTable(input, text)
      expect(result.pair, text).toMatchObject({
        reference: 'obs', estimate: 'sim', automatic: true,
        statistics: { paired: { biasCompareMinusColumn: 0.75 } },
        review: {
          verified: true, pairedRows: 4, excludedRows: 0, signRobustness: 'sensitive',
          firstHalf: { count: 2, mae: 3.5, bias: 1.5 },
          secondHalf: { count: 2, mae: 2, bias: 0 },
        },
      })
    }
  })
  it('does not override a stated direction, resolve a different goal or guess unrelated field semantics', () => {
    expect(inspectLocalTable(input, 'obs - sim').pair).toMatchObject({ reference: 'sim', estimate: 'obs',
      statistics: { paired: { biasCompareMinusColumn: -0.75 } }, review: { verified: true } })
    expect(inspectLocalTable(input, '').pair).toBeUndefined()
    expect(inspectLocalTable(input, '统计列名').pair).toBeUndefined()
    for (const text of ['提出并检验假设', '先盘点资料，再提出假设并验证', 'Propose and test a hypothesis',
      'Formulate a hypothesis, then verify it']) {
      expect(inspectLocalTable(input, text).pair, text).toMatchObject({
        automatic: true, reference: 'obs', estimate: 'sim', review: { verified: true, pairedRows: 4 },
      })
    }
    for (const text of ['给这个目录做研究', '仅盘点，提出可检验的假设', '只看前 2 行，提出并检验假设',
      '检验湿度变化假设', '提出并检验分组的假设', 'Propose and test a hypothesis using only the first week']) {
      expect(inspectLocalTable(input, text).pair, text).toBeUndefined()
    }
    for (const text of ['检验气温和湿度的关系', '不要分析，只解释假设', '只看前 2 行，提出假设', '请复核加权平均']) {
      expect(inspectLocalTable(input, text).pair).toBeUndefined()
    }
    for (const header of ['temperature,rainfall', 'sim,forecast', 'observed,estimated,extra']) {
      const row = header.split(',').map(() => '10').join(',')
      expect(inspectLocalTable(header + '\n' + row, '提出假设并复核').pair).toBeUndefined()
    }
  })
})

describe('calendar means on a complete local time axis', () => {
  const months = Array.from({ length: 24 }, (_, i) => {
    const month = String(i % 12 + 1).padStart(2, '0')
    return (i < 12 ? '2021-' : '2022-') + month + (i < 12 ? (i % 2 ? ',3,0' : ',-1,0') : ',5,2')
  })
  const monthly = ['period,y,x', ...months].join('\n')
  const days = Array.from({ length: 366 }, (_, i) =>
    new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10) + (i < 31 ? '\t0\t1' : '\t0\t0'))
  const daily = ['日期\tleft\tright', ...days].join('\r\n')

  it.each(['以 x 为参考，比较 x 与 y 的年均值', '比较 y 与 x 的逐年均值，以 x 为基准',
    'Compare the annual means of y against x', 'Compare yearly averages of y and x using x as the reference',
    '以 x 为参考，按年计算两列平均值'])('scores complete years rather than reporting monthly errors for %s', question => {
    const out = inspectLocalTable(monthly, question)
    expect(out.issue).toBeUndefined()
    expect(out.pair).toBeUndefined()
    expect(out.calendar).toMatchObject({
      reference: 'x', estimate: 'y', timeColumn: 'period', cadence: 'month',
      means: [{ period: 'year', statistics: {
        valid: 2, first: '2021', last: '2022', mean: 1, reduction: 'mean',
        paired: { biasCompareMinusColumn: 2, mae: 2, rmse: Math.sqrt(5) },
        diagnostics: { estimate: { mean: 3, pearson: 1 } },
      } }],
    })
  })

  it.each(['比较两列逐月和逐年均值', '比较两列的月均值、年均值', 'Compare monthly and annual means',
    'Compare the monthly averages and annual means of left and right'])('weights source days directly at both scales for %s', question => {
    const out = inspectLocalTable(daily, question)
    expect(out.pair).toBeUndefined()
    expect(out.calendar).toMatchObject({
      reference: 'left', estimate: 'right', timeColumn: '日期', cadence: 'day',
      means: [
        { period: 'month', statistics: { first: '2024-01', last: '2024-12', valid: 12 } },
        { period: 'year', statistics: { first: '2024', last: '2024', valid: 1 } },
      ],
    })
    expect(out.calendar?.means[0]?.statistics.paired?.mae).toBeCloseTo(1 / 12, 12)
    expect(out.calendar?.means[1]?.statistics.paired?.mae).toBeCloseTo(31 / 366, 12)
    expect(JSON.stringify(out.calendar)).not.toContain('2024-01-01')
  })

  it('accepts a single complete leap month and explicitly separates supplied months from yearly means', () => {
    const february = ['when\tfirst\tsecond', ...days.slice(31, 60)].join('\n')
    expect(inspectLocalTable(february, 'Compare monthly averages').calendar?.means).toMatchObject([
      { period: 'month', statistics: { valid: 1, first: '2024-02', last: '2024-02' } },
    ])
    const both = inspectLocalTable(monthly, '比较两列逐月和年均')
    expect(both.calendar?.means).toMatchObject([{ period: 'year', statistics: { valid: 2 } }])
    expect(both.pair?.statistics.valid).toBe(24)
    expect(both.pair?.statistics.aggregate).toBeUndefined()
    const raw = inspectLocalTable(monthly, '比较 y 与 x')
    expect(raw.calendar).toBeUndefined()
    expect(raw.pair?.statistics.valid).toBe(24)
  })

  it('resolves literal headers before interpreting calendar terminology', () => {
    const raw = 'monthly,annual\n3,4\n4,6'
    for (const question of ['monthly annual', 'compare monthly and annual']) {
      expect(inspectLocalTable(raw, question).pair?.statistics.valid).toBe(2)
    }
    const renamed = monthly.replace('period,y,x', 'period,mean,other')
    const out = inspectLocalTable(renamed, 'Compare annual averages of mean against other')
    expect(out.calendar).toMatchObject({ reference: 'other', estimate: 'mean', means: [{ period: 'year' }] })
  })

  it('respects declared missing codes and never scores a reduced calendar on the remaining observations', () => {
    for (const out of [
      inspectLocalTable(monthly, '缺测值为 -1，比较 x 和 y 年均值'),
      inspectLocalTable(monthly, '比较 x 和 y 年均值', [-1]),
    ]) {
      expect(out.missingValues).toEqual([-1])
      expect(out.columns[1]?.missing).toBe(6)
      expect(out.issue).toBe('calendar')
      expect(out.pair ?? out.calendar).toBeUndefined()
    }
    expect(inspectLocalTable(monthly, '清除缺测码，比较两列年均值', [-1]).calendar).toBeDefined()
  })

  it('rejects incomplete, ambiguous, malformed or unsupported calendars atomically', () => {
    for (const text of [
      ['period,y,x', ...months.slice(1)].join('\n'),
      ['period,y,x', ...months.slice(0, -1)].join('\n'),
      monthly.replace('2021-03', '2021-04'), monthly.replace('2021-03', '2021-13'),
      monthly.replace('2021-03', '2021-03-01'), monthly.replace('2021-03,-1', '2021-03,NA'),
      monthly.replace('2021-03', '2021-03-01T00:00:00Z'),
      ['date,valid_time,y,x', ...months.map(row => row.slice(0, 7) + ',' + row)].join('\n'),
      'x,y\n1,2', 'year,month,x,y\n2023,1,1,2',
    ]) {
      const out = inspectLocalTable(text, '比较 x 和 y 的年均值')
      expect(out.issue, text.slice(0, 55)).toBe('calendar')
      expect(out.pair ?? out.calendar).toBeUndefined()
    }
    for (const table of [daily.replace('2024-02-29\t0\t0\r\n', ''), daily.split('\r\n').slice(0, 61).join('\n')]) {
      const out = inspectLocalTable(table, '比较两列逐月和逐年均值')
      expect(out.issue).toBe('calendar')
      expect(out.pair ?? out.calendar).toBeUndefined()
    }
  })

  it.each(['比较 x 和 y 的加权年均值', '比较 x 和 y 的年累计', '比较 x 和 y 的年均值，筛选 x > 0',
    '比较 x 和 y，按站点分组算年均值', '比较 x 和 y 的逐年平均值和中位数',
    'compare weighted annual means of x and y', 'compare annual totals of x and y',
    'compare annual means of x and y for 2021', 'compare rolling annual means of x and y',
    'compare annual means of x and y in winter', 'compare quarterly means of x and y',
    '比较 x 和 y 的年度 RMSE', '比较 x 和 y 的年平均绝对误差', 'compare annual mean bias of x and y',
    'compare daily means of x and y'])(
    'does not replace an unsupported calendar operation with a raw comparison in %s', question => {
      const out = inspectLocalTable(monthly, question)
      expect(out.issue).toBe('calendar')
      expect(out.pair ?? out.calendar).toBeUndefined()
    })
})

describe('local table inventory and row-wise descriptive comparisons', () => {
  it('checks repeated calendar keys, including separate year and month labels', () => {
    const compare = (table: string) => inspectLocalTable(table, 'a − b')
    const months = 'month,a,b\n2021-09,1,2\n2021-09,3,4'
    expect(compare(months)).toMatchObject({ issue: 'invalid' })
    expect(compare('year,month,a,b\n2021,9,1,2\n2021,9,1,2')).toMatchObject({ issue: 'invalid' })
    expect(compare('year,month,a,b\n2020,9,1,2\n2021,9,3,4').pair?.statistics.valid).toBe(2)
    expect(compare('year,month,a,b\n2020,9,1,2\n2021,NA,3,4')).toMatchObject({ issue: 'invalid' })
    expect(compare('year,month,day,a,b\n2020,9,1,1,2\n2020,9,2,3,4').pair?.statistics.valid).toBe(2)
  })

  it.each(['', '先盘点字段、缺测及均值', '只看相关资料', '不要计算误差，查看字段', 'Do not compare the columns'])(
    'keeps inventory independent of model or pairing requests for "%s"', question => {
      const summary = inspectLocalTable(sample, question)
      expect(summary.rows).toBe(4)
      expect(summary.columns.map(field => [field.name, field.valid])).toEqual([
        ['date', 4], ['station_id', 4], ['reference', 3], ['estimate', 3],
      ])
      expect(summary).not.toHaveProperty('pair')
      expect(summary).not.toHaveProperty('issue')
    },
  )

  it('uses only shared observations, retains zero and reports exclusions, without pairing IDs', () => {
    const summary = inspectLocalTable(sample, '比较两列的偏差、RMSE 和相关系数')
    expect(summary.pair).toMatchObject({
      reference: 'reference', estimate: 'estimate',
      statistics: { rows: 4, valid: 2, missing: 2, uniqueKeys: true,
        paired: { biasCompareMinusColumn: 1.5, mae: 1.5, rmse: Math.sqrt(2.5) },
        diagnostics: { estimate: { pearson: 1 } } },
    })
    expect(summary.columns[2]?.valid).toBe(3)
  })

  it.each([
    ['比较 alpha_2 和 beta 的误差', 'alpha_2', 'beta', -4],
    ['比较 BETA 和 alpha_2 的相关性', 'beta', 'alpha_2', 4],
    ['以 beta 为参考，计算 alpha_2 的误差', 'beta', 'alpha_2', 4],
    ['alpha_2 相对 beta 的偏差', 'beta', 'alpha_2', 4],
    ['Compare alpha_2 against "beta"', 'beta', 'alpha_2', 4],
    ['Compare alpha_2 against `beta`', 'beta', 'alpha_2', 4],
    ['alpha_2 和 beta 的相关？', 'alpha_2', 'beta', -4],
    ['Assess errors of alpha_2 relative to beta', 'beta', 'alpha_2', 4],
    ['Compare alpha_2 and beta using beta as the reference', 'beta', 'alpha_2', 4],
    ['计算 alpha_2 - beta 的平均偏差', 'beta', 'alpha_2', 4],
    ['alpha_2−beta', 'beta', 'alpha_2', 4],
    ['alpha_2 - beta', 'beta', 'alpha_2', 4],
    ['alpha_2 minus beta', 'beta', 'alpha_2', 4],
    ['alpha_2 减 beta', 'beta', 'alpha_2', 4],
    ['alpha_2 minus beta bias', 'beta', 'alpha_2', 4],
    ['alpha_2 相比 beta 的偏差', 'beta', 'alpha_2', 4],
    ['alpha_2 和 beta 的差异，以 beta 为准', 'beta', 'alpha_2', 4],
    ['Compare alpha_2 and beta using beta as ground truth', 'beta', 'alpha_2', 4],
  ] as const)('resolves direction in %s', (question, reference, estimate, difference) => {
    expect(inspectLocalTable(three, question).pair).toMatchObject({
      reference, estimate, statistics: { paired: { biasCompareMinusColumn: difference } },
    })
  })

  it.each([',', '，', '、', '  '])('can follow up with two exact names separated by %s', separator => {
    const out = inspectLocalTable(three, 'Beta' + separator + 'alpha_2')
    expect(out.pair).toMatchObject({ reference: 'beta', estimate: 'alpha_2', statistics: { valid: 2 } })
  })

  it.each([
    '排除 -9999，比较 obs 和 sim 的误差',
    '比较 obs 和 sim 的 RMSE，-9999 是缺测值',
    '缺测值为 -9999，比较 obs 和 sim',
    '比较 obs 和 sim，去掉 -9999 的缺测值',
    'treat -9.999e3 as missing, compare obs and sim',
  ])('applies an explicit numeric missing value to inventory and common sample in %s', question => {
    const out = inspectLocalTable('obs,sim\n1,4\n2,7\n-9999,10\n4,-9999.0', question)
    expect(out.missingValues).toEqual([-9999])
    expect(out.columns.map(c => [c.valid, c.missing, c.min, c.max])).toEqual([[3, 1, 1, 4], [3, 1, 4, 10]])
    expect(out.pair?.statistics).toMatchObject({ valid: 2, missing: 2, paired: { rmse: Math.sqrt(17) } })
  })

  it('uses zero as a missing value only by explicit request, including inventory-only requests', () => {
    expect(inspectLocalTable(sample, '用 0 表示缺测，盘点字段').columns[2]).toMatchObject({ valid: 2, missing: 2, min: 4 })
    expect(inspectLocalTable(sample, '盘点字段').columns[2]).toMatchObject({ valid: 3, missing: 1, min: 0 })
  })

  it('does not discard valid negative data when multiple specific codes are excluded', () => {
    const out = inspectLocalTable('x,y\n-9,3\n-99,2\n0,-999\n1,2', '缺测值为 -99、-999，比较 x 和 y')
    expect(out.missingValues).toEqual([-99, -999])
    expect(out.columns[0]?.min).toBe(-9)
    expect(out.pair?.statistics.valid).toBe(2)
  })

  it.each([
    '仅取前 10 行，比较 obs 和 sim',
    '按站点分组，比较 obs 和 sim',
    '比较 obs 和 sim，只统计 obs > 0 的行',
    '排除异常值，比较 obs 和 sim 的 RMSE',
    '比较 obs 和 sim，缺测值为 -9999 到 -9000',
    '比较 obs 和 sim，缺测值为 -1e-999',
    '不要排除 0，比较 obs 和 sim',
    'Compare obs and sim where obs exceeds 2',
    '比较 obs 和 sim，仅 2020 年的数据',
    '比较 obs 和 sim，取前 3 条记录',
    '只看前 2 行的均值',
    '比较 obs 和 sim，station=ABC',
    'compare obs and sim by month',
    'compare obs and sim for station abc',
  ])('does not publish full-sample errors for an unsupported selection in %s', question => {
    const result = inspectLocalTable('obs,sim\n1,4\n2,7\n-9999,10', question)
    expect(result.issue).toBe('unsupported')
    expect(result.pair).toBeUndefined()
    expect(result.missingValues).toBeUndefined()
  })

  it('respects literal non-Latin and punctuation-heavy headers and keeps one-row correlation undefined', () => {
    const data = '日期,观测值,T(2m),T(2m)+adj\n2025-01-01,2,1,9'
    const out = inspectLocalTable(data, '比较 T(2m)+adj 相对于观测值的误差')
    expect(out.pair).toMatchObject({
      reference: '观测值', estimate: 'T(2m)+adj',
      statistics: { paired: { mae: 7 }, diagnostics: { estimate: { pearson: null } } },
    })
    expect(inspectLocalTable('B,A\n1,9', '以 A 为基准比较').pair?.statistics.paired?.biasCompareMinusColumn).toBe(-8)
  })

  it.each([
    [three, '比较所有数值列'],
    [three, '分析 alpha 和哪些列相关'],
    [three, 'compare alpha, beta and alpha_2'],
    [sample, 'compare estimate against nonexistent'],
    ['x,y\n1,2', '以 y 为基准，比较 x 和 y，再以 x 为参考'],
    ['x,X\n1,2', 'compare X against x'],
  ])('does not silently choose between column candidates', (text, question) => {
    const result = inspectLocalTable(text, question)
    expect(result.issue).toBe('ambiguous')
    expect(result.pair).toBeUndefined()
  })

  it.each([
    ['date,u,v\n2023-01-01,1,2\n2023-01-01,NA,3', '比较 u 和 v'],
    ['time,u,v\n2023-01-01T00:00Z,1,2\n2023-01-01T08:00+08:00,2,3', 'compare u and v'],
    ['timestamp,u,v\n,1,2\nnext,2,3', 'compute MAE'],
    ['u,v\n1,NA\nNA,3', '比较误差'],
    ['u,v,w\n1,2,3\n2,broken,4', '比较 u 和 v'],
    ['u,v\n-1e308,1e308', 'compare'],
  ])('retains the inventory when observations cannot be paired', (text, question) => {
    const result = inspectLocalTable(text, question)
    expect(result.issue).toBe('invalid')
    expect(result.pair).toBeUndefined()
    expect(result.rows).toBeGreaterThan(0)
    expect(JSON.stringify(result)).not.toContain('broken')
  })

  it('separates the calculation request from local-only instructions', () => {
    expect(inspectLocalTable(sample, '不比较，只看字段').pair).toBeUndefined()
    expect(inspectLocalTable(sample, '不要上传，请在本地比较两列').pair?.statistics.valid).toBe(2)
    expect(inspectLocalTable(sample, 'Compare columns without uploading').pair?.statistics.valid).toBe(2)
    expect(inspectLocalTable(sample, 'Compare the two columns, report bias, MAE and RMSE').pair?.statistics.valid).toBe(2)
  })

  it.each([
    ['u,v\n1,9', '比较 u 和 v，以 absent 为参考'],
    ['u,v\n1,9', 'Compare absent against v'],
    ['u,v\n1,9', 'compare u and v using absent as reference'],
    ['u,v\n1,9', '比较 absent 和 unknown'],
    ['obs,sim\n1,9', '比较温度和湿度'],
    ['obs,sim\n1,9', '求 T2m 与 RH 的相关性'],
    ['obs,sim\n1,9', 'Compute temperature and humidity correlation'],
    ['obs,sim\n1,9', '以 obs 为参考，比较 other 的误差'],
    ['obs,sim\n1,9', 'Compare absent to sim using sim as the reference'],
    ['obs,sim\n1,9', 'sim - obs 的偏差，以 sim 为参考'],
    ['u,v,w\n1,2,3\n2,broken,4', '比较三个字段'],
    ['date,time,u,v\n2000-01-01,12,1,2', '比较 u 和 v'],
  ])('does not substitute other fields for an unresolved comparison %s %s', (text, question) => {
    const result = inspectLocalTable(text, question)
    expect(result.issue).toBe('ambiguous')
    expect(result.pair).toBeUndefined()
  })

  it('leaves a structurally invalid table to the existing local read error path', () => {
    expect(() => inspectLocalTable('a,a\n1,2', 'compare')).toThrow(/unique headers/)
  })
})
