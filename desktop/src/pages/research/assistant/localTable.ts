import { trialInstant } from '../../../../../src/shared/researchLocalTrial'
import { inspectTable, scoreTable, table, type ColumnQuality } from '../../../../../src/tools/ResearchStudyTool/columns'
import { combineSeriesPoint, compareSeriesLabels } from '../../../../../src/tools/ResearchStudyTool/series'
import { exactChange, tableConditions, type QualitySelection } from './tableConditions'
import { exactPoint } from './tablePoint'
import { requestedGroup, selectTriple, verifyTriple, type Mention, type Triple, type TripleResult } from './tableTriple'
import { qualityColumn, requestsPoint } from './tableScope'
import { reviewPairs } from '../../../../../src/tools/ResearchStudyTool/pairReview'
import { calendarAxis, calendarRequest, type CalendarCadence, type CalendarPeriod } from './calendarRequest'
import { isColumnPair, openTableStudy, requestsTrial, withoutLocalDirectives } from './intent'

type Inventory = ReturnType<typeof inspectTable>
type Comparison = { reference: string, estimate: string }
type Summary = Inventory & {
  triple?: TripleResult
  pair?: Comparison & {
    statistics: ReturnType<typeof scoreTable>, review?: ReturnType<typeof reviewPairs>, automatic?: true
  }
  calendar?: Comparison & {
    timeColumn: string, cadence: CalendarCadence
    means: { period: CalendarPeriod, statistics: NonNullable<ReturnType<typeof scoreTable>['aggregate']> }[]
  }
  issue?: 'ambiguous' | 'invalid' | 'unsupported' | 'calendar' | 'verification' | 'quality' | 'timeChange' | 'point' |
    'tripleRoles' | 'tripleInvalid'
  point?: NonNullable<ReturnType<typeof exactPoint>> & { time: string, result: ReturnType<typeof combineSeriesPoint> }
  quality?: ColumnQuality
  change?: { time: string, value: string, from: string, to: string, result: ReturnType<typeof compareSeriesLabels> }
  missingValues?: number[]
}

