import { ApiError } from '@/api/client'
import {
  insightsApi, type ContextPreview, type ContextState, type EvidenceRef,
  type ResearchContextCommand, type ResearchContextEvent, type Selection,
} from '@/api/insights'
import { useContextUsageStore, type ContextUsageRevision } from '@/stores/contextUsageStore'

export type Action = Exclude<ResearchContextCommand['action'], 'apply-compact'>
type Recent = NonNullable<ContextState['recent']>[number]
export type Candidate = Partial<Omit<Recent, 'ref'>> & { ref: EvidenceRef; confirmUnpin?: boolean }

export function address(ref: EvidenceRef) {
  return JSON.stringify([ref.scopeId, ref.kind, ref.sourceId, ref.revision, ref.unitId, ref.start, ref.end, ref.digest])
}

// In 02 the session revision identifies the whole exchange. A memory
// source points at that key. A tool file can expire independently, so only
// its explicit groupRef may be used to merge it with a session exchange.
export function exchange(ref: EvidenceRef) {
  if (ref.kind === 'tool-result') return 'tool:' + address(ref)
  return 'group:' + (ref.kind === 'memory' ? ref.sourceId : ref.revision)
}

function saved(kind: Candidate['kind']) {
  return kind !== undefined && kind !== 'restored' && kind !== 'archived' && kind !== 'summary'
}

export function candidates(data: ContextState) {
  const items = new Map<string, Candidate>()
  const citations = new Map<string, Set<string>>()
  for (const item of data.recent ?? []) items.set(exchange(item.ref), { ...item })
  for (const { ref, groupRef, kind, anchorCount } of data.plan ?? []) {
    const target = groupRef ?? ref
    const key = exchange(target)
    let item = items.get(key)
    if (!item) {
      item = { ref: target, foldable: false, canPreview: false,
        tools: ref.kind === 'tool-result' ? [ref.sourceId] : [] }
      items.set(key, item)
    }
    item.kind ??= kind
    if (!saved(kind)) continue
    // The current plan page may be missing other citations for this group.
    // Older hosts have no count. Use distinct anchors visible on this page.
    const ids = citations.get(key) ?? new Set<string>()
    ids.add(ref.digest)
    citations.set(key, ids)
    if (anchorCount !== undefined) {
      if (item.anchorCount !== undefined && item.anchorCount !== anchorCount) throw new ApiError(409, null)
      item.anchorCount = anchorCount
    }
    if (item.anchorCount !== undefined && item.anchorCount < ids.size) throw new ApiError(409, null)
    if (kind !== 'pinned' || ids.size > 1) item.confirmUnpin = true
  }
  if (!data.recent) for (const event of [...data.events].reverse()) {
    if (event.agentId) continue
    for (const ref of event.refs) {
      const key = exchange(ref)
      if (!items.has(key) && items.size < 128) items.set(key, { ref })
    }
  }
  return [...items.values()]
}

export function confirmUnpin(item: Candidate) {
  return item.kind !== 'pinned' || (item.anchorCount ?? 1) > 1 || item.confirmUnpin === true
}

export function permits(item: Candidate, action: Action) {
  if (saved(item.kind)) return action === 'unpin'
  if (item.kind === 'archived' || item.kind === 'summary') return action === 'restore'
  if (action === 'pin') return true
  if (action === 'archive') return item.foldable !== false
  if (action === 'preview-compact') return item.canPreview !== false
  // Only legacy event-only records lack both the current mark and flags.
  return item.kind === undefined && item.foldable === undefined
}

export function stillSelectable(fresh: ContextState, selected: Candidate[], action: Action) {
  const current = new Map(candidates(fresh).map(item => [address(item.ref), item]))
  return selected.length > 0 && selected.every(previous => {
    const item = current.get(address(previous.ref))
    return item && permits(item, action) && item.kind === previous.kind &&
      item.anchorCount === previous.anchorCount && confirmUnpin(previous) === confirmUnpin(item)
  })
}

export function previewValid(preview: ContextPreview, revision: string, refs: EvidenceRef[], now = Date.now()) {
  if (!refs.length || preview.incomplete || preview.revision !== revision || !(Date.parse(preview.expiresAt) > now)) return false
  // An exchange can include several additional paired records. Every group
  // must cover one of our selections and every selection must be covered.
  const pending = new Set(refs.map(address))
  for (const group of preview.groups) {
    const targets = group.refs.filter(ref => pending.has(address(ref)))
    if (!targets.length) return false
    const groupKeys = new Set(targets.map(exchange))
    if (group.refs.some(ref => ref.kind === 'session' && !groupKeys.has(exchange(ref)))) return false
    for (const ref of targets) pending.delete(address(ref))
  }
  return pending.size === 0
}

export type ExchangePage = { offset: number; revision: string }

export async function readContext(owner: Selection, revision: ContextUsageRevision, signal: AbortSignal, groups?: ExchangePage) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const seen = new Map<number, ResearchContextEvent>()
    let after = 0
    let start: ContextState | undefined
    let scope: string | undefined
    // The engine rotates its ledger. Cap older/future hosts too, even when
    // they return an endless chain of different continuations.
    for (let page = 0; page < 4; page++) {
      signal.throwIfAborted()
      const data = await insightsApi.state(owner, after, signal, groups?.offset)
      signal.throwIfAborted()
      if (groups && groups.revision !== data.revision) throw new ApiError(409, null)
      scope ??= data.scope
      if (data.scope && data.scope !== scope) throw new ApiError(409, null)
      start ??= data
      if (data.revision !== start.revision || (data.gap && (attempt === 0 || page > 0))) break
      const ordered = [...data.events].sort((a, b) => a.sequence - b.sequence)
      let discontinuity = false
      for (const event of ordered) {
        const prior = seen.get(event.sequence)
        if (prior && JSON.stringify(prior) === JSON.stringify(event)) continue
        // A newly read, rotated snapshot is authoritative from its first
        // retained event. It never fills in the missing part of the history.
        if (event.sequence !== after + 1 && !(data.gap && attempt === 1 && after === 0)) {
          discontinuity = true
          break
        }
        seen.set(event.sequence, event)
        after = event.sequence
      }
      if (discontinuity || (data.nextAfter !== null && (data.nextAfter !== after || !ordered.length))) break
      if (data.nextAfter === null || page === 3) {
        return { ...data, gap: start.gap, events: [...seen.values()], incomplete: data.incomplete || data.nextAfter !== null }
      }
    }
    if (attempt === 0) {
      signal.throwIfAborted()
      await useContextUsageStore.getState().refresh(owner.sessionId, revision, 'manual', true, false, signal)
      signal.throwIfAborted()
      if (!useContextUsageStore.getState().bySession[owner.sessionId]) throw new ApiError(403, null)
    }
  }
  throw new ApiError(409, null)
}
