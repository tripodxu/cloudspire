import { numericLevel } from './measurements.js'
import { paperHeader, type EvidenceLink, type StudySource, type StudySources } from './sources.js'
import { knownInstant } from './timeAxis.js'

type Located = {
  id: string
  identity?: EvidenceLink['paper']
  relation?: string
  start?: number
  end?: number
  section?: string
  scope?: 'diagnostic' | { start: number, end: number }
}

// A number and unit identify candidate passages, not a statistical meaning.
// Only flag a conflict between explicit, unambiguous descriptions. Silence
// here is not evidence of agreement or a substitute for scientific review.
const variables = {
  rainfall: /\b(?:rainfall|precipitation|rain depth)\b|降[水雨]|雨量/iu,
  evaporation: /\bevapo(?:transpi)?ration\b|蒸发|蒸散/iu,
  runoff: /\brunoff\b|径流/iu,
  air: /\bair temperature\b|气温/iu,
  soil: /\bsoil temperature\b|土温|土壤温度/iu,
  sea: /\b(?:sea surface temperature|SST)\b|海温|海表温度/iu,
  gust: /\bgusts?\b|阵风/iu,
  wind: /\bwind speed\b|(?<!阵)风速/iu,
  humidity: /\brelative humidity\b|相对湿度/iu,
  pressure: /\b(?:air|surface|sea level) pressure\b|气压/iu,
}
const statistics = {
  max: /\b(?:maximum|max|largest|highest|peak)\b|最大|最高|峰值/iu,
  min: /\b(?:minimum|min|smallest|lowest)\b|最小|最低/iu,
  mean: /\b(?:mean|average)\b|平均|均值/iu,
  median: /\bmedian\b|中位/iu,
}
const populations = {
  point: /\b(?:(?:a|the|each|individual|single|one) (?:station|site|gauge)|station[- ]level)\b|单站|各站|逐站|该站|站点|测站/iu,
  grid: /\b(?:grid[- ](?:point|cell)|gridded)\b|格点|网格/iu,
  area: /\b(?:regional|area|spatial|basin)[- ](?:mean|average|averaged)\b|区域平均|面平均|流域平均|区域均值/iu,
}
const origins = {
  observation: /\b(?:observed|observations?|measured|direct measurements?)\b|实测|观测/iu,
  derived: /\b(?:estimat(?:e[sd]?|ion)|inferred|retrieved|reanalysis|simulated|modelled|modeled|forecasts?|predicted)\b|估算|推算|估计|反演|再分析|模拟|预报|预测/iu,
}
const products = {
  forecast: /\b(?:forecasts?|predicted)\b|预报|预测/iu,
  reanalysis: /\breanalysis\b|再分析/iu,
}
const modelRoles = {
  baseline: /\bbaseline\b|基线|基准模型/iu,
  candidate: /\bcandidate (?:model|forecast|run)\b|候选(?:模型|预报|试验)/iu,
}
const roles = {
  gap: /\b(?:dry (?:period|interval|gap)|inter[- ]?event|separat(?:e|es|ed|ion)|gaps?)\b|间隔|间歇|划分|分割/iu,
  duration: /\b(?:last(?:s|ed|ing)|duration|persisted)\b|持续|历时|时长/iu,
  sampling: /\b(?:sampling|resolution|sampled)\b|采样|分辨率/iu,
  window: /\b(?:window|reporting period|study period)\b|时间窗|统计期|观察期/iu,
}
const timeRoles = {
  issue: /\b(?:issued|initiali[zs]ed|issue time|forecast origin)\b|起报|发布时间/iu,
  valid: /\b(?:valid (?:time|at|from)|verification time)\b|有效时[间刻]|有效期/iu,
}
const event = /\b(?:(?:individual|single|per|each)[- ](?:event|storm)|(?:storm|event)[- ](?:total|rainfall|amount|accumulation)s?)\b|单[次场]|每[次场]|逐[次场]|场次/iu
const sum = /\b(?:total|sum|accumulated|cumulative|accumulation)\b|累计|累积|总量|总[雨降]|合计|总和/iu
// Equal durations alone cannot establish the bin boundaries or event definition.
const aggregates = {
  event,
  daily: /\b(?:daily|calendar[- ]day)\b|逐日|每日|自然日|(?<![\d昨今当次该本同前后])日(?=降[水雨]|雨量|最高|最低|最大|平均|累计|总量)/iu,
  hourly: /\bhourly\b|逐小时|每小时|(?<![\d半])小时(?=降[水雨]|雨量|最高|最低|最大|平均|累计|总量)/iu,
  rolling: /\b(?:rolling|sliding)\b|\bmoving[- ](?:window|average)\b|滚动|滑动/iu,
}
const supports = {
  instantaneous: /\binstantaneous(?:ly)?\b|瞬时/iu,
  accumulation: sum,
  mean: /\b(?:time|temporally)[- ](?:mean|averaged)\b|时间平均|时段平均/iu,
}
const qualified = /\b(?:not|no|never|cannot|without|unclear|unknown|if|would|could|hypothetical|proposed|threshold|approximately|about|around|roughly|more than|less than|at least|up to)\b|n['’]t\b|并非|不是|不应|不能|无法|不足以|尚未|未能|未见|未说明|未报告|不确定|没有|无证据|若|如果|假设|拟用|阈值|约|超过|低于|至少|至多|[?？<>≤≥≈]/iu
const boundary = /[。；;！!\f|]|\.(?!\d)|\r?\n\s*\r?\n|[,，](?!\d)|\b(?:whereas|while|but|and)\b/giu
const numeric = String.raw`[+−-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+−-]?\d+)?`
const temperature = String.raw`(?:(?:[Δ∆]|delta_?)\s*)?(?:°\s*[CF]|[℃℉]|[摄攝华華]氏度|deg[CF]|(?:degrees?[ _]+)?(?:Celsius|Fahrenheit)|Kelvin|K)`
// Consume the complete denominator before considering a simple unit. In
// particular, a vertical velocity in Pa s⁻¹ is not a pressure coordinate.
const inverse = String.raw`(?:⁻¹|\^?[−-]1)`
// A month, year and decade do not have a fixed length in seconds. Normalize
// spellings within each interval but never infer one trend from another.
const intervals = {
  s: /s(?:ec(?:s|onds?)?)?|秒[钟鐘]?/,
  min: /min(?:s|utes?)?|分[钟鐘]/,
  h: /h(?:rs?|ours?)?|小[时時]|[时時]/,
  d: /d(?:ays?)?|天|日/,
  month: /mo(?:s|nths?)?|[个個]?月/,
  year: /yrs?|years?|a|年/,
  decade: /decades?|(?:10|十)\s*(?:yrs?|years?|a|年)/,
}
const interval = '(?:' + Object.values(intervals).map(unit => unit.source).join('|') + ')'
const denominator = `(?:${interval}|\\(\\s*${interval}\\s*\\))`
const trendPrefix = new RegExp('每\\s*(' + interval + ')\\s*(?:上升|下降|增[加長长暖温溫]|[减減]少|升[高温溫]|降[低温溫])了?\\s*$', 'iu')
const rate = String.raw`(?:(?:\s*[/／]\s*|\s+(?:per|every)\s+|\s*每\s*)${denominator}|\s*(?:[·⋅]\s*)?${denominator}\s*${inverse})`
const timeSuffix = new RegExp(rate + '$', 'iu')
const intervalNames = Object.entries(intervals).map(([name, pattern]) =>
  ({ name, pattern: new RegExp('^(?:' + pattern.source + ')$', 'iu') }))
// Keep an unfamiliar denominator visible to review instead of silently
// shortening a rate to a scalar or treating it as non-numeric commentary.
const unknownDivisor = /^\s*(?:[/／]\s*[\p{L}\d(]|(?:per|every)\s+\p{L}|每[\p{Script=Han}\d]|(?:[·⋅]\s*)?[a-z]{1,18}\s*(?:⁻\d?|\^?[−-]\d))/iu
const area = String.raw`\s*(?:\/\s*m(?:²|\^?2)|(?:[·⋅]\s*)?m\s*(?:⁻²|\^?[−-]2))`
const ratio = String.raw`k?g\s*(?:\/\s*kg|(?:[·⋅]\s*)?kg\s*${inverse})`
const scaled = String.raw`(?:[mk]?[JW]|kg)${area}|${ratio}|[hk]?Pa|mb(?:ar)?`
const numerator = String.raw`${scaled}|mm|cm|km|m|毫米|厘米|千米|米|${temperature}|percent(?:age)?\s+points?|[个個]?百分[点點]|percent|%|％`
const symbol = String.raw`(?:${numerator})(?:${rate})?|kph|kts?|kn(?:ots?)?|[节節]|(?:minutes?|mins?|hours?|hrs?|h|days?|d|分钟|小时|天|日)`
const quantity = new RegExp('(?<![.\\dA-Za-z_])(?<!\\d,)(' + numeric + ')(?:(?:\\s*(' + symbol + '))?\\s*(?:[-–—~至到]|\\bto\\b)\\s*(' +
  numeric + '))?\\s*(?:[-‐‑]\\s*)?(' + symbol + ')(?![\\p{Script=Latin}\\p{N}_⁻^·⋅])', 'giu')

function unique<T extends string>(patterns: Record<T, RegExp>, text: string): T | undefined {
  const found = (Object.keys(patterns) as T[]).filter(key => patterns[key].test(text))
  return found.length === 1 ? found[0] : undefined
}

// Compare like calendars only. A calendar day does not name a UTC instant,
// and an unknown offset cannot anchor a cross-zone comparison.
function period(text: string) {
  const labels = [...text.matchAll(/(?<!\d)(?:(\d{4})年(\d{1,2})月(\d{1,2})日|\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.000)?)?(?:Z|[+-]\d{2}:\d{2}))?(?![\dT]))/gu)]
  const [first, last] = labels
  if (!first || labels.length > 2) return
  if (last && !/^\s*(?:to|through|and|至|到|[-–—~])\s*$/iu.test(text.slice(first.index + first[0].length, last.index))) return
  const dateOnly = !first[0].includes('T')
  if (last && last[0].includes('T') === dateOnly) return
  function parse(label: RegExpMatchArray) {
    const day = label[1] ? [label[1], label[2]!.padStart(2, '0'), label[3]!.padStart(2, '0')].join('-') : label[0]
    return knownInstant(dateOnly ? day + 'T00:00Z' : day.replace('.000', ''))
  }
  const start = parse(first)
  const end = last ? parse(last) : start
  if (start !== null && end !== null && start <= end) return { start, end, dateOnly, role: unique(timeRoles, text) }
}

