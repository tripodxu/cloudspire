import { stat } from 'node:fs/promises'
import { isForkInheritedUsageRecord } from '../../../../utils/usageAccounting.js'
import { streamBoundedHistory, withHistoryReadBudget } from '../../boundedSessionHistory.js'
import { isProjectionSkipped, isRealUserPrompt } from '../../trajectoryProjection.js'
import { checkedFile, sourceStamp } from './access.js'
import {
  addSaving, addUsage, compactSize, emptyTotals, eventKey, identifier, isRequest, object, readRequest,
  timestamp, type Reading,
} from './accounting.js'
import { toolBlocks, type SessionRead } from './timeline.js'
import { MAX_TOOL_BLOCKS, type InsightEvent } from './wire.js'

export type Budget = { bytes: number; rows: number; children: number }
export function scanBudget(): Budget {
  return { bytes: 32 * 1024 * 1024, rows: 50_000, children: 64 }
}

type Handoff = InsightEvent['tools'][number] & {
  status?: string | null
  agentId?: string | null
  callKey?: string
  resultKey?: string
  ambiguous?: boolean
}

export async function sampleSession(
  read: SessionRead, budget: Budget, agentId?: string, includeTools = false,
) {
  const { path, sessionId, signal } = read
  const info = await checkedFile(path)
  const endOffset = Number(info.size)
  const startOffset = Math.max(0, endOffset - Math.min(2 * 1024 * 1024, budget.bytes))
  budget.bytes -= endOffset - startOffset
  const requests = new Map<string, Reading>()
  const compacts = new Map<string, { before: number | null; after: number | null; timestamp: string | null }>()
  const tools = new Map<string, Handoff>()
  const counts = new Map<string, { timestamp: string | null; tools: number }>()
  const seen = new Set<string>()
  const seenTools = new Set<string>()
  const keys = new Set<string>()
  const limit = new Error('Sample limit')
  let incomplete = startOffset > 0
  let latestRequest: string | undefined
  let lastStop: string | null = null
  let failed = false
  let resumed = false
  try {
    const scanned = await withHistoryReadBudget(signal, () => streamBoundedHistory(path, (entry, complete, offset) => {
      if (--budget.rows < 0) throw limit
      if (!complete || (startOffset > 0 && startOffset === offset)) { incomplete = true; return }
      if (isProjectionSkipped(entry, !agentId) || isForkInheritedUsageRecord(entry) ||
          (entry.sessionId && entry.sessionId !== sessionId) ||
          (agentId && entry.agentId && entry.agentId !== agentId)) return
      const key = eventKey(entry, offset, agentId)
      if (read.inherited?.has(key)) return
      keys.add(key)
      const id = identifier(entry.uuid) ?? '@' + offset
      if (entry.type === 'system' && (entry.subtype === 'compact_boundary' || entry.subtype === 'microcompact_boundary')) {
        compacts.set(id, { ...compactSize(entry), timestamp: timestamp(entry.timestamp) })
      }
      const request = isRequest(entry)
      if (request) {
        const prior = requests.get(key)
        const reading = readRequest(entry, prior)
        if (reading) {
          requests.set(key, reading)
          if (reading.truncated) incomplete = true
          if (reading.advisors) for (const [index, advisor] of reading.advisors.entries()) {
            const nested = key + ':advisor:' + index
            if (!requests.has(nested) && --budget.rows < 0) throw limit
            requests.set(nested, advisor)
          }
        } else incomplete = true
        // Earlier blocks may replay after the final message. They can fill
        // gaps in usage but cannot change which request owns the state.
        if (!prior || latestRequest === key) {
          if (latestRequest !== key) { latestRequest = key; lastStop = null; failed = false }
          lastStop = identifier(object(entry.message).stop_reason) ?? lastStop
          failed ||= Boolean(entry.isApiErrorMessage || entry.error)
        }
      }
      if (seen.has(id)) return
      seen.add(id)
      const prompt = isRealUserPrompt(entry)
      const synthetic = entry.type === 'assistant' && !request
      if (prompt || (synthetic && entry.isApiErrorMessage === true)) {
        // On resume the sidecar retains the spawning tool ID. Only a
        // prompt after an earlier response supersedes that launch status.
        if (prompt && (latestRequest !== undefined || failed)) resumed = true
        latestRequest = undefined
        lastStop = null
        failed = !prompt
      }
      // Synthetic failure messages carry state, never a billable launch.
      if (synthetic) return
      const blocks = toolBlocks(entry, includeTools)
      if (blocks.length > MAX_TOOL_BLOCKS) incomplete = true
      if (request || prompt) {
        const count = counts.get(key) ?? { timestamp: null, tools: 0 }
        count.timestamp = requests.get(key)?.timestamp ?? count.timestamp ?? timestamp(entry.timestamp)
        for (const block of blocks.slice(0, MAX_TOOL_BLOCKS)) {
          const callKey = key + '/' + block.id
          if (block.name && !seenTools.has(callKey)) {
            if (seenTools.size >= 8192) { incomplete = true; break }
            seenTools.add(callKey)
            count.tools++
          }
        }
        counts.set(key, count)
      }
      if (!includeTools || blocks.length === 0) return
      // A top-level result cannot describe each item in a batched response.
      let result: Record<string, unknown> = {}
      if (entry.type === 'user' && blocks.length === 1 && entry.toolUseResult) {
        // toolBlocks skips missing IDs, so verify the raw batch as well.
        const content = object(entry.message).content
        if (Array.isArray(content) && content.some(item => {
          const block = object(item)
          return block.type === 'tool_result' && !identifier(block.tool_use_id)
        })) incomplete = true
        else result = object(entry.toolUseResult)
      }
      const batch = new Set<string>()
      for (const block of blocks.slice(0, MAX_TOOL_BLOCKS)) {
        if (tools.size >= 2048 && !tools.has(block.id)) { incomplete = true; continue }
        const old = tools.get(block.id)
        const call = entry.type === 'assistant'
        const previous = call ? old?.callKey : old?.resultKey
        const changedTool = call && old?.name && block.name && old.name !== block.name
        if (old && previous && (previous !== key || changedTool || batch.has(block.id))) {
          old.ambiguous = true
          incomplete = true
          continue
        }
        batch.add(block.id)
        tools.set(block.id, {
          callKey: call ? key : old?.callKey, resultKey: call ? old?.resultKey : key,
          ambiguous: old?.ambiguous,
          id: block.id,
          name: block.name ?? old?.name ?? null, inputBytes: block.inputBytes ?? old?.inputBytes ?? null,
          resultBytes: block.resultBytes ?? old?.resultBytes ?? null, durationMs: block.durationMs ?? old?.durationMs ?? null,
          error: block.error || Boolean(old?.error),
          status: identifier(result.status) ?? old?.status,
          agentId: identifier(result.agentId) ?? old?.agentId,
        })
      }
    }, signal, { startOffset, endOffset }), 'context')
    incomplete ||= scanned.omittedRecords > 0
  } catch (error) {
    if (error !== limit) throw error
    incomplete = true
  }
  signal.throwIfAborted()
  const after = await stat(path, { bigint: true })
  if (after.ino !== info.ino || after.dev !== info.dev || after.size < info.size ||
      (after.size === info.size && after.mtimeNs !== info.mtimeNs)) throw new Error('Source changed')
  const totals = emptyTotals()
  for (const { usage, advisor } of requests.values()) addUsage(totals, usage, advisor)
  for (const { before, after } of compacts.values()) addSaving(totals, before, after)
  const stamp = !incomplete && sourceStamp(info) === sourceStamp(after) ? sourceStamp(after) : undefined
  return { stamp, keys, requests, counts: [...counts.values()], tools, compacts, totals, incomplete, lastStop, failed, resumed }
}
