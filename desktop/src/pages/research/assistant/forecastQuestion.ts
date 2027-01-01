import { researchSubjects } from '../../../../../src/shared/researchTopics'
import { numericLevel } from '../../../../../src/tools/ResearchStudyTool/measurements'
import { sourceTime } from '../../../../../src/tools/ResearchStudyTool/measurementKeys'
import type { ForecastComparison } from './forecastFiles'
import { matchesForecastPeriod } from './forecastPeriod'
import { sameStations, stationSelection, withoutRegionGroup } from './forecastStations'

type Scored = Extract<ForecastComparison, { status: 'scored' }>

const levelUnits: Record<string, string> = { '米': 'm', '千米': 'km', '百帕': 'hPa', '帕': 'Pa', hpa: 'hPa', pa: 'Pa' }
function coordinate(number: string, units: string) {
  const symbol = levelUnits[units.toLowerCase()] ?? units.toLowerCase()
  return numericLevel(symbol.endsWith('Pa') ? 'pressure' : 'height', Number(number), symbol)
}

function specifiesStation(question: string) {
  // Exact identifiers have already been matched and removed. Any remaining
  // station qualifier is a scope the result cannot establish.
  if (/站(?:[点點])?(?:[号號名]|[编編][号號]|代[码碼])|\b(?:station|site)[ _-]?(?:id|name|code)s?\b/iu.test(question)) return true
  for (const match of question.matchAll(/(?:[气氣]象|[观觀][测測]|[监監][测測]|[测測])?站[点點]?|\b(?:stations?|sites?)\b/giu)) {
    const left = question.slice(0, match.index).trimEnd()
    const right = question.slice(match.index + match[0].length).trimStart()
    const measure = /^(?:(?:MAE|RMSE|MSE)\b|T\s*\+|F\d{1,3}\b|\d{4}[-/年]|\d+\s*(?:[个個]?小[时時]|[分米天]|h(?:ours?)?\b|min\b|m\b))/iu
    // A quoted name or an explicit selector is never a whole-network request.
    if (/^(?:["'“‘「『]|[#:=]\s*[\w\p{Script=Han}])/u.test(right)) return true
    if ((/^[A-Z][a-z]+\b/u.test(right) ||
        (/\b(?:at|for|from|in|of)\s*(?:the\s*)?$/iu.test(left) && /^[a-z]+\b/iu.test(right))) &&
        !/^(?:wind|speed|rainfall|precipitation|air|temperature|pressure|forecasts?|errors?|data|observations?|scores?|bias|MAE|MSE|RMSE|in|on|at|with|for|from|during|by|using|and|or)\b/iu.test(right)) return true
    if (/^[#:=]?\s*(?:[a-zA-Z\d_-]*\d|[A-Z]+\b)/u.test(right) && !measure.test(right)) return true
    if (/(?:^|\s|\p{Script=Han})(?:[a-zA-Z\d_-]*\d|[A-Z]{2,})$/u.test(left) && !/(?:MAE|RMSE|MSE)$/iu.test(left)) return true
    if (match[0].includes('站')) {
      if (/^\p{Script=Han}{1,12}的/u.test(right) &&
          !/^(?:[的上中间間]|[气氣][温溫]|[风風]速|降[雨水]|[预預][报報]|[观觀][测測]|[误誤]差|[对對]比|比[较較])/u.test(right)) return true
      const generic = /(?:[的与與及各全在按对對从從用同套种種份组組个個项項日]|共同|公共|同一|[统統]一|一致|全部|所有|共有|地面|[自手][动動]|[预預][报報]|[比对對][较較比]|[观觀][测測]|[气氣][温溫]|[风風]速|降[雨水])$/u
      if (/\p{Script=Han}$/u.test(left) && !generic.test(left)) return true
    } else if (/\b(?:at|for|from|in)\s+(?:the\s+)?[a-z-]+\s*$/iu.test(left) &&
        !/\b(?:the|all|common|same|shared|available|weather|observing|matching|surface)$/iu.test(left)) return true
  }
  return false
}

// Discovering compatible tables proves nothing about whether they answer
// the question. Match explicit physical quantities and levels as well.
function matchesField(result: Scored, question: string) {
  const requested = researchSubjects(question)
  const variable = result.variable.toLowerCase().replaceAll('_', ' ')
  const field = /^(?:temp|t2m|t2)$/u.test(variable) ? 'temperature'
    : /^(?:speed|ws\d*)$/u.test(variable) ? 'wind speed'
      : /^(?:prcp|precip)$/u.test(variable) ? 'precipitation' : variable
  const described = researchSubjects(field)
  if (requested.some(term => !described.includes(term))) return false
  if (specifiesStation(question)) return false
  if (result.support !== 'station' && /[站臺台][点點]|[气氣]象站|[觀观][测測]站|\bstations?\b/iu.test(question)) return false
  if (result.support !== 'grid' && /[格网網][点點格]|网格|網格|\bgrid(?:s|ded)?\b/iu.test(question)) return false
  // The accepted statistics do not include extrema or percentiles.
  if (/最[高低]|[极極最][大小][值风風]|[陣阵][风風]|百分位|\b(?:max(?:imum)?|minimum|(?<!\d\s*)min|gusts?|percentiles?)\b/iu.test(question)) return false
  for (const match of question.matchAll(/(\d+(?:\.\d+)?)\s*(千米|米|百帕|帕|km|m|hpa|pa)(?![a-z/])/giu)) {
    const level = result.level?.match(/^(\d+(?:\.\d+)?)\s*(m|hpa|pa)$/iu)
    if (!level) return false
    const expected = coordinate(match[1]!, match[2]!)
    if (!expected || expected !== coordinate(level[1]!, level[2]!)) return false
  }
  return true
}

const duration = /(?<![a-z\d.])(\d+(?:\.\d+)?)\s*[-‐‑–]?\s*((?:[个個]\s*)?小[时時]|分[钟鐘]|天|hours?|hrs?|h|minutes?|mins?|days?|d)(?![a-z])/giu
const mean = /平均(?!\s*(?:[绝絕][对對])?(?:[误誤]差|偏差))|\b(?:mean|average)\b(?!\s+(?:absolute\s+|squared\s+)?(?:error|bias))/iu
const accumulation = /累[计計积積]|\b(?:accumulated|accumulation)\b/iu

function matchesTime(result: Scored, question: string) {
  const end = sourceTime(result.validTime)
  const issued = sourceTime(result.issuedAt)
  const start = result.windowStart ? sourceTime(result.windowStart) : null
  if (issued === null || end === null) return false
  if (mean.test(question) && result.statistic !== 'mean') return false
  if (accumulation.test(question) && result.statistic !== 'accumulation') return false
  if (/(?:瞬[时時]|\binstant(?:aneous)?\b)/iu.test(question) && (result.statistic ?? 'instant') !== 'instant') return false
  // Do not infer a single lead from written numbers or unresolved units.
  const unparsed = question.replace(duration, ' ')
  if (/[一二三四五六七八九十百幾几两兩半]\s*(?:个|個)?(?:小[时時]|分[钟鐘]|天)|\b(?:hours?|minutes?|days?)\b/iu.test(unparsed)) return false
  for (const shorthand of question.matchAll(/\b(?:T\s*\+\s*|F)(\d{1,3})(?![a-z\d.])/giu)) {
    if (end - issued !== Number(shorthand[1]) * 3_600_000) return false
  }
  for (const match of question.matchAll(duration)) {
    const before = question.slice(0, match.index).trimEnd()
    const after = question.slice(match.index + match[0].length).trimStart()
    if (/\d\s*(?:和|[至、到,~–-]|\b(?:and|to|or)\b)\s*\+?$/iu.test(before) || /(?:负|負|[-−])$/u.test(before)) return false
    if (/(?:每[隔過过]?|\bevery)$/iu.test(before) || /^(?:一次|一[个個]|间隔|間隔|intervals?\b)/iu.test(after)) return false
    const unit = match[2]!
    const ms = Number(match[1]) * (/^(?:分|m)/iu.test(unit) ? 60_000 : /^(?:天|d)/iu.test(unit) ? 86_400_000 : 3_600_000)
    // A forecast lead is measured from initialization, not the later
    // decision cutoff. A sampling duration uses the interval boundary.
    const interval = /^(?:的)?(?:累[计計积積]|降水量|accumulat|window\b)/iu.test(after) ||
      (/^(?:的)?(?:平均|mean\b|average\b)/iu.test(after) && mean.test(after)) ||
      /(?:平均|累[计計积積]|窗口|window|accumulated over)$/iu.test(before)
    const from = interval ? start : issued
    if (from === null || end - from !== ms) return false
  }
  return true
}

// Only support grouping an existing common station sample, never invent
// a polygon, administrative boundary or mask from the user's words.
function commonRegionSample(text: string) {
  const rest = text.toLowerCase()
    .replace(/(?:\bt\s*\+\s*|\bf)\d{1,3}\b|\d+(?:\.\d+)?\s*(?:小时|小時|米|百帕|h\b|m\b|hpa\b|hours?\b)/gu, ' ')
    .replace(/(?:[请請]|[复復]核|[检檢][验驗]|比[较較]|[对對]比|[计計]算|[两兩二2][种種套份个個组組张張款项項]?|候[选選]|基[线線准準]|[对對]照|[预預][报報测測]|[观觀][测測]|[实實][况況]|[误誤]差|改善|精度|更[准準]|[时時]效|共同|全部|全[网網]|站[点點]?|[风風]速|[气氣][温溫]|降[雨水]量?|平均|[绝絕][对對]|均方根?|[和与與及的])/gu, '')
    .replace(/\b(?:please|compare|assess|verify|evaluate|compute|calculate|both|two|at|lead|the|candidate|baseline|control|and|vs|versus|of|for|against|forecasts?|predictions?|observations?|all|common|stations?|sites?|wind|speed|air|temperature|rainfall|precipitation|errors?|mean|absolute|root|squared?|mae|rmse|mse)\b/gu, '')
  return /^[\s,。.;!?、]*$/u.test(rest)
}

export function checkForecastQuestion(result: ForecastComparison, question: string): ForecastComparison {
  if (result.status !== 'scored') return result
  const scope = stationSelection(question)
  if (!sameStations(result.selection?.stations, scope?.ids)) return { status: 'blocked', reason: 'support' }
  const normalized = question.normalize('NFKC')
  const rest = withoutRegionGroup(normalized)
  const text = scope?.rest ?? rest
  const groups = result.triple.groups
  if ((rest !== normalized && !groups) || (groups && !commonRegionSample(text))) {
    return { status: 'blocked', reason: 'support' }
  }
  if (/[区區]域|地[区區]|[掩遮][码碼膜罩]|[经經纬緯]度|分[组組]|整[组組]留出|°\s*[nsew]|\b(?:regions?|masks?|bbox|latitude|longitude|group(?:ed)? by)\b/iu.test(text)) {
    return { status: 'blocked', reason: 'support' }
  }
  if (!matchesField(result, text)) return { status: 'blocked', reason: 'support' }
  if (!matchesTime(result, text) || !matchesForecastPeriod(result, text)) return { status: 'blocked', reason: 'timing' }
  return result
}
