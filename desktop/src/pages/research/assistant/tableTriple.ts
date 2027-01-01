import { trialInstant } from '../../../../../src/shared/researchLocalTrial'
import { scoreTable, table, type ColumnQuality } from '../../../../../src/tools/ResearchStudyTool/columns'
import { reviewBaseline } from '../../../../../src/tools/ResearchStudyTool/pairReview'
import {
  forecastGroupKind, reviewForecastGroups, type ForecastGroupKind, type ForecastGroupReview,
} from '../../../../../src/tools/ResearchStudyTool/forecastGroups'
import { withoutLocalDirectives } from './intent'
import { qualityColumn } from './tableScope'

type Columns = { reference: string, baseline: string, estimate: string }
type Metric = 'MAE' | 'RMSE' | 'MSE' | 'bias'
export type Triple = Columns & { metrics: Metric[] }
export type TripleResult = Triple & {
  groups?: ForecastGroupReview
  statistics: ReturnType<typeof scoreTable>
  review: NonNullable<ReturnType<typeof reviewBaseline>>
}
export type Mention = { name: string, start: number, end: number }

const words = {
  reference: /[观觀][测測]值?|[实實][测測]值?|[参參]考|真值|\b(?:obs|observations?|observed|reference|ground truth)\b/u,
  baseline: /基[线線]|[对對]照|\b(?:baseline|control)\b/u,
  estimate: /候[选選]|\b(?:candidate|estimate)\b/u,
}
const roles = (Object.keys(words) as (keyof Columns)[]).map(role => {
  const label = '(?:' + words[role].source + ')(?:列|\\s+column)?'
  return {
    role,
    literal: new RegExp('^' + label + '$', 'u'),
    prefix: new RegExp('(?:' + label + '\\s*(?:[为為是:=]|\\bis\\b)?' +
      (role === 'reference' ? '|相[对對][于於]?|\\bagainst\\b|\\brelative to\\b' : '') + ')\\s*$', 'u'),
    suffix: new RegExp('^\\s*(?:作?[为為]|是|\\b(?:as|is)\\s+(?:(?:the|a)\\s+)?)\\s*' + label, 'u'),
  }
})

const metricNames = {
  MAE: /平均[绝絕][对對][误誤]差|\b(?:mae|mean absolute errors?)\b/u,
  RMSE: /均方根[误誤]差|\b(?:rmse|root mean squared? errors?)\b/u,
  MSE: /均方[误誤]差|\b(?:mse(?: skill)?|mean squared? errors?)\b/u,
  bias: /平均(?:偏差|差[值異异]?|[误誤]差)|偏差|\b(?:(?:mean )?bias|mean (?:signed )?(?:differences?|errors?))\b/u,
}
const metricWord = new RegExp(Object.values(metricNames).map(pattern => pattern.source).join('|'), 'gu')

// Consume the role declarations around *literal* column mentions. Never
// infer a control from column order, performance or the remaining columns.
export function selectTriple(text: string, mentions: Mention[]): Triple | 'tripleRoles' | 'unsupported' | undefined {
  const count = new Set(mentions.map(item => item.name)).size
  if (!words.baseline.test(text)) {
    if (count === 3 && /[误誤]差|偏差|\b(?:errors?|bias|mae|rmse|mse)\b/u.test(text)) return 'tripleRoles'
    return
  }
  if (count < 3 && !words.estimate.test(text)) return
  if (count !== 3) return 'tripleRoles'
  const gaps = mentions.map(({ start }, i) => text.slice(mentions[i - 1]?.end ?? 0, start))
  gaps.push(text.slice(mentions[mentions.length - 1]!.end))
  const bound: Partial<Columns> = {}
  for (const [i, { name }] of mentions.entries()) {
    const possible = new Set<keyof Columns>()
    const token = name.normalize('NFKC').toLowerCase()
    const left = gaps[i]!, right = gaps[i + 1]!
    for (const { role, literal, prefix, suffix } of roles) {
      if (literal.test(token)) possible.add(role)
      const before = prefix.exec(left)
      const after = suffix.exec(right)
      if (before) {
        possible.add(role)
        gaps[i] = left.slice(0, before.index)
      }
      if (after) {
        possible.add(role)
        gaps[i + 1] = right.slice(after[0].length)
      }
    }
    const [role] = possible
    if (possible.size !== 1 || !role || (bound[role] && bound[role] !== name)) return 'tripleRoles'
    bound[role] = name
  }
  const { reference, baseline: control, estimate } = bound
  if (!reference || !control || !estimate || new Set([reference, control, estimate]).size !== 3) return 'tripleRoles'
  // Unconsumed modifiers can change the requested sample or statistic. A
  // seasonal, weighted or thresholded comparison cannot use raw row errors.
  const metrics = new Set<Metric>()
  const rest = withoutLocalDirectives(gaps.join(' '))
    .replace(metricWord, word => {
      // Only consume metric names outside the literal column declarations.
      const metric = (Object.keys(metricNames) as Metric[]).find(key => metricNames[key].test(word))
      if (metric) metrics.add(metric)
      return ' '
    })
    .replace(/(?:[请請]|[帮幫]我|以|用|把|[将將]|[和与與及的]|比[较較]|[对對]比|比[对對]|[两兩]者|分[别別]|[计計]算|求|[误誤]差)/gu, ' ')
    .replace(/\b(?:please|compute|calculate|assess|compare|show|report|using|use|with|and|the|of|for|versus|vs|errors?)\b/gu, ' ')
  if (!/^[\s,、.。?!]*$/u.test(rest)) return 'unsupported'
  if (!metrics.size) metrics.add('MSE')
  return { reference, baseline: control, estimate, metrics: [...metrics] }
}

