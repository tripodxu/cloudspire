import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import type { ReactNode } from 'react'
import { evidenceRefSchema, researchIdSchema } from '../../../../../src/shared/research'
import { ApiError } from '@/api/client'
import { researchSessionLabel } from '@/components/research/researchSession'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Progress } from '@/components/ui/Progress'
import { SelectField } from '@/components/ui/SelectField'
import { Switch } from '@/components/ui/Switch'
import { useTranslation, type TranslationKey } from '@/i18n'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { isSideChatSession } from '@/lib/sideChatSessions'
import { getSessionWorkspaceState } from '@/lib/sessionWorkspace'
import { useProviderStore } from '@/stores/providerStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  BrainstormClient, messageFor, type LocalTrial, type Original, type RunInput, type RunView, type SelectionView,
} from '@/pages/research/brainstorm/client'
import { ScopeForm, TrialDraftDialog } from '@/pages/research/brainstorm/ScopeForm'
import { OriginalDialog, ReportView } from '@/pages/research/brainstorm/ReportView'
import { formatRecord, readTrial, type Quote } from '@/pages/research/brainstorm/record'
import { ResearchTreeLauncher } from '@/pages/research/tree/ResearchTree'
import { trialDelta } from './TrialChanges'

const PaperOriginal = lazy(() => import('./PaperOriginal'))
const tones = { running: 'info', stopped: 'warning', failed: 'danger', revoked: 'danger', completed: 'success' } as const
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
type Permission = { online: boolean; model?: RunInput['model'] }

function Status({ view, children, compact = false }: { view: RunView; children?: ReactNode; compact?: boolean }) {
  const t = useTranslation()
  const { status, usage, budget } = view
  const stage = t(`research.brainstorm.stage.${view.stage}`)
  const counters = t('research.brainstorm.usage', {
    calls: usage.modelCalls, total: budget.calls, tokens: usage.modelTokens, limit: budget.tokens,
    reserved: usage.reservedTokens, checks: usage.networkRequests,
  })
  return (
    <section className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      {!compact && <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
          <Badge tone={tones[status]}>{t(`research.brainstorm.status.${status}`)}</Badge>
          <h3 className="text-sm font-semibold">{stage}</h3>
        </div>
        {children}
      </div>}
      {status === 'running' && <Progress label={stage} indeterminate tone="info" />}
      {!compact && <p className={muted + ' tabular-nums'}>{counters}</p>}
      {view.reasons.map(reason => (
        <p key={reason} role={status === 'failed' ? 'alert' : 'status'} className="text-[13px] leading-5">
          {t(`research.brainstorm.reason.${reason}`)}
        </p>
      ))}
      {view.coverage.some(row => row.gaps.length) && (
        <div className="flex flex-wrap items-center gap-2">
          {view.coverage.flatMap(row => row.gaps.map(gap => (
            <Badge key={row.kind + '/' + gap} tone="warning" wrap>
              {t(`research.brainstorm.kind.${row.kind}`)} · <span>{t(`research.brainstorm.gap.${gap}`)}</span>
            </Badge>
          )))}
        </div>
      )}
      <details className="min-w-0 space-y-1.5">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.brainstorm.coverage')}
          {compact && <span className={muted + ' ms-3 font-normal tabular-nums'}>{counters}</span>}
        </summary>
        {compact && <p className={muted}>{stage} · {t(`research.brainstorm.status.${status}`)}</p>}
        <p className={muted + ' tabular-nums'}>{t('research.brainstorm.meter', {
          input: usage.inputTokens, output: usage.outputTokens, context: usage.contextTokens,
          missing: usage.unreported, replayed: usage.replayed,
        })}</p>
        {view.coverage.map(row => (
          <div key={row.kind} className="flex flex-wrap items-center gap-x-2">
            <span className="text-xs font-medium">{t(`research.brainstorm.kind.${row.kind}`)}</span>
            <span className={muted}>{t('research.brainstorm.covered', { pages: row.pages, count: row.verified })}</span>
          </div>
        ))}
        <p className={muted + ' break-all font-mono'}>{view.runId}</p>
      </details>
    </section>
  )
}

