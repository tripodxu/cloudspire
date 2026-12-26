import type { PerSessionState } from '../stores/chatStore'
import type { UIMessage } from '../types/chat'
import { retainedMessageBytes } from './chatHistoryBudget'

export const CHAT_HISTORY_CACHE_BYTES = 16 * 1024 * 1024

type HistoryCache = Pick<PerSessionState, 'messages'>
const sizes = new WeakMap<UIMessage[], number>()

/** Keep the same per-row accounting for idle-tab eviction. Only reuse the
 * previous total for unchanged object identities in immutable snapshots. */
export function historyCacheBytes(session: HistoryCache, previous?: HistoryCache): number {
  const rows = session?.messages
  if (!Array.isArray(rows)) return 0
  const cached = sizes.get(rows)
  if (cached !== undefined) return cached

  let bytes = 0
  let start = 0
  let end = rows.length
  const before = previous?.messages
  const priorBytes = before && sizes.get(before)
  if (before && priorBytes !== undefined) {
    // Most updates append a row or replace one near the tail. Comparing
    // references avoids a WeakMap lookup for every unchanged message.
    let oldEnd = before.length
    const common = Math.min(oldEnd, end)
    while (start < common && before[start] === rows[start]) start++
    while (oldEnd > start && end > start && before[oldEnd - 1] === rows[end - 1]) {
      oldEnd--
      end--
    }
    const kept = start + rows.length - end
    if (oldEnd - start < kept) {
      bytes = priorBytes
      for (let i = start; i < oldEnd; i++) bytes -= retainedMessageBytes(before[i]!)
    } else {
      // A cold load or a large deletion costs less to count from scratch.
      start = 0
      end = rows.length
    }
  }
  for (let i = start; i < end; i++) bytes += retainedMessageBytes(rows[i]!)
  sizes.set(rows, bytes)
  return bytes
}
