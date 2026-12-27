import { formatCacheHitRate } from '@/lib/sessionUsageMetrics'
import { MAX_TOOL_BLOCKS, preferTrace, promptTokens, totalTokens, unknownUsage, type InsightEvent, type Usage } from '@/api/insights'
import { type TranslationKey, useTranslation } from '@/i18n'

type TextKey = TranslationKey extends infer All
  ? All extends `research.insights.${infer Name}` ? Name : never
  : never

export function useText() {
  const t = useTranslation()
  return (key: TextKey, params?: Record<string, string | number>) => t(`research.insights.${key}`, params)
}

export function number(value: number | null | undefined, unknown: string) {
  return value == null || !Number.isFinite(value) ? unknown : value.toLocaleString()
}

export function signed(value: number | null, unknown: string) {
  return (value !== null && value > 0 ? '+' : '') + number(value, unknown)
}

export function money(value: number | null, unknown: string) {
  if (value === null) return unknown
  if (value > 0 && value < 0.000001) return '< $0.000001'
  return value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
}

export function hit(read: number | null, prompt: number | null, unknown: string, na: string) {
  if (read === null || prompt === null) return unknown
  return prompt > 0 ? formatCacheHitRate(read / prompt) : na
}

function maximum(a: number | null, b: number | null) {
  return a === null ? b : b === null ? a : Math.max(a, b)
}

function mergeUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return a ?? b
  const usage: Usage = {
    input: maximum(a.input, b.input), output: maximum(a.output, b.output),
    write: maximum(a.write, b.write), read: maximum(a.read, b.read), cost: null,
  }
  // A price belongs to the precise counters the server priced. A later
  // output-only chunk may establish more tokens but not the new price.
  for (const sample of [a, b]) {
    if (sample.input === usage.input && sample.output === usage.output &&
        sample.read === usage.read && sample.write === usage.write && sample.cost !== null) {
      usage.cost = maximum(usage.cost, sample.cost)
    }
  }
  return usage
}

type Advisors = NonNullable<InsightEvent['advisors']>
function mergeAdvisors(a?: Advisors, b?: Advisors) {
  if (!a || !b) return a ?? b
  const merged = [...a]
  for (const [index, entry] of b.entries()) {
    const prior = a[index]
    if (!prior) merged.push(entry)
    else if (prior.model && prior.model === entry.model) {
      merged[index] = { model: entry.model, usage: mergeUsage(prior.usage, entry.usage)! }
    } else merged[index] = { model: null, usage: unknownUsage() }
  }
  return merged
}

type Turn = {
  count: number
  measured: number
  tokens: number | null
  change: number | null
}

// A user-authored or injected follow-up can carry tool results alongside
// its text. Synthetic assistant rows use an a: locator and are not results.
export function isResultRow(row: InsightEvent) {
  return row.kind === 'result' || row.kind === 'user' || (row.kind === 'context' && row.rowId?.startsWith('c:'))
}

// Across a page boundary an assistant can have several partial records. Use
// file order for turns, never timestamp proximity to infer dependencies.
export function mergeEvents(rows: InsightEvent[]) {
  const unique = new Map<string, InsightEvent>()
  for (const row of rows) {
    const prior = unique.get(row.key)
    if (!prior) { unique.set(row.key, row); continue }
    if (row.trace) {
      unique.set(row.key, preferTrace(prior, row))
      continue
    }
    const loc = new Map([...prior.loc, ...row.loc].map(range => [range[0], range]))
    const tools = new Map([...prior.tools, ...row.tools].map(tool => [tool.id, tool]))
    const modelConflict = prior.modelConflict || row.modelConflict ||
      (prior.model && row.model && prior.model !== row.model)
    const advisors = mergeAdvisors(prior.advisors, row.advisors)
    unique.set(row.key, {
      ...prior, offset: Math.min(prior.offset, row.offset), error: prior.error || row.error,
      preview: prior.preview || row.preview, advisors,
      model: modelConflict ? null : prior.model ?? row.model,
      modelConflict: modelConflict ? true : undefined,
      usage: modelConflict ? unknownUsage() : mergeUsage(prior.usage, row.usage),
      tools: [...tools.values()].slice(0, MAX_TOOL_BLOCKS), loc: [...loc.values()].slice(0, 64),
      truncated: prior.truncated || row.truncated || !!modelConflict || !!advisors?.some(a => !a.model) ||
        tools.size > MAX_TOOL_BLOCKS || loc.size > 64,
    })
  }
  type Tool = InsightEvent['tools'][number] & { interrupted?: boolean }
  const ordered = [...unique.values()].sort((a, b) => a.offset - b.offset).map(row => {
    const [single] = row.tools
    if (row.label !== 'tool_interrupted' || (row.kind !== 'result' && row.kind !== 'user') ||
        !row.error || row.tools.length !== 1 || !single?.error) return row
    return { ...row, tools: [{ ...single, interrupted: true }] }
  })
  const calls = new Map<string, Tool | null>()
  const results = new Map<string, Tool | null>()
  for (const row of ordered) {
    const table = row.kind === 'request' ? calls : isResultRow(row) ? results : undefined
    if (table) for (const tool of row.tools) table.set(tool.id, table.has(tool.id) ? null : tool)
  }
  let previous: Usage | null = null
  let prompt: string | null = null
  let turn: Turn | null = null
  let preceding: number | null = null
  return ordered.map(row => {
    // Keep the shared totals for the loaded part of one user turn. A
    // partial first page without a user prompt has no known turn boundary.
    if (row.kind === 'user') {
      preceding = turn && turn.measured === turn.count ? turn.tokens : null
      prompt = row.preview
      turn = { count: 0, measured: 0, tokens: null, change: null }
    }
    if (turn && row.kind === 'request') {
      // Advisor requests contribute to cost and turn usage, never to the
      // main conversation's prompt size or cache delta.
      for (const { usage } of row.advisors ? [row, ...row.advisors] : [row]) {
        turn.count++
        const tokens = usage && totalTokens(usage)
        if (tokens !== null) {
          turn.measured++
          turn.tokens = (turn.tokens ?? 0) + tokens
        }
      }
      turn.change = preceding !== null && turn.count === turn.measured && turn.tokens !== null
        ? turn.tokens - preceding : null
    }
    const usage = row.usage
    const prevPrompt = previous && promptTokens(previous)
    const nextPrompt = usage && promptTokens(usage)
    const promptDelta = prevPrompt === null || nextPrompt === null ? null : nextPrompt - prevPrompt
    const cacheDelta = previous?.read == null || usage?.read == null ? null : usage.read - previous.read
    if (row.kind === 'request') previous = usage
    const toolTargets: string[] = []
    const tools = row.tools.map((tool): Tool => {
      const call = calls.get(tool.id)
      const result = results.get(tool.id)
      if (!call || result === null || (row.kind !== 'request' && !isResultRow(row))) return tool
      toolTargets.push(tool.id)
      if (!result) return tool
      return { ...call, durationMs: result.durationMs, resultBytes: result.resultBytes, error: call.error || result.error,
        ...(result.interrupted && !call.error && { interrupted: true }) }
    })
    // Keep the error bit for accounting. Only replace the badge if no separate failure is present.
    const interrupted = (row.kind !== 'request' || !row.error) && tools.some(tool => tool.interrupted) &&
      tools.every(tool => !tool.error || tool.interrupted)
    return { ...row, error: row.error || tools.some(tool => tool.error), interrupted, tools, toolTargets, promptDelta, cacheDelta, prompt, turn }
  }).reverse()
}
