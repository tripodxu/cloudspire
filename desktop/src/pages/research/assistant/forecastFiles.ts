import { missing, parseSample, scoreTable, table } from '../../../../../src/tools/ResearchStudyTool/columns'
import { ForecastTimeError, joinForecastTables } from '../../../../../src/tools/ResearchStudyTool/forecastTables'
import { forecastGroupKind, reviewForecastGroups } from '../../../../../src/tools/ResearchStudyTool/forecastGroups'
import {
  decisionKey, forecastClockRole, forecastTableTiming, gridWindow, measurementKeyIssue, sourceTime,
} from '../../../../../src/tools/ResearchStudyTool/measurementKeys'
import { compareMeasurements, measurementDimension, type MeasurementSpec } from '../../../../../src/tools/ResearchStudyTool/measurements'
import { reviewBaseline } from '../../../../../src/tools/ResearchStudyTool/pairReview'
import { seriesDimension } from '../../../../../src/tools/ResearchStudyTool/seriesDimension'
import { TimeCoverageError } from '../../../../../src/tools/ResearchStudyTool/timeAxis'
import { qualityColumn } from './tableScope'
import type { TripleResult } from './tableTriple'

type FileData = { name: string, text: string, digest: string }
type Role = 'reference' | 'estimate' | 'baseline'
type Origin = { name: string, digest: string, column: string, rows: number[] }
type Field = MeasurementSpec['left']
type Reason = 'roles' | 'support' | 'timing' | 'values'
export type ForecastComparison = { status: 'blocked', reason: Reason } | {
  status: 'scored'
  triple: TripleResult
  sensitivity: ReturnType<typeof deletionExamples>
  sources: Record<Role, Origin>
  selection?: { stations: string[], total: number }
  keys: string[]
  variable: string
  unit: string
  level?: string
  statistic?: Field['statistic']
  support: 'station' | 'grid'
  issuedAt: string
  validTime: string
  windowStart?: string
  decisionTime: string
  decisionLeadHours: number
  limited: boolean
}

class Invalid extends Error {
  constructor(readonly reason: Reason) { super(reason) }
}

