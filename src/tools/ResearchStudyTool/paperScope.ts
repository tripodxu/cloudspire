import type { StudySources } from './sources.js'

type Located = {
  id: string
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
  point: /\b(?:(?:each|individual|single|one) (?:station|site|gauge)|station[- ]level)\b|单站|各站|逐站/iu,
  area: /\b(?:regional|area|spatial|basin)[- ](?:mean|average|averaged)\b|区域平均|面平均|流域平均/iu,
}
const roles = {
  gap: /\b(?:dry (?:period|interval|gap)|inter[- ]?event|separat(?:e|es|ed|ion)|gaps?)\b|间隔|间歇|划分|分割/iu,
  duration: /\b(?:last(?:s|ed|ing)|duration|persisted)\b|持续|历时|时长/iu,
  sampling: /\b(?:sampling|resolution|sampled)\b|采样|分辨率/iu,
  window: /\b(?:window|reporting period|study period)\b|时间窗|统计期|观察期/iu,
}
const event = /\b(?:(?:individual|single|per|each)[- ](?:event|storm)|(?:storm|event)[- ](?:total|rainfall|amount|accumulation)s?)\b|单[次场]|每[次场]|逐[次场]|场次/iu
const sum = /\b(?:total|sum|accumulated|cumulative|accumulation)\b|累计|累积|总量|总[雨降]|合计|总和/iu
const qualified = /\b(?:not|no|never|cannot|without|unclear|unknown|if|would|could|hypothetical|proposed|threshold|approximately|about|around|roughly|more than|less than|at least|up to)\b|n['’]t\b|并非|不是|不应|不能|无法|不足以|尚未|未能|未见|未说明|未报告|不确定|没有|无证据|若|如果|假设|拟用|阈值|约|超过|低于|至少|至多|[?？<>≤≥≈]/iu
const boundary = /[。；;！!\f|]|\.(?!\d)|\r?\n\s*\r?\n|[,，](?!\d)|\b(?:whereas|while|but|and)\b/giu
const numeric = String.raw`[+−-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+−-]?\d+)?`
const symbol = String.raw`(?:mm|cm|km|m)(?:\s*(?:\/\s*(?:h(?:r)?|s|d(?:ay)?)|[hds]\s*(?:⁻¹|\^?[−-]1)))?|毫米|厘米|千米|米|°\s*C|℃|摄氏度|K|hPa|Pa|%|％|(?:minutes?|mins?|hours?|hrs?|h|days?|d|分钟|小时|天|日)`
const quantity = new RegExp('(?<![.\\dA-Za-z])(?<!\\d,)(' + numeric + ')(?:(?:\\s*(' + symbol + '))?\\s*(?:[-–—~至到]|\\bto\\b)\\s*(' +
  numeric + '))?\\s*(?:[-‐‑]\\s*)?(' + symbol + ')(?![A-Za-z0-9/⁻^])', 'giu')

function unique<T extends string>(patterns: Record<T, RegExp>, text: string): T | undefined {
  const found = (Object.keys(patterns) as T[]).filter(key => patterns[key].test(text))
  return found.length === 1 ? found[0] : undefined
}

function describe(text: string) {
  const single = event.test(text)
  const statistic = unique(statistics, text)
  return { variable: unique(variables, text), population: unique(populations, text), single,
    statistic: statistic ?? (sum.test(text) && !single ? 'sum' as const : undefined) }
}

const aliases: Record<string, string> = { 毫米: 'mm', 厘米: 'cm', 千米: 'km', 米: 'm', 摄氏度: '°c' }

function quantities(text: string) {
  return [...text.matchAll(quantity)].flatMap(match => {
    // Do not reinterpret a mixed-unit interval as two values in the final unit.
    if (match[2] && match[2] !== match[4]) return []
    const raw = match[4]!.normalize('NFKC').replace(/\s/g, '').toLowerCase()
      .replace(/([hsd])\^?[−-]1$/u, '/$1').replace(/\/hr$/u, '/h').replace(/\/day$/u, '/d')
    const scale = /^(?:min|分钟)/u.test(raw) ? 1 : /^(?:h(?:rs?|ours?)?|小时)$/u.test(raw) ? 60 : /^(?:d|天|日)/u.test(raw) ? 1440 : 0
    const value = (n: string) => Number(n.replace('−', '-')) * (scale || 1)
    return [{ start: match.index, end: match.index + match[0].length,
      unit: scale ? 'minutes' : aliases[raw] ?? raw, low: value(match[1]!),
      high: match[3] ? value(match[3]) : undefined }]
  }).filter(q => Number.isFinite(q.low) && (q.high === undefined || Number.isFinite(q.high)))
}

function clauses(text: string) {
  const parts = []
  let start = 0
  for (const m of text.matchAll(boundary)) {
    const part = text.slice(start, m.index)
    // "Minimum and maximum" is not a pair of separate findings.
    if (m[0].toLowerCase() === 'and' && part.search(quantity) < 0) continue
    parts.push({ start, part })
    start = m.index + m[0].length
  }
  parts.push({ start, part: text.slice(start) })
  return parts
}

function facts(text: string, definition = '') {
  const context = describe(definition)
  return clauses(text).flatMap(({ part, start }) => {
    if (!/\d/u.test(part) || qualified.test(part)) return []
    const values = quantities(part)
    const durations = values.filter(q => q.unit === 'minutes')
    const role = unique(roles, part)
    const local = describe(part)
    const scope = !local.variable || !context.variable || context.variable === local.variable ? context : undefined
    const duration = durations.length === 1 && !role ? durations[0]!.low
      : /\bhourly\b|逐小时/iu.test(part) ? 60 : /\bdaily\b|逐日/iu.test(part) ? 1440 : undefined
    const single = local.single || (!!scope?.single && !local.statistic)
    // A peak flow can have many durations. Its peak is not a maximum duration.
    const timeStatistic = unique(statistics, part.replace(/\bpeak\b|峰值/giu, ''))
    return values.map(value => ({ ...value, start: start + value.start, end: start + value.end, role, duration, single,
      variable: local.variable ?? scope?.variable, population: local.population ?? scope?.population,
      statistic: value.unit === 'minutes' ? timeStatistic : local.statistic ?? scope?.statistic }))
  })
}
type Fact = ReturnType<typeof facts>[number]

// These fields come only from the current audit's body offsets. A definition
// can qualify the result, never donate a second result or another sample.
export function paperFacts(link: Located, sources: StudySources) {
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
  const result = facts(before + text.slice(start, end) + after, definition)
    .filter(q => q.start >= before.length && q.end <= before.length + end - start)
  return [...result, ...facts(definition).filter(q => q.unit === 'minutes' && q.role)]
}

function mismatch(claim: Fact, original: Fact) {
  if (original.unit !== claim.unit) return 'rate versus amount'
  if (claim.low !== original.low && claim.low !== original.high) return 'sign'
  const time = claim.unit === 'minutes'
  if (time && claim.role && original.role && claim.role !== original.role) return 'time role'
  if (!time && claim.variable && original.variable && claim.variable !== original.variable) return 'variable'
  if (!time && claim.population && original.population && claim.population !== original.population) return 'population'
  if (claim.high !== undefined && (claim.low !== original.low || claim.high !== original.high)) return 'range'
  if (original.high !== undefined && claim.high === undefined) {
    if ((claim.statistic === 'min' && claim.low === original.low) || (claim.statistic === 'max' && claim.low === original.high)) return
    if (claim.statistic || (time && claim.role)) return 'range'
  }
  if (time) return
  if (claim.duration && original.duration && claim.duration !== original.duration) return 'time interval'
  if (!claim.single && claim.statistic === 'sum' && original.single) return 'event versus period'
  if (claim.statistic && original.statistic && claim.statistic !== original.statistic) return 'statistic'
}

export function paperConflicts(claim: string, originals: Fact[]) {
  if (!originals.length) return []
  return facts(claim).flatMap(assertion => {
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
    if (!matches.length) return []
    const conflicts = matches.map(f => mismatch(assertion, f))
    return conflicts.every(Boolean) ? [{ start: assertion.start, end: assertion.end, reason: conflicts[0] }] : []
  })
}

export function paperScopeIssue(claim: string, links: readonly Located[], sources: StudySources) {
  const [conflict] = paperConflicts(claim, links.flatMap(link => paperFacts(link, sources)))
  if (conflict) return 'Check the reported quantity (' + conflict.reason + ') against the same body passage and its scopeQuote. ' +
    'Keep the original definition and interval, or state the unresolved comparison as inconclusive with a limitation.'
}
