import type { TimeAxis } from '../../../../../src/tools/ResearchStudyTool/timeAxis'

export type CalendarPeriod = Extract<TimeAxis['aggregate'], 'month' | 'year'>
export type CalendarCadence = Extract<TimeAxis['cadence'], 'day' | 'month'>

// Remove only the requested scales and the arithmetic mean. The caller still
// has to resolve the columns and account for every remaining instruction.
const monthly = /(?:按(?:照)?|逐|每[个個]?|各|自然|日历)月(?:度|份)?|月度|月份?(?=\s*(?:平均|均|[累合总總最中]|和年均))|\b(?:monthly|(?:by|per|each|every)\s+(?:calendar\s+)?month|month(?=\s+(?:means?|averages?)))\b/gu
const yearly = /(?:按(?:照)?|逐|每[个個]?|各|自然|日历)年(?:度|份)?|年度|年份?(?=\s*(?:平均|均|[累合总總最中]|和月均))|\b(?:annual(?:ly)?|yearly|(?:by|per|each|every)\s+(?:calendar\s+)?year|year(?=\s+(?:means?|averages?)))\b/gu
const mean = /平均(?:值|数|數)?|均(?:值|数|數)?(?!方)|\b(?:means?|averages?)\b/gu
const otherScale = /(?:季度?|周|週|日|小时)(?:均|平均|累计|合计)|\b(?:quarterly|weekly|seasonal|decadal|(?:hourly|daily)\s+(?:means?|averages?|totals?))\b/u
const meanOfErrors = /均(?:绝对|平方)?(?:偏差|误差|差值)|\b(?:mean|average)\s+(?:(?:absolute|squared)\s+)?(?:errors?|bias|differences?)\b/u

export function calendarRequest(question: string) {
  const periods: CalendarPeriod[] = []
  const withoutMonths = question.replace(monthly, ' ')
  if (withoutMonths !== question) periods.push('month')
  const withoutPeriods = withoutMonths.replace(yearly, ' ')
  if (withoutPeriods !== withoutMonths) periods.push('year')
  const unsupported = otherScale.test(question)
  if (!periods.length && !unsupported) return
  const remainder = withoutPeriods.replace(mean, ' ')
  const noMean = remainder === withoutPeriods
  // An unqualified "by month" is already rejected by the ordinary filter
  // parser. Do not turn it into an implied request for a mean.
  if (noMean && !unsupported && /\bby (?:month|year)\b/u.test(question)) return
  return { question: remainder, periods, unsupported: unsupported || noMean || meanOfErrors.test(question) }
}

// inspectTable has checked the CSV/TSV shape. Recognize a single literal
// label column irrespective of its name. scoreTable validates every date,
// checks the complete Gregorian periods and rejects missing observations.
export function calendarAxis(text: string, names: string[], declared: string[]) {
  const [header, ...rows] = text.replace(/\r?\n$/, '').split(/\r?\n/)
  const delimiter = header!.includes('\t') ? '\t' : ','
  let axis: { column: string; cadence: CalendarCadence } | undefined
  for (const row of rows) {
    for (const [index, raw] of row.split(delimiter).entries()) {
      const label = raw.trim()
      if (/^\d{4}-\d\d-\d\d[T ]\d\d:/u.test(label)) return
      if (!/^\d{4}-\d\d(?:-\d\d)?$/u.test(label)) continue
      const column = names[index]!
      const cadence = label.length === 7 ? 'month' : 'day'
      if (axis && (axis.column !== column || axis.cadence !== cadence)) return
      axis ??= { column, cadence }
    }
  }
  if (!axis || declared.some(name => name !== axis?.column)) return
  return axis
}