export function BrainstormWorkspace({ selection: initial, client, embedded, onReviewed }: {
  selection: SelectionView
  client: BrainstormClient
  embedded?: { view: RunView; model?: RunInput['model'] }
  onReviewed?: (next: RunView) => void
}) {
  const [selection, setSelection] = useState(initial)
  const [treeGeneration, setTreeGeneration] = useState(0)
  const t = useTranslation()
  const language = useSettingsStore(state => state.locale)
  const [view, setView] = useState<RunView | undefined>(embedded?.view)
  const [recent, setRecent] = useState(selection.recent)
  const [error, setError] = useState<TranslationKey>()
  const [busy, setBusy] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [draft, setDraft] = useState<{ from: RunView; spec: LocalTrial; text?: string; error?: TranslationKey }>()
  // A second calculation can change the threshold even if the first kept it.
  // Only the hypothesis parameters follow the active run, never its input rows.
  const [comparison, setComparison] = useState<{ originRunId: string; runId: string; spec: LocalTrial }>()
  const [source, setSource] = useState<{ original: Original; access: ReturnType<BrainstormClient['access']> }>()
  const permissions = useRef(new Map<string, Permission>(
    embedded ? [[embedded.view.runId, { online: false, model: embedded.model }]] : [],
  ))
  const permission = view && permissions.current.get(view.runId)
  const localTrial = view?.report?.localTrial !== undefined
  const trial = view?.status === 'completed' && view.report && localTrial ? readTrial(view.report) : undefined
  const showTrial = !!trial
  const anchor = trial && evidenceRefSchema.safeParse(view?.report?.evidence[0]?.ref).data
  const editable = selection.localTrialVersion === 1 && view?.status === 'completed' &&
    view.stage === 'report' && !view.restoreRequired && !!view.report && !restoring && !error
  const canDraft = editable && !localTrial
  const canRevise = editable && anchor?.start === 0
  const hypothesis = comparison && comparison.runId === view?.runId ? comparison : undefined
  const inFlight = useRef(false)

  // A source notice may arrive after receive() schedules a render but before it commits.
  const currentRun = useRef<string | undefined>(embedded?.view.runId)
  // In chat the parent owns the watch and invalidates the whole bound response.
  useLayoutEffect(() => embedded ? undefined : client.onSourceLoss(({ kind, sourceId, runs }) => {
    setTreeGeneration(value => value + 1)
    if (kind === 'paper') setSelection(old => ({ ...old, papers: undefined }))
    if (kind === 'github') setSelection(old => ({
      ...old, github: sourceId && old.github
        ? { ...old.github, subscriptions: old.github.subscriptions.filter(sub => sub.id !== sourceId) }
        : undefined,
    }))
    for (const id of runs) permissions.current.delete(id)
    setComparison(old => old && (runs.includes(old.originRunId) || runs.includes(old.runId)) ? undefined : old)
    setRecent(list => list.filter(item => !runs.includes(item.runId)))
    if (currentRun.current && runs.includes(currentRun.current)) {
      currentRun.current = undefined
      setDraft(undefined)
      setSource(undefined)
      setView(undefined)
      setConfirm(false)
      setRestoring(false)
      setError('research.brainstorm.changed')
    }
  }), [client, embedded])

  function receive(next: RunView) {
    if (!client.current(next.runId)) return
    const { runId, stage, status, restoreRequired } = next
    currentRun.current = runId
    if (embedded?.view.runId === runId && next.revision > embedded.view.revision) onReviewed?.(next)
    setComparison(old => old?.runId === runId ? old : undefined)
    setDraft(undefined)
    setSource(undefined)
    setRecent(list => [{ runId, stage, status, restoreRequired }, ...list.filter(item => item.runId !== runId)].slice(0, 32))
    setView(next)
    setRestoring(false)
  }

  function fail(err: unknown) {
    if (client.closed) return
    setDraft(undefined)
    setSource(undefined)
    setView(current => current && { ...current, report: undefined })
    setError(messageFor(err))
  }

  async function act(action: () => Promise<void | RunView>, onFailure: (error: unknown) => void = fail) {
    if (inFlight.current || client.closed) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    try {
      const next = await action()
      if (next) receive(next)
    } catch (err) { if (!client.closed) onFailure(err) }
    finally {
      inFlight.current = false
      if (!client.closed) setBusy(false)
    }
  }

  useEffect(() => {
    if (view?.status !== 'running' || busy || error) return
    let cancelled = false
    const timer = setTimeout(() => {
      void client.get(view.runId).then(
        result => { if (!cancelled && !inFlight.current) receive(result) },
        err => { if (!cancelled && !inFlight.current) fail(err) },
      )
    }, 600)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [client, view, busy, error])

  function submit(input: RunInput) {
    void act(async () => {
      const approval = { online: input.chosen.online, model: input.model }
      const result = restoring && view
        ? await client.resume(view.runId, { ...approval, requestId: input.requestId, confirm: true, restore: input })
        : await client.create(input)
      if (client.current(result.runId)) permissions.current.set(result.runId, approval)
      return result
    })
  }

  function checkReport(fresh: RunView) {
    if (!view || currentRun.current !== view.runId || !client.current(view.runId) || !fresh.report ||
        fresh.status !== 'completed' || fresh.revision !== view.revision ||
        localTrial !== (fresh.report.localTrial !== undefined)) {
      throw new Error('Report changed')
    }
    if (localTrial) {
      const checked = readTrial(fresh.report)
      const ref = evidenceRefSchema.safeParse(fresh.report.evidence[0]?.ref).data
      if (!trial || !checked || !anchor || fresh.restoreRequired || fresh.stage !== view.stage ||
          JSON.stringify(trial) !== JSON.stringify(checked) || JSON.stringify(anchor) !== JSON.stringify(ref)) {
        throw new Error('Sample changed')
      }
    }
  }

  function revise() {
    if (!canRevise || !view?.report || !trial || draft || source || busy || !client.current(view.runId)) return
    const sample = view.report.evidence[0]!
    void act(async () => {
      checkReport(await client.get(view.runId))
      const original = await client.verify(view.runId, sample, trial.sourceDigest)
      if (currentRun.current === view.runId && client.current(view.runId)) {
        setDraft({ from: view, spec: trial.spec, text: original.original })
      }
    })
  }

  function submitDraft(input: RunInput) {
    if (!draft || draft.from !== view || currentRun.current !== view.runId || !client.current(view.runId)) return
    const revising = draft.text !== undefined
    if (revising ? !canRevise : !canDraft) return
    void act(async () => {
      if (revising) {
        // Reject changes since opening the editor before sending any edited rows.
        try {
          checkReport(await client.get(view.runId))
        } catch (err) {
          // A temporary outage leaves the copy here for an explicit retry.
          // Changed permissions, references and revisions still clear it.
          if (err instanceof ApiError && err.status === 503 &&
              currentRun.current === view.runId && client.current(view.runId)) throw err
          fail(err)
          return
        }
      }
      // Always create an independent local calculation without the proposal's access.
      const result = await client.create(input)
      if (currentRun.current !== view.runId || !client.current(view.runId) || !client.current(result.runId)) return
      if (recent.some(item => item.runId === result.runId)) throw new Error('Expected a new run')
      permissions.current.set(result.runId, { online: false })
      const origin = revising ? hypothesis : { originRunId: view.runId, spec: draft.spec }
      if (origin && client.current(origin.originRunId)) {
        setComparison({ originRunId: origin.originRunId, runId: result.runId, spec: origin.spec })
      }
      return result
    }, err => setDraft(current => current === draft ? { ...draft, error: messageFor(err) } : current))
  }

  function verify(quote: Quote) {
    if (!view || (localTrial && !showTrial)) return
    void act(async () => {
      const original = await client.verify(view.runId, quote, view.report?.localTrial?.sourceDigest)
      if (currentRun.current === view.runId && client.current(view.runId)) {
        setSource({ original, access: client.access(view.runId) })
      }
    })
  }

  function reset() {
    currentRun.current = undefined
    setComparison(undefined)
    setDraft(undefined)
    setView(undefined)
    setError(undefined)
    setRestoring(false)
    setSource(undefined)
  }

  const actions = view && (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {view.status === 'running' ? (
        <Button variant="danger-outline" size="base" loading={busy}
          onClick={() => void act(() => client.stop(view.runId))}>{t('common.stop')}</Button>
      ) : <>
        {!embedded && <Button variant="secondary" size="base" disabled={busy || !!draft} onClick={reset}>{t('research.brainstorm.new')}</Button>}
        {canRevise && <Button variant={trial?.status === 'insufficient' ? 'primary' : 'secondary'} size="base"
          aria-disabled={busy || !!draft} className="aria-disabled:opacity-50" onClick={revise}>
          {t('research.brainstorm.trialResult.revise')}
        </Button>}
        {!embedded && !restoring && !view.reasons.includes('deadline') && (view.status === 'stopped' || view.status === 'failed') && (
          <Button size="base" disabled={busy} onClick={() => {
            if (view.restoreRequired || !permission) setRestoring(true)
            else setConfirm(true)
          }}>{t('research.brainstorm.resume')}</Button>
        )}
        {view.report && view.status === 'completed' && (!localTrial || showTrial) && (
          <Button variant="secondary" size="base" disabled={busy || !!draft}
            icon={<Download size={15} strokeWidth={1.75} aria-hidden="true" />}
            onClick={() => void act(async () => {
              const fresh = await client.get(view.runId)
              checkReport(fresh)
              downloadTextFile(formatRecord(fresh, t), localTrial ? 'local-trial.md' : 'brainstorm-' + fresh.runId + '.md')
              return fresh
            })}>{t(localTrial ? 'research.brainstorm.trialResult.export' : 'research.brainstorm.export')}</Button>
        )}
      </>}
    </div>
  )

  const workspace = (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {!embedded && selection.treeVersion === 1 && <ResearchTreeLauncher key={treeGeneration}
        client={client} selection={selection} runs={view && (!localTrial || showTrial) ? [view] : []}
        disabled={busy || !!draft || view?.status === 'running'} allowModel />}
      {error && <ErrorState title={t(error)} size="sm" retryLabel={t('common.retry')}
        onRetry={view && !restoring ? () => void act(() => client.get(view.runId)) : undefined} />}
      {!view && recent.length > 0 && (
        <SelectField value="" label={t('research.brainstorm.recent')} disabled={busy} size="md"
          onChange={id => { if (id) void act(() => client.get(id)) }}
          options={[{ value: '', label: t('research.brainstorm.new') }, ...recent.map(item => ({
            value: item.runId,
            label: [t(`research.brainstorm.status.${item.status}`), t(`research.brainstorm.stage.${item.stage}`), item.runId].join(' · '),
          }))]} />
      )}
      {view && !showTrial && <Status key={'status/' + view.runId} view={view}>{actions}</Status>}
      {view?.status === 'completed' && !error && !localTrial && (
        <p className={muted}>{t(view.report ? 'research.brainstorm.saveHint' : 'research.brainstorm.receipt')}</p>
      )}
      {!embedded && (!view || restoring) && <ScopeForm busy={busy} selection={selection} restore={view?.budget} onSubmit={submit} />}
      {view && confirm && permission && (
        <ConfirmDialog open title={t('research.brainstorm.resume')} confirmLabel={t('research.brainstorm.authorizeResume')}
          cancelLabel={t('common.cancel')} confirmVariant="primary" onClose={() => setConfirm(false)}
          body={<div className="space-y-2 text-sm leading-5">
            <p>{t('research.brainstorm.resumeHint')}</p>
            {permission.online && <p>{t('research.brainstorm.online')}</p>}
            {permission.model && <p>{t('research.brainstorm.model', { model: selection.model?.label ?? permission.model.id })} · {
              permission.model.kinds.map(kind => t(`research.brainstorm.kind.${kind}`)).join(' · ')
            }</p>}
            {permission.model?.allowPrivate && <p>{t('research.brainstorm.allowPrivate')}</p>}
          </div>}
          onConfirm={() => {
            setConfirm(false)
            void act(() => client.resume(view.runId, { ...permission, requestId: crypto.randomUUID(), confirm: true }))
          }} />
      )}
      {view?.report && !restoring && <ReportView key={view.runId} report={view.report} busy={busy || !!draft} papers={selection.papers}
        trialActions={showTrial ? actions : undefined}
        trialChanges={trial && hypothesis && trialDelta(hypothesis.spec, trial.spec)}
        onDraft={canDraft ? spec => {
          if (!busy && !inFlight.current && !draft && !source && currentRun.current === view.runId && client.current(view.runId)) {
            setDraft({ from: view, spec })
          }
        } : undefined}
        onVerify={verify} onReview={change => void act(() => client.review(view.runId, {
          ...change, requestId: crypto.randomUUID(), expectedRevision: view.revision,
        }))} />}
      {view && showTrial && <Status key={'usage/' + view.runId} view={view} compact />}
      {draft && draft.from === view && (draft.text !== undefined ? canRevise : canDraft) &&
        <TrialDraftDialog spec={draft.spec} busy={busy}
          revision={draft.text !== undefined ? { text: draft.text, hypothesis: hypothesis?.spec } : undefined}
          error={draft.error && t(draft.error)} onSubmit={submitDraft}
          onCancel={() => { if (!inFlight.current) setDraft(undefined) }} />}
      {!embedded && selection.guide?.[language] && (
        <details className="space-y-2 border-t border-[var(--color-border)] pt-2">
          <summary className="cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.brainstorm.guide')}
          </summary>
          <p className={muted + ' whitespace-pre-wrap'}>{selection.guide[language]}</p>
        </details>
      )}
      {source && view && (source.original.ref.kind === 'paper' && selection.papers
        ? <Suspense fallback={<LoadingState label={t('common.loading')} size="sm" />}>
            <PaperOriginal sessionId={selection.sessionId} revision={selection.papers.revision} access={source.access}
              evidence={source.original.ref} onClose={() => setSource(undefined)} />
          </Suspense>
        : <OriginalDialog original={source.original} verifiedSample={showTrial} onClose={() => setSource(undefined)} busy={busy}
            onOpen={() => void act(() => client.openGitHub(view.runId, source.original))} />)}
    </div>
  )
  if (!embedded || !view || localTrial || !view.report || view.status !== 'completed') return workspace
  const candidate = view.report.candidates[0]
  return (
    <div className="min-w-0 space-y-2 text-sm leading-6 [overflow-wrap:anywhere]">
      {candidate && <>
        <h3 className="font-semibold">{t('research.brainstorm.statement')}</h3>
        <p dir="auto">{candidate.statement}</p>
        <p><span className={muted}>{t('research.brainstorm.candidate.counterexample')} · </span>{candidate.counterexample}</p>
        {candidate.critiques[0] && <p><span className={muted}>{t('research.brainstorm.critiques')} · </span>{candidate.critiques[0]}</p>}
      </>}
      {view.reasons.map(reason => <p key={reason} className={muted}>{t(`research.brainstorm.reason.${reason}`)}</p>)}
      <details data-testid="research-assistant-details">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.assistant.details', {
            quotes: view.report.evidence.length, ideas: view.report.candidates.length, calls: view.usage.modelCalls,
          })}
        </summary>
        {workspace}
      </details>
    </div>
  )
}

