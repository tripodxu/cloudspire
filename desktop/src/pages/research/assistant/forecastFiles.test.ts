import { describe, expect, it } from 'vitest'
import { compareForecastFiles } from './forecastFiles'
import { checkForecastQuestion } from './forecastQuestion'

const valid = '2025-07-18T16:00Z'
const issued = '2025-07-18T04:00Z'
const arrival = '2025-07-18T08:40Z'
const cutoff = '2025-07-18T10:00Z'
const header = 'station_id,wind_speed,unit,valid_time,level,statistic'
const clock = ',init_time,available_at,decision_time,lead_hours'
const at = ',' + [issued, arrival, cutoff, 12].join(',')
function file(name: string, rows: string[], forecast = false) {
  return { name, digest: 'version-' + name,
    text: [header + (forecast ? clock : ''), ...rows.map(row =>
      row + ',m/s,' + (forecast ? '2025-07-19T00:00+08:00' : valid) + ',10 m,instant' + (forecast ? at : ''))].join('\n') }
}
const obs = file('stations-observations.csv', ['008,5', '004,8', '015,4'])
const model = file('candidate.csv', ['015,9', '008,5', '004,8'], true)
const base = file('baseline.csv', ['004,6', '015,6', '008,3'], true)
const calibration = { name: 'calibration.csv', text: 'standard,sensor\n3,3\n5,6', digest: 'unrelated' }
type FileData = typeof obs
const edit = (input: FileData, from: string, to: string) => ({ ...input, text: input.text.replaceAll(from, to) })
const add = (input: FileData, name: string, value: string) => ({ ...input,
  text: input.text.split('\n').map((line, index) => line + ',' + (index ? value : name)).join('\n') })
const all = [obs, model, base]

