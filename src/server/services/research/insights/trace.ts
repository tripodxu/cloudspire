import { openaiUsageToAnthropic } from '../../../proxy/transform/usage.js'
import type { BoundedHistoryEntry } from '../../boundedSessionHistory.js'
import {
  blank, identifier, object, readRequest, stableKey, token, type Reading, type RecordData,
} from './accounting.js'
import { preferTrace, type InsightEvent } from './wire.js'

// Match the writer's TRACE_PREVIEW_CHARS, including for older, unbounded files.
const PREVIEW_LIMIT = 240_000
const FRAME_LIMIT = 4096
const STREAM_ERRORS = new Set(['error', 'response.failed', 'response.incomplete', 'response.cancelled', 'response.error'])

function parsePayload(text: string): RecordData | null {
  try {
    return object(JSON.parse(text))
  } catch {
    return null
  }
}

// Only use the proxy's mapping for reported buckets. Its defaults and estimates
// from total_tokens are useful at runtime but are not measurements.
function normalize(raw: RecordData, row: InsightEvent): RecordData {
  if (!('prompt_tokens' in raw || 'completion_tokens' in raw || 'input_tokens_details' in raw ||
      'prompt_tokens_details' in raw)) return raw
  const input = token(raw.input_tokens) ?? token(raw.prompt_tokens)
  const output = token(raw.output_tokens) ?? token(raw.completion_tokens)
  const nested = token(object(raw.input_tokens_details).cached_tokens)
    ?? token(object(raw.prompt_tokens_details).cached_tokens)
  const read = token(raw.cache_read_input_tokens)
  const write = token(raw.cache_creation_input_tokens)
  // The runtime caps impossible nested counts. That would wrongly present
  // a 100% measured cache hit. A missing denominator is a different case.
  const nestedRead = !read && nested !== null
  if ((nestedRead && input !== null && nested > input) ||
      (read && nested && read !== nested)) {
    row.error = true
    return { output_tokens: output, cache_creation_input_tokens: write }
  }
  const mapped = openaiUsageToAnthropic({
    input_tokens: token(raw.input_tokens) ?? undefined,
    prompt_tokens: token(raw.prompt_tokens) ?? undefined,
    output_tokens: output ?? undefined,
    total_tokens: token(raw.total_tokens) ?? undefined,
    cache_read_input_tokens: read ?? undefined,
    // A write alone would switch the mapper to exclusive input semantics.
    // Preserve it separately when the only read counter is an inclusive one.
    cache_creation_input_tokens: nestedRead ? undefined : write ?? undefined,
    input_tokens_details: { cached_tokens: nested ?? undefined },
  })
  return {
    input_tokens: input === null ? null : mapped.input_tokens,
    output_tokens: output,
    cache_read_input_tokens: nestedRead ? nested : read,
    cache_creation_input_tokens: write,
  }
}

