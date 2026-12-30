import type { PointOperation } from '../../../../../src/tools/ResearchStudyTool/series'
import { exactStamp } from './tableScope'

// A whole expression must match. Never evaluate user input or infer an
// operation, argument order or east/north roles from the column names.
const field = String.raw`([\p{L}_][\p{L}\p{N}_]{0,127}?)`
const joint = field + String.raw`\s*(?:和|[与與]|及|,|\band\b)\s*` + field
const binary = (operator: string) => new RegExp('^' + field + '\\s*(?:' + operator + ')\\s*' + field + '$', 'u')
const phrase = (text: string) => new RegExp('^(?:' + text + ')$', 'u')
const forms: [PointOperation, RegExp][] = [
  ['difference', binary(String.raw`[减減]去?|−|\s-\s|\bminus\b`)],
  ['ratio', binary(String.raw`除以|÷|\bdivided by\b`)],
  ['ratio', phrase('ratio of ' + field + ' to ' + field)],
  ['sum', binary(String.raw`加上?|\+|\bplus\b`)],
  ['product', binary(String.raw`乘以?|×|\*|\b(?:times|multiplied by)\b`)],
  ['sum', phrase('sum of ' + joint)],
  ['product', phrase('product of ' + joint)],
  ['magnitude', phrase('(?:vector )?(?:magnitude|norm) of ' + joint)],
  ['sum', phrase(joint + '\\s*(?:的和|之和)')],
  ['product', phrase(joint + '\\s*(?:的乘?|之)[积積]')],
  ['magnitude', phrase(joint + '\\s*的?(?:向量)?模[长長]')],
]
const components = String.raw`[东東]向(?:分量)?\s*` + field + String.raw`\s*(?:和|[与與]|及|,)\s*北向(?:分量)?\s*` + field
const vector = ' (?:of|for) eastward (?:component )?' + field + ' and northward (?:component )?' + field
forms.push(
  ['directionTo', phrase(components + '\\s*的?去向方位角')],
  ['directionFrom', phrase(components + '\\s*的?[来來]向方位角')],
  ['directionTo', phrase('direction of travel' + vector)],
  ['directionFrom', phrase('direction of origin' + vector)],
)

function wording(part: string) {
  return part.trim().replace(/^[,\s]+|[,\s。.?？!！]+$/gu, '')
    .replace(/(?:是多少|等[于於]多少)$/u, '')
    .replace(/^(?:[请請]|please\s+)?(?:[计計]算|求|(?:calculate|compute|what is|find)\s+)?(?:the\s+)?/u, '').trim()
}

// Input has already been normalized with the same folding as the table
// parser. Keep the source spelling of each uniquely resolved field.
export function exactPoint(question: string, names: string[]) {
  const stamp = exactStamp.exec(question)
  if (!stamp) return
  const before = wording(question.slice(0, stamp.index).trim().replace(/(?:在|\bat)$/u, ''))
  const after = wording(question.slice(stamp.index + stamp[0].length).trim().replace(/^(?:[时時](?:刻)?的?|的)/u, ''))
  if (!!before === !!after) return
  const expression = before || after
  const fields = new Map(names.map(name => [name.normalize('NFKC').toLowerCase(), name]))
  if (fields.size !== names.length) return
  for (const [operation, form] of forms) {
    const match = form.exec(expression)
    if (!match) continue
    const value = fields.get(match[1]!)
    const column = fields.get(match[2]!)
    if (!value || !column || value === column) return
    return { value, at: stamp[0].toUpperCase(), combine: { column, operation } }
  }
}
