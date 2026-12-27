import { stat } from 'node:fs/promises'
import { isForkInheritedUsageRecord } from '../../../../utils/usageAccounting.js'
import { readBoundedHistoryPage, type BoundedHistoryEntry } from '../../boundedSessionHistory.js'
import { isProjectionSkipped, projectTrajectoryRows } from '../../trajectoryProjection.js'
import {
  blank, compactSize, eventKey, identifier, isRequest, object, PRICE_SOURCE, readRequest, stableKey, token,
  type Reading, type RecordData,
} from './accounting.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { checkedFile, sourceStamp } from './access.js'
import { projectTraces } from './trace.js'
import { MAX_TOOL_BLOCKS, type EventPage, type InsightEvent } from './wire.js'

export type SessionRead = {
  sessionId: string
  revision: string
  path: string
  signal: AbortSignal
  lineage?: string
  inherited?: Set<string>
  partial?: boolean
}

function bytes(value: unknown) {
  if (value === undefined || value === null) return null
  try {
    return Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value))
  } catch {
    return null
  }
}

export function toolBlocks(entry: RecordData, measureBytes = true) {
  const content = object(entry.message).content
  const tools: InsightEvent['tools'] = []
  let results = 0
  if (Array.isArray(content)) {
    for (const block of content) {
      const item = object(block)
      const call = item.type === 'tool_use' && entry.type === 'assistant'
      if (!call && (item.type !== 'tool_result' || entry.type !== 'user')) continue
      if (!call) results++
      const id = identifier(call ? item.id : item.tool_use_id)
      if (!id) continue
      tools.push({
        id, name: call ? identifier(item.name) : null,
        inputBytes: call && measureBytes ? bytes(item.input) : null,
        resultBytes: !call && measureBytes ? bytes(item.content) : null,
        durationMs: null,
        error: item.is_error === true,
      })
      if (tools.length > MAX_TOOL_BLOCKS) break
    }
  }
  // Match the trajectory's result count, including blocks with a missing ID.
  // A text follow-up does not make a single result into a batch.
  if (results === 1 && tools[0]) tools[0].durationMs = token(entry.durationMs)
  return tools
}

// The trajectory normally emits a row per result plus a user or meta row.
// Keep the original locator, but never let a long result displace the next
// prompt in the preview. A result-only record still uses its tool locator.
function projectionInput(item: BoundedHistoryEntry) {
  const { entry } = item
  const message = object(entry.message)
  if (entry.type !== 'user' || !Array.isArray(message.content)) return item
  const content = message.content.filter(block => object(block).type !== 'tool_result')
  return content.length ? { ...item, entry: { ...entry, message: { ...message, content } } } : item
}

function interruptedShell(entry: RecordData, tools: InsightEvent['tools']) {
  if (entry.type !== 'user' || tools.length !== 1 || !tools[0]?.error) return false
  const data = object(entry.toolUseResult)
  if (data.interrupted !== true || typeof data.stdout !== 'string' || typeof data.stderr !== 'string') return false
  // The shell result belongs to the whole record. A second block with a missing ID is still a batch.
  const content = object(entry.message).content
  return Array.isArray(content) && content.filter(block => object(block).type === 'tool_result').length === 1
}

