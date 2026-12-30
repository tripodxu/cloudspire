import { trialInstant } from '../../../../../src/shared/researchLocalTrial'
import { scoreTable, table, type ColumnQuality } from '../../../../../src/tools/ResearchStudyTool/columns'
import { reviewBaseline } from '../../../../../src/tools/ResearchStudyTool/pairReview'
import { withoutLocalDirectives } from './intent'
import { qualityColumn } from './tableScope'

export type Triple = { reference: string, baseline: string, estimate: string }
export type TripleResult = Triple & {
  statistics: ReturnType<typeof scoreTable>
  review: NonNullable<ReturnType<typeof reviewBaseline>>
}
export type Mention = { name: string, start: number, end: number }

const words = {
  reference: /[观觀][测測]值?|[实實][测測]值?|[参參]考|真值|\b(?:obs|observations?|observed|reference|ground truth)\b/u,
  baseline: /基[线線]|[对對]照|\b(?:baseline|control)\b/u,
  estimate: /候[选選]|\b(?:candidate|estimate)\b/u,
}
const roles = (Object.keys(words) as (keyof Triple)[]).map(role => {
  const label = '(?:' + words[role].source + ')(?:列|\\s+column)?'
  return {
    role,
    literal: new RegExp('^' + label + '$', 'u'),
    prefix: new RegExp('(?:' + label + '\\s*(?:[为為是:=]|\\bis\\b)?' +
      (role === 'reference' ? '|相[对對][于於]?|\\bagainst\\b|\\brelative to\\b' : '') + ')\\s*$', 'u'),
    suffix: new RegExp('^\\s*(?:作?[为為]|是|\\b(?:as|is)\\s+(?:(?:the|a)\\s+)?)\\s*' + label, 'u'),
  }
})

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
  const bound: Partial<Triple> = {}
  for (const [i, { name }] of mentions.entries()) {
    const possible = new Set<keyof Triple>()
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
  const rest = withoutLocalDirectives(gaps.join(' '))
    .replace(/(?:[请請]|[帮幫]我|以|用|把|[将將]|[和与與及的]|比[较較]|[对對]比|比[对對]|[两兩]者|分[别別]|[计計]算|求|平均[绝絕][对對][误誤]差|均方根[误誤]差|[误誤]差|偏差)/gu, ' ')
    .replace(/\b(?:please|compute|calculate|assess|compare|show|report|using|use|with|and|the|of|for|versus|vs|errors?|bias|mae|rmse|mse skill|mean absolute error|root mean square error)\b/gu, ' ')
  if (!/^[\s,、.。?!]*$/u.test(rest)) return 'unsupported'
  return { reference, baseline: control, estimate }
}

const site = /^(?:station|site|sensor)(?:[_ -]?(?:id|code|no|number))?$|^站[号號点點]?$|^站[点點]?[编編][号號]$/iu
const context = /^(?:units?|variable|element|lead(?:[_ -]?time)?|level|[单單]位|[变變]量|要素|[时時]效|[层層]次)$/iu
const separate = /(?:^|[_ -])(?:units?|variable|element|lead|level|time|date|timestamp)(?:$|[_ -])|[单單]位|[变變]量|[时時]效/iu

// Require one common measurement context. A site can disambiguate a time,
// but a different unit, variable or lead is not another observation key.
export function verifyTriple(
  text: string, roles: Triple, clocks: string[], calendar: string[], missing: number[], quality?: ColumnQuality,
): TripleResult | 'tripleInvalid' | 'verification' {
  const { fields, cells, records } = table(text)
  // The existing paired trial format has both issue and valid times. They
  // describe one forecast only if their instants establish a common lead.
  const issued = clocks.length === 2 ? clocks.find(name => /^issue[_ -]?time$/iu.test(name)) : undefined
  const time = clocks.length === 2 ? clocks.find(name => /^valid[_ -]?time$/iu.test(name)) : clocks[0]
  if (clocks.length > 1 && (!issued || !time)) return 'tripleInvalid'
  const sites = fields.filter(name => site.test(name))
  const metadata = fields.filter(name => context.test(name))
  if (sites.length > 1 || Object.values(roles).some(name => qualityColumn(name) || metadata.includes(name)) ||
    fields.some(name => !clocks.includes(name) && !metadata.includes(name) && separate.test(name))) return 'tripleInvalid'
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
  const review = reviewBaseline(text, columns, statistics)
  if (!review?.verified) return 'verification'
  return { ...roles, statistics, review }
}
