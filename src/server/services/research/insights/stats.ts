import { open, stat } from 'node:fs/promises'
import { LRUCache } from 'lru-cache'
import { basename, resolve } from 'node:path'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { readSessionArchives } from '../../../../utils/sessionArchiveStore.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { withHistoryReadBudget } from '../../boundedSessionHistory.js'
import { localIndexCoordinator } from '../../localIndex/coordinator.js'
import type { LocalIndexGateway } from '../../localIndex/sessionIndex.js'
import { checkedFile, sessionPath, sourceStamp } from './access.js'
import { addSaving, addUsage, emptyTotals, mergeTotals, PRICE_SOURCE, stableKey } from './accounting.js'
import { agentDirectory, readFamily } from './agents.js'
import { scanBudget, type Budget } from './sample.js'
import type { SessionRead } from './timeline.js'
import { totalTokens, type Day, type InsightStats, type Totals } from './wire.js'

type Row = InsightStats['sessions'][number]
function group(rows: Map<string, Row>, id: string, name: string) {
  let row = rows.get(id)
  if (!row) {
    row = { id, name: name.slice(0, 120), ...emptyTotals() }
    rows.set(id, row)
  }
  return row
}

function calendar(timeZone: string) {
  try {
    const dates = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    return (time: string) => dates.format(Date.parse(time))
  } catch {
    throw ApiError.badRequest('Invalid time zone')
  }
}

type Index = Pick<LocalIndexGateway, 'getMode' | 'isSessionScopeReady' | 'listSessions'>
type CalendarDay = {
  messages: number
  tools: number
  savings: Totals
  models: Map<string, Totals>
}
type Summary = { days: Map<string, CalendarDay>; incomplete: boolean }
type Stored = Summary & { stamp: string; bytes: number; rows: number }
type Recent = { scope: string; entries: Map<string, Stored> }

// Keep only numeric day/model summaries for the last two active selections.
// No session titles, paths, request IDs, text or tool values. Lazy expiration
// does not schedule timers. An explicit disable drops the whole selection now.
function forget(this: AbortSignal) { recent.delete(this) }
const recent = new LRUCache<AbortSignal, Recent>({
  max: 2, ttl: 30_000,
  dispose: (_, grant) => grant.removeEventListener('abort', forget),
})

function summarize(family: Awaited<ReturnType<typeof readFamily>>, date: (timestamp: string) => string) {
  const days = new Map<string, CalendarDay>()
  const resolved = new Map<string, CalendarDay>()
  let incomplete = family.incomplete
  let bins = 0
  function bucket(time: string | null) {
    if (!time) { incomplete = true; return }
    const previous = resolved.get(time)
    if (previous) return previous
    const key = date(time)
    let day = days.get(key)
    if (!day) {
      day = { messages: 0, tools: 0, models: new Map(), savings: emptyTotals() }
      days.set(key, day)
    }
    resolved.set(time, day)
    return day
  }
  for (const sample of family.samples.values()) {
    for (const item of sample.counts) {
      const day = bucket(item.timestamp)
      if (day) {
        day.messages++
        day.tools += item.tools
      }
    }
    for (const { usage, timestamp, model, advisor } of sample.requests.values()) {
      const day = bucket(timestamp)
      if (!day) continue
      const key = model && !['__other__', '__proto__', 'constructor', 'prototype'].includes(model) ? model : 'unknown'
      let totals = day.models.get(key)
      if (!totals) {
        totals = emptyTotals()
        day.models.set(key, totals)
        bins++
      }
      addUsage(totals, usage, advisor)
      if (totalTokens(usage) === null) incomplete = true
    }
    for (const { before, after, timestamp } of sample.compacts.values()) {
      const day = bucket(timestamp)
      if (day) addSaving(day.savings, before, after)
    }
  }
  return { days, incomplete, bins }
}

async function unchanged(read: SessionRead, stamp: string) {
  read.signal.throwIfAborted()
  if (sourceStamp(await checkedFile(read.path)) !== stamp) return false
  read.signal.throwIfAborted()
  // Stat alone does not prove current read permission. Open without reading
  // content, and ensure a child transcript has not appeared in the meantime.
  const handle = await open(read.path, 'r')
  try {
    try {
      await stat(agentDirectory(read))
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    }
    return sourceStamp(await handle.stat({ bigint: true })) === stamp
  } finally {
    await handle.close()
  }
}

async function sessionSummary(
  read: SessionRead, date: (timestamp: string) => string, budget: Budget, previous?: Stored,
): Promise<Summary | Stored> {
  if (previous && previous.rows <= budget.rows && previous.bytes <= budget.bytes) {
    // Reuse must not expand the sample beyond a cold scan's work limits.
    budget.rows -= previous.rows
    budget.bytes -= previous.bytes
    return previous
  }
  read.signal.throwIfAborted()
  const { bytes, rows } = budget
  const family = await readFamily(read, budget, false)
  const summary = summarize(family, date)
  const stamp = family.samples.get('main')?.stamp
  if (!stamp || family.children.size || summary.incomplete || summary.bins + summary.days.size > 64) return summary
  return { ...summary, stamp, bytes: bytes - budget.bytes, rows: rows - budget.rows }
}