function Session({ sessionId }: { sessionId: string }) {
  const t = useTranslation()
  const client = useRef<BrainstormClient | undefined>(undefined)
  const [selection, setSelection] = useState<SelectionView>()
  const [error, setError] = useState<TranslationKey>()
  const [loading, setLoading] = useState(false)

  useLayoutEffect(() => () => {
    client.current?.close()
    client.current = undefined
  }, [])

  async function change(enabled: boolean) {
    client.current?.close()
    client.current = undefined
    setError(undefined)
    setSelection(undefined)
    setLoading(enabled)
    if (!enabled) return
    const connection = new BrainstormClient(sessionId, () => {
      if (client.current !== connection) return
      setError('research.brainstorm.expired')
      setSelection(undefined)
      setLoading(false)
    })
    client.current = connection
    try {
      const state = await connection.enable()
      if (!connection.closed) setSelection(state)
    } catch (err) {
      if (connection.closed) return
      connection.close()
      setError(messageFor(err))
    } finally {
      if (client.current === connection) setLoading(false)
    }
  }

  return <>
    <div className="min-w-0">
      <Switch checked={loading || !!selection} onChange={enabled => void change(enabled)}
        label={t('research.brainstorm.enable')} description={t('research.brainstorm.enableHint')} />
    </div>
    {error && <div className="col-span-full"><ErrorState title={t(error)} size="sm" /></div>}
    {loading && <div className="col-span-full"><LoadingState label={t('research.brainstorm.connecting')} size="sm" /></div>}
    {selection && client.current && (
      <div className="col-span-full min-w-0 border-t border-[var(--color-border)] pt-4">
        <BrainstormWorkspace selection={selection} client={client.current} />
      </div>
    )}
  </>
}

