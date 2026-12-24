import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, FileText, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { sessionsApi, type OversizedRecordSummary } from '@/api/sessions'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { formatBytes } from '@/lib/formatBytes'

type RecordChunkState = {
  expanded: boolean
  loading: boolean
  chunks: string[]
  loadedBytes: number
  nextCursor: string | null
  nextOffset: number | null
  hasMore: boolean
  error: string | null
  copied: boolean
}

const DEFAULT_CHUNK_BYTES = 64 * 1024

function recordKey(record: OversizedRecordSummary): string {
  return `${record.byteStart}:${record.byteEnd}`
}

function initialChunkState(): RecordChunkState {
  return {
    expanded: false,
    loading: false,
    chunks: [],
    loadedBytes: 0,
    nextCursor: null,
    nextOffset: 0,
    hasMore: true,
    error: null,
    copied: false,
  }
}

type Props = {
  sessionId: string
  records: OversizedRecordSummary[]
  sourceVersion?: string
}

export function OversizedHistoryRecordsCard({ sessionId, records, sourceVersion }: Props) {
  const t = useTranslation()
  const [stateByKey, setStateByKey] = useState<Record<string, RecordChunkState>>({})
  const stateRef = useRef<Record<string, RecordChunkState>>({})
  stateRef.current = stateByKey
  const controllersRef = useRef(new Map<string, AbortController>())
  const copyTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>())

  useEffect(() => {
    const controllers = controllersRef.current
    const copyTimers = copyTimersRef.current
    return () => {
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
      for (const timer of copyTimers.values()) clearTimeout(timer)
      copyTimers.clear()
    }
  }, [sessionId])

  const loadChunk = useCallback(async (record: OversizedRecordSummary, mode: 'initial' | 'next' | 'retry') => {
    const key = recordKey(record)
    controllersRef.current.get(key)?.abort()
    const controller = new AbortController()
    controllersRef.current.set(key, controller)

    const snapshot = stateRef.current[key] ?? initialChunkState()
    let requestParams: {
      cursor?: string
      start?: number
      end?: number
      offset?: number
      length: number
      sourceVersion?: string
    }
    if (mode === 'next' && snapshot.nextCursor) {
      requestParams = {
        cursor: snapshot.nextCursor,
        length: DEFAULT_CHUNK_BYTES,
      }
    } else if (mode === 'next' || (mode === 'retry' && snapshot.chunks.length > 0)) {
      if (snapshot.nextCursor) {
        requestParams = {
          cursor: snapshot.nextCursor,
          length: DEFAULT_CHUNK_BYTES,
        }
      } else {
        requestParams = {
          start: record.byteStart,
          end: record.byteEnd,
          offset: snapshot.nextOffset ?? snapshot.loadedBytes,
          length: DEFAULT_CHUNK_BYTES,
          ...(sourceVersion ? { sourceVersion } : {}),
        }
      }
    } else {
      requestParams = {
        start: record.byteStart,
        end: record.byteEnd,
        offset: 0,
        length: DEFAULT_CHUNK_BYTES,
        ...(sourceVersion ? { sourceVersion } : {}),
      }
    }

    setStateByKey((prev) => {
      const current = prev[key] ?? initialChunkState()
      return {
        ...prev,
        [key]: {
          ...current,
          expanded: true,
          loading: true,
          error: null,
          ...(mode === 'initial' ? { chunks: [], loadedBytes: 0, nextCursor: null, nextOffset: 0, hasMore: true } : {}),
        },
      }
    })

    try {
      const res = await sessionsApi.getOversizedRecordChunk(sessionId, requestParams, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setStateByKey((prev) => {
        const current = prev[key] ?? initialChunkState()
        const nextChunks = mode === 'initial' ? [res.chunk] : [...current.chunks, res.chunk]
        return {
          ...prev,
          [key]: {
            ...current,
            expanded: true,
            loading: false,
            chunks: nextChunks,
            loadedBytes: (mode === 'initial' ? 0 : current.loadedBytes) + res.chunkBytes,
            nextCursor: res.nextCursor,
            nextOffset: res.nextOffset,
            hasMore: res.hasMore,
            error: null,
          },
        }
      })
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      setStateByKey((prev) => {
        const current = prev[key] ?? initialChunkState()
        return {
          ...prev,
          [key]: {
            ...current,
            expanded: true,
            loading: false,
            error: message,
          },
        }
      })
    } finally {
      if (controllersRef.current.get(key) === controller) {
        controllersRef.current.delete(key)
      }
    }
  }, [sessionId, sourceVersion])

  const cancelLoad = useCallback((record: OversizedRecordSummary) => {
    const key = recordKey(record)
    controllersRef.current.get(key)?.abort()
    controllersRef.current.delete(key)
    setStateByKey((prev) => {
      const current = prev[key]
      if (!current) return prev
      return {
        ...prev,
        [key]: {
          ...current,
          loading: false,
        },
      }
    })
  }, [])

  const collapseRecord = useCallback((record: OversizedRecordSummary) => {
    const key = recordKey(record)
    controllersRef.current.get(key)?.abort()
    controllersRef.current.delete(key)
    setStateByKey((prev) => ({
      ...prev,
      [key]: initialChunkState(),
    }))
  }, [])

  const copyLoaded = useCallback(async (record: OversizedRecordSummary) => {
    const key = recordKey(record)
    const current = stateByKey[key]
    if (!current || current.chunks.length === 0) return
    const text = current.chunks.join('')
    try {
      await navigator.clipboard?.writeText(text)
    } catch {
      return
    }
    const existingTimer = copyTimersRef.current.get(key)
    if (existingTimer) clearTimeout(existingTimer)
    setStateByKey((prev) => {
      const target = prev[key]
      if (!target) return prev
      return { ...prev, [key]: { ...target, copied: true } }
    })
    const timer = setTimeout(() => {
      copyTimersRef.current.delete(key)
      setStateByKey((prev) => {
        const target = prev[key]
        if (!target) return prev
        return { ...prev, [key]: { ...target, copied: false } }
      })
    }, 1500)
    copyTimersRef.current.set(key, timer)
  }, [stateByKey])

  if (records.length === 0) return null

  return (
    <div
      data-testid="oversized-history-records"
      className="my-2 space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3 text-xs text-[var(--color-text-secondary)]"
    >
      {records.map((record) => {
        const key = recordKey(record)
        const state = stateByKey[key] ?? initialChunkState()
        const loadedText = state.chunks.join('')
        return (
          <div
            key={key}
            data-testid="oversized-history-record"
            data-record-range={key}
            className="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
                <FileText size={13} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                <span className="truncate">
                  {t('chat.history.oversized.title', { size: formatBytes(record.lineBytes) })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {state.loading ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<X size={12} aria-hidden="true" />}
                    onClick={() => cancelLoad(record)}
                  >
                    {t('chat.history.oversized.cancel')}
                  </Button>
                ) : !state.expanded ? (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => { void loadChunk(record, 'initial') }}
                  >
                    {t('chat.history.oversized.loadChunk')}
                  </Button>
                ) : (
                  <>
                    {state.hasMore ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => { void loadChunk(record, state.chunks.length > 0 ? 'next' : 'initial') }}
                      >
                        {t('chat.history.oversized.loadNextChunk')}
                      </Button>
                    ) : null}
                    {state.chunks.length > 0 ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        icon={state.copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        onClick={() => { void copyLoaded(record) }}
                      >
                        {state.copied ? t('chat.history.oversized.copied') : t('chat.history.oversized.copy')}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => collapseRecord(record)}
                    >
                      {t('chat.history.oversized.collapse')}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {!state.expanded && (record.headPreview || record.tailPreview) ? (
              <div className="space-y-1 font-mono text-[11px] text-[var(--color-text-tertiary)]">
                {record.headPreview ? (
                  <div className="truncate">{record.headPreview}</div>
                ) : null}
                {record.tailPreview && record.tailPreview !== record.headPreview ? (
                  <div className="truncate">… {record.tailPreview}</div>
                ) : null}
              </div>
            ) : null}

            {state.loading ? (
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-tertiary)]" role="status">
                <LoaderCircle size={12} className="animate-spin" />
                {t('chat.history.oversized.loadingChunk')}
              </div>
            ) : null}

            {state.error ? (
              <div role="alert" className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-error)]">
                <span className="min-w-0 truncate">{state.error}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  icon={<RotateCcw size={12} aria-hidden="true" />}
                  onClick={() => { void loadChunk(record, 'retry') }}
                >
                  {t('chat.history.oversized.retry')}
                </Button>
              </div>
            ) : null}

            {state.expanded && loadedText ? (
              <pre
                data-testid="oversized-record-content"
                className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-2 font-mono text-[11px] text-[var(--color-text-primary)]"
              >
                {loadedText}
              </pre>
            ) : null}

            {state.expanded && state.loadedBytes > 0 ? (
              <div className="text-[11px] text-[var(--color-text-tertiary)]">
                {t(
                  state.hasMore ? 'chat.history.oversized.loadedMore' : 'chat.history.oversized.loadedComplete',
                  { size: formatBytes(state.loadedBytes) },
                )}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
