import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import type { ContextChange, ContextPreview, ContextSnapshot } from '@/api/researchContextManagement'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SelectField } from '@/components/ui/SelectField'
import { useTranslation } from '@/i18n'

type Exchange = ContextSnapshot['recent'][number]
type Notice = 'updated' | 'changed' | 'failed' | 'expired' | 'partial' | 'large'

function range(offset: number, size: number) {
  if (!size) return '—'
  return size === 1 ? String(offset + 1) : `${offset + 1}–${offset + size}`
}

function groupKey(ref: Exchange['ref']) {
  return ref.kind === 'memory' ? ref.sourceId : ref.revision
}

function affectsSavedItems(item: Exchange, state: ContextSnapshot) {
  if (item.kind !== 'pinned' || (item.anchorCount ?? 0) > 1) return true
  // Older hosts lack a whole-group count. Only count distinct plan references,
  // never the same manual pin a second time for appearing in recent exchanges.
  const key = groupKey(item.ref)
  const matches = state.plan.filter(({ ref, groupRef }) => groupKey(groupRef ?? ref) === key)
  return matches.some(({ kind, anchorCount }) => kind !== 'pinned' || (anchorCount ?? 0) > 1) ||
    new Set(matches.map(({ ref }) => ref.digest)).size > 1
}

function choices(state: ContextSnapshot): Exchange[] {
  const list = [...state.recent].reverse()
  for (const { ref: source, groupRef, kind, anchorCount } of state.plan) {
    // A tool file has its own revision and may expire. Only the host can
    // identify the exchange to use for group actions when it is off-page.
    const ref = groupRef ?? source
    const key = groupKey(ref)
    if (!list.some(item => groupKey(item.ref) === key)) {
      const tools = source.kind === 'tool-result' ? [source.sourceId] : []
      list.push({ ref, kind, anchorCount, foldable: false, canPreview: false, tools, excerpt: '' })
    }
  }
  return list
}

export function ContextReceipt({ last }: { last: ContextSnapshot['lastRequest'] }) {
  const t = useTranslation()
  return (
    <div className="space-y-1 border-t border-[var(--color-border)] pt-3 text-xs leading-5 tabular-nums text-[var(--color-text-secondary)]">
      <p className="text-[13px] font-semibold text-[var(--color-text-primary)]">{t('research.context.last')}</p>
      {last ? (
        <>
          <p className="break-words">{t('research.context.window', {
            model: last.model, window: last.window, reserved: last.reservedOutput,
          })}</p>
          <p>{t('research.context.estimated', {
            tools: last.tools, recall: last.recall, summary: last.summary, delta: last.deltaTokens ?? '—',
          })}</p>
          <p>{t('research.context.reported', {
            input: last.input ?? '—', output: last.output ?? '—',
            read: last.cacheRead ?? '—', write: last.cacheWrite ?? '—',
          })}</p>
        </>
      ) : <EmptyState variant="inline" description={t('research.context.noReceipt')} />}
    </div>
  )
}