function requireField(ok: unknown, reason: Reason): asserts ok {
  if (!ok) throw new Invalid(reason)
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim()
const compact = (value: string) => normalize(value).replace(/[ _-]/gu, '')
const roleWords: Record<Role, RegExp> = {
  reference: /\b(?:obs|observations?|observed|reference|truth)\b|[观觀][测測]|[实實][况況测測]|真值/u,
  estimate: /\b(?:candidate|estimate|prediction|model)\b|候[选選]|新模式/u,
  baseline: /\b(?:baseline|base|control|benchmark)\b|基[线線准準]|[对對]照/u,
}

// A role must be documented by a file or measured column. Never infer a
// missing side by elimination, row order, forecast error or data values.
function productRole(name: string, column: string) {
  const label = normalize(name.replace(/\.[^.]+$/u, '') + ' ' + column).replace(/[_-]/gu, ' ')
  const roles = (Object.keys(roleWords) as Role[]).filter(key => roleWords[key].test(label))
  requireField(roles.length <= 1, 'roles')
  return roles[0] ?? (/\b(?:fcst|forecast)\b|[预預][报報]/u.test(label) ? 'estimate' : undefined)
}

const clocks = { issued: 'init_time', available: 'available_at', valid: 'valid_time', inputs: 'inputs_available_at',
  revision: 'revised_at', lead: 'lead_hours', start: 'window_start', end: 'window_end' }
const aliases = new Map<string, string>([
  ['unit', 'units 单位 單位'], ['variable', 'element 变量 變量 要素'], ['statistic', '统计量 統計量 统计口径 統計口徑'],
  ['station', '站 站点编号 站點編號'], ['cell_id', 'cell grid gridid gridcell gridcellid 格点 格点号 格点编号 网格编号 格點編號'],
  ['lat', 'latitude 纬度 緯度'], ['lon', 'longitude 经度 經度'],
  ['level', '层次 層次 高度 垂直层 垂直層'], ['height_m', '高度米'], ['level_hpa', 'pressurelevelhpa 气压层hpa'],
  ['cell_area', 'area 面积 格点面积 网格面积'], ['cell_area_km2', 'areakm2'], ['cell_area_m2', 'aream2'],
  ['available_at', '到报时间 到報時間 到报时刻 可用时间 可用時間 arrivaltime'],
  ['decision_time', '截止时间 截止時間 决策时间 決策時間 业务截止时刻 業務截止時間'],
  ['lead_hours', '时效小时 時效小時 预报时效小时'], ['revised_at', '修订时间 修訂時間'],
  ['inputs_available_at', '输入可用时间 輸入可用時間'], ['window_start', '窗口开始时间 时段开始时间 起始时间'],
  ['window_end', '窗口结束时间 时段结束时间 结束时间'],
].flatMap(([canonical, names]) => [canonical!, ...names!.split(' ')].map(key => [compact(key), canonical!] as const)))

function metadata(name: string) {
  if (decisionKey(name)) return 'decision_time'
  const clock = forecastClockRole(name)
  if (clock) return clocks[clock]
  if (seriesDimension(name) === 'site' && !/name|名/iu.test(name)) return 'station'
  if (forecastGroupKind(name) === 'region') return 'region'
  return aliases.get(compact(name))
}

// A tagged header such as "observed_wind_speed" still describes wind speed.
// A role alone or an unlabeled numeric column needs an explicit variable.
function quantity(column: string, role: Role, definition: string | undefined, unit: string) {
  const label = normalize(column).replace(/[_-]/gu, ' ').replace(roleWords[role], ' ')
    .replace(/\b(?:fcst|forecast)\b|[预預][报報]/u, ' ').trim().replace(/\s+/gu, '_')
  const generic = /^(?:data|values?|measurement|reading|result|raw|[a-z]\d*|数值|数据|值)?$/u
  const variable = definition ?? label
  const name = normalize(variable).replace(/[ -]/gu, '_')
  requireField(!missing(variable) && !generic.test(name) && (!definition || generic.test(label) || label === name), 'support')
  const dimension = measurementDimension(unit)
  if (/^(?:wind|speed|windspeed|风速|風速|ws\d*)$/u.test(name)) requireField(dimension === 'speed', 'support')
  if (/^(?:temp|t2m|气温|氣溫)$/u.test(name)) requireField(dimension === 'temperature', 'support')
  return variable
}

function canonicalHeaders(fields: string[]) {
  const candidates = new Set(fields.filter(name => !metadata(name)))
  return fields.map(name => {
    if (!candidates.has(name)) return metadata(name)!
    // A prefixed clock belongs to this table only when its value column exists.
    for (let i = name.lastIndexOf('_'); i > 0; i = name.lastIndexOf('_', i - 1)) {
      if (candidates.has(name.slice(0, i))) return metadata(name.slice(i + 1)) ?? name
    }
    return name
  })
}

const statistics = new Map<string, Field['statistic']>([
  ['instant', 'instant'], ['instantaneous', 'instant'], ['瞬时', 'instant'], ['瞬時', 'instant'],
  ['mean', 'mean'], ['平均', 'mean'], ['accumulation', 'accumulation'], ['累计', 'accumulation'],
  ['累計', 'accumulation'], ['rate', 'rate'],
])

function readProduct(file: FileData) {
  const { fields, records, cells } = table(file.text)
  const names = canonicalHeaders(fields)
  if (!names.includes('valid_time') && !productRole(file.name, '') && !names.includes('station') && !names.includes('cell_id')) return
  const measurements = names.filter(name => !metadata(name))
  const role = productRole(file.name, measurements.join(' '))
  requireField(role, 'roles')
  requireField(names.includes('valid_time'), 'timing')
  requireField(!fields.some(qualityColumn), 'values') // No user-supplied quality allow list in this path.
  requireField(new Set(names).size === names.length, 'support')
  requireField(measurements.length === 1, 'support')
  const column = measurements[0]!
  const rows = records.map(cells)
  requireField(rows.length, 'values')
  const first = (name: string) => rows[0]![names.indexOf(name)]?.trim()
  const unit = first('unit')
  requireField(unit && !missing(unit), 'support')
  const variable = quantity(column, role, first('variable'), unit)
  const stat = names.indexOf('statistic')
  let statistic: Field['statistic'] | undefined
  if (stat >= 0) {
    for (const row of rows) {
      const item = statistics.get(normalize(row[stat]!))
      requireField(item && (!statistic || item === statistic), 'support')
      statistic = item
      row[stat] = item
    }
  }
  const keys = names.filter(name => ['station', 'region', 'cell_id', 'lat', 'lon', 'level', 'level_hpa', 'height_m'].includes(name)).sort()
  const levels = keys.filter(key => ['level', 'level_hpa', 'height_m'].includes(key))
  requireField(levels.length <= 1, 'support')
  const layer = levels[0]
  let level = layer && first(layer)
  if (layer) {
    requireField(level && !missing(level) && rows.every(row => row[names.indexOf(layer)]!.trim() === level), 'support')
    if (layer === 'level_hpa') level += ' hPa'
    if (layer === 'height_m') level += ' m'
  }
  const areas = names.filter(name => name.startsWith('cell_area'))
  requireField(areas.length <= 1, 'support')
  const area = areas[0]
  const source = { id: file.name, sourceHash: file.digest,
    text: [names, ...rows].map(row => row.join('\t')).join('\n') }
  const site = names.indexOf('station')
  const stations = role === 'reference' && site >= 0 ? rows.map(row => row[site]!.trim()) : undefined
  return { role, source, column, keys, unit, variable, statistic, level, area, first, stations,
    areas: area && rows.map(row => row[names.indexOf(area)]!.trim()) }
}

type Product = NonNullable<ReturnType<typeof readProduct>>

function vertical(level?: string): Field['level'] {
  if (!level) return
  const label = normalize(level).replace(/\s+/gu, '')
  if (/^(?:surface|地面|地表)$/u.test(label)) return { type: 'surface' }
  if (/^(?:column|整层|整層)$/u.test(label)) return { type: 'column' }
  const match = /^(\d+(?:\.\d+)?)(m|hpa|pa)$/u.exec(label)
  requireField(match, 'support')
  const unit = match[2] === 'm' ? 'm' : match[2] === 'hpa' ? 'hPa' : 'Pa'
  return { type: unit === 'm' ? 'height' : 'pressure', value: Number(match[1]), unit }
}

function clock(product: Product, name: string) {
  const stamp = product.first(name)
  requireField(stamp && sourceTime(stamp) !== null, 'timing')
  return stamp.replace(/^(\d{4}-\d\d-\d\d) /u, '$1T')
}

// The review has already tried every valid row. Re-score only the
// first change per metric, preserving the actual source ordinals and
// the same common-sample and decimal handling as the main result.
function deletionExamples(
  text: string, columns: ReturnType<typeof joinForecastTables>['columns'],
  review: NonNullable<ReturnType<typeof reviewBaseline>>,
) {
  const mae = review.absolute?.leaveOneOut?.firstChangedRow
  const mse = review.leaveOneOut?.firstChangedRow
  if (!mae && !mse) return []
  const { sample } = parseSample(text, columns)
  const { fields, records, cells } = table(text)
  const key = fields.includes('station') ? fields.indexOf('station') : fields.indexOf('cell_id')
  return [...new Set([mae, mse])].flatMap(row => {
    if (!row) return []
    const i = sample.ordinals.indexOf(row)
    requireField(i >= 0, 'values')
    const raw = cells(records[row - 1]!)[key]?.trim()
    const rest = [fields.join('\t'), ...records.filter((_, j) => j + 1 !== row)].join('\n')
    const { paired, baseline } = scoreTable(rest, columns)
    requireField(paired && baseline, 'values')
    return [{
      row, key: raw && /^[\p{L}\p{N}._-]{1,48}$/u.test(raw) ? raw : '#' + row,
      metrics: [mae === row && 'MAE', mse === row && 'MSE'].filter(Boolean),
      reference: sample.reference[i]!,
      estimate: { value: sample.estimate[i]!, mae: paired.mae, rmse: paired.rmse },
      baseline: { value: sample.baseline[i]!, mae: baseline.mae, rmse: baseline.rmse },
    }]
  })
}

// The three sources must already agree on *all* keys and clocks before
// narrowing the score. Subset ordinals are never sent back as source rows.
function selectStations(text: string, stations: readonly string[], keys?: readonly string[]) {
  const ids = new Set(stations)
  requireField(keys && ids.size > 0 && ids.size === stations.length, 'support')
  const rows: number[] = [], selected: string[] = []
  for (const [i, id] of keys.entries()) {
    if (ids.has(id)) {
      rows.push(i + 1)
      selected.push(id)
    }
  }
  requireField(rows.length === ids.size, 'support')
  const { fields, records } = table(text)
  return {
    text: [fields.join('\t'), ...rows.map(i => records[i - 1])].join('\n'),
    rows, selection: { stations: selected, total: records.length },
  }
}

function compare(reference: Product, estimate: Product, baseline: Product,
  stations?: readonly string[], known?: Set<string>): ForecastComparison {
  const { keys, unit, variable, statistic, level, area } = reference
  const support = keys.includes('station') ? 'station' : 'grid'
  requireField(!keys.includes('region') || support === 'station', 'support')
  requireField(keys.includes('lat') === keys.includes('lon') &&
    (support === 'grid' ? area && (keys.includes('cell_id') || keys.includes('lat')) : !area && !keys.includes('cell_id')), 'support')
  for (const product of [estimate, baseline]) {
    requireField(product.variable === variable && product.unit === unit && product.statistic === statistic &&
      product.level === level && product.keys.join(',') === keys.join(',') && (!product.area || product.area === area), 'support')
  }
  const issuedAt = clock(estimate, 'init_time')
  const decisionTime = clock(estimate, 'decision_time')
  const validTime = clock(reference, 'valid_time')
  const windowStart = reference.first('window_start') !== undefined ? clock(reference, 'window_start') : undefined
  const interval = statistic && statistic !== 'instant'
  requireField(!interval || windowStart, 'timing')
  const total = /(?:accum|_amount$|^(?:rain|rainfall|precipitation|precip|prcp)$|累计|累計|降水量|雨量)/iu.test(variable)
  requireField(!total || statistic === 'accumulation', 'support')
  const left: Field = { kind: 'observation', unit, variable, level: vertical(level),
    statistic: statistic ?? 'instant', start: windowStart, end: validTime, space: { support } }
  const pair: MeasurementSpec = { left, right: { ...left, kind: 'forecast', issuedAt } }
  const { issues } = compareMeasurements(pair)
  for (const issue of issues) {
    if (issue.severity === 'incomplete' && ['coverage', 'level', 'footprint', 'grid'].includes(issue.code)) continue
    throw new Invalid(['interval', 'timestamp', 'lead'].includes(issue.code) ? 'timing' : 'support')
  }
  const selection = { keys, cellArea: area, reference: reference.column, estimate: estimate.column, baseline: baseline.column }
  const { text, columns, joined } = joinForecastTables(reference.source, estimate.source, baseline.source, selection, pair)
  if (area) {
    const grid = gridWindow(text, columns, pair)
    requireField(!('issue' in grid), 'support')
    for (const [product, ordinals] of [[estimate, joined.estimate.rows], [baseline, joined.baseline.rows]] as const) {
      const expected = reference.areas, actual = product.areas
      if (actual && expected) requireField(ordinals.every((row, i) => actual[row - 1] === expected[i]), 'support')
    }
  }
  requireField(!measurementKeyIssue(text, [...keys, 'valid_time'], pair), 'timing')
  const timing = forecastTableTiming(text, columns, pair)
  requireField(timing && 'timing' in timing && timing.timing === 'source-cutoff', 'timing')
  // Keep only the ID index in the local session, never the file or row values.
  if (known && reference.stations) for (const id of reference.stations) known.add(id)
  const subset = stations && selectStations(text, stations, reference.stations)
  const sample = subset?.text ?? text
  const statistics = scoreTable(sample, columns)
  // A grid can quantify coverage loss against the total listed area. For
  // stations we have no declared exclusion policy, so require all requested triples.
  requireField(support === 'grid' || statistics.valid === statistics.rows, 'values')
  const review = reviewBaseline(sample, columns, statistics, true)
  requireField(review?.verified && review.absolute && statistics.paired && statistics.baseline, 'values')
  const sensitivity = deletionExamples(sample, columns, review)
  const groups = keys.includes('region') ? reviewForecastGroups(sample, columns, 'region') : undefined
  if (subset) {
    const sourceRow = (row: number) => subset.rows[row - 1]!
    for (const deletion of [review.leaveOneOut, review.absolute.leaveOneOut]) {
      if (deletion?.firstChangedRow) deletion.firstChangedRow = sourceRow(deletion.firstChangedRow)
    }
    if (statistics.differences) {
      for (const edge of [statistics.differences.minimum, statistics.differences.maximum]) edge.row = sourceRow(edge.row)
    }
    for (const example of sensitivity) example.row = sourceRow(example.row)
    if (groups?.status === 'reviewed') for (const group of groups.groups) group.row = sourceRow(group.row)
  }
  const ordinals = subset?.rows ?? (statistics.valid === statistics.rows
    ? joined.estimate.rows.map((_, i) => i + 1) : parseSample(text, columns).sample.ordinals)
  const origin = (input: typeof joined.reference, rows?: number[]): Origin => ({
    name: input.source, digest: input.sourceHash, column: input.column,
    rows: rows ? ordinals.map(row => rows[row - 1]!) : ordinals,
  })
  const sources = { reference: origin(joined.reference), estimate: origin(joined.estimate, joined.estimate.rows),
    baseline: origin(joined.baseline, joined.baseline.rows) }
  statistics.column = sources.reference.name
  statistics.paired.compare = sources.estimate.name
  statistics.baseline.compare = sources.baseline.name
  return { status: 'scored', sources, keys, variable, unit, statistic, level, support,
    sensitivity, ...(subset && { selection: subset.selection }),
    issuedAt, decisionTime, validTime, windowStart, decisionLeadHours: timing.decisionLeadHours,
    limited: !statistic || !level || statistics.valid === 1 || statistics.valid !== statistics.rows || support === 'grid',
    triple: { reference: sources.reference.name, estimate: sources.estimate.name, baseline: sources.baseline.name,
      statistics, review, ...(groups && { groups }), metrics: ['MAE', 'RMSE'] } }
}

export function compareForecastFiles(files: FileData[], stations?: readonly string[], known?: Set<string>): ForecastComparison {
  try {
    requireField(files.length >= 3 && files.length <= 4 &&
      new Set(files.map(f => normalize(f.name))).size === files.length &&
      new Set(files.map(f => f.digest)).size === files.length, 'roles')
    const roles = new Map<Role, Product>()
    for (const file of files) {
      requireField(file.digest && /\.[ct]sv$/iu.test(file.name), 'roles')
      const product = readProduct(file)
      if (!product) continue
      requireField(!roles.has(product.role), 'roles')
      roles.set(product.role, product)
    }
    const reference = roles.get('reference'), estimate = roles.get('estimate'), baseline = roles.get('baseline')
    requireField(reference && estimate && baseline, 'roles')
    return compare(reference, estimate, baseline, stations, known)
  } catch (error) {
    return { status: 'blocked', reason: error instanceof Invalid ? error.reason :
      error instanceof ForecastTimeError ? 'timing' : error instanceof TimeCoverageError ? 'support' : 'values' }
  }
}