describe('local comparison of complete forecast files', () => {
  it('only compares regions after all original station IDs, region memberships and clocks agree', () => {
    const regions = all.map((f, i) => ({ ...f, text: f.text.split('\n').map((line, row) =>
      line + ',' + (row ? line.startsWith('015,') ? '02' : '2' : ['region_id', '区域', 'region'][i])).join('\n') }))
    const result = compareForecastFiles(regions)
    expect(result).toMatchObject({
      status: 'scored', keys: ['level', 'region', 'station'], triple: { groups: { kind: 'region', valid: 2,
        interval: { status: 'spatial' }, groups: [{ row: 1, usable: 2 }, { row: 3, usable: 1 }] } },
    })
    const subset = compareForecastFiles(regions, ['015', '004'])
    expect(subset).toMatchObject({
      status: 'scored', selection: { stations: ['004', '015'], total: 3 },
      triple: { groups: { groups: [{ row: 2, usable: 1 }, { row: 3, usable: 1 }] } },
      sources: { reference: { rows: [2, 3] }, estimate: { rows: [3, 1] }, baseline: { rows: [1, 2] } },
    })
    const [truth, estimate, baseline] = regions as [FileData, FileData, FileData]
    for (const changed of [
      base, edit(baseline, ',02', ',2'), { ...baseline, text: baseline.text.replace(/,2$/u, ',bad') },
      { ...baseline, text: baseline.text.replace(/,2$/u, ',NA') }, edit(baseline, '008,3', '004,3'),
    ]) expect(compareForecastFiles([truth, estimate, changed], ['004', '015']).status).toBe('blocked')
    const request = '按区域分组，比较两套风速预报的 MAE'
    expect(checkForecastQuestion(result, '比较两套风速预报')).toMatchObject({ status: 'scored' })
    expect(checkForecastQuestion(result, '按区域分组，比较两套 10 米风速预报')).toMatchObject({ status: 'scored' })
    expect(checkForecastQuestion(result, '按区域分组，比较两套 50 米风速预报')).toMatchObject({ status: 'blocked' })
    expect(checkForecastQuestion(result, request)).toMatchObject({ status: 'scored' })
    expect(checkForecastQuestion(result, 'compare two wind speed forecasts, group by region')).toMatchObject({ status: 'scored' })
    expect(checkForecastQuestion(subset, '按区域分组，比较两套风速预报，站号 004 和 015')).toMatchObject({ status: 'scored' })
    expect(checkForecastQuestion(compareForecastFiles(all), request)).toEqual({ status: 'blocked', reason: 'support' })
    for (const q of [
      '比较两套华南预报', 'compare both forecasts in Hawaii',
      '比较两套区域 A 预报', '比较两套华东地区预报', '按区域分组，比较两套华南预报', '按区域分组，比较两套台风预报，仅保留掩膜内',
      '比较两套预报，按区域分组，30°N 至 35°N', '比较两套预报，按经纬度范围分组',
      'compare both forecasts for region 2', 'compare two forecasts, group by region, use a land mask',
      'compare two forecasts, group by region, in Hawaii',
    ]) expect(checkForecastQuestion(result, q), q).toEqual({ status: 'blocked', reason: 'support' })
  })

  it('joins by textual station in any file order, keeps provenance and checks both error rankings', () => {
    const result = compareForecastFiles([base, calibration, model, obs])
    expect(result).toMatchObject({
      status: 'scored', limited: false, support: 'station', variable: 'wind_speed', unit: 'm/s',
      issuedAt: issued, validTime: valid, decisionTime: cutoff, decisionLeadHours: 6,
      sources: {
        reference: { name: obs.name, digest: obs.digest, rows: [1, 2, 3] },
        estimate: { name: model.name, column: 'wind_speed', rows: [2, 3, 1] },
        baseline: { name: base.name, rows: [3, 1, 2] },
      },
      triple: {
        reference: obs.name, estimate: model.name, baseline: base.name,
        statistics: { rows: 3, valid: 3, paired: { mae: 5 / 3, compare: model.name },
          baseline: { mae: 2, rmse: 2, compare: base.name } },
        review: { verified: true, improved: 2, worsened: 1, skillSign: 'negative',
          absolute: { direction: 'positive' }, leaveOneOut: { firstChangedRow: 3 } },
      },
    })
    if (result.status !== 'scored') throw Error('Expected a score')
    expect(result.sensitivity).toEqual([
      { row: 1, key: '008', metrics: ['MAE'], reference: 5,
        estimate: { value: 5, mae: 2.5, rmse: expect.closeTo(Math.sqrt(12.5)) }, baseline: { value: 3, mae: 2, rmse: 2 } },
      { row: 3, key: '015', metrics: ['MSE'], reference: 4,
        estimate: { value: 9, mae: 0, rmse: 0 }, baseline: { value: 6, mae: 2, rmse: 2 } },
    ])
    expect(result.triple.statistics.mseSkill).toBeCloseTo(-13 / 12)
    expect(result.triple.statistics.paired?.rmse).toBeCloseTo(Math.sqrt(25 / 3))
    expect(compareForecastFiles(all)).toEqual(result)
    expect(JSON.stringify(result)).not.toContain(calibration.digest)
  })

  it('rescans the exact subset after alignment, preserving the original ordinals of every forecast', () => {
    const result = compareForecastFiles(all, ['015', '004'])
    expect(result).toMatchObject({
      status: 'scored', selection: { stations: ['004', '015'], total: 3 },
      sources: { reference: { rows: [2, 3] }, estimate: { rows: [3, 1] }, baseline: { rows: [1, 2] } },
      triple: { statistics: { rows: 2, valid: 2, paired: { mae: 2.5 }, baseline: { mae: 2 } },
        review: { verified: true, leaveOneOut: { firstChangedRow: 3 } } },
      sensitivity: [{ row: 3, key: '015', metrics: ['MAE', 'MSE'] }],
    })
    expect(compareForecastFiles([model, base, obs], ['004', '015'])).toEqual(result)
    expect(checkForecastQuestion(result, '比较站号 015、004 的风速')).toBe(result)
    expect(checkForecastQuestion(result, 'Compare forecasts at stations 004 and 015.')).toBe(result)
    for (const wrong of ['在共同站点上的风速', '站号 008、015', 'for stations 004 and 015 and 008',
      '站号 004、015 或 008', '站号 004、015、未定', '站点 004、015 的气温', '站点 004、015，24 小时时效']) {
      expect(checkForecastQuestion(result, wrong), wrong).toMatchObject({ status: 'blocked' })
    }
  })

  it('supports a point error without extrapolating it or dropping ambiguous selected stations', () => {
    const result = compareForecastFiles(all, ['015'])
    expect(result).toMatchObject({
      status: 'scored', limited: true, selection: { stations: ['015'], total: 3 }, sensitivity: [],
      sources: { reference: { rows: [3] }, estimate: { rows: [1] }, baseline: { rows: [2] } },
      triple: { statistics: { rows: 1, paired: { mae: 5 }, baseline: { mae: 2 } } },
    })
    expect(checkForecastQuestion(result, 'at station 015')).toBe(result)
    for (const ids of [[], ['15'], ['015', '015'], ['015', '011']]) {
      expect(compareForecastFiles(all, ids)).toMatchObject({ status: 'blocked', reason: 'support' })
    }
    const late = { ...base, text: base.text.replace(arrival, '2025-07-18T10:01Z') }
    expect(compareForecastFiles([obs, model, late], ['015'])).toMatchObject({ status: 'blocked', reason: 'timing' })
    const mismatch = edit(base, '004,', '099,')
    expect(compareForecastFiles([obs, model, mismatch], ['015'])).toMatchObject({ status: 'blocked', reason: 'support' })
  })

  it('keeps exact alphanumeric codes and rejects unresolved station qualifiers or lists', () => {
    const files = all.map(f => edit(edit(f, '008,', 'WEST,'), '015,', 'A-07,'))
    const result = compareForecastFiles(files, ['A-07', 'WEST'])
    expect(result).toMatchObject({ status: 'scored', selection: { stations: ['WEST', 'A-07'] } })
    for (const question of ['站号 WEST 和站号 A-07 的风速误差', 'wind speed at station WEST and station A-07',
      '站点 WEST、A-07，核对文献索引', 'at stations A-07, WEST']) {
      expect(checkForecastQuestion(result, question), question).toBe(result)
    }
    const point = compareForecastFiles(files, ['WEST'])
    for (const question of ['站点 WEST+ A-07', '站点 WEST & A-07', '站点 WEST / A-07', '站点 WEST、',
      '站点 WEST 或者 A-07', 'stations WEST vs A-07', '站号 WEST 还有 A-07', 'station WEST in another region']) {
      expect(checkForecastQuestion(point, question), question).toMatchObject({ status: 'blocked' })
    }
  })

  it('uses Chinese role columns with a declared variable and equivalent UTC clocks, retaining original names', () => {
    const files = all.map((original, i) => {
      const text = add(original, '变量', '风速').text.replace('wind_speed', ['观测值', '候选值', '基线值'][i]!)
        .replace('station_id', '站号').replace('unit', '单位').replace('valid_time', '有效时间')
        .replace('init_time', '起报时间').replace('decision_time', '业务截止时间')
        .replace('available_at', '到报时间').replace('lead_hours', '时效小时').replaceAll(',', '\t')
      return { ...original, name: i + '.tsv', text }
    })
    expect(compareForecastFiles(files.reverse())).toMatchObject({ status: 'scored', variable: '风速',
      sources: { estimate: { name: '1.tsv', column: '候选值', rows: [2, 3, 1] } } })
  })

  it('binds prefixed role labels to their physical quantity and measurement-specific clocks', () => {
    const files = all.map((source, i) => {
      const column = ['observed_wind_speed', 'candidate_wind_speed', 'baseline_wind_speed'][i]!
      const text = source.text.replace('wind_speed', column).replace('init_time', column + '_init_time')
        .replace('available_at', column + '_available_at')
      return { ...source, name: 'data-' + i + '.csv', text }
    })
    expect(compareForecastFiles(files)).toMatchObject({ status: 'scored', variable: 'wind_speed',
      sources: { baseline: { column: 'baseline_wind_speed' } } })
    expect(compareForecastFiles([files[0]!, files[1]!, edit(files[2]!, 'wind_speed', 'wind_gust')]).status).toBe('blocked')
  })

  it('keeps undeclared instantaneous sampling and levels provisional, rejecting an unspecified quantity', () => {
    const limited = all.map(f => edit(edit(edit(f, ',level,statistic', ''), ',10 m,instant', ''), 'wind_speed', 'speed'))
    expect(compareForecastFiles(limited)).toMatchObject({ status: 'scored', limited: true, variable: 'speed' })
    expect(compareForecastFiles(limited.map(f => edit(f, 'speed', 'value')))).toEqual({ status: 'blocked', reason: 'support' })
    expect(compareForecastFiles(limited.map(f => add(edit(f, 'speed', 'value'), 'variable', 'wind_speed'))))
      .toMatchObject({ status: 'scored', limited: true, variable: 'wind_speed' })
  })

  it('does not infer missing, duplicated, conflicting or ambiguous roles by order or by forecast skill', () => {
    for (const inputs of [
      [obs, model, { ...base, name: 'other.csv' }],
      [obs, model, base, { ...model, name: 'other-candidate.csv', digest: 'other' }],
      [obs, { ...model, name: '候选-基线.csv' }, base],
      [obs, edit(model, 'wind_speed', 'baseline'), base],
      [obs, { ...model, digest: base.digest }, base],
      [obs, model, { ...base, name: model.name }],
    ]) expect(compareForecastFiles(inputs)).toEqual({ status: 'blocked', reason: 'roles' })
  })

  it('validates all forecast clocks including late corrections, actual forecast availability and input vintages', () => {
    for (const changed of [
      edit(base, issued, '2025-07-18T03:00Z'), edit(base, arrival, '2025-07-18T10:01Z'),
      edit(base, cutoff, '2025-07-18T11:00Z'), edit(base, '00:00+08:00', '00:00+09:00'),
      edit(base, arrival, '2025-07-18T08:40'), edit(base, ',12', ',11'),
      add(base, 'revised_at', '2025-07-18T11:00Z'), add(base, 'inputs_available_at', '2025-07-18T09:00Z'),
      edit(edit(base, ',available_at', ''), ',' + arrival, ''),
    ]) expect(compareForecastFiles([obs, model, changed])).toEqual({ status: 'blocked', reason: 'timing' })
  })

  it('requires an exact field, common stations, one level and interpretable quality on each original', () => {
    for (const changed of [
      edit(base, 'wind_speed', 'eastward_wind'), edit(base, 'm/s', 'km/h'), edit(base, '10 m', '20 m'),
      edit(base, '008,3', '8,3'), edit(base, '008,3', '015,3'), edit(base, '008,3', 'NA,3'),
      add(base, 'qc_flag', '0'), add(base, 'quality', 'rejected'), add(base, 'candidate', '2'),
      { ...base, text: base.text.split('\n').slice(0, -1).join('\n') },
    ]) expect(compareForecastFiles([obs, model, changed]).status).toBe('blocked')
    expect(compareForecastFiles(all.map(f => edit(f, 'm/s', 'mm')))).toEqual({ status: 'blocked', reason: 'support' })
    expect(compareForecastFiles([obs, model, edit(base, '008,3', '008,not-a-number')]))
      .toEqual({ status: 'blocked', reason: 'values' })
  })

  it('will not invent a measurement definition, guess a quality field or silently lose a station', () => {
    for (const group of [
      all.map(f => edit(f, 'wind_speed', 'data')),
      all.map(f => edit(f, 'wind_speed', 'qc')),
      all.map(f => edit(f, '10 m', '-10 m')),
      all.map(f => edit(edit(f, 'wind_speed', 'speed'), 'm/s', 'K')),
      [obs, model, edit(base, '008,3', '008,NA')],
    ]) expect(compareForecastFiles(group).status).toBe('blocked')
  })

  it('distinguishes lead from cutoff, window length, frequency and grid support', () => {
    const result = compareForecastFiles(all)
    for (const q of [
      '12 小时时效的 10 米风速', '12-hour wind speed at the common stations',
      '10 m wind speed, 720 min lead', '比较时效 0.5 天的风速平均绝对误差',
      'wind speed at 12 hours mean absolute error',
      'T+12 共同站点风速', 'wind speed for lead 12 h, root mean squared error',
    ]) expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'scored' })
    for (const q of [
      '时效 6 h 风速', '时效 18h 风速', '0.25 天风速', '12 小时平均风速', 'T+24 风速',
      'grid wind speed', '格点风速', '6 to 12 hours wind speed', 'wind speed at 6 and 12 h',
      '未来12小时最大风速', 'ten hours wind speed', '12-hour gusts', 'wind speed at 12-hour intervals', '6 至 12 小时的风速',
      '每12小时风速', '12 个小时的平均风速', 'F024 wind speed', '24 个小时的风速',
    ]) expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'blocked' })
  })

  it('checks named dates against the right source clock without using the device timezone', () => {
    const result = compareForecastFiles(all)
    for (const q of [
      '共同站点的 10 米风速', '2025年7月18日的风速预报误差', '7月18日风速',
      '有效时间 2025-07-18T16:00Z', '有效时间 2025-07-18T16Z', '20250718 16 UTC 的风速',
      '2025年7月18日 04Z 起报，2025071816Z 有效', '有效时间 2025-07-19T00:00+08:00',
      '起报 2025-07-18T04:00Z，截止 2025-07-18T10:00Z，有效 2025-07-18T16:00Z',
      '2025-07-18T04:00Z 起报 2025-07-18T16:00Z 有效',
      'issued at 2025-07-18T04:00Z, valid at 2025-07-18T16:00Z',
      'wind speed on 18 July 2025', 'wind speed on July 18, 2025',
    ]) expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'scored' })
    for (const q of [
      '2025-07-18 14Z 风速', 'valid at 2025-07-18T00Z', '20250717 16 UTC', '有效时刻 2025071812Z',
      '比较12Z起报的风速预报', '2024年7月18日 16UTC', '有效时间 20250718T12:00Z',
      '2020年7月18日两套风速预报', '2027年8月的风速', '2027年的风速', '7月19日风速',
      '2025-02-30', '2025-07-19', '2025-07-18T10:00Z', '2025-07-18T16:00+08:00',
      '风速预报起报 2025-07-18T10:00Z', '截止 2025-07-18T04:00Z',
      '2025-07-18T16:00Z 起报', '2025-07-18T04:00Z 至 2025-07-18T16:00Z 的平均风速',
      '2023-01-01和2025-07-18的误差', '2025年7月18日至19日', '2024年至2025年的风速',
      'Compare both forecasts for February 2021', 'wind speed on July 17, 2025',
      'wind speed on 18 August 2025', 'wind speed in 2024', 'valid at 2025-07-18T16:00',
      '2025年7月全月的风速预报', 'valid at 2025-07-18T16:00UTC+8', '风速预报 2025-07-18T16:00Z 至次日',
      '2024到2025年风速', '2025年7月风速日均值', '发布时间 2025-07-18T04:00Z',
      '2025-07-18T16:00Z 到报', 'forecasts available at 2025-07-18T16:00Z',
    ]) expect(checkForecastQuestion(result, q), q).toEqual({ status: 'blocked', reason: 'timing' })
  })

  it('does not confuse a four-digit level or a duration with a calendar year', () => {
    const elevated = compareForecastFiles(all.map(f => edit(f, '10 m', '2000 m')))
    expect(checkForecastQuestion(elevated, '2000 m wind speed')).toMatchObject({ status: 'scored' })
  })

  it('does not substitute the full network score for a specified station', () => {
    const result = compareForecastFiles(all)
    for (const q of [
      '在共同站点上的风速', '观测站风速', '全部站点', '在气象站的风速', '站点风速评分', '统一站点风速预报误差', '比较两个模型在相同站点上的误差',
      'wind speed at the common stations', 'wind speed from the weather stations',
      '比较两套站点风速预报', '比较两种站点风速预报', '站点 12 小时时效的风速预报',
      '同站风速预报', '10 m station wind speed', 'station RMSE at 12 hours',
      '比较两套站点2025年7月18日风速预报', '共同站点 T+12 的风速误差', 'station Wind Speed forecasts',
    ]) expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'scored' })
    for (const q of [
      '站点 XY01 的风速', '北京站点风速', '北京气象站的风速', '在 008 站的误差',
      '站号 008', 'station XY01', 'at XY01 station', 'at station 008', 'for stations 008 and 015',
      'at station Denver', 'from station "Boston"', '仅比较站点“甲”的风速', 'station: abc', 'site Denver',
      'wind speed at station denver', 'at station north', '站点北京的风速', '请核对气象站香港的风速',
      'station xy01', 'XY01站气温', '在南京站的风速', 'at Bristol station', '站点编号 002',
    ]) expect(checkForecastQuestion(result, q), q).toEqual({ status: 'blocked', reason: 'support' })
  })

  it('requires matching explicit interval boundaries and never treats accumulated amounts as instant samples', () => {
    const totals = all.map(f => edit(edit(edit(f, 'wind_speed', 'precipitation_amount'), 'm/s', 'mm'), 'instant', 'accumulation'))
    const window = totals.map(f => add(f, 'window_start', '2025-07-18T12:00Z'))
    expect(compareForecastFiles(window)).toMatchObject({ status: 'scored', statistic: 'accumulation', windowStart: '2025-07-18T12:00Z' })
    const result = compareForecastFiles(window)
    for (const q of ['12h 时效的 4 小时累计降水', '4-hour accumulated precipitation at 12-hour lead', '累计 240 分钟降水',
      '2025-07-18T12:00Z 至 2025-07-18T16:00Z 累计降水',
      'from 2025-07-18T12:00Z to 2025-07-19T00:00+08:00 accumulated precipitation'])
      expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'scored' })
    for (const q of ['4 小时时效的降水', '12 小时累计降水', '6 h accumulated precipitation', '瞬时降水', '平均降水',
      '2025-07-18T04:00Z 至 2025-07-18T16:00Z 累计降水',
      'from 2025-07-18T12:00Z to 2025-07-18T15:00Z accumulated precipitation'])
      expect(checkForecastQuestion(result, q), q).toMatchObject({ status: 'blocked', reason: 'timing' })
    for (const group of [totals, window.map((f, i) => i ? f : edit(f, 'T12:00Z', 'T11:00Z')),
      window.map(f => edit(f, 'accumulation', 'mean')),
      totals.map(f => edit(f, 'accumulation', 'instant')),
      totals.map(f => edit(edit(f, ',statistic', ''), ',accumulation', ''))]) {
      expect(compareForecastFiles(group).status).toBe('blocked')
    }
    const rates = all.map(f => edit(edit(f, 'wind_speed', 'precipitation_rate'), 'm/s', 'mm/h'))
    expect(compareForecastFiles(rates)).toMatchObject({ status: 'scored', statistic: 'instant', unit: 'mm/h' })
  })

  it('separates equal-cell and weighted scores, retains excluded area and maps only valid triples back to each grid', () => {
    const grid = all.map(f => edit(f, 'station_id', 'cell_id'))
    const truth = edit(add(grid[0]!, 'cell_area_km2', '10'), '4,m/s,' + valid + ',10 m,instant,10', '4,m/s,' + valid + ',10 m,instant,1')
    const result = compareForecastFiles([truth, grid[1]!, grid[2]!])
    expect(checkForecastQuestion(result, '共同站点风速')).toMatchObject({ status: 'blocked', reason: 'support' })
    expect(checkForecastQuestion(result, '格点风速')).toMatchObject({ status: 'scored' })
    expect(result).toMatchObject({ status: 'scored', support: 'grid',
      triple: { statistics: { byArea: { orderChanged: true, listed: 21, used: 21 } } } })
    const partial = compareForecastFiles([truth, edit(grid[1]!, '004,8', '004,NA'), grid[2]!])
    expect(partial).toMatchObject({ status: 'scored', limited: true,
      sources: { reference: { rows: [1, 3] }, estimate: { rows: [2, 1] }, baseline: { rows: [3, 2] } },
      triple: { statistics: { valid: 2, missing: 1, byArea: { listed: 21, used: 11 } } } })
    if (partial.status !== 'scored') throw Error('Expected a valid partial grid')
    expect(partial.sensitivity.map(example => [example.key, example.row])).toEqual([['015', 3]])
    expect(compareForecastFiles(grid).status).toBe('blocked')
    expect(compareForecastFiles([truth, grid[1]!, add(grid[2]!, 'cell_area_km2', '2')]).status).toBe('blocked')
  })
})
