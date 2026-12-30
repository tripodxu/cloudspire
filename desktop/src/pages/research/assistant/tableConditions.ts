import { columnSpec, type ColumnQuality } from '../../../../../src/tools/ResearchStudyTool/columns'
import { exactStamp, requestsPoint, requestsQuality, requestsTimeChange } from './tableScope'

// Only an explicit declaration can set a row rule. Case, width and leading
// zeros are significant in the data. Parse this before folding the question.
export type QualitySelection = ColumnQuality | 'unresolved'
type Conditions = { question: string, quality?: ColumnQuality, change?: string, issue?: 'quality' | 'timeChange' }
const clear = /^(?:[请請]|please\s+)?(?:(?:清除|取消|重置)(?:[质質]量|[质質]控)(?:[筛篩][选選]|[过過][滤濾])|(?:clear|reset) (?:the )?(?:quality|qc) filter)$/iu
const rule = /^(?:[请請]|please\s+)?(?:[只仅僅](?:保留|接受|[选選]|取|看)|(?:keep|include|accept)(?: only)?\s+)?\s*([\p{L}\p{N}_.-]{1,128}?)\s*(?:[为為是=：:]|\b(?:is|equals?)\b)\s*(.+)$/iu
const code = /^[\p{L}\p{M}\p{N}_.+-]{1,64}$/u

const unquote = (value: string) => value.replace(/^(["'])(.+)\1$/u, '$2')

// Keep comma-separated flag codes together. A comma before the next
// instruction still separates it from the rule, as does a line break.
function* clauses(text: string) {
  for (const part of text.split(/[，。；;！？!?\n]/u)) {
    const fields = part.split(/(?<!\d),|,(?!\s*[+-]?\d)|,(?=\s*\d{4}-\d\d-\d\dT)/iu)
    for (let i = 0; i < fields.length; i++) {
      let clause = fields[i]!.trim()
      if (requestsQuality(clause) && rule.test(clause)) {
        while (i + 1 < fields.length && code.test(unquote(fields[i + 1]!.trim()))) {
          clause += ',' + fields[++i]!.trim()
        }
      }
      if (clause) yield clause
    }
  }
}

export function tableConditions(
  text: string, names: string[], previous?: QualitySelection,
): Conditions {
  const endpoints = requestsTimeChange(text) && !requestsPoint(text)
  if (!requestsQuality(text) && !endpoints && previous !== 'unresolved') {
    return { question: text, quality: previous }
  }
  const rest: string[] = []
  let assigned = false
  let quality = previous
  let change: string | undefined
  let multipleChanges = false
  const bad: Conditions = { question: '', issue: 'quality' }
  for (const clause of clauses(text)) {
    if (requestsQuality(clause)) {
      if (assigned) return bad
      assigned = true
      if (clear.test(clause)) {
        quality = undefined
        continue
      }
      const match = rule.exec(clause)
      if (!match) return bad
      const fields = names.filter(name => name.toLowerCase() === match[1]!.toLowerCase())
      if (fields.length !== 1) return bad
      const allow = match[2]!.trim().split(/\s*(?:、|,|或(?:者)?|\bor\b)\s*/iu).map(unquote)
      if (allow.some(value => !code.test(value))) return bad
      const parsed = columnSpec.shape.quality.safeParse({ column: fields[0], allow })
      if (!parsed.success || !parsed.data) return bad
      quality = parsed.data
    } else if (endpoints && requestsTimeChange(clause)) {
      if (change) multipleChanges = true
      change = clause
    } else rest.push(clause)
  }
  if (quality === 'unresolved' || (!assigned && requestsQuality(text))) return bad
  if (multipleChanges || (!change && endpoints)) return { question: '', quality, issue: 'timeChange' }
  return { question: rest.join('，'), quality, change }
}

// Endpoint labels are not a sampling cadence. Require two absolute instants
// and one named value, never treating an arbitrary range as a filter.
const stamp = exactStamp.source
const changePattern = new RegExp(
  '^(?:[请請]|please\\s+)?(?:比[较較]|[计計]算|看|求|(?:calculate\\s+)?(?:the\\s+)?(?:change|difference) in\\s+)?\\s*' +
  '(.+?)\\s*(?:[从從]|\\bfrom\\b)\\s*(' + stamp + ')\\s*(?:到|至|\\bto\\b)\\s*(' + stamp + ')' +
  '\\s*(?:的?(?:[变變]化量?|差值|增幅|降幅|[变變]了多少))?[.]?$', 'iu',
)

export function exactChange(text: string, names: string[]) {
  const match = changePattern.exec(text.trim())
  if (!match) return
  const fields = names.filter(name => name.toLowerCase() === match[1]!.trim().toLowerCase())
  if (fields.length !== 1) return
  return { value: fields[0]!, from: match[2]!.toUpperCase(), to: match[3]!.toUpperCase() }
}
