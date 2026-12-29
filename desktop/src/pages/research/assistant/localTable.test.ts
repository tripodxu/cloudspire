import { describe, expect, it } from 'vitest'
import { inspectLocalTable } from './localTable'

const sample = 'date,station_id,reference,estimate\n2021-06-01,12,0,2\n2021-06-02,12,NA,3\n2021-06-03,12,4,5\n2021-06-04,12,9,'
const three = 'time\talpha\tbeta\talpha_2\n0\t1\t4\t8\n1\t2\t5\t9'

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
