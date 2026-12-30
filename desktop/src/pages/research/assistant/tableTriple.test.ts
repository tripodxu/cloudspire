import { describe, expect, it } from 'vitest'
import { planResearch, requestsFolderRows } from './intent'
import { inspectLocalTable } from './localTable'

const sample = [
  'time,obs,baseline,candidate,QC',
  'a,3,4,NA,01',
  'b,6,-9999,2,01',
  'c,0,5,1,01',
  'd,0,1,3,01',
  'e,0,1,-1,01',
  'f,bad,bad,bad,1',
].join('\n')
const ask = '以 obs 为参考，比较 baseline 和 candidate 的 MAE'
const query = '只保留 QC 为 01，排除 -9999，' + ask
const renamed = 'stamp,reading,a_old,a\nday1,6,5,3\nday2,2,5,1'

describe('local forecast errors on a common sample', () => {
  it.each([
    ['平均绝对误差', ['MAE']], ['mean absolute error', ['MAE']], ['MAE 和 RMSE', ['MAE', 'RMSE']],
    ['均方根误差和平均绝对误差', ['RMSE', 'MAE']], ['MSE', ['MSE']], ['误差', ['MSE']],
    ['均方误差和平均差', ['MSE', 'bias']], ['偏差', ['bias']], ['mean difference', ['bias']],
  ] as const)('preserves the requested metrics independently of the forecast column names for %s', (metric, metrics) => {
    const data = 'obs,baseline,candidate\n10,7,16\n10,13,10\n10,8,10'
    const result = inspectLocalTable(data, '比较 baseline 和 candidate 相对于 obs 的 ' + metric)
    expect(result.triple?.metrics).toEqual(metrics)
    expect(result.triple?.review.skillSign).toBe('negative')
    if (metrics.some(name => name === 'MAE')) {
      expect(result.triple?.review.absolute).toMatchObject({
        direction: 'positive', leaveOneOut: { positive: 1, negative: 1, zero: 1, firstChangedRow: 2 },
      })
    }
  })

  it('treats MAE in a role declaration as a literal field, and preserves deleted source ordinals for the requested metric', () => {
    const data = 'obs,candidate,baseline,QC\nNA,5,7,01\n0,0,50,00\n0,0,NA,01\n0,NA,8,01\n10,16,7,01\n10,10,13,01\n10,10,8,01'
    const result = inspectLocalTable(data, 'QC=01，比较 obs、baseline 和 candidate 的 MAE 和 RMSE')
    expect(result.triple?.review).toMatchObject({
      pairedRows: 3, excludedRows: 4, skillSign: 'negative', leaveOneOut: { firstChangedRow: 5 },
      absolute: { direction: 'positive', leaveOneOut: { firstChangedRow: 6, positive: 1, negative: 1, zero: 1 } },
    })
    expect(inspectLocalTable(data.replace('candidate', 'MAE'),
      '以 obs 为参考，baseline 为基线，MAE 为候选，比较 RMSE').triple?.metrics).toEqual(['RMSE'])
  })

  it.each([
    query,
    'Keep only QC = 01, exclude -9999, compare MAE of candidate and baseline against obs',
    '缺测码为 -9999，QC=01，比较 obs、baseline 和 candidate 的 MAE 和 RMSE',
  ])('uses the intersection after the literal quality rule and keeps original row numbers for %s', question => {
    const result = inspectLocalTable(sample, question)
    expect(result.issue).toBeUndefined()
    expect(result.pair).toBeUndefined()
    expect(result.triple).toMatchObject({
      reference: 'obs', baseline: 'baseline', estimate: 'candidate',
      statistics: {
        valid: 3, rows: 6, missing: 2, qualityRejected: 1, uniqueKeys: true,
        paired: { mae: 5 / 3, biasCompareMinusColumn: 1 }, baseline: { mae: 7 / 3 },
      },
      review: {
        verified: true, pairedRows: 3, excludedRows: 3, improved: 1, worsened: 1, tied: 1, skillSign: 'positive',
        leaveOneOut: { positive: 2, negative: 1, zero: 0, undefinedCount: 0, firstChangedRow: 3 },
      },
    })
    expect(result.triple?.statistics.mseSkill).toBeCloseTo(1 - (1 + 9 + 1) / (25 + 1 + 1))
  })

  it.each([
    '以 reading 为观测，a_old 为基线，a 为候选，比较误差',
    '观测列为 reading，基线列为 a_old，候选列为 a，比较 RMSE',
    'Compare MAE using a as the candidate, reading as the reference and a_old as the baseline',
    'Compare errors with reference reading, baseline a_old and candidate a',
    '只在本机处理，观测 reading，基线 a_old，候选 a，比较两者的误差',
    '以 reading 为观测，a_old 作为基线，a 作为候选，分别计算 MAE 和 RMSE',
  ])('binds all three named roles independent of order and prefix matches for %s', question => {
    expect(requestsFolderRows(question)).toBe(true)
    expect(inspectLocalTable(renamed, question).triple).toMatchObject({
      reference: 'reading', baseline: 'a_old', estimate: 'a',
      statistics: { valid: 2, paired: { biasCompareMinusColumn: -2 }, baseline: { biasCompareMinusColumn: 1 } },
      review: { verified: true, skillSign: 'zero', leaveOneOut: { negative: 1, positive: 1 } },
    })
  })

  it('distinguishes a perfect baseline, a lost denominator and a single usable row', () => {
    const score = (rows: string) => inspectLocalTable('obs,baseline,candidate\n' + rows, ask).triple
    const perfect = score('0,0,1\n1,1,1')
    expect(perfect?.statistics.mseSkill).toBeNull()
    expect(perfect?.review).toMatchObject({ verified: true, skillSign: 'undefined', leaveOneOut: { undefinedCount: 2 } })
    expect(score('0,0,0\n1,2,1')?.review.leaveOneOut).toMatchObject({ firstChangedRow: 2, undefinedCount: 1, positive: 1 })
    expect(score('1,0,3')?.review).toMatchObject({ pairedRows: 1, skillSign: 'negative' })
    expect(score('1,0,3')?.review.leaveOneOut).toBeUndefined()
  })

  it('compares the existing trial format with a common lead and no threshold declaration', () => {
    const data = [
      'issue_time,valid_time,unit,obs,baseline,candidate',
      '2026-01-01T00:00Z,2026-01-01T06:00Z,K,3,5,4',
      '2026-01-01T14:00+08:00,2026-01-01T12:00Z,K,6,8,6',
    ].join('\n')
    expect(inspectLocalTable(data, ask).triple?.review).toMatchObject({ verified: true, pairedRows: 2, skillSign: 'positive' })
    for (const invalid of ['13:00+08:00', '14:00', '21:00+08:00']) {
      const result = inspectLocalTable(data.replace('14:00+08:00', invalid), ask)
      expect(result.issue).toBe('tripleInvalid')
      expect(result.triple).toBeUndefined()
    }
  })

  it.each([
    '比较 reading、a_old 和 a 的误差',
    '以 reading 为观测，a_old 为基线，unknown 为候选，比较误差',
    'Compare MAE using reading as reference, a as baseline and a as candidate',
    'Compare a and a_old against reading',
    'Compare weighted MAE using reading as reference, a_old as baseline and a as candidate',
    '按站点分组，以 reading 为参考，a_old 为基线，a 为候选，比较误差',
  ])('does not substitute a pair or silently ignore unresolved roles and restrictions for %s', question => {
    const result = inspectLocalTable(renamed, question)
    expect(result.issue).toBeDefined()
    expect(result.triple).toBeUndefined()
    expect(result.pair).toBeUndefined()
  })

  it.each([
    'obs,baseline,candidate\n1,NA,2\n1,2,NA',
    'obs,baseline,candidate\n1,2,bad',
    'time,obs,baseline,candidate\n2022-01-01T00:00Z,2,3,3\n2022-01-01T08:00+08:00,1,3,3',
    'time,station,obs,baseline,candidate\na,X,1,2,3\na,X,1,2,1',
    'obs,baseline,candidate,unit\n1,2,3,K\n1,2,3,C',
    'obs,baseline,candidate,valid_time,issue_time\n0,2,4,a,b',
    'obs,baseline,candidate,baseline_unit,candidate_unit\n0,2,4,m,cm',
  ])('declines invalid or non-comparable observations in %s', text => {
    const result = inspectLocalTable(text, ask)
    expect(result.issue).toBe('tripleInvalid')
    expect(result.triple).toBeUndefined()
    expect(result.pair).toBeUndefined()
  })

  it('uses a site and timestamp jointly, never a quality flag as a forecast', () => {
    const result = inspectLocalTable('time,station,obs,baseline,candidate,unit\na,X,1,2,3,K\na,Y,1,2,1,K', ask)
    expect(result.triple?.statistics).toMatchObject({ valid: 2, uniqueKeys: true })
    const refused = inspectLocalTable(sample, '以 obs 为参考，baseline 为基线，QC 为候选，比较 MAE')
    expect(refused.triple).toBeUndefined()
    expect(refused.pair).toBeUndefined()
  })

  it('requires a requested comparison and retains ordinary two-column analysis', () => {
    const data = 'obs,baseline,candidate\n1,3,2\n1,1,2'
    expect(inspectLocalTable(data, '不要比较 obs、baseline 和 candidate 的误差').triple).toBeUndefined()
    expect(inspectLocalTable(data, '比较 baseline 和 candidate 的 MAE').issue).toBe('tripleRoles')
    expect(inspectLocalTable(renamed, '比较 reading、a_old 和 a 的误差').issue).toBe('tripleRoles')
    expect(inspectLocalTable(data, '比较 obs 和 candidate 的 MAE').pair?.statistics.valid).toBe(2)
    expect(requestsFolderRows('What does MAE mean for candidate and baseline against obs?')).toBe(false)
    expect(requestsFolderRows('仅盘点表头，obs、baseline 和 candidate 有哪些字段？')).toBe(false)
  })

  it.each([false, true])('keeps the original question and local file selection when innovation is %s', enabled => {
    const file = '/private/series.csv'
    const common = { enabled, workDir: '/project', reuse: false }
    for (const text of [ask, 'Compare errors with reference reading, baseline a_old and candidate a']) {
      expect(planResearch({ ...common, text, attachments: [{ path: file }] })).toMatchObject({
        type: 'local', localOnly: true, question: text, samples: [file],
      })
      expect(planResearch({ ...common, text, attachments: [], pendingTable: [file],
        pendingColumns: [['reading', 'a_old', 'a']] })).toMatchObject({
        type: 'local', localOnly: true, question: text, tableFollowUp: true, samples: [file],
      })
    }
  })
})
