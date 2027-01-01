import { normalized, terms } from './artifacts.js'
import type { Quote } from './contracts.js'

// The general report also compares qualitative trends. A reviewed tree
// conclusion needs a narrower test: one unambiguous change, the same metric,
// scope, units and amount, and no unaccounted qualification or negation.
const upward = /\b(?:rise|rises|rose|risen|rising|grew|grow(?:s|ing|n|th)?|increas(?:e[ds]?|ing)|gain(?:s|ed|ing)?|rais(?:e[ds]?|ing))\b|上升|升高|上[涨漲]|增[长長]|增加|提升|提高/u
const downward = /\b(?:fall(?:s|ing|en)?|fell|drop(?:s|ped|ping)?|declin(?:e[ds]?|ing)|decreas(?:e[ds]?|ing)|reduc(?:e[ds]?|ing|tion))\b|下降|降低|下跌|下滑|[减減]少/u
const movement = new RegExp('(?<up>' + upward.source + ')|' + downward.source, 'giu')
const directDenial = /(?:\b(?:no|not|never|failed to|fails to|cannot|(?:did|does|do|was|were|has|have|had)n['’]t)|[并並从從]?(?:[没沒]有?|未能|未曾|未|不))\s*$/iu
const qualified = /\b(?:not|never|no|without|unlikely|insufficient|uncertain|if|unless|might|may|could|would|should|expected|forecast|predicted|hypothetical|possibly)\b|n['’]t\b|不|未|没|沒|[无無]|若|如果|可能|或许|或許|[预預][测測期]|假[设設]/iu
const attribution = /^(?:(?:a |an |the )?(?:second|separate|independent|another) (?:survey|study|report) (?:found|showed|reported|observed) (?:that )?|(?:另(?:一[项項份])?|第二[项項份]|[独獨]立)(?:[调調]查|研究|[报報]告)(?:[发發][现現]|表明|[显顯]示))/iu
const number = /[+\-−]?\d+(?:[.,]\d+)?(?:[eE][+\-]?\d+)?/u
const unit = /(?:%|％|°[CF]|℃|[μµA-Za-z]+(?:\/[μµA-Za-z]+)?\b)/u
const measure = new RegExp(number.source + '(?:\\s*' + unit.source + ')?', 'gu')
type Change = 'up' | 'down' | 'not-up' | 'not-down'

export function observation(quote: string) {
  const text = quote.normalize('NFC').trim().replace(attribution, '')
  const [change, extra] = text.matchAll(movement)
  if (!change || extra) return
  const before = text.slice(0, change.index)
  const denial = directDenial.exec(before)
  const after = text.slice(change.index + change[0].length)
  const subject = before.slice(0, denial?.index ?? before.length) + ' ' + after
  if (qualified.test(subject)) return
  const up = !!change.groups?.up
  const direction: Change = up ? denial ? 'not-up' : 'up' : denial ? 'not-down' : 'down'
  // Keep the case and sign of each measurement and the order of topic
  // words. A common number cannot substitute for a matching sample or split.
  const amounts = Array.from(subject.matchAll(measure), m => m[0].replace(/\s+/gu, ''))
  const scope = subject.replace(measure, ' ')
  const words = terms(scope)
  if (!amounts.length || words.length < 2) return
  // The search tokenizer omits single Han characters and English articles.
  // Preserve region identifiers and split labels that would otherwise vanish.
  const labels = scope.match(/\b[A-Z]\b|[\p{Script=Han}]/gu)?.filter(ch => ch !== '了') ?? []
  const relation = /^\s*(to|from)\b/iu.exec(after)?.[1]?.toLowerCase()
  const scale = amounts.length === 1 && amounts[0]!.replace(number, '')
  const key = JSON.stringify([words, labels, relation, scale || amounts])
  // Retain the unabridged scope on both sides of the predicate. Search
  // tokens omit prepositions, repeated labels and case-sensitive units.
  const frame = [before.slice(0, denial?.index ?? before.length), after]
    .map(part => part.trim().replace(/\s+/gu, ' ').replace(/[.。]$/u, '')).join('\n')
  return { key, direction, negated: !!denial, values: JSON.stringify(amounts), frame }
}

type Observation = ReturnType<typeof observation>

// A rise of 3% opposes a fall of 5% in the same population. Denial of a
// particular magnitude only challenges a claim about that same magnitude.
export function comparable(a: Observation, b: Observation) {
  return !a || !b || a.key === b.key && (!a.negated && !b.negated || a.values === b.values)
}

// Independent agreement on a counterexample alone says nothing about an
// unrelated hypothesis. Require the same measured proposition with an
// opposing direction. Broader or unparseable claims stay unverified.
export function refutes(hypothesis: string, counterexample: string) {
  const prediction = observation(hypothesis)
  const result = observation(counterexample)
  if (!prediction || !result || result.negated || prediction.frame !== result.frame) return false
  return prediction.negated ? prediction.direction === 'not-' + result.direction : prediction.direction !== result.direction
}

export function corroborates(a: Quote, b: Quote, originOf: (row: Quote) => string) {
  if (a.overview || b.overview) return false
  // The fallback material.N identifies an upload slot, not an independent study.
  const identified = (row: Quote) => row.ref.kind !== 'artifact' || row.upstream !== row.ref.sourceId
  if (!identified(a) || !identified(b) || normalized(a.upstream) === normalized(b.upstream)) return false
  if (originOf(a) === originOf(b)) return false
  const mirror = (text: string) => normalized(text).replace(/[\p{P}\s]+/gu, '')
  if (mirror(a.quote) === mirror(b.quote)) return false
  const primary = observation(a.quote)
  const other = observation(b.quote)
  return !!primary && primary.key === other?.key && primary.values === other.values && primary.direction === other.direction &&
    (primary.direction === 'up' || primary.direction === 'down')
}