const site = (name: string) => forecastGroupKind(name) === 'station'
const context = /^(?:units?|variable|element|lead(?:[_ -]?time)?|level|[单單]位|[变變]量|要素|[时時]效|[层層]次)$/iu
const separate = /(?:^|[_ -])(?:units?|variable|element|lead|level|time|date|timestamp)(?:$|[_ -])|[单單]位|[变變]量|[时時]效/iu

// A group instruction can only occupy its own clause. Matching part of a
// spatial filter ("only ...") would silently score the unrestricted sample.
export function requestedGroup(clause: string): { kind: ForecastGroupKind, literal?: string } | undefined {
  const explicit = /^(?:[请請])?按(?:照)?(.{1,32}?)(?:分[组組]|整[组組]留出|逐[组組][复復]核|留一[组組][复復]核)$/u.exec(clause)
    ?? /^(?:please )?(?:group(?:ed)? by|leave out each) (.{1,32}?)[.]?$/u.exec(clause)
  const group = explicit?.[1]?.trim()
  if (!group) return
  if (/^(?:(?:weather )?events?|(?:天气|天氣)?[过過]程|事件)$/u.test(group)) return { kind: 'event' }
  if (/^(?:time blocks?|[时時][间間][块塊])$/u.test(group)) return { kind: 'block' }
  if (/^(?:regions?|[区區]域|分[区區])$/u.test(group)) return { kind: 'region' }
  if (/^(?:stations?|sites?|站[点點号號]?)$/u.test(group)) return { kind: 'station' }
  const kind = forecastGroupKind(group)
  if (kind) return { kind, literal: group }
}

// Require one common measurement context. A site can disambiguate a time,
// but a different unit, variable or lead is not another observation key.
export function verifyTriple(
  text: string, { metrics, ...roles }: Triple, clocks: string[], calendar: string[], missing: number[], quality?: ColumnQuality,
  requested?: ReturnType<typeof requestedGroup>,
): TripleResult | 'tripleInvalid' | 'verification' {
  const { fields, cells, records } = table(text)
  // The existing paired trial format has both issue and valid times. They
  // describe one forecast only if their instants establish a common lead.
  const issued = clocks.length === 2 ? clocks.find(name => /^issue[_ -]?time$/iu.test(name)) : undefined
  const time = clocks.length === 2 ? clocks.find(name => /^valid[_ -]?time$/iu.test(name)) : clocks[0]
  if (clocks.length > 1 && (!issued || !time)) return 'tripleInvalid'
  const sites = fields.filter(site)
  const metadata = fields.filter(name => context.test(name))
  if (sites.length > 1 || Object.values(roles).some(name => qualityColumn(name) || metadata.includes(name)) ||
    fields.some(name => !clocks.includes(name) && !metadata.includes(name) && !forecastGroupKind(name) && separate.test(name))) return 'tripleInvalid'
  const keys = [...sites, ...time ? [time] : calendar]
  const instant = time ? fields.indexOf(time) : -1
  const origin = issued ? fields.indexOf(issued) : -1
  const station = sites.length ? fields.indexOf(sites[0]!) : -1
  const flag = quality ? fields.indexOf(quality.column) : -1
  const shared = metadata.map(name => fields.indexOf(name))
  let common: string | undefined
  let lead: number | undefined
  const seen = new Set<string>()
  if (time || shared.length) {
    for (const record of records) {
      const row = cells(record)
      if (instant >= 0) {
        const stamp = trialInstant(row[instant]!.trim())
        if (origin >= 0) {
          const start = trialInstant(row[origin]!.trim())
          if (stamp === null || start === null || start > stamp || (lead !== undefined && lead !== stamp - start)) return 'tripleInvalid'
          lead = stamp - start
        }
        if (stamp !== null) {
          const key = JSON.stringify([station < 0 ? null : row[station]!.trim(), stamp])
          if (seen.has(key)) return 'tripleInvalid'
          seen.add(key)
        }
      }
      if (!shared.length || (quality && !quality.allow.includes(row[flag]!))) continue
      const values = shared.map(index => row[index]!.trim())
      if (values.some(value => !value || /^(?:NA|N\/A|null|NaN)$/iu.test(value))) return 'tripleInvalid'
      const current = JSON.stringify(values)
      if (common !== undefined && common !== current) return 'tripleInvalid'
      common = current
    }
  }
  const columns = { ...roles, missing, quality, keys: keys.length ? keys : undefined }
  const statistics = scoreTable(text, columns)
  const absolute = metrics.includes('MAE')
  const review = reviewBaseline(text, columns, statistics, absolute)
  if (!review?.verified || (absolute && !review.absolute)) return 'verification'
  const loss = metrics.some(metric => metric !== 'bias')
  const labels = fields.filter(name => {
    const kind = forecastGroupKind(name)
    return kind && !Object.values(roles).includes(name) && name !== quality?.column &&
      (requested ? kind === requested.kind && (!requested.literal || requested.literal === name.normalize('NFKC').toLowerCase())
        : kind !== 'station')
  })
  if (requested && (!loss || labels.length !== 1)) return 'tripleInvalid'
  // When a grouping is unambiguous, supplement the full result. Site-only
  // rows already have a deletion check, so use site blocks only for repeats.
  const candidate = labels.length === 1 ? labels[0]
    : !labels.length && (time || calendar.length) ? sites[0] : undefined
  const grouped = loss && candidate ? reviewForecastGroups(text, columns, candidate, time) : undefined
  const redundant = !requested && !labels.length && (grouped?.status !== 'reviewed' || grouped.listed === statistics.rows)
  return { ...roles, metrics, statistics, review, ...(grouped && !redundant && { groups: grouped }) }
}