// Keep the index's ordering and discovery boundary. Its historical rollup
// cannot distinguish omitted usage from zero or project a new local date.
export async function readStats(
  read: SessionRead & { grant?: AbortSignal }, timeZone: string, index: Index = localIndexCoordinator, now = new Date(),
): Promise<InsightStats> {
  const date = calendar(timeZone)
  const today = Date.parse(date(now.toISOString()))
  const config = resolve(getClaudeConfigHomeDir())
  const { signal, sessionId, revision, grant } = read
  signal.throwIfAborted()
  grant?.throwIfAborted()
  const archived = readSessionArchives(config)
  const scope = stableKey(config, sessionId, revision, archived.revision, timeZone)
  const previous = grant && recent.get(grant)
  const entries = new Map<string, Stored>()
  const ready = () => index.getMode() === 'on' && index.isSessionScopeReady()
  const notReady = () => new ApiError(503, 'Session index unavailable', 'INDEX_NOT_READY')
  if (!ready()) throw notReady()
  const { sessions, total } = index.listSessions({ limit: 100 })
  type Bucket = { daily: Day; windows: Totals[] }
  const days = new Map<string, Bucket>()
  const projects = new Map<string, Row>()
  const models = new Map<string, Row>()
  const chartModels = new Set<string>()
  const ranked = new Map<string, Row>()
  const periods: InsightStats['periods'] = [emptyTotals(), emptyTotals(), emptyTotals()]
  const budget = scanBudget()
  let incomplete = total > sessions.length
  const visited = new Set<string>()
  const visible = sessions.slice(0, 100).filter(({ id }) => {
    if (archived.ids.has(id)) return false
    if (visited.has(id)) { incomplete = true; return false }
    visited.add(id)
    return true
  })
  // Only revalidate metadata in parallel, in small batches admitted by the
  // existing reader pool. Consume the history budget strictly in index order.
  async function validate(session: typeof visible[number]) {
    const { id, projectPath, transcriptPath } = session
    try {
      const path = sessionPath(projectPath, id)
      if (path !== resolve(transcriptPath)) return
      const source = { ...read, path, sessionId: id }
      const key = stableKey(path)
      const stored = previous?.scope === scope ? previous.entries.get(key) : undefined
      const reuse = stored && await withHistoryReadBudget(signal, () => unchanged(source, stored.stamp), 'metadata')
      return { session, source, key, last: reuse ? stored : undefined }
    } catch {
      signal.throwIfAborted()
      return
    }
  }
  let batch: Awaited<ReturnType<typeof validate>>[] = []
  const batchSize = 4
  for (let i = 0; i < visible.length; i++) {
    signal.throwIfAborted()
    if (budget.bytes <= 0 || budget.rows <= 0) { incomplete = true; break }
    if (i % batchSize === 0) batch = await Promise.all(visible.slice(i, i + batchSize).map(validate))
    const item = batch[i % batchSize]
    if (!item) { incomplete = true; continue }
    const { session, key: cacheKey, source, last } = item
    const { id, projectPath } = session
    let summary
    try {
      summary = await sessionSummary(source, date, budget, last)
      if (grant && 'stamp' in summary) entries.set(cacheKey, summary)
    } catch {
      signal.throwIfAborted()
      incomplete = true
      continue
    }
    incomplete ||= summary.incomplete
    const sessionRow = group(ranked, id, session.title || id)
    const project = group(projects, stableKey(projectPath), basename(session.workDir ?? '') || projectPath)
    for (const [day, values] of summary.days) {
      let bucket = days.get(day)
      if (!bucket) {
        const elapsed = (today - Date.parse(day)) / 86_400_000
        if (elapsed < 0 || elapsed >= 366) continue
        bucket = {
          daily: { date: day, tokensByModel: Object.create(null), messageCount: 0, sessionCount: 0, toolCallCount: 0 },
          windows: periods.filter((_, i) => elapsed < [1, 7, 30][i]!),
        }
        days.set(day, bucket)
      }
      const { daily, windows } = bucket
      daily.sessionCount++
      daily.messageCount += values.messages
      daily.toolCallCount += values.tools
      for (const [model, totals] of values.models) {
        let key = model
        if (!chartModels.has(key) && chartModels.size >= 99) { key = 'unknown'; incomplete = true }
        chartModels.add(key)
        if (totals.tokens !== null) daily.tokensByModel[key] = (daily.tokensByModel[key] ?? 0) + totals.tokens
        if (windows.length) {
          for (const row of [group(models, key, key), sessionRow, project, ...windows]) mergeTotals(row, totals)
        }
      }
      if (values.savings.saved !== null && windows.length) {
        for (const row of [sessionRow, project, ...windows]) mergeTotals(row, values.savings)
      }
    }
  }
  signal.throwIfAborted()
  grant?.throwIfAborted()
  if (!ready() || readSessionArchives(config).revision !== archived.revision) throw notReady()
  if (grant) {
    recent.set(grant, { scope, entries }, { noUpdateTTL: true })
    grant.addEventListener('abort', forget, { once: true })
  }
  // Rank to a billionth of a dollar to suppress addition-order noise.
  // Keep the raw estimate on the row.
  const rankCost = (row: Row) => row.cost === null ? -1 : Math.round(row.cost * 1e9)
  const byVolume = (a: Row, b: Row) => (b.tokens ?? -1) - (a.tokens ?? -1) || a.id.localeCompare(b.id)
  return {
    version: 1, sessionId, revision, priceSource: PRICE_SOURCE, timeZone,
    sampled: ranked.size, incomplete: incomplete || models.size > 100,
    periods, sessions: [...ranked.values()].sort((a, b) => rankCost(b) - rankCost(a) || byVolume(a, b)),
    projects: [...projects.values()].sort(byVolume), models: [...models.values()].sort(byVolume).slice(0, 100),
    days: [...days.values()].map(({ daily }) => daily)
      .sort((a, b) => a.date.localeCompare(b.date)),
  }
}
