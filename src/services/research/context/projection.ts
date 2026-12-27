import { roughContextTokenCountEstimation as estimate } from '../../tokenEstimation.js'
import { type ContextHistory, type Exchange, type HistoryRow, hasMedia, left, parts, rowIdentity } from './history.js'
import type { Ledger } from './ledger.js'

export type WindowBudget = {
  model: string
  window: number
  output: number
}

export function changeFor(group: Exchange, summarize: boolean) {
  // User prompts always survive verbatim, even in an explicitly archived turn.
  const original = group.rows.slice(1).map(row => row.message?.content)
  const answer = group.rows.findLast(row => row.type === 'assistant' && parts(row).some(b => b.type === 'text'))
  const extract = answer && parts(answer).findLast(b => b.type === 'text')?.text
  const proposedText = summarize && extract
    ? '[Excerpt ' + group.key.slice(0, 12) + '] ' + left(extract, 256)
    : undefined
  const delta = (proposedText ? estimate(JSON.stringify([{ type: 'text', text: proposedText }])) : 0)
    - estimate(JSON.stringify(original))
  return { proposedText, delta, answer }
}

export type Projection = {
  messages: HistoryRow[]
  summaryTokens: number
  deltaTokens: number
  folded: Exchange[]
  media: boolean
}

// Use the same eligibility rules for the cheap preflight and for rendering.
// In particular, an explicit mark can lie outside the automatic suffix.
export function* foldCandidates(
  history: ContextHistory, ledger: Ledger, automatic: boolean, requested?: ReadonlySet<string>,
) {
  if (history.groups.length < 4) return
  for (const [key, mark] of Object.entries(ledger.marks)) {
    if (mark.kind !== 'archived' && mark.kind !== 'summary') continue
    const group = history.group(key)
    if (group && history.canFold(group)) yield group
  }
  if (!automatic) return
  const plain: Exchange[] = []
  const relevant: Exchange[] = []
  for (let i = Math.max(1, history.groups.length - 256); i < history.groups.length - 2; i++) {
    const group = history.groups[i]!
    if (group.bytes < 1024 || ledger.marks[group.key] || !history.canFold(group)) continue
    if (requested?.has(group.key)) relevant.push(group)
    else if (group.pairs.size) yield group
    else plain.push(group)
  }
  yield* plain
  // A tight window can still require this last resort. Explicit marks above
  // always take precedence over automatic choices.
  yield* relevant
}

export function projectHistory(
  messages: HistoryRow[],
  history: ContextHistory,
  ledger: Ledger,
  pressure: number,
): Projection {
  const initial: Projection = { messages, summaryTokens: 0, deltaTokens: 0, folded: [], media: hasMedia(messages) }
  if (initial.media || !messages.length || (pressure <= 0 && !Object.keys(ledger.marks).length)) return initial
  const byId = new Map(messages.map((m, i) => [m.uuid, i]))
  if (byId.size !== messages.length) return initial
  const replacements = new Map<number, HistoryRow | null>()
  const result = { ...initial }
  // Favor stable, user-approved spans. Pressure choices consider whole older
  // exchanges, with large tool output first and a hard cap on per-call work.
  let automaticCount = 0
  const requested = pressure > 0 ? history.requestedAnswers(messages, byId) : undefined
  for (const group of foldCandidates(history, ledger, pressure > 0, requested)) {
    const kind = ledger.marks[group.key]?.kind
    if (!kind && (automaticCount >= 32 || pressure + result.deltaTokens <= 0)) break
    const index = byId.get(group.rows[0]!.uuid)
    if (index === undefined || index + group.rows.length >= messages.length) continue
    if (!group.signatures.every((sig, n) => rowIdentity(messages[index + n]!) === sig)) continue
    const { proposedText, answer, delta } = changeFor(group, kind !== 'archived')
    if (delta >= 0 || (!kind && delta > -128)) continue
    for (let i = 1; i < group.rows.length; i++) {
      const row = messages[index + i]!
      const replace = proposedText && row.uuid === answer?.uuid
        ? { ...row, message: { ...row.message, content: [{ type: 'text', text: proposedText }] } }
        : null
      replacements.set(index + i, replace)
    }
    if (!kind) automaticCount++
    result.folded.push(group)
    result.deltaTokens += delta
    if (proposedText) result.summaryTokens += estimate(JSON.stringify([{ type: 'text', text: proposedText }]))
  }
  if (replacements.size) result.messages = messages.flatMap((row, i) =>
    replacements.has(i) ? replacements.get(i) ?? [] : row,
  )
  return result
}
