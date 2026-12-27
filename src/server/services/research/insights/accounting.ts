import { hash } from 'node:crypto'
import {
  estimateCostUSD, isBillableUsageRecord, usageRecordKey,
} from '../../../../utils/usageAccounting.js'
import { MAX_ADVISORS, promptTokens, totalTokens, unknownUsage, type InsightEvent, type Totals, type Usage } from './wire.js'

// The rate table and the model → tier mapping are from the same release as the app.
export const PRICE_SOURCE = 'USD · modelCost.ts + usageAccounting.ts @ 137d22a'

export type RecordData = Record<string, unknown>
export function object(value: unknown): RecordData {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : {}
}

export function token(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function identifier(value: unknown) {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 && !/[\u0000-\u001f]/.test(value) ? value : null
}

export function timestamp(value: unknown) {
  if (typeof value !== 'string' || value.length > 64 || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function stableKey(...parts: unknown[]) {
  return hash('sha256', JSON.stringify(parts), 'hex')
}

export function blank(key: string, offset: number, time: unknown): InsightEvent {
  return {
    key, offset, timestamp: timestamp(time), kind: 'context', rowId: null, loc: [],
    label: null, preview: '', model: null, requestId: null, attempt: null, usage: null,
    tools: [], before: null, after: null, error: false, truncated: false, trace: null,
  }
}

// Keep the same sentinel as LocalIndex's transcript reducer. Importing
// utils/messages here would pull the interactive CLI into the read API.
export function isRequest(entry: RecordData) {
  return entry.type === 'assistant' && object(entry.message).model !== '<synthetic>'
}

export function requestKey(entry: RecordData, offset: number, agentId?: string) {
  const messageId = object(entry.message).id
  const requestId = identifier(entry.requestId)
  const key = usageRecordKey({ messageId: identifier(messageId), requestId })
  return stableKey('request', key ?? requestId ?? identifier(entry.uuid) ?? [agentId, offset], token(entry.attempt))
}

export function eventKey(entry: RecordData, offset: number, agentId?: string) {
  return isRequest(entry) ? requestKey(entry, offset, agentId) :
    stableKey(entry.type, identifier(entry.uuid) ?? [agentId, offset])
}

export function larger(a: number | null, b: number | null) {
  return a === null ? b : b === null ? a : Math.max(a, b)
}

function cacheWrites(raw: RecordData) {
  const total = token(raw.cache_creation_input_tokens)
  if (!raw.cache_creation) return total
  const creation = object(raw.cache_creation)
  const short = token(creation.ephemeral_5m_input_tokens)
  const long = token(creation.ephemeral_1h_input_tokens)
  // A normalized record may have a padded top-level zero alongside the
  // actual TTL counters (or padded details next to an explicit total).
  if (short !== null && long !== null && (short || long)) return token(short + long)
  if (short || long) return total || null
  return total ?? (short === 0 && long === 0 ? 0 : null)
}

export type Reading = {
  model: string | null
  timestamp: string | null
  speed?: string
  webSearch?: number
  usage: Usage
  modelConflict?: true
  advisor?: boolean
  advisors?: Reading[]
  truncated?: boolean
}

// This is the normalized transcript boundary. The proxy has already deducted
// OpenAI's nested cache reads. Never add the 5m/1h details to the write total.
export function readRequest(entry: RecordData, previous?: Reading): Reading | null {
  const message = object(entry.message)
  if (!isBillableUsageRecord({
    version: entry.version, sessionId: entry.sessionId, requestId: entry.requestId,
    messageId: message.id, forkedFrom: entry.forkedFrom,
  })) return null
  const raw = object(message.usage)
  const reported = identifier(message.model)
  // Never price a replay with another model's counters. A later repeat
  // cannot disambiguate two conflicting records for the same identity.
  const conflict = previous?.modelConflict || (reported && previous?.model && reported !== previous.model)
  const model = conflict ? null : reported ?? previous?.model ?? null
  const speed = identifier(raw.speed) ?? previous?.speed
  const webSearch = larger(token(object(raw.server_tool_use).web_search_requests), previous?.webSearch ?? null)
  const input = token(raw.input_tokens)
  const read = token(raw.cache_read_input_tokens)
  const write = cacheWrites(raw)
  // The CLI writes stop_reason: null while streaming. Its initial output
  // is provisional. Legacy records can omit stop_reason entirely.
  const output = message.stop_reason === null ? null : token(raw.output_tokens)
  // An empty usage object, or the all-zero placeholder emitted before
  // message_stop, cannot establish even a single measured bucket.
  const hasPrompt = Boolean(input || read || write)
  const usage: Usage = conflict ? unknownUsage() : {
    input: larger(hasPrompt ? input : null, previous?.usage.input ?? null),
    read: larger(hasPrompt ? read : null, previous?.usage.read ?? null),
    write: larger(hasPrompt ? write : null, previous?.usage.write ?? null),
    output: larger(hasPrompt || output ? output : null, previous?.usage.output ?? null),
    cost: null,
  }
  if (model && usage.input !== null && usage.read !== null && usage.write !== null &&
      usage.output !== null && totalTokens(usage) !== null) {
    usage.cost = estimateCostUSD(model, {
      inputTokens: usage.input, outputTokens: usage.output,
      cacheReadInputTokens: usage.read, cacheCreationInputTokens: usage.write,
      webSearchRequests: webSearch ?? undefined,
    }, speed)
  }
  const time = timestamp(entry.timestamp)
  const reading: Reading = { model, speed, webSearch: webSearch ?? undefined, usage,
    timestamp: previous?.timestamp && (!time || previous.timestamp < time) ? previous.timestamp : time }
  if (conflict) { reading.modelConflict = true; reading.truncated = true }
  if (previous?.advisors) reading.advisors = previous.advisors
  if (previous?.truncated) reading.truncated = true
  // Same ordinal within a reply as LocalIndex.accumulateAdvisorUsage. An
  // ordinary "message" iteration is already in the main counters. Only
  // transcript records enter here, never raw trace or nested iterations.
  if (entry.type === 'assistant' && Array.isArray(raw.iterations)) {
    let index = 0
    for (const iteration of raw.iterations) {
      const record = object(iteration)
      if (record.type !== 'advisor_message') continue
      const name = identifier(record.model)
      if (index >= MAX_ADVISORS) { reading.truncated = true; break }
      if (index === 0) reading.advisors = [...(previous?.advisors ?? [])]
      const prior = previous?.advisors?.[index]
      const advisor = name && readRequest({ timestamp: reading.timestamp, message: { model: name, usage: record } }, prior)
      if (!advisor || advisor.truncated) reading.truncated = true
      reading.advisors![index] = advisor ? { ...advisor, advisor: true } : {
        model: null, modelConflict: true, advisor: true, timestamp: reading.timestamp, usage: unknownUsage(),
      }
      index++
    }
  }
  return reading
}

export function compactSize(entry: RecordData) {
  const meta = object(entry.compactMetadata ?? entry.microcompactMetadata)
  const before = token(meta.preTokens) || null
  const saved = token(meta.tokensSaved)
  // postCompactTokenCount describes a model call. Only an explicit window or
  // the recorded microcompaction saving can establish the after value.
  const after = token(meta.truePostCompactTokenCount) ||
    (before !== null && saved !== null && saved <= before ? before - saved : null)
  return { before, after }
}

export function emptyTotals(): Totals {
  return { requests: 0, measured: 0, priced: 0, tokens: null, cacheRead: null, prompt: null, cost: null, saved: null }
}

export function addUsage(totals: Totals, usage: Usage, advisor = false) {
  totals.requests++
  if (advisor) totals.advisors = (totals.advisors ?? 0) + 1
  const tokens = totalTokens(usage)
  if (tokens !== null) {
    totals.measured++
    totals.tokens = (totals.tokens ?? 0) + tokens
    const breakdown = totals.breakdown ??= { input: 0, output: 0, read: 0, write: 0 }
    breakdown.input += usage.input!
    breakdown.output += usage.output!
    breakdown.read += usage.read!
    breakdown.write += usage.write!
  }
  const prompt = promptTokens(usage)
  if (prompt !== null && usage.read !== null) {
    totals.prompt = (totals.prompt ?? 0) + prompt
    totals.cacheRead = (totals.cacheRead ?? 0) + usage.read
  }
  if (usage.cost !== null) {
    totals.priced++
    totals.cost = (totals.cost ?? 0) + usage.cost
  }
}

// Combine already deduplicated readings without converting every unknown
// to zero. Used by calendar, project and model totals alike.
export function mergeTotals(target: Totals, source: Totals) {
  target.requests += source.requests
  target.measured += source.measured
  target.priced += source.priced
  if (source.advisors) target.advisors = (target.advisors ?? 0) + source.advisors
  for (const field of ['tokens', 'cacheRead', 'prompt', 'cost', 'saved'] as const) {
    if (source[field] !== null) target[field] = (target[field] ?? 0) + source[field]
  }
  if (source.breakdown) {
    const breakdown = target.breakdown ??= { input: 0, output: 0, read: 0, write: 0 }
    for (const field of ['input', 'output', 'read', 'write'] as const) breakdown[field] += source.breakdown[field]
  }
}

export function addSaving(totals: Totals, before: number | null, after: number | null) {
  if (before !== null && after !== null && before >= after) totals.saved = (totals.saved ?? 0) + before - after
}