// A record can contain many tool blocks. Keep them inside its event, with
// separate request/result byte counts. The trajectory locators stay authoritative.
export function projectEvents(entries: BoundedHistoryEntry[], sessionId: string, agentId?: string, inherited?: Set<string>) {
  const result = new Map<string, InsightEvent>()
  const readings = new Map<string, Reading>()
  for (const item of entries) {
    const { entry, byteStart, byteEnd } = item
    if (isProjectionSkipped(entry, !agentId) || isForkInheritedUsageRecord(entry) ||
        (entry.sessionId && entry.sessionId !== sessionId) ||
        (agentId && entry.agentId && entry.agentId !== agentId)) continue
    const request = isRequest(entry)
    const key = eventKey(entry, byteStart, agentId)
    if (inherited?.has(key)) continue
    const existing = result.get(key)
    if (existing && !request) continue
    const row = existing ?? blank(key, byteStart, entry.timestamp)
    const tools = toolBlocks(entry)
    const projected = projectTrajectoryRows([tools.length ? projectionInput(item) : item], { turnBase: null, skipSidechain: !agentId })
    const source = projected.find(part => part.kind !== 'tool') ?? projected[0]
    if (!source) continue
    if (request) {
      const reading = readRequest(entry, readings.get(key))
      if (reading) {
        readings.set(key, reading)
        row.timestamp = reading.timestamp
        row.usage = reading.usage
        row.model = reading.model
        if (reading.modelConflict) row.modelConflict = true
        if (reading.advisors) row.advisors = reading.advisors.map(({ model, usage }) => ({ model, usage }))
        if (reading.truncated) row.truncated = true
      }
      row.kind = 'request'
      row.requestId = identifier(entry.requestId)
      row.attempt = token(entry.attempt)
    } else if (entry.type === 'assistant') row.kind = source.isError ? 'error' : 'context'
    else if (source.kind === 'compact') {
      row.kind = 'compact'
      Object.assign(row, compactSize(entry))
    } else if (source.kind === 'user') row.kind = 'user'
    else if (source.kind === 'tool') row.kind = 'result'
    else if (source.label === 'api_error' || source.label === 'api_retry') {
      row.kind = 'error'
      row.attempt = token(entry.retryAttempt)
    }
    row.rowId = identifier(source.id)
    // Reserve this label for structured results. Never infer cancellation from message text or labels.
    row.label = source.label === 'tool_interrupted' ? null : identifier(source.label)
    if (!row.label && (row.kind === 'result' || row.kind === 'user') && interruptedShell(entry, tools)) {
      row.label = 'tool_interrupted'
    }
    row.error ||= Boolean(source.isError || row.kind === 'error' || tools.some(tool => tool.error))
    // Never use agent IDs inferred from transcript text or expose raw API errors.
    if ((!row.error || source.kind === 'user') && !row.preview) {
      row.preview = (source.resultPreview ?? source.preview).slice(0, 256)
    }
    if (row.loc.length < 64) row.loc.push([byteStart, byteEnd])
    else row.truncated = true
    // The extra block signals a bounded scan even when its ID is a replay.
    if (tools.length > MAX_TOOL_BLOCKS) row.truncated = true
    for (const tool of tools) {
      if (row.tools.some(other => other.id === tool.id)) continue
      if (row.tools.length < MAX_TOOL_BLOCKS) row.tools.push(tool)
      else row.truncated = true
    }
    result.set(key, row)
  }
  return [...result.values()]
}

// Keep raw filesystem identity private. An existing trajectory row id
// verifies the record type and message id, not an in-place replacement.
function snapshot(read: SessionRead, agentId: string | undefined, version: string) {
  const { sessionId, revision } = read
  return { version: 1, sessionId, revision, sourceRevision: stableKey(sessionId, revision, agentId, version, read.lineage) }
}

export async function readSnapshot(read: SessionRead, agentId?: string) {
  const info = await checkedFile(read.path)
  return snapshot(read, agentId, sourceStamp(info))
}

export async function readEvents(read: SessionRead, options: {
  cursor?: string; limit: number; trace?: boolean; agentId?: string; sourceRevision?: string
}): Promise<EventPage> {
  const { sessionId, revision, signal } = read
  const page: EventPage = {
    version: 1, sessionId, revision, priceSource: PRICE_SOURCE, cursor: null, incomplete: false, events: [],
  }
  let path = read.path
  let root: string | undefined
  if (options.trace) {
    const { getTraceStorageDir, isTraceCaptureEnabled, traceCaptureService } = await import('../../traceCaptureService.js')
    signal.throwIfAborted()
    if (!isTraceCaptureEnabled()) return { ...page, trace: 'disabled' }
    const file = await traceCaptureService.getSessionTraceFile(sessionId)
    if (!file) return { ...page, trace: 'missing' }
    root = getTraceStorageDir()
    page.trace = 'available'
    path = file.path
  }
  // Bind the cursor and the separate trajectory read to one file version.
  // The normal history cursor permits appends and only sees mtime. For
  // analytics a mixed snapshot could charge two versions of one request.
  const stamp = sourceStamp(await checkedFile(path, root))
  page.sourceRevision = snapshot(read, options.agentId, stamp).sourceRevision
  if (options.sourceRevision && options.sourceRevision !== page.sourceRevision) throw ApiError.conflict('Reload page')
  const chunk = await readBoundedHistoryPage(path, {
    signal, cursor: options.cursor, limit: options.limit,
    budget: { bytes: 1024 * 1024, rows: 500 },
  })
  signal.throwIfAborted()
  if (sourceStamp(await stat(path, { bigint: true })) !== stamp) throw ApiError.conflict('Reload page')
  page.events = options.trace ? projectTraces(chunk.entries, sessionId)
    : projectEvents(chunk.entries, sessionId, options.agentId, read.inherited)
  page.cursor = chunk.page.nextCursor
  page.incomplete = Boolean(read.partial || chunk.page.contentTruncated || chunk.page.omittedOversizedEntries ||
    page.events.some(row => row.truncated))
  return page
}