const compare = /比[较較]|[对對]比|比[对對]|[误誤]差|偏差|差值|差[异異]|相[关關](?:性|系[数數]|(?=$|[?。!,]))|(?:是否|哪些列)相[关關]|相関|비교|오차|상관|\b(?:compar(?:e|ing|ison)|errors?|bias|mae|rmse|mse|pearson|correlat\w*|differences?|versus|vs|against)\b/
const negate = /(?:不(?:要|用|必)?|[无無]需|禁止|避免|跳[过過]|切勿|(?<!分)[别別])\s*(?:再|[进進]行|[计計]算|做|算|分析|[显顯]示)?\s*$|\b(?:not|don['’]t|without|avoid|skip|no|never)\s*(?:(?:(?:comput|calculat)(?:e|ing)|(?:show|do)(?:ing)?)\s+)?(?:the\s+)?$/
const timeField = /^(?:(?:(?:valid|end|start|issue|observation)[_ -]?)?(?:time|date|datetime|timestamp)(?:[_ -]?utc)?|(?:有效|起[报報]|[观觀][测測])?(?:日期|[时時][间間刻])|일시)$/
const calendarField = /^(?:year|month|day|hour|年|月|日|小时|小時)$/
const identifier = /^(?:id|(?:station|site|sensor|sample|row)(?:[_ -]?(?:id|code|no|number))?|lat(?:itude)?|lon(?:gitude)?|站[号號点點]?|站[点點]?[编編][号號]|[经經]度|[纬緯]度)$/
const beforeReference = /(?:相[对對比较較][于於]?|(?:[参參]考(?:列)?|基[准準])[为為是:=]|\bagainst|\brelative to|\b(?:baseline|reference)(?: column)?(?: is|[:=]))$/
const afterReference = /(?:作?[为為](?:[参參]考|基[准準]|真值|[准準])|\bas (?:the )?(?:reference|baseline|ground truth)\b)/
const against = /\b(?:against|relative to)\b|相[对對](?:[于於]|\s+(?=\S))/
const subtract = /^(?:[-−]|[减減]去?|minus)$/

function fold(text: string) {
  return text.normalize('NFKC').toLowerCase()
}

// Infer the only two data columns for a generic request such as "compute
// RMSE". Anything left may be a requested field, including a non-Latin name.
function genericComparison(question: string) {
  const rest = question
    .replace(/(?:不要|禁止|不|勿)(?:上[传傳]|[联連][网網]|外[发發传傳])|(?:只|仅|僅)?在?本[机機地]|[请請]|[帮幫]我|[计計]算|[统統][计計]|[显顯]示|分析|[输輸]出|[给給]出|求/gu, '')
    .replace(/[两兩二这這各][个個]?|数值|數值|数据|數據|字段|[栏欄]位|[列和与與及的]|比[较較]|[对對]比|比[对對]|[误誤]差|偏差|差值|差[异異]|相[关關](?:性|系[数數])?|平均|[绝絕][对對]|均方根?|相関|비교|오차|상관/gu, '')
    .replace(/\b(?:please|compute|calculate|show|give|report|assess|compare|comparison|the|these|both|two|2|numeric|data|fields?|columns?|and|errors?|bias|mae|rmse|mse|pearson|correlation|coefficient|differences?|without uploading|local(?:ly)?)\b/gu, '')
  return /^[\s\p{P}]*$/u.test(rest)
}

// Only explicit, whole-table missing codes can change the sample. Never
// approximate a range, a row filter or a column-specific convention.
const fillBefore = /^(?:[请請]|please\s+)?(?:排除|剔除|去掉|忽略|跳[过過]|(?:exclude|ignore|omit|skip)\s+|(?:缺[测測失](?:值|[码碼]|[标標][记記])?|missing(?: values?| codes?)?)\s*(?:[改设設]?[为為]|[是:=]|is|are|(?=[+−-]?\d)))\s*(.+?)(?:的?缺[测測失]值?)?$/
const fillAfter = /^(?:[把将將用]|(?:treat|use|mark)\s+)?(.+?)\s*(?:是|[为為]|[设設][为為]|表示|代表|当作|作[为為]|\bis|\bas)\s*(?:缺[测測失]值?|missing(?: values?)?)$/
const resetFill = /^(?:[请請]|please\s+)?(?:(?:取消|清除|清空|重置|不再使用)(?:之前的?|上次的?|原来的?)?(?:自定[义義]|数值|數值)?缺[测測失](?:值|[码碼])?(?:[规規][则則]|[标標][记記]|[设設]置)?|(?:clear|reset|cancel)(?: the)?(?: previous| custom| numeric)? missing(?: values?| codes?| markers?))$/u
const selection = [
  /排除|剔除|去掉|忽略|跳[过過]|[筛篩][选選]|[过過][滤濾]|分[组組]|按(?:照)?[站日月季年周時时]|[仅僅只](?:取|保留|[选選])|[大高小低][于於]|超[过過]|不含|[<>≤≥≠]/,
  /缺[测測失](?:值|[码碼])?\s*[为為是:=]|(?:不是|表示|代表|当作|作[为為])缺[测測失]/,
  /[前后後]\s*\d+\s*[行条條]|[站点點号號]\s*[:=]|[仅僅只]\s*\d|(?:\d{4}年|\d{4}-\d\d-)\s*\d*/,
  /\b(?:where|filter|exclude|ignore|omit|skip|group(?:ed)? by|by (?:station|site|day|month|year)|greater than|less than)\b/,
  /\b(?:(?:first|last)\s+\d+|(?:for|at)\s+(?:station|site)\b|(?:station|site|sensor|region|id)\s*[:=])/,
]

function sampleRequest(question: string, previous: readonly number[], calendar: boolean, point = false) {
  const clauses: string[] = []
  const missingValues = new Set<number>()
  let change: 'replace' | 'clear' | undefined
  let group: ReturnType<typeof requestedGroup>
  for (const part of question.split(/[。;!?\n]|(?<!\d),|,(?!\s*[+-]?\d)/u)) {
    const clause = part.trim()
    const requested = requestedGroup(clause)
    if (requested) {
      if (group || point || calendar) return
      group = requested
      continue
    }
    if (resetFill.test(clause)) {
      if (change === 'replace') return
      change = 'clear'
      continue
    }
    const codes = fillBefore.exec(clause)?.[1] ?? fillAfter.exec(clause)?.[1]
    if (!codes) {
      const filter = calendar ? calendarRequest(clause)?.question ?? clause : clause
      // Exact point expressions consume the entire clause, including the
      // only permitted timestamp. Unparsed modifiers invalidate the point.
      if (!point && selection.some(rule => rule.test(filter))) return
      clauses.push(clause)
      continue
    }
    if (change === 'clear') return
    change = 'replace'
    for (const raw of codes.trim().replaceAll('−', '-').split(/\s*(?:[,、和及]|and|or)\s*/u)) {
      if (/^(?:na|n\/a|null|nan|缺[测測失]值?|missing values?)$/u.test(raw)) continue
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/u.test(raw)) return
      const value = Number(raw)
      if (!Number.isFinite(value) || (value === 0 && /^[^e]*[1-9]/u.test(raw))) return
      missingValues.add(value)
      if (missingValues.size > 16) return
    }
  }
  return { group, question: clauses.join(', '), missingValues: change ? [...missingValues] : [...previous] }
}

// Only literal headers can select fields. Resolve longer names first so that
// e.g. a corrected series and its uncorrected prefix remain distinct.
function selectComparison(columns: Inventory['columns'], question: string, calendar: boolean):
  (Comparison & { periods?: CalendarPeriod[] }) | Triple | NonNullable<Summary['issue']> {
  const fields = columns.map(column => ({ ...column, token: fold(column.name) }))
  if (new Set(fields.map(field => field.token)).size !== fields.length) return 'ambiguous'
  const data = fields.filter(({ token }) => !timeField.test(token) && !calendarField.test(token) && !identifier.test(token))
  const ordered = [...data].sort((a, b) => b.token.length - a.token.length)
  const named = new Set<string>()
  const references = new Set<string>()
  const mentions: Mention[] = []
  let lastEnd = 0
  let otherText = ''
  for (let i = 0; i < question.length; i++) {
    const field = ordered.find(({ token }) => question.startsWith(token, i)
      && !(/^\w/.test(token) && /\w/.test(question[i - 1] ?? ''))
      && !(/\w$/.test(token) && /\w/.test(question[i + token.length] ?? '')))
    if (!field) continue
    const end = i + field.token.length
    const prefix = question.slice(0, i).replace(/[\s"'`“「『]+$/u, '')
    const suffix = question.slice(end).replace(/^[\s"'`”」』]+/u, '')
    if (beforeReference.test(prefix) || afterReference.exec(suffix)?.index === 0) references.add(field.name)
    const between = question.slice(lastEnd, i)
    if (lastEnd && subtract.test(between.trim())) references.add(field.name)
    otherText += between + ' '
    lastEnd = end
    named.add(field.name)
    mentions.push({ name: field.name, start: i, end })
    i = end - 1
  }

  const triple = selectTriple(question, mentions)
  if (triple) return calendar ? 'calendar' : triple
  if (named.size > 2 || references.size > 1) return 'ambiguous'
  otherText += question.slice(lastEnd)
  // A literal header can itself be "annual" or "mean". Only the remaining
  // words can ask for a transform, never the names of the selected fields.
  const requested = calendar ? calendarRequest(otherText) : undefined
  if (requested?.unsupported) return 'calendar'
  if (requested) otherText = requested.question
  if (named.size < 2 || requested) {
    const rest = references.size
      ? otherText.replace(/以?\s*作?[为為](?:[参參]考|基[准準]|真值|[准準])|\b(?:using|as (?:the )?(?:reference|baseline|ground truth))\b/gu, '')
      : otherText
    if (requested) {
      // Reject residual modifiers even with two exact headers. Otherwise a
      // weighted, filtered or rolling request could look like a valid mean.
      const comparison = rest.replace(/\b(?:of|for|against|relative to|versus|vs|minus)\b|相[对對][于於]?|[减減]去?|−/gu, ' ')
      if (!genericComparison(comparison)) return 'calendar'
    } else if (!genericComparison(rest)) return 'ambiguous'
  }
  // After resolving literal headers (e.g. T2m), unexplained numbers may
  // describe years, row limits, stations or thresholds. Do not ignore them.
  if (/\d/u.test(otherText.replace(/\b2\s*(?:columns?|fields?|列)/gu, ''))) return 'unsupported'
  if (!references.size && (named.size === 1 || afterReference.test(question))) return 'ambiguous'
  if (against.test(question) && (named.size !== 2 || !references.size)) return 'ambiguous'
  // A mixed-type column must not silently drop out of the candidate set.
  const pair = named.size === 2 ? [...named] : data.map(field => field.name)
  if (pair.length > 2) return 'ambiguous'
  if (pair.length < 2 || data.some(field => pair.includes(field.name) && !field.numeric)) return 'invalid'
  const reference = [...references][0] ?? pair[0]!
  return { reference, estimate: pair[0] === reference ? pair[1]! : pair[0]!, periods: requested?.periods }
}

// scoreTable checks literal key uniqueness and missing values. Additionally
// catch distinct explicit offsets that denote the same instant. Other time
// labels stay opaque, without inventing a timezone or inferring a cadence.
function repeatedInstant(text: string, index: number) {
  const [header, ...rows] = text.split(/\r?\n/)
  const delimiter = header!.includes('\t') ? '\t' : ','
  const seen = new Set<number>()
  for (const row of rows) {
    const label = row.split(delimiter)[index]?.trim()
    if (!label?.includes('T')) continue
    const instant = trialInstant(label)
    if (instant === null) continue
    if (seen.has(instant)) return true
    seen.add(instant)
  }
  return false
}

// The same literal column roles apply to a header-only proposal and its
// later calculation. A header cannot establish units, numeric values or keys.
export function headerPair(names: readonly string[]): Comparison | undefined {
  const tokens = names.map(fold)
  if (new Set(tokens).size !== names.length || tokens.filter(name => timeField.test(name)).length > 1) return
  const fields = names.filter((_, i) => ![timeField, calendarField, identifier].some(rule => rule.test(tokens[i]!)))
  if (fields.length !== 2) return
  const reference = fields.find(name => /^(?:obs|observed|observation|reference|[观觀][测測][值]?|[实實][测測][值]?|[参參]考[值]?)$/u.test(fold(name)))
  const estimate = fields.find(name => /^(?:sim|simulation|simulated|estimate|estimated|prediction|predicted|forecast|[预預][报報测測][值]?|模[拟擬][值]?|估[计計][值]?)$/u.test(fold(name)))
  if (reference && estimate) return { reference, estimate }
}

function initialCheck(columns: Inventory['columns'], request: string): Comparison | 'ambiguous' | undefined {
  if (!openTableStudy(request)) return
  const pair = headerPair(columns.map(column => column.name))
  if (!pair || columns.some(c => (c.name === pair.reference || c.name === pair.estimate) && !c.numeric)) return 'ambiguous'
  return pair
}

function verifiedPair(
  text: string, columns: Comparison & { missing?: number[], keys?: string[], quality?: ColumnQuality }, statistics: ReturnType<typeof scoreTable>,
) {
  const review = reviewPairs(text, columns, statistics)
  if (!review?.verified) return
  return { reference: columns.reference, estimate: columns.estimate, statistics, review }
}

function calendarComparison(
  text: string, inventory: Summary, pair: Comparison, periods: CalendarPeriod[], axis: ReturnType<typeof calendarAxis>,
): Summary {
  const unsupported: Summary = { ...inventory, issue: 'calendar' }
  if (!axis) return unsupported
  const means: NonNullable<Summary['calendar']>['means'] = []
  const selected = { ...pair, missing: inventory.missingValues, quality: inventory.quality, keys: [axis.column] }
  const originalMonths = axis.cadence === 'month' && periods.includes('month')
  let original: Summary['pair']
  try {
    for (const period of periods) {
      if (period === axis.cadence) continue
      // Each requested scale uses the original rows. Annual means of daily
      // observations must not weight February as heavily as a 31-day month.
      const result = scoreTable(text, selected, { ...axis, aggregate: period, reduction: 'mean' })
      if (!result.aggregate) return unsupported
      means.push({ period, statistics: result.aggregate })
      if (originalMonths) {
        original = verifiedPair(text, selected, { ...result, aggregate: undefined })
        if (!original) return { ...inventory, issue: 'verification' }
      }
    }
  } catch {
    return unsupported
  }
  if (!means.length) return unsupported
  return {
    ...inventory, ...(original && { pair: original }),
    calendar: { ...pair, timeColumn: axis.column, cadence: axis.cadence, means },
  }
}

/** Pair by row unless calendar means were explicitly requested. The reference
 * fixes the subtraction order, not the scientific status of either series. */
export function inspectLocalTable(
  text: string, question: string, previous: readonly number[] = [], priorQuality?: QualitySelection,
): Summary {
  const { fields } = table(text)
  const scope = tableConditions(question, fields, priorQuality)
  const { quality } = scope
  const point = requestsPoint(question)
  // A timestamp after a numeric missing code begins a new clause even
  // though both sides of the comma start with digits.
  const normalized = fold(point ? withoutLocalDirectives(scope.question).replace(/[,，](?=\s*\d{4}-\d\d-\d\dT)/giu, ';') : scope.question)
  const calendar = !point && !!calendarRequest(normalized)
  const parsed = sampleRequest(normalized, previous, calendar, point)
  const missingValues = parsed?.missingValues ?? [...previous]
  const inventory: Summary = inspectTable(text, missingValues, quality)
  if (quality) inventory.quality = quality
  if (missingValues.length) inventory.missingValues = missingValues
  if (scope.issue) return { ...inventory, issue: scope.issue }
  if (quality && (timeField.test(fold(quality.column)) || calendarField.test(fold(quality.column)) ||
      identifier.test(fold(quality.column)))) return { ...inventory, issue: 'quality' }
  if (requestsTrial(question) || (parsed?.group && scope.change)) return { ...inventory, issue: 'unsupported' }
  const inputs = inventory.columns.filter(c => c.name !== quality?.column)
  if (scope.change || point) {
    const labels = inputs.filter(c => timeField.test(fold(c.name)) || /^iso[_ -]time$/i.test(c.name))
    if (point) {
      const fail: Summary = { ...inventory, issue: 'point' }
      if (!parsed || scope.change || labels.length !== 1) return fail
      const time = labels[0]!.name
      const names = inputs.map(c => c.name).filter(name => name !== time && !qualityColumn(name) &&
        !calendarField.test(fold(name)) && !identifier.test(fold(name)))
      const selected = exactPoint(parsed.question, names)
      if (!selected) return fail
      try {
        const result = combineSeriesPoint(text, { ...selected, time, missing: missingValues, quality })
        return { ...inventory, point: { time, ...selected, result } }
      } catch {
        return fail
      }
    }
    const fail: Summary = { ...inventory, issue: 'timeChange' }
    if (!scope.change || !parsed || parsed.question.trim()) return fail
    const selected = exactChange(scope.change, inputs.map(c => c.name))
    if (!selected || labels.length !== 1 || labels[0]!.name === selected.value) return fail
    const time = labels[0]!.name
    const { value, from, to } = selected
    try {
      const result = compareSeriesLabels(text, { time, value, missing: missingValues, quality, change: { from, to } })
      return { ...inventory, change: { time, ...selected, result } }
    } catch {
      return fail
    }
  }
  if (!parsed) return { ...inventory, issue: calendar ? 'calendar' : 'unsupported' }
  const request = parsed.question
  const names = inputs.map(c => c.name)
  const operation = compare.exec(request) ?? /[减減]去?|\bminus\b/.exec(request)
  const expression = request.replace(/^(?:[请請])?(?:本[机機地])?(?:[计計]算|[复復]算|重算|求|compute|calculate)\s*[:：]?\s*/u, '')
  const bare = isColumnPair(request, names) || isColumnPair(expression.replace(/[-−]/u, ','), names)
  if (operation && negate.test(request.slice(0, operation.index))) return inventory
  const automatic = !operation && !bare && !calendar ? initialCheck(inputs, request) : undefined
  if (automatic === 'ambiguous') return { ...inventory, issue: automatic }
  if (!operation && !bare && !calendar && !automatic) return inventory
  const axis = calendar ? calendarAxis(text, names, names.filter(name => timeField.test(fold(name)) || calendarField.test(fold(name)))) : undefined
  const selected = automatic ? { ...automatic, periods: undefined }
    : selectComparison(inputs.filter(c => c.name !== axis?.column), request, calendar)
  if (typeof selected === 'string') {
    return { ...inventory, issue: calendar && (!axis || selected !== 'ambiguous') ? 'calendar' : selected }
  }
  if (parsed.group && !('baseline' in selected)) return { ...inventory, issue: 'unsupported' }
  if ('baseline' in selected) {
    const clocks = names.filter(name => timeField.test(fold(name)) || /^iso[_ -]time$/i.test(name))
    const calendarKeys = names.filter(name => calendarField.test(fold(name)))
    try {
      const triple = verifyTriple(text, selected, clocks, calendarKeys, missingValues, quality, parsed.group)
      return typeof triple === 'string' ? { ...inventory, issue: triple } : { ...inventory, triple }
    } catch {
      return { ...inventory, issue: 'tripleInvalid' }
    }
  }
  const { periods, ...pair } = selected
  if (periods) return calendarComparison(text, inventory, pair, periods, axis)
  if (!operation && !bare && !automatic) return inventory

  const times = inventory.columns.filter(({ name }) => timeField.test(fold(name)))
  if (times.length > 1) return { ...inventory, issue: 'ambiguous' }
  const time = times[0]
  if (time && repeatedInstant(text, inventory.columns.indexOf(time))) return { ...inventory, issue: 'invalid' }
  // Without a timestamp, e.g. year/month/day must identify the row
  // together. Do not silently count duplicate calendar labels as replicates.
  const keys = time ? [time] : inventory.columns.filter(({ name }) => calendarField.test(fold(name)))
  if (keys.some(key => key.missing)) return { ...inventory, issue: 'invalid' }
  try {
    const columns = { ...pair, missing: missingValues, quality, keys: keys.length ? keys.map(k => k.name) : undefined }
    const result = verifiedPair(text, columns, scoreTable(text, columns))
    if (!result) return { ...inventory, issue: 'verification' }
    return { ...inventory, pair: { ...result, ...(automatic && { automatic: true as const }) } }
  } catch {
    return { ...inventory, issue: 'invalid' }
  }
}

export type LocalTableSummary = ReturnType<typeof inspectLocalTable>