// The proxy observer sees the upstream protocol before conversion and before
// the body preview is clipped. Never combine these counters with the delivery.
function protocolUsage(metadata: RecordData, row: InsightEvent): RecordData | undefined {
  const summary = object(metadata.protocolTrace)
  if (row.trace?.source !== 'proxy' || summary.version !== 1) return
  const raw = object(summary.usage)
  const end = object(summary.termination)
  const reason = identifier(end.finishReason)
  const failed = !!end.errorType || !!end.errorCode || summary.transport === 'error' ||
    summary.transport === 'cancelled' || summary.delivery === 'error' || summary.delivery === 'cancelled'
  let terminal: boolean
  let usage: RecordData
  switch (summary.protocol) {
    case 'openai_responses':
    case 'openai_chat':
    case 'azure_openai':
      terminal = summary.protocol === 'openai_responses'
        ? end.event === 'response.completed' || end.responseStatus === 'completed'
        : !!reason || end.doneMarker === true
      usage = normalize(raw, row)
      break
    case 'bedrock_converse':
      terminal = !!reason
      usage = {
        input_tokens: raw.inputTokens, output_tokens: raw.outputTokens,
        cache_read_input_tokens: raw.cacheReadInputTokens, cache_creation_input_tokens: raw.cacheWriteInputTokens,
      }
      break
    case 'gemini':
    case 'google_vertex': {
      // Like the Gemini adapter, count thoughts separately from candidates.
      // Only the first upstream request is traced when a continuation follows.
      terminal = !!reason
      const candidates = token(raw.candidatesTokenCount)
      const thoughts = token(raw.thoughtsTokenCount)
      const input = token(raw.promptTokenCount)
      let output: number | null = null
      if (candidates !== null && thoughts !== null) output = token(candidates + thoughts)
      else if (candidates !== null && input !== null && input + candidates === token(raw.totalTokenCount)) output = candidates
      usage = normalize({
        prompt_tokens: input, prompt_tokens_details: { cached_tokens: raw.cachedContentTokenCount },
        completion_tokens: output,
      }, row)
      break
    }
    default: return
  }
  row.trace.measurement = 'upstream'
  const interrupted = (end.event !== undefined && end.event !== 'response.completed') ||
    (end.responseStatus !== undefined && end.responseStatus !== 'completed') ||
    end.incompleteReason !== undefined
  if (failed || interrupted) row.error = true
  const delivered = summary.delivery === undefined || summary.delivery === summary.transport
  const complete = delivered && reason !== 'CONTINUATION' &&
    (summary.transport === 'non_stream' || (summary.transport === 'eof' && terminal))
  if (!complete || failed || interrupted || summary.droppedFrames || summary.malformedFrames) {
    row.truncated = true
    return { ...usage, output_tokens: null }
  }
  return usage
}

function payloadUsage(payload: RecordData, row: InsightEvent): RecordData {
  // Non-streaming proxy captures contain two copies of the same response.
  // Prefer explicit upstream counters (including zero) to converted defaults.
  const upstream = typeof payload.upstream === 'string'
    ? parsePayload(payload.upstream) : object(payload.upstream)
  const raw = object(upstream?.usage)
  if ('input_tokens' in raw || 'prompt_tokens' in raw || 'completion_tokens' in raw ||
      'output_tokens' in raw || 'total_tokens' in raw) {
    if (row.trace) row.trace.measurement = 'upstream'
    return normalize(raw, row)
  }
  const converted = object(payload.anthropic).usage
  if (!converted && row.trace?.source === 'anthropic') row.trace.measurement = 'upstream'
  return normalize(object(converted ?? payload.usage), row)
}

function streamUsage(text: string, row: InsightEvent) {
  let reading: Reading | undefined
  let ended = false
  let chat = false
  let malformed = false
  const frames = text.replace(/\r\n?/g, '\n').split('\n\n', FRAME_LIMIT + 1)
  // As in ProtocolTraceObserver, EOF does not dispatch the unclosed tail.
  if (frames.pop()?.trim() || frames.length === FRAME_LIMIT) row.truncated = true
  for (const frame of frames) {
    if (ended) break
    const lines = frame.split('\n')
    const name = lines.find(line => line.startsWith('event:'))?.slice(6).trim()
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n').trim()
    if (!data) continue
    if (data === '[DONE]') {
      ended = chat
      continue
    }
    const event = parsePayload(data)
    if (!event) {
      malformed = true
      continue
    }
    const type = identifier(event.type) ?? name
    if (event.error || (name && STREAM_ERRORS.has(name)) || (type && STREAM_ERRORS.has(type))) {
      row.error = true
      break
    }
    let raw: RecordData
    if (event.object === 'chat.completion.chunk') chat = true
    if (row.trace && (row.trace.source === 'anthropic' || chat || type === 'response.completed')) {
      row.trace.measurement = 'upstream'
    }
    if (type === 'message_start') {
      // The initial output count is provisional, even if the stream breaks.
      raw = { ...object(object(event.message).usage), output_tokens: null }
    } else if (type === 'message_delta' || event.object === 'chat.completion.chunk') {
      raw = object(event.usage)
    } else if (type === 'response.completed') {
      const response = object(event.response)
      raw = object(response.usage)
      ended = !response.error && (response.status === undefined || response.status === 'completed')
      if (!ended) row.error = true
    } else {
      if (type === 'message_stop') ended = true
      continue
    }
    // Deltas are cumulative. Use the same monotonic merge as transcript blocks.
    reading = readRequest({ message: { model: row.model, usage: normalize(raw, row) } }, reading) ?? reading
    if (type === 'response.completed') break
  }
  if (!ended || malformed) {
    row.truncated = true
    if (reading) return { ...reading.usage, output: null, cost: null }
  }
  return reading?.usage
}