export default function Brainstorm({ initialSessionId }: { initialSessionId: string | null }) {
  const t = useTranslation()
  const sessions = useSessionStore(state => state.sessions)
  const [requested, setRequested] = useState(initialSessionId)
  const changing = useServerConnectionStore(state => state.switching || state.activeMode !== 'local')
  const eligible = sessions.filter(item => !item.archived && getSessionWorkspaceState(item) === 'available' &&
    !isSideChatSession(item.id) && researchIdSchema.safeParse(item.id).success)
  const target = eligible.find(item => item.id === requested) ?? eligible[0]
  // New sessions inherit the active provider until prewarm writes it to
  // the session list. Explicit null means the official provider.
  const provider = useProviderStore(state =>
    target?.runtimeProviderId === undefined ? state.activeId : target.runtimeProviderId)
  if (changing) return <ErrorState title={t('research.brainstorm.expired')} />
  if (!target) return <EmptyState title={t('research.brainstorm.noSessions')} variant="plain" />
  return (
    <div className="@container min-w-0 text-[var(--color-text-primary)]">
      <div className="grid min-w-0 grid-cols-1 items-start gap-x-7 gap-y-4 @[660px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <SelectField label={t('research.brainstorm.session')} size="md" value={target.id} onChange={setRequested}
          title={target.workDir || undefined} containerClassName="min-w-0" hint={t('research.workspace.sourceHint')}
          options={eligible.map(item => ({ value: item.id, label: researchSessionLabel(item.id, item.title || t('tabs.untitled'), item.workDir) }))} />
        <Session key={JSON.stringify([target.id, target.projectPath, provider, target.runtimeModelId])} sessionId={target.id} />
      </div>
    </div>
  )
}