function vertical(text: string, values: ReturnType<typeof quantities>) {
  const levels = values.flatMap(value => {
    if (value.high !== undefined || !['Pa', 'hPa', 'kPa', 'm'].includes(value.unit)) return []
    const after = text.slice(value.end)
    if (value.unit === 'm') {
      if (!/^\s*(?:above ground|AGL|wind speed|air temperature|高度|风速|气温)/iu.test(after)) return []
      return [numericLevel('height', value.low, 'm')]
    }
    if (!/\bat\s*$/iu.test(text.slice(0, value.start)) &&
        !/^\s*(?:level|layer|wind speed|air temperature|层|等压面|风速|气温)/iu.test(after)) return []
    return [numericLevel('pressure', value.low, value.unit)]
  })
  return levels.length === 1 ? levels[0] ?? undefined : undefined
}

// A station is a literal identifier, not a number. Only accept labels
// with an explicit code marker or a digit-bearing token. Plain site names
// need a station catalogue, and "at the station 12 m/s" is a reading.
const stationLabel = /(?:\b(?:station|gauge|site)\b|气象站|观测站|测站|站点|站號|站号)[\t ]*(?:(id\b|code\b|number\b|编号|編號|代码|代碼|号|號|#)[\t ]*)?(?:[:：#=][\t ]*)?([a-z0-9]+(?:[-_][a-z0-9]+)*)(?![a-z0-9_/-]|\.\d)/giu

function stationCode(text: string, values: ReturnType<typeof quantities>) {
  let selected: string | undefined
  for (const match of text.matchAll(stationLabel)) {
    const code = match[2]!
    if (code.length > 64 || /^\d+[-_]\d/u.test(code)) continue
    const explicit = match[1] || /站[号號]/u.test(match[0])
    if (!/\d/u.test(code) && !(explicit && /^[A-Z]+(?:[-_][A-Z]+)*$/u.test(code))) continue
    if (!explicit && /^(?:19|20)\d{2}$/u.test(code)) continue
    const start = match.index + match[0].length - code.length
    if (values.some(value => value.start === start)) continue
    if (selected !== undefined && selected !== code) return null
    selected = code
  }
  return selected
}

function describe(text: string, values = quantities(text)) {
  const single = event.test(text)
  const statistic = unique(statistics, text)
  const station = stationCode(text, values)
  return { variable: unique(variables, text), population: station ? 'point' as const : unique(populations, text), single,
    station,
    origin: unique(origins, text), product: unique(products, text), model: unique(modelRoles, text),
    support: unique(supports, text), period: period(text), level: vertical(text, values),
    statistic: statistic ?? (sum.test(text) && !single ? 'sum' as const : undefined) }
}

const aliases: Record<string, string> = {
  毫米: 'mm', 厘米: 'cm', 千米: 'km', 米: 'm',
  kph: 'km/h', percent: '%',
  kn: 'kt', kts: 'kt', knot: 'kt', knots: 'kt', 节: 'kt', 節: 'kt',
  摄氏度: '°c', 攝氏度: '°c', degc: '°c', celsius: '°c', kelvin: 'k',
  华氏度: '°f', 華氏度: '°f', degf: '°f', fahrenheit: '°f',
}
const temperatureDifference = /\b(?:temperatures? (?:anomal(?:y|ies)|differences?|changes?(?!\s+(?:to|from|between)\b)|bias(?:es)?)|(?:differences?|changes?) in (?:air |soil |sea surface )?temperatures?)\b|[温溫](?:度)?(?:差|距平|偏差|变化量|變化量)/iu

// Match equivalent printed units without rewriting the original text or
// treating a temperature difference as an absolute thermometer reading.
function printedUnit(symbol: string, difference: boolean): string {
  const suffix = timeSuffix.exec(symbol)
  if (suffix) {
    const interval = suffix[0].trim().replace(/^(?:[/／·⋅]|per|every|每)\s*/iu, '')
      .replace(/\s*(?:⁻¹|\^?[−-]1)$/u, '').replace(/^\(\s*(.*?)\s*\)$/u, '$1')
    const unit = intervalNames.find(entry => entry.pattern.test(interval))
    if (!unit) return 'unsupported-divisor'
    // A trend in degrees represents a change, not an absolute reading.
    return printedUnit(symbol.slice(0, suffix.index), true) + '/' + unit.name
  }
  if (/(?:points?|百分[点點])$/iu.test(symbol)) return 'percentage-points'
  const compact = symbol.normalize('NFKC')
    .replace(/[\s·⋅]/gu, '').replaceAll('−', '-').replace(/\^(?=-?[12])/gu, '')
    .replace(/m-2/u, '/m2').replace(/kg-1$/u, '/kg')
  // Preserve case on SI symbols (MJ and mJ differ by nine orders of magnitude).
  if (/^(?:[mk]?[JW]|k?g|[hk]?Pa|mb(?:ar)?)/iu.test(compact)) {
    return compact.replace(/^mb(?:ar)?(?=\/|$)/u, 'hPa')
  }
  const raw = compact.toLowerCase()
  const scale = raw.replace(/^(?:δ|∆|delta_?)/u, '')
  const label = scale.replace(/^degrees?_?(?=fahrenheit$|celsius$)/u, '')
  const unit = aliases[label] ?? label
  return ['°c', '°f', 'k'].includes(unit) && (raw !== scale || difference)
    ? 'delta:' + unit : unit
}

// A total does not determine the count in each stratum, even when
// another variable is balanced across strata. Keep both count dimensions
// so an event per year cannot corroborate an event per region.
const units = {
  station: /^(?:stations?|sites?|gauges?|观测站|气象站|站点|测站|站)$/iu,
  event: /^(?:events?|storms?|cases?|事件|个例|过程)$/iu,
  model: /^(?:models?|模式|模型)$/iu,
  member: /^(?:(?:ensemble )?members?|(?:集合)?成员)$/iu,
  sample: /^(?:samples?|observations?|records?|样本|观测值|记录)$/iu,
  cell: /^(?:grid[ -](?:cells?|points?)|网格|格点)$/iu,
}
const cardinal = new Map<string, number>([['两', 2]])
for (const labels of [
  'one two three four five six seven eight nine ten eleven twelve',
  '一 二 三 四 五 六 七 八 九 十 十一 十二',
]) labels.split(' ').forEach((label, index) => cardinal.set(label, index + 1))

export function mayIncludeQuantity(text: string) {
  return /\d|每|\b(?:each|per)\b/iu.test(text)
}

const counts = /(?<![.\dA-Za-z,+−-])(\d{1,9}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|(?<![零〇一二两三四五六七八九十百千万])(?:十一|十二|[一二两三四五六七八九十]))\s*(?:(?:个|次|条|场|座|份)\s*)?(stations?\b|sites?\b|gauges?\b|events?\b|storms?\b|cases?\b|models?\b|(?:ensemble )?members?\b|samples?\b|observations?\b|records?\b|grid[ -](?:cells?|points?)\b|观测站|气象站|站点|测站|站|事件|个例|过程|模式|模型|(?:集合)?成员|样本|观测值|记录|网格|格点)/giu
const strata = {
  group: /^(?:groups?|strat(?:um|a)|classes?|class|categories|category|bins?|组|分组|类|层)$/iu,
  region: /^(?:regions?|areas?|区域|地区|区)$/iu,
  basin: /^(?:basins?|流域)$/iu,
  year: /^(?:years?|年)$/iu,
  ...units,
}

function perUnitCounts(text: string) {
  if (!/(?:每|\b(?:per|each)\b)/iu.test(text) ||
      /\b(?:propose[sd]?|plans?|planning|aim|need|require|assum(?:e|ing)|target)\b|计划|预设|预计|拟定|打算|建议|需(?:要)?采集/iu.test(text)) return []
  // Neutralize inline Markdown while keeping offsets in the original string.
  text = text.replace(/[*_`]/gu, ' ')
  return [...text.matchAll(counts)].flatMap(match => {
    const start = match.index, end = start + match[0].length
    const left = text.slice(Math.max(0, start - 60), start)
    const right = text.slice(end, end + 32)
    // A trailing word in "twenty one" or the end of an interval
    // cannot establish an exact count. Preserve original text offsets.
    if (/(?:\b(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|to|or|between)\s+|[–—~至到]\s*|[\d一二两三四五六七八九十]\s*[-–—~和或]\s*)$/iu.test(left)) return []
    const before = /(?:\b(?:each|per)\s+([a-z-]+)\s+(?:(?:only|also) )?(?:(?:contains?|contained|includes?|included|has|had|used|with|yielded|reported|recorded|selected|considered|sampled)\s+)?|每(?:一)?(?:个|一)?([\p{Script=Han}]{1,5}?)(?:中|内)?(?:均|都|只|仅)?(?:共有|含有|有|含|为|包括|选取|选用|采用|选择|考虑|记录了)?\s*)$/iu.exec(left)
    const after = /^\s+(?:per|(?:in |for )each)\s+([a-z-]+)\b/iu.exec(right)
    const count = unique(units, match[2]!)
    const per = unique(strata, after?.[1] ?? before?.[1] ?? before?.[2] ?? '')
    if (!per || !count) return []
    const low = cardinal.get(match[1]!.toLowerCase()) ?? Number(match[1])
    return [{ start, end, unit: 'count:' + count + ':' + per, low, high: undefined, time: undefined }]
  })
}

function quantities(text: string) {
  const difference = temperatureDifference.test(text)
  const measurements = [...text.matchAll(quantity)].flatMap(match => {
    // In a calendar label 日 marks a day of month, not a duration.
    if (match[4] === '日' && text[match.index - 1] === '月') return []
    // Keep data sizes (MB/Mb) distinct from millibars and force (kN) from knots.
    if ([match[2], match[4]].some(token => token && /^(?:kN|MB|Mb|mB)$/u.test(token))) return []
    if (/[节節]/u.test(match[0]) && (/第\s*$/u.test(text.slice(0, match.index)) ||
      !/[风風]速|[阵陣][风風]|\b(?:wind|gusts?)\b/iu.test(text))) return []
    const end = match.index + match[0].length
    const trend = trendPrefix.exec(text.slice(Math.max(0, match.index - 32), match.index))?.[1]
    const readUnit = (token: string) => trend && !timeSuffix.test(token)
      ? printedUnit(token + '/' + trend, true) : printedUnit(token, difference)
    const unit = readUnit(match[4]!)
    // A range that changes denominator has no single comparable unit.
    const mixed = match[2] && readUnit(match[2]) !== unit
    if (mixed && !timeSuffix.test(match[2]!) && !timeSuffix.test(match[4]!)) return []
    const raw = mixed || unknownDivisor.test(text.slice(end, end + 96)) ? 'unsupported-divisor' : unit
    const scale = /^(?:min(?:ute)?s?|分钟)$/u.test(raw) ? 1 : /^(?:h(?:rs?|ours?)?|小时)$/u.test(raw) ? 60
      : /^(?:days?|d|天|日)$/u.test(raw) ? 1440 : 0
    const low = Number(match[1]!.replace('−', '-'))
    const high = match[3] ? Number(match[3].replace('−', '-')) : undefined
    const time = scale ? { unit: scale === 1440 ? 'd' : scale === 60 ? 'h' : 'min', low, high } : undefined
    return [{ start: match.index, end,
      unit: scale ? 'minutes' : raw, low: low * (scale || 1), time,
      high: high !== undefined ? high * (scale || 1) : undefined }]
  }).filter(q => Number.isFinite(q.low) && (q.high === undefined || Number.isFinite(q.high)))
  return [...measurements, ...perUnitCounts(text)].sort((a, b) => a.start - b.start)
}

function clauses(text: string) {
  const parts = []
  let start = 0
  for (const m of text.matchAll(boundary)) {
    const part = text.slice(start, m.index)
    // "Minimum and maximum" is not a pair of separate findings.
    if (m[0].toLowerCase() === 'and' && !quantities(part).length) continue
    if (/[,，]/u.test(m[0]) && (period(part) || stationCode(part, [])) && !quantities(part).length) continue
    parts.push({ start, part })
    start = m.index + m[0].length
  }
  parts.push({ start, part: text.slice(start) })
  return parts
}

function facts(text: string, definition = '') {
  const context = describe(definition)
  return clauses(text).flatMap(({ part, start }) => {
    if (!mayIncludeQuantity(part) || qualified.test(part)) return []
    const values = quantities(part)
    const durations = values.filter(q => q.unit === 'minutes')
    const role = unique(roles, part)
    const local = describe(part, values)
    const scope = !local.variable || !context.variable || context.variable === local.variable ? context : undefined
    // Compare explicit durations on common units, but preserve the paper's
    // calendar wording for display. A daily aggregate need not be a rolling 24 h.
    const span = durations.length === 1 && !role && durations[0]!.high === undefined ? durations[0] : undefined
    const explicit = unique(aggregates, part.replace(/(\d)\s+(?=日|小时)/gu, '$1'))
    const aggregation = explicit ?? (!local.single && scope?.single && !local.statistic ? 'event' : undefined)
    const duration = span?.low ?? (aggregation === 'hourly' ? 60 : aggregation === 'daily' ? 1440 : undefined)
    // A peak flow can have many durations. Its peak is not a maximum duration.
    const timeStatistic = unique(statistics, part.replace(/\bpeak\b|峰值/giu, ''))
    return values.map(value => ({ ...value, start: start + value.start, end: start + value.end, role, duration,
      aggregation, interval: span?.time,
      variable: local.variable ?? scope?.variable, population: local.population ?? scope?.population,
      station: local.station === undefined ? scope?.station : local.station,
      origin: local.origin ?? scope?.origin, product: local.product ?? scope?.product, model: local.model ?? scope?.model,
      support: local.support ?? scope?.support, period: local.period ?? scope?.period, level: local.level ?? scope?.level,
      statistic: value.unit === 'minutes' ? timeStatistic : local.statistic ?? scope?.statistic }))
  })
}
type Fact = ReturnType<typeof facts>[number] & { replaced?: { low: number, context?: string } }

// Table point receipts carry an exact UTC instant. Reuse the same clause
// boundaries as paper numbers without assigning a unit to a raw table cell.
export function claimedInstants(text: string) {
  return facts(text).flatMap(({ period, unit, low, high }) =>
    period && !period.dateOnly && period.role !== 'issue' && period.start === period.end &&
      unit !== 'minutes' && high === undefined ? [{ instant: period.start, value: low }] : [])
}

// Match a changed number to the same sentence, not every number in the
// superseded paper. Repeated contexts are ambiguous and cannot identify a row.
function readingKey(text: string, value: Pick<Fact, 'start' | 'end' | 'unit'>) {
  const stop = /[\r\n\f。；;!]|\.(?!\d)/u
  const left = text.slice(Math.max(0, value.start - 160), value.start).split(stop).at(-1)!.trim()
  const right = text.slice(value.end, value.end + 160).split(stop)[0]!.trim()
  if (!/\p{L}.*\p{L}/u.test(left + right)) return
  return JSON.stringify([value.unit, left, right])
}

function markReplacements(
  original: StudySource, sources: StudySources, identity: NonNullable<Located['identity']>,
  start: number, passage: string, result: Fact[],
) {
  if (!original.artifact || !result.length) return
  const revision = original.revisionKey ?? original.artifact
  let previous: StudySource | undefined
  for (const item of sources.values()) {
    if ((item.revisionKey ?? item.artifact) !== revision || item.index >= original.started ||
        item.kind !== 'read' || !item.complete || item.generated || item.state !== 'ok') continue
    if (item.superseded && (!previous || item.index > previous.index)) previous = item
  }
  if (!previous || previous.digest === original.digest) return
  // Only the adjacent full version, its short header and a bounded window
  // around this body passage are relevant. A reused path is not an identity.
  const current = paperHeader(identity, original.text.slice(0, Math.min(4096, start + result[0]!.start)))
  if (!current) return
  const offset = Math.max(0, start - 1024)
  const limit = start + passage.length + 1024
  const nearby = previous.text.slice(offset, limit)
  const prior = new Map<string, { low: number, start: number } | null>()
  for (const value of quantities(nearby)) {
    if (value.high !== undefined) continue
    const key = readingKey(nearby, value)
    if (key) prior.set(key, prior.has(key) ? null : { low: value.low, start: offset + value.start })
  }
  let active: ReturnType<typeof quantities> | undefined
  for (const fact of result) {
    if (fact.high !== undefined) continue
    const key = readingKey(passage, fact)
    const old = key && prior.get(key)
    if (!key || !old || fact.low === old.low) continue
    if (!active) {
      const header = paperHeader(identity, previous.text.slice(0, Math.min(4096, old.start)))
      if (!header || header.doi.own !== current.doi.own || header.preprint.own !== current.preprint.own) return
      active = quantities(original.text.slice(offset, limit))
    }
    // If the same value is still present nearby, only an exact repetition
    // of the old sentence identifies which measurement was meant.
    const retained = active.some(q => q.unit === fact.unit && (q.low === old.low || q.high === old.low))
    fact.replaced = { low: old.low, context: retained ? key : undefined }
  }
}

// Only the two audited body passages are eligible. Reused methods, a
// provider name or overlapping years alone cannot identify a shared sample.
// Keep these local comparisons out of persisted receipts and model output.
export function paperSampleKeys(link: Located, sources: StudySources) {
  const keys = new Set<string>()
  const source = sources.get(link.id)
  if (link.section !== 'body' || !source || source.superseded) return keys
  for (const location of [link, link.scope]) {
    if (!location || typeof location !== 'object' || location.start === undefined || location.end === undefined) continue
    const text = source.text.slice(location.start, location.end).normalize('NFKC').toLowerCase()
    for (const sentence of text.split(/[。!！;；\n]|\.(?!\d)/u)) {
      const id = /(?:\b(?:cohort|sample)\s+(?:id|identifier)\b|(?:样本|群组)(?:编号|标识))\s*[#:=-]?\s*([a-z0-9][\w.-]{3,})/u.exec(sentence)?.[1]
      if (id && /\d/u.test(id)) keys.add('id:' + id)
      if (!/(?:\b(?:observations?|records?|samples?|cohorts?|measurements?|data(?:sets?)?|surveys?)\b|观测|样本|数据|记录)/u.test(sentence)) continue
      const periods = sentence.match(/(?<!\d)(?:18|19|20|21)\d{2}(?!\d)/gu)
      if (!periods || periods.length < 2) continue
      // Match a detailed, identical cohort description, not all papers
      // using one model or reanalysis during the same period.
      if (!/(?:\b(?:station|site|gauge|buoy|basin|sample|cohort)\s+(?:id\s+)?[a-z0-9_-]+\b|(?:站号|站点|测站|站名|样本编号)\s*[a-z0-9_-]+|同一批|同一组)/u.test(sentence)) continue
      keys.add('detail:' + sentence.trim().replace(/\s+/gu, ' '))
    }
  }
  return keys
}

// These fields come only from the current audit's body offsets. A definition
// can qualify the result, never donate a second result or another sample.
export function paperFacts(link: Located, sources: StudySources): Fact[] {
  const { id, start, end, section, scope } = link
  if (section !== 'body' || start === undefined || end === undefined) return []
  const original = sources.get(id)
  if (!original || original.superseded) return []
  const text = original.text
  const definition = typeof scope === 'object' ? text.slice(scope.start, scope.end) : ''
  // A shorter literal may omit a qualifier on the same line. Keep its
  // immediate context for interpretation, but no numbers outside the quote.
  const before = text.slice(Math.max(0, start - 640), start).split(/[\r\n\f]/u).at(-1)!
  const after = text.slice(end, end + 640).split(/[\r\n\f]/u)[0]!
  const passage = before + text.slice(start, end) + after
  const result = facts(passage, definition)
    .filter(q => q.start >= before.length && q.end <= before.length + end - start)
  if (link.identity) markReplacements(original, sources, link.identity, start - before.length, passage, result)
  return [...result, ...facts(definition).filter(q => q.unit === 'minutes' && q.role)]
}

const scopeKeys = ['variable', 'population', 'origin', 'product', 'model', 'support', 'level', 'aggregation'] as const

function mismatch(claim: Fact, original: Fact) {
  if (original.unit !== claim.unit) return 'rate versus amount'
  if (claim.low !== original.low && claim.low !== original.high) return 'sign'
  if (claim.station === null || (claim.station && claim.station !== original.station)) return 'station code'
  const time = claim.unit === 'minutes'
  if (time && claim.role && original.role && claim.role !== original.role) return 'time role'
  if (!time) {
    for (const key of scopeKeys) {
      if (claim[key] && original[key] && claim[key] !== original[key]) return key
    }
    const a = claim.period, b = original.period
    if (a?.role && b?.role && a.role !== b.role) return 'time role'
    if (a && b && a.dateOnly === b.dateOnly && (a.start !== b.start || a.end !== b.end)) return 'valid period'
    if (claim.duration && original.duration && claim.duration !== original.duration) return 'time interval'
  }
  if (claim.high !== undefined && (claim.low !== original.low || claim.high !== original.high)) return 'range'
  if (original.high !== undefined && claim.high === undefined) {
    if ((claim.statistic === 'min' && claim.low === original.low) || (claim.statistic === 'max' && claim.low === original.high)) return
    if (claim.statistic || (time && claim.role)) return 'range'
  }
  if (time) return
  if (claim.aggregation !== 'event' && claim.statistic === 'sum' && original.aggregation === 'event') return 'event versus period'
  if (claim.statistic && original.statistic && claim.statistic !== original.statistic) return 'statistic'
}

function historicalReading(text: string, value: Fact, lead: string) {
  const prefix = text.slice(Math.max(0, value.start - 120), value.start)
  const before = (lead + prefix).slice(-120).split(/[。；;，,\n]|\.(?!\d)/u).at(-1)!
  const after = text.slice(value.end, value.end + 48)
  return /\b(?:(?:earlier|previous|old|original|prior|initial) (?:edition|version|report|reading|value)|originally|(?:changed|corrected|revised|updated) from)\b|旧版|旧值|初版|原先|此前版本|(?:更正|修订|修正)前/iu.test(before) ||
    /^\s*(?:(?:was |has been )?(?:replaced by|corrected to|revised to)|(?:已|现)?(?:更正|修订|修正)为)/iu.test(after)
}

// "Both measured X" needs the same scoped reading in each work. A range
// across papers or a list of separate estimates is a different assertion.
function claimsAgreement(sentence: string) {
  return !/\b(?:respectively|range[sd]?|differ(?:ent|ed|s)?)\b|分别|各自|范围|不一致|不同/iu.test(sentence) &&
    /(?:\bboth (?:the )?(?:studies|papers|sources|articles|reports|estimates)\b|\ball (?:the )?(?:studies|papers|sources|reports)\b|\b(?:studies|papers|sources|reports|they) (?:both |all )?(?:agree[ds]?|concur(?:red)?)\b|(?:研究|文献|论文|两者|报告|资料|結果|结果|文章).{0,14}(?:一致|均|都|共同))/iu.test(sentence)
}

// Normalize exact decimal prefixes for comparison only. Leave quoted units,
// the rate denominator, and absolute vs relative temperature unchanged.
const prefixes: Record<string, [string, number]> = {
  hPa: ['Pa', 2], kPa: ['Pa', 3], MJ: ['J', 6], g: ['kg', -3],
  cm: ['mm', 1], m: ['mm', 3], km: ['mm', 6],
}

function comparable(value: Fact): Fact {
  const base = value.unit.split('/', 1)[0]!
  const prefix = prefixes[base]
  if (!prefix) return value
  const [canonical, exponent] = prefix
  function scale(n: number) {
    const [mantissa, power] = n.toString().split('e')
    return Number(mantissa + 'e' + (Number(power ?? 0) + exponent))
  }
  const unit = canonical + value.unit.slice(base.length)
  return { ...value, unit, low: scale(value.low), high: value.high === undefined ? undefined : scale(value.high),
    replaced: value.replaced && { ...value.replaced, low: scale(value.replaced.low) } }
}

export function paperConflicts(claim: string, groups: Fact[][], lead = '', requireReading = false) {
  if (!groups.length && !/(?:每|\b(?:each|per)\b)/iu.test(claim)) return []
  const readings = groups.map(group => group.map(comparable))
  const originals = readings.flat()
  return facts(claim).flatMap(raw => {
    const assertion = comparable(raw)
    const sentence = claim.slice(0, assertion.start).split(/[。；;!\n]|\.(?!\d)/u).at(-1)! +
      claim.slice(assertion.start).split(/[。；;!\n]|\.(?!\d)/u, 1)[0]!
    const failure = (reason: string) => [{ start: assertion.start, end: assertion.end, reason }]
    if (assertion.unit === 'unsupported-divisor') return failure('unrecognized rate denominator')
    if (assertion.unit.startsWith('count:')) {
      if (!originals.some(f => f.unit === assertion.unit && f.low === assertion.low)) return failure('unverified per-unit count')
    } else if (!groups.length) return []
    if (claimsAgreement(sentence) && (readings.length < 2 || readings.some(group => !group.some(f =>
      !mismatch(assertion, f) && (!assertion.aggregation || assertion.aggregation === f.aggregation) &&
      (!assertion.duration || assertion.duration === f.duration))))) return failure('missing corroboration')
    // A synthesis may report the span of two separately located estimates.
    // Both endpoints still need the same unit and a compatible description.
    if (assertion.high !== undefined && assertion.low <= assertion.high &&
        [assertion.low, assertion.high].every(low => originals.some(f => f.low === low && f.high === undefined &&
          !mismatch({ ...assertion, low, high: undefined }, f)))) return []
    const matches = originals.filter(f => {
      if (f.unit === assertion.unit && (f.low === assertion.low || f.high === assertion.low)) return true
      if (!assertion.variable || f.variable !== assertion.variable) return false
      if (f.unit === assertion.unit) return f.low === -assertion.low && f.high === undefined
      return f.low === assertion.low && (f.unit.startsWith(assertion.unit + '/') || assertion.unit.startsWith(f.unit + '/'))
    })
    if (!matches.length) {
      const replaced = originals.some(f => f.unit === assertion.unit && f.replaced?.low === assertion.low &&
        (!f.replaced.context || f.replaced.context === readingKey(claim, raw)) &&
        !mismatch({ ...assertion, low: f.low, high: undefined }, f))
      if (historicalReading(claim, assertion, lead)) return replaced ? [] : failure('unlocated earlier reading')
      if (replaced) return failure('superseded reading')
      // An absent number is not evidence. Check affirmative quantitative
      // findings in a review and direct attributions in a published answer.
      const reported = /\b(?:papers?|stud(?:y|ies)|articles?|reported|measured|observed)\b|论文|研究|文献|报告|实测|观测/iu.test(sentence)
      return requireReading || reported ? failure('unlocated reading') : []
    }
    // If two passages share a number, an unlabelled duplicate cannot
    // resolve a specific conflict. A compatible labelled result still can.
    const disputed = assertion.unit === 'minutes' ? [] : scopeKeys.filter(key =>
      assertion[key] && matches.some(f => f[key] && f[key] !== assertion[key]))
    const conflicts = matches.map(f => mismatch(assertion, f) ?? disputed.find(key => !f[key]))
    return conflicts.every(Boolean) ? [{ start: assertion.start, end: assertion.end, reason: conflicts[0] }] : []
  })
}

// Resolve complete titles before sentence splitting. An initial, a period
// or even a measurement inside a title is not part of the reported finding.
function attributedStatements(claim: string, links: readonly Located[], eligible: number[]) {
  const key = (s: string) => s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
  const titles = links.map(link => link.identity && key(link.identity.title))
  const names: { at: number, indices: number[] }[] = []
  const masked = claim.replace(/《[^《》]+》|『[^『』]+』|[“"＂«「][^”"＂»」]+[”"＂»」]/gu, (raw, at: number) => {
    const title = key(raw.slice(1, -1))
    const indices = titles.flatMap((name, i) => name === title ? [i] : [])
    if (!indices.length) return raw
    names.push({ at, indices })
    return ' '.repeat(raw.length)
  })
  let offset = 0
  return masked.split(/(?<=[。！？!?;；\n])|(?<=\.)(?=\s)/u).flatMap(part => {
    const start = offset
    offset += part.length
    const text = claim.slice(start, offset)
    if (!text.trim()) return []
    const named = names.filter(name => name.at >= start && name.at < offset)
    if (!named.length) return [{ text, scopes: [{ part, indices: eligible }] }]
    // Divide a comparison only when each quantity and title has an explicit
    // partner in its own clause. Otherwise require the reading in every work.
    if (named.length > 1) {
      const pieces = clauses(part).filter(c => quantities(c.part).length).map(c => {
        const from = start + c.start
        return { part: c.part, names: named.filter(n => n.at >= from && n.at < from + c.part.length) }
      })
      if (pieces.length === named.length && pieces.every(c => c.names.length === 1)) {
        return [{ text, scopes: pieces.map(c => ({ part: c.part, indices: c.names[0]!.indices })) }]
      }
      if (claimsAgreement(part)) {
        const indices = [...new Set(named.flatMap(n => n.indices))]
        return [{ text, scopes: [{ part, indices }] }]
      }
    }
    return [{ text, scopes: named.map(n => ({ part, indices: n.indices })) }]
  })
}

// A match establishes a location or compatible measurements, never
// semantic entailment. Only approved body offsets are eligible.
export function paperStatements(claim: string, links: readonly Located[], sources: StudySources, supported: boolean) {
  const clean = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim()
  // Keep all titles for resolving references, but only supporting bodies
  // can supply a reading for a supported claim. Keep original link indices.
  const readings: Fact[][] = links.map(() => [])
  const passages = links.flatMap((link, index) => {
    if (supported && link.relation && link.relation !== 'supports') return []
    if (link.section !== 'body' || link.start === undefined || link.end === undefined) return []
    const source = sources.get(link.id)
    if (!source || source.superseded) return []
    readings[index] = paperFacts(link, sources)
    return [{ index, text: clean(source.text.slice(link.start, link.end)) }]
  })
  if (!passages.length) return
  let issue: string | undefined
  const sentences = attributedStatements(claim, links, passages.map(p => p.index))
  const checks = sentences.map(({ text, scopes }, i) => {
    const sentence = i + 1
    const statement = clean(text)
    for (const { part, indices } of scopes) {
      const [conflict] = paperConflicts(part, indices.map(index => readings[index]!), '', true)
      if (!conflict) continue
      if (supported) issue ??= 'Check the reported quantity (' + conflict.reason + ') against the same body passage and its scopeQuote. ' +
        'Keep the original definition and interval, or state the unresolved comparison as inconclusive with a limitation.'
      return { sentence, kind: 'unlocated', links: [] }
    }
    const candidates = passages.filter(p => scopes.every(scope => scope.indices.includes(p.index)))
    const exact = candidates.filter(p => statement.length >= 8 && p.text.includes(statement)).map(p => p.index)
    if (exact.length) return { sentence, kind: 'verbatim', links: exact }
    if (!scopes.some(scope => facts(scope.part).length)) return { sentence, kind: 'interpretation', links: [] }
    const matches = candidates.filter(p => readings[p.index]!.length && scopes.every(scope =>
      !paperConflicts(scope.part, [readings[p.index]!], '', true).length)).map(p => p.index)
    return { sentence, kind: matches.length ? 'measurement' : 'synthesis', links: matches }
  })
  // Keep warning positions even when the display cap omits individual details.
  const unlocated = checks.filter(check => check.kind === 'unlocated').map(check => check.sentence)
  return { issue, statements: { checks: checks.slice(0, 8), ...(checks.length > 8 && { omitted: checks.length - 8 }),
    ...(unlocated.length && { unlocated }) } }
}