// Mounted only by the explicit, local management action after CLI acknowledgement.
export function ContextManager({ sessionId, server, onRequestChange }: {
  sessionId: string
  server: string
  onRequestChange?: (status: 'loading' | 'ready' | 'unavailable') => void
}) {
  const t = useTranslation()
  const noticeId = useId()
  const [snapshot, setSnapshot] = useState<ContextSnapshot | null>(null)
  const [selected, setSelected] = useState('')
  const [preview, setPreview] = useState<ContextPreview | null>(null)
  const previewPanel = useRef<HTMLDivElement>(null)
  const [unpin, setUnpin] = useState<{
    snapshot: ContextSnapshot
    ref: Exchange['ref']
    server: string
  } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(true)
  const request = useRef<AbortController | null>(null)

  const offset = snapshot?.groupOffset ?? 0
  const paged = offset > 0 || snapshot?.nextGroupOffset != null

  async function run(change?: ContextChange, page: 'current' | 'first' | 'newer' | 'older' = 'current') {
    if (request.current || (change && !snapshot)) return
    const controller = new AbortController()
    const signal = controller.signal
    request.current = controller
    let unavailable = false
    onRequestChange?.('loading')
    setBusy(true)
    setNotice(null)
    setPreview(null)
    setUnpin(null)
    if (page !== 'current') setSelected('')
    if (page === 'first') setSnapshot(null)
    try {
      const { readContext, changeContext, contextPageSize } = await import('@/api/researchContextManagement')
      if (signal.aborted) return
      let target = offset
      if (page === 'first') target = 0
      if (page === 'newer') target -= contextPageSize
      if (page === 'older') {
        if (snapshot?.nextGroupOffset == null) return
        target = snapshot.nextGroupOffset
      }
      let result: Notice | null = null
      let next: ContextSnapshot
      try {
        if (change && snapshot) {
          const draft = await changeContext(snapshot, change, server, signal)
          if (signal.aborted) return
          if (draft) {
            setPreview(draft)
            if (draft.incomplete) setNotice('partial')
            return
          }
          result = 'updated'
        }
        next = await readContext(sessionId, server, signal, target)
      } catch (reason) {
        if (signal.aborted) return
        if (!(reason instanceof ApiError && reason.status === 409)) throw reason
        // Rewinding may invalidate the old page. Reload the newest page once,
        // without replaying the command or following another cursor.
        result = 'changed'
        next = await readContext(sessionId, server, signal)
      }
      if (signal.aborted) return
      setSnapshot(next)
      setSelected('')
      setNotice(result)
    } catch (reason) {
      if (signal.aborted) return
      setSnapshot(null)
      setSelected('')
      // A local size limit does not affect the CLI handshake. Other failures
      // can end it, so the outer dialog must stop showing the old authorization.
      unavailable = !(reason instanceof ApiError && reason.status === 413)
      setNotice(unavailable ? 'failed' : 'large')
    } finally {
      if (!signal.aborted) {
        request.current = null
        setBusy(false)
        onRequestChange?.(unavailable ? 'unavailable' : 'ready')
      }
    }
  }

  useEffect(() => {
    void run(undefined, 'first')
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [sessionId, server])

  useEffect(() => {
    if (!preview) return
    // Keep the result and its confirmation clear of the fixed modal footer.
    previewPanel.current?.scrollIntoView?.({ block: 'nearest' })
    if (preview.incomplete) return
    const timer = window.setTimeout(() => {
      setNotice('expired')
      setPreview(null)
    }, Date.parse(preview.expiresAt) - Date.now())
    return () => window.clearTimeout(timer)
  }, [preview])

  const options = snapshot ? choices(snapshot) : []
  const item = options.find(entry => entry.ref.digest === selected)
  const folded = item?.kind === 'archived' || item?.kind === 'summary'
  const pinned = !!item?.kind && !folded && item.kind !== 'restored'
  const actions: Exclude<ContextChange['action'], 'apply-compact'>[] = folded
    ? ['restore'] : pinned ? ['unpin'] : ['pin', 'archive', 'preview-compact']
  const counts = new Map<NonNullable<Exchange['kind']>, number>()
  for (const entry of snapshot?.plan ?? []) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1)
  const error = notice && notice !== 'updated'

  return (
    <div className="space-y-3" aria-busy={busy}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">{t('research.context.plan')}</h3>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run()} aria-describedby={error ? noticeId : undefined}>
          {t('settings.memory.refresh')}
        </Button>
      </div>
      {busy && <LoadingState variant="inline" size="sm" label={t('research.context.loadingPlan')} />}
      {notice && (
        <div id={noticeId}>
          {error ? <ErrorState size="sm" title={t(`research.context.${notice}`)} />
            : <p role="status">{t('research.context.updated')}</p>}
        </div>
      )}
      {snapshot && (
        <>
          <div className="text-xs leading-5">
            {paged && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p role="status">{t('research.context.pageRange', {
                  exchanges: range(offset, snapshot.recent.length),
                  plans: range(offset, snapshot.plan.length),
                })}</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" disabled={busy || !offset} onClick={() => void run(undefined, 'newer')}>
                    {t('research.context.newer')}
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy || snapshot.nextGroupOffset == null} onClick={() => void run(undefined, 'older')}>
                    {t('research.context.older')}
                  </Button>
                </div>
              </div>
            )}
            {counts.size > 0
              ? <p>{Array.from(counts, ([kind, n]) => `${t(`research.context.kind.${kind}`)} ${n}`).join(' · ')}</p>
              : !offset && <p>{t('research.context.noPlan')}</p>}
            <p>{t('research.context.originals')}</p>
            {snapshot.incomplete && <p role="status">{t('research.context.incomplete')}</p>}
          </div>
          {options.length ? (
            <SelectField
              size="sm"
              disabled={busy}
              label={t(offset ? 'research.context.earlierExchange' : 'research.context.exchange')}
              value={selected}
              onChange={value => {
                setSelected(value)
                setUnpin(null)
                setPreview(null)
                setNotice(null)
              }}
              options={[
                { value: '', label: t('research.context.choose') },
                ...options.map(({ ref, kind, excerpt }) => ({
                  value: ref.digest,
                  label: [kind && t(`research.context.kind.${kind}`), excerpt.trim(), ref.digest.slice(0, 8)].filter(Boolean).join(' · '),
                })),
              ]}
            />
          ) : <EmptyState variant="inline" description={t('research.context.noExchange')} />}
          {item && (
            <>
              <p className="break-words text-xs leading-5">
                {item.excerpt || item.ref.digest.slice(0, 12)}
                {item.tools.length > 0 && <span className="ml-2">{t('research.context.paired')}</span>}
              </p>
              <div className="flex flex-wrap gap-2">
                {actions.filter(action => snapshot.actions.includes(action)).map(action => (
                  <Button
                    key={action}
                    size="sm"
                    variant="secondary"
                    disabled={busy || (action === 'archive' && !item.foldable) || (action === 'preview-compact' && !item.canPreview)}
                    onClick={() => {
                      if (action === 'unpin' && affectsSavedItems(item, snapshot)) {
                        setUnpin({ snapshot, ref: item.ref, server })
                      } else void run({ action, ref: item.ref })
                    }}
                  >
                    {t(`research.context.${action}`)}
                  </Button>
                ))}
              </div>
              {unpin && !busy && unpin.server === server && snapshot.sessionId === sessionId &&
                unpin.snapshot === snapshot && unpin.ref === item.ref && (
                  <ConfirmDialog
                    open
                    title={t('research.context.unpinTitle')}
                    body={t('research.context.unpinImpact')}
                    cancelLabel={t('common.cancel')}
                    confirmLabel={t('research.context.unpinGroup')}
                    onClose={() => setUnpin(null)}
                    onConfirm={() => run({ action: 'unpin', ref: unpin.ref })}
                  />
                )}
              {!folded && !pinned && (!item.foldable || !item.canPreview) && (
                <p className="text-xs leading-5">{t('research.context.protected')}</p>
              )}
            </>
          )}
          {preview && (
            <div ref={previewPanel} className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] p-3">
              <p role="status">{t('research.context.delta', { delta: preview.estimatedDeltaTokens })}</p>
              {preview.groups.map((group, index) => (
                <div key={index}>
                  <p>{t(`research.context.effect.${group.effect}`, { count: group.refs.length })}</p>
                  {group.proposedText && <p className="whitespace-pre-wrap break-words text-xs">{group.proposedText}</p>}
                </div>
              ))}
              <Button
                size="sm"
                disabled={busy || preview.incomplete || !snapshot.actions.includes('apply-compact')}
                onClick={() => void run({ action: 'apply-compact', preview })}
              >
                {t('research.context.apply')}
              </Button>
            </div>
          )}
          <ContextReceipt last={snapshot.lastRequest} />
        </>
      )}
    </div>
  )
}
