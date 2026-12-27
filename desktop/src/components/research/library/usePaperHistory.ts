import { useLayoutEffect, useRef, useState } from 'react'
import type { TranslationKey } from '@/i18n'
import { libraryError, type Detail, type LibraryApi } from './libraryApi'

type Kind = 'notes' | 'alternatives'
type Page<T> = {
  id: string
  revision: string
  kind: Kind
  offset: number
  total: number
  items: T[]
}

// Both the detail and each continuation are chronological. Count offsets
// from the newest item, since byte-limited pages can be shorter than 20.
export function usePaperHistory<K extends Kind>(api: LibraryApi, paper: Detail, kind: K, initialLimit = 20) {
  type Item = Detail[K][number]
  const { id, revision } = paper
  const { signal } = api
  const recent: Item[] = paper[kind]
  const total = (kind === 'notes' ? paper.noteCount : paper.alternativeCount) ?? recent.length
  const pending = useRef<AbortController>()
  const [page, setPage] = useState<{
    paper: Detail; signal: AbortSignal; older: Item[]; limit: number; loading?: boolean; error?: TranslationKey
  }>()
  const current = page?.paper === paper && page.signal === signal && !signal.aborted ? page : undefined
  const older = current?.older ?? []
  const limit = current?.limit ?? initialLimit
  const offset = older.length + recent.length

  useLayoutEffect(() => {
    function reset() {
      pending.current?.abort()
      pending.current = undefined
      setPage(undefined)
    }
    reset()
    signal.addEventListener('abort', reset, { once: true })
    return () => {
      signal.removeEventListener('abort', reset)
      pending.current?.abort()
      pending.current = undefined
    }
  }, [signal, paper, kind])

  async function more() {
    if (pending.current || signal.aborted || current?.error === 'research.library.unauthorized') return
    const previous = { paper, signal, older, limit }
    // Older unpaginated details can already contain additional rows.
    if (limit < offset) {
      setPage({ ...previous, limit: limit + 20 })
      return
    }
    if (offset >= total) return
    const request = new AbortController()
    pending.current = request
    setPage({ ...previous, loading: true })
    try {
      const result = await api.post<Page<Item>>(id + '/history', { expectedRevision: revision, kind, offset }, request.signal)
      if (request.signal.aborted || signal.aborted) return
      if (result?.id !== id || result.revision !== revision || result.kind !== kind || result.offset !== offset ||
        result.total !== total || !Array.isArray(result.items) || !result.items.length ||
        result.items.length > 20 || offset + result.items.length > total) {
        setPage({ ...previous, error: 'research.library.changed' })
        return
      }
      setPage({ ...previous, older: [...result.items, ...older], limit: limit + 20 })
    } catch (cause) {
      if (!request.signal.aborted && !signal.aborted) setPage({ ...previous, error: libraryError(cause) })
    } finally {
      if (pending.current === request) pending.current = undefined
    }
  }

  return {
    items: [...older, ...recent].slice(-limit).reverse(), total,
    loading: current?.loading, error: current?.error,
    more: !signal.aborted && current?.error !== 'research.library.unauthorized' && Math.min(limit, offset) < total ? more : undefined,
  }
}