function traceUsage(record: RecordData, body: RecordData, row: InsightEvent) {
  if (record.status === 'pending') return null
  const upstream = protocolUsage(object(record.metadata), row)
  if (upstream) return readRequest({ message: { model: row.model, usage: upstream } })?.usage
  if (body.captureOmitted) return null
  const preview = typeof body.preview === 'string' ? body.preview : ''
  if (preview.length > PREVIEW_LIMIT) row.truncated = true
  const text = preview.slice(0, PREVIEW_LIMIT).trimStart()
  if (text && /^(?:data:|event:|:|id:|retry:)/.test(text)) return streamUsage(text, row)
  let usage: RecordData
  if (text) {
    const payload = parsePayload(text)
    if (!payload) return null
    usage = payloadUsage(payload, row)
  } else {
    // Older materialized records can contain only the precomputed counters.
    const legacy = object(record.usage)
    usage = {
      input_tokens: legacy.inputTokens, output_tokens: legacy.outputTokens,
      cache_read_input_tokens: legacy.cacheReadInputTokens,
      cache_creation_input_tokens: legacy.cacheCreationInputTokens,
    }
  }
  return readRequest({ message: { model: row.model, usage } })?.usage
}

export function projectTraces(entries: BoundedHistoryEntry[], sessionId: string): InsightEvent[] {
  const calls = new Map<string, InsightEvent>()
  for (const { entry, byteStart } of entries) {
    if (entry.type === 'event') continue
    const record = entry.type === 'call' ? object(entry.record) : entry
    const id = identifier(record.id)
    const source = record.source
    if (!id || record.sessionId !== sessionId || (source !== 'proxy' && source !== 'anthropic')) continue
    const status = record.status
    const existing = calls.get(id)
    if (existing && existing.trace?.status !== 'pending' && status === 'pending') continue
    const response = object(record.response)
    const headers = object(response.headers)
    const request = object(object(record.request).body)
    const body = object(response.body)
    const row = blank(stableKey('trace', id), byteStart, record.startedAt)
    row.kind = 'trace'
    row.label = identifier(record.querySource)
    const ids = new Set(Object.keys(headers).filter(name => /^(?:(?:x-)?request-id|x-amzn-requestid)$/i.test(name))
      .map(name => identifier(headers[name])))
    const requestId = ids.size === 1 ? ids.values().next().value : null
    row.requestId = requestId && /^[A-Za-z0-9._:-]+$/.test(requestId) ? requestId : null
    row.model = identifier(record.model)
    const interrupted = status === 'error' || object(record.metadata).aborted === true
    row.error = interrupted
    row.truncated = interrupted || Boolean(body.truncated || body.captureOmitted || request.truncated || request.captureOmitted)
    row.trace = {
      id, agentId: identifier(record.agentId), source, measurement: 'normalized',
      status: status === 'pending' || status === 'ok' || status === 'error' ? status : 'unknown',
      bytes: status === 'pending' || request.captureOmitted ? null : token(request.bytes),
      durationMs: token(record.durationMs),
    }
    const usage = traceUsage(record, body, row)
    if (usage && interrupted) {
      usage.output = null
      usage.cost = null
    }
    if (usage && Object.values(usage).some(value => value !== null)) row.usage = usage
    calls.set(id, existing ? preferTrace(existing, row) : row)
  }
  return [...calls.values()]
}
