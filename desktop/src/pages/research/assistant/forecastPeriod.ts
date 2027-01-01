import { sourceTime } from '../../../../../src/tools/ResearchStudyTool/measurementKeys'
import type { ForecastComparison } from './forecastFiles'

type Times = Pick<Extract<ForecastComparison, { status: 'scored' }>, 'issuedAt' | 'decisionTime' | 'validTime' | 'windowStart'>
type Clock = keyof Times

// Treat a calendar label as a constraint on the source's own printed date.
// For a time of day require an explicit zone and compare actual instants.
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const monthName = /\b(?:(\d{1,2})\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:\s+(\d{1,2}),?)?\s+(\d{4})\b/giu
const isoDate = /(?<![a-z\d.])(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?!\d)/giu
const date = /(?<![a-z\d.])(?:(\d{4})\s*年(?:\s*(\d{1,2})\s*月)?|(\d{1,2})\s*月)(?:\s*(\d{1,2})\s*[日号號])?/giu
// Common forecast labels use 00Z or 12 UTC in place of an ISO clock.
const time = /^(?:T|\s*)(\d{1,2})(?::(\d\d)(?::(\d\d))?|[时時点點](?!效)|(?=\s*(?:Z|UTC|GMT)))\s*(Z|UTC|GMT|[+-]\d\d:\d\d)?(?![a-z\d+]|-\d|[.:]\d)/iu
const pair = /^(?:到|至|[-~–—→]|to|through|until)$/iu

function namedClock(label: string): Clock | 'unknown' | undefined {
  if (/截至|截止|决策|決策|\b(?:cut[ -]?off|decision)(?:[ _-]time)?\b/iu.test(label)) return 'decisionTime'
  // Arrival by the cutoff is checked per row. The result does not establish
  // a single publication, arrival or revision time for the entire comparison.
  if (/[发發]布|到[报報]|修[订訂]|可用[时時]|\b(?:available|availability|released?|published|revised|arrival)\b/iu.test(label)) return 'unknown'
  if (/起[报報]|初始|\b(?:init(?:ializ(?:ed|ation))?|issued?|run)(?:[ _-]time)?\b/iu.test(label)) return 'issuedAt'
  if (/起始|[开開]始|\b(?:window[ _-])?start\b/iu.test(label)) return 'windowStart'
  if (/有效|[检檢][验驗]|\bvalid(?:[ _-]time)?\b/iu.test(label)) return 'validTime'
}

function parseDates(text: string) {
  const values = []
  for (const match of text.matchAll(date)) {
    const begin = match.index
    const end = begin + match[0].length
    const year = match[1]
    const month = match[2] ?? match[3]
    const day = match[4]
    const clock = time.exec(text.slice(end))
    values.push({ begin, end: end + (clock?.[0].length ?? 0), year, month, day, clock })
  }
  return values
}
type DateLabel = ReturnType<typeof parseDates>[number]

function matches(label: DateLabel, stamp?: string) {
  if (!stamp) return false
  const { year, month, day, clock } = label
  if (!clock) {
    const [y, m, d] = stamp.slice(0, 10).split('-').map(Number)
    return (!year || Number(year) === y) && (!month || Number(month) === m) && (!day || Number(day) === d)
  }
  if (!year || !month || !day || !clock[4]) return false
  const zone = /^[+-]/u.test(clock[4]) ? clock[4] : 'Z'
  const requested = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0') + 'T' +
    clock[1]!.padStart(2, '0') + ':' + (clock[2] ?? '00') + ':' + (clock[3] ?? '00') + zone
  const instant = sourceTime(requested)
  return instant !== null && instant === sourceTime(stamp)
}

export function matchesForecastPeriod(times: Times, question: string) {
  const text = question.replace(monthName, (_, first, month, second, year) => {
    const day = first ?? second
    return year + '年' + (months.indexOf(month.slice(0, 3).toLowerCase()) + 1) + '月' + (day ? day + '日' : '')
  }).replace(isoDate, (_, year, month, day) =>
    year + '年' + month + '月' + (day ? day + '日' : ''))
    .replace(/(?<![a-z\d.])(\d{4})(\d\d)(\d\d)(?=(?:T\d|\d\d(?:Z|UTC|GMT)\b|(?![a-z\d])))/giu, '$1年$2月$3日')
    .replace(/(\d{4})\s*(?=(?:到|至|[-~–—])\s*\d{4}\s*年)/gu, '$1年')
    .replace(/\b(?:in|of|for|during|year|from|to)\s+(\d{4})\b(?!\s*(?:年|(?:m|km|hpa|pa|h|hours?|minutes?|mins?|days?)\b))/giu, '$1年')
  const labels = parseDates(text)
  let rest = ''
  let end = 0
  let usedSuffix = false
  for (let i = 0; i < labels.length; i++) {
    const current = labels[i]!
    const next = labels[i + 1]
    const left = text.slice(end, current.begin)
    const right = text.slice(current.end, next?.begin)
    rest += left + ' '
    end = current.end
    // A requested interval cannot be satisfied by an initialization and a
    // valid instant. Require the actual start and end of the measured window.
    if (next && pair.test(right.trim())) {
      if (!current.clock || !next.clock || !matches(current, times.windowStart) || !matches(next, times.validTime)) return false
      end = next.end
      usedSuffix = false
      i++
      continue
    }
    const boundary = /[，,。；;\n]/u
    const prefix: ReturnType<typeof namedClock> = usedSuffix ? undefined : namedClock(left.split(boundary).at(-1)!)
    const suffix = namedClock(right.split(boundary)[0]!)
    usedSuffix = !prefix && !!suffix && !boundary.test(right)
    const clock = prefix ?? suffix ?? 'validTime'
    if (clock === 'unknown' || !matches(current, times[clock])) return false
  }
  rest += text.slice(end)
  // Missing endpoint, malformed clock, or relative calendar with no anchor.
  if (/\d\s*[:：]\s*\d|\d\s*(?:年|月|日|[时時](?!效))|[昨今明前后後]天|[上本下个個]月|次日|\b(?:today|yesterday|tomorrow)\b/iu.test(rest)) return false
  if (/\d\s*(?:Z|UTC|GMT)\b|(?<![a-z\d])\d{8}T?\d{2,6}(?!\d)/iu.test(rest)) return false
  // One score cannot establish complete daily or monthly coverage.
  return !/[整全](?:[个個]?月|年|天|日)|[年月周日]均|\b(?:daily|weekly|monthly|annual(?:ly)?|yearly)\b/iu.test(rest)
}
