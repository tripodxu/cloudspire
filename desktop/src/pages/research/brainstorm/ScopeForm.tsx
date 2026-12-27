import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Plus, SlidersHorizontal, X } from 'lucide-react'
import { MAX_RESEARCH_UNIT_CHARS } from '../../../../../src/shared/research'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { Kind, LocalTrial, RunInput, SelectionView } from '@/pages/research/brainstorm/client'
import { LocalTrialForm, localTrialBudget, type TrialRevision } from '@/pages/research/brainstorm/LocalTrialForm'

type Material = RunInput['materials'][number]
type Budget = RunInput['budget']
const empty = (): Material => ({ title: '', text: '' })
const defaults = { calls: 0, tokens: 0, concurrency: 1, seconds: 120 }
const bounds = { calls: [0, 12], tokens: [0, 1_048_576], concurrency: [1, 2], seconds: [10, 1800] } as const
const limits = Object.keys(bounds) as (keyof Budget)[]
const disclosure = 'cursor-pointer rounded-[var(--radius-sm)] py-1 text-xs font-medium text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'

function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter(value => value !== item) : [...items, item]
}

type Props = {
  selection: SelectionView
  busy: boolean
  restore?: Budget
  onSubmit: (input: RunInput) => void
}

function useRunIntent({ busy, onSubmit }: Pick<Props, 'busy' | 'onSubmit'>) {
  const last = useRef<{ body: string; requestId: string } | null>(null)
  function commit(intent: Omit<RunInput, 'requestId'>) {
    if (busy) return
    // A lost 202 may still have started work. Only a changed intent gets another request ID.
    const body = JSON.stringify(intent)
    if (last.current?.body !== body) last.current = { body, requestId: crypto.randomUUID() }
    onSubmit({ ...intent, requestId: last.current.requestId })
  }
  return { commit, clear: () => { last.current = null } }
}

export function TrialDraftDialog({ spec, revision, busy, error, onCancel, onSubmit }: Pick<Props, 'busy' | 'onSubmit'> & {
  spec: LocalTrial
  revision?: TrialRevision
  error?: string
  onCancel: () => void
}) {
  const t = useTranslation()
  const language = useSettingsStore(state => state.locale)
  const { commit } = useRunIntent({ busy, onSubmit })
  return (
    <Modal open width={824} typography="interface"
      title={t(revision ? 'research.brainstorm.trialResult.revise' : 'research.brainstorm.trialDraft.open')}
      onClose={() => { if (!busy) onCancel() }}>
      <fieldset disabled={busy} className="@container min-w-0 space-y-3 [overflow-wrap:anywhere]">
        {error && <ErrorState size="sm" title={error} />}
        <LocalTrialForm initial={spec} revision={revision} busy={busy} language={language} restoring={false}
          onSubmit={commit} onCancel={onCancel} />
      </fieldset>
    </Modal>
  )
}

export function ScopeForm({ selection, busy, restore, onSubmit }: Props) {
  const t = useTranslation()
  const language = useSettingsStore(state => state.locale)
  const [local, setLocal] = useState(false)
  const [question, setQuestion] = useState('')
  const [drafts, setDrafts] = useState<Material[]>([empty()])
  const [selectedPapers, setSelectedPapers] = useState(false)
  const [sourceIds, setSourceIds] = useState<string[]>([])
  const [online, setOnline] = useState(false)
  const [modelKinds, setModelKinds] = useState<Kind[]>([])
  const [allowPrivate, setAllowPrivate] = useState(false)
  const [strategy, setStrategy] = useState<RunInput['strategy']>('batch')
  const [budget, setBudget] = useState(restore ?? defaults)
  const { commit, clear } = useRunIntent({ busy, onSubmit })

  const budgetError = useId()
  const sourceError = useId()
  const pendingTitle = useRef<number | null>(null)
  const titles = useRef<Array<HTMLInputElement | null>>([])
  useLayoutEffect(() => {
    if (pendingTitle.current === null) return
    titles.current[pendingTitle.current]?.focus()
    pendingTitle.current = null
  }, [drafts.length])

  const papers = selection.selection.papers && selection.available.includes('papers') ? selection.papers : undefined
  const github = selection.selection.github && selection.available.includes('github') ? selection.github : undefined
  const chosen = github?.subscriptions.filter(item => sourceIds.includes(item.id)) ?? []
  const hasPrivate = chosen.some(item => item.private)
  const hasPublic = chosen.some(item => !item.private)
  const canVerify = hasPrivate && online
  const materials = drafts.filter(item => item.text.trim()).map(item => ({
    title: item.title.trim(), text: item.text, ...(item.upstream?.trim() ? { upstream: item.upstream.trim() } : {}),
  }))
  const kinds: Kind[] = []
  if (materials.length) kinds.push('artifact')
  if (selectedPapers && papers?.expectedPicks.some(item => !!item.sourceRevision)) kinds.push('paper')
  if (canVerify || hasPublic) kinds.push('github')
  const model = selection.model
  const hasModel = !!model && budget.calls > 0 && budget.tokens > 0
  const grants = hasModel ? modelKinds.filter(item => kinds.includes(item)) : []
  const overLimit = drafts.some(item => item.text.length > MAX_RESEARCH_UNIT_CHARS) ||
    drafts.reduce((sum, item) => sum + item.text.length, 0) > 192_000 || chosen.length > 64 ||
    (selectedPapers && (papers?.expectedPicks.length ?? 0) > 64)
  const incomplete = drafts.some(item => (drafts.length > 1 || item.title.trim() || item.upstream?.trim() || item.text.trim()) &&
    (!item.text.trim() || !item.title.trim()))
  const grantHasContent = grants.some(kind => kind !== 'github' || hasPublic || (canVerify && allowPrivate))
  const invalidBudget = limits.some(key => !Number.isInteger(budget[key]) ||
    budget[key] < bounds[key][0] || budget[key] > bounds[key][1]) ||
    (budget.calls > 0 || budget.tokens > 0) && (!hasModel || !grantHasContent)
  const ready = !overLimit && !incomplete && !invalidBudget && !!question.trim() &&
    !!(materials.length || (selectedPapers && papers) || chosen.length)

  function resetModel() {
    setAllowPrivate(false)
    setModelKinds([])
  }

  function edit(index: number, patch: Partial<Material>) {
    setDrafts(items => items.map((item, i) => i === index ? { ...item, ...patch } : item))
    resetModel()
  }

  function submit() {
    if (!ready || busy) return
    commit({
      question: question.trim(), language, materials, budget, strategy,
      chosen: {
        online: canVerify,
        ...(selectedPapers && papers ? { papers } : {}),
        ...(github && chosen.length ? {
          github: { revision: github.revision, epoch: github.epoch, sourceIds: chosen.map(item => item.id) },
        } : {}),
      },
      ...(model && hasModel ? { model: {
        id: model.id, kinds: grants, allowPrivate: canVerify && grants.includes('github') && allowPrivate,
      } } : {}),
    })
  }

  const canCalculate = selection.localTrialVersion === 1 &&
    (!restore || limits.every(key => restore[key] === localTrialBudget[key]))
  const intro = <>
    {restore && <p className="text-sm leading-6">{t('research.brainstorm.restoreHint')}</p>}
    {canCalculate && <SegmentedControl label={t('research.brainstorm.trialInput.mode')} appearance="chip"
      value={local ? 'trial' : 'study'} items={[
        { value: 'study', label: t('research.brainstorm.trialInput.study') },
        { value: 'trial', label: t('research.brainstorm.trialInput.trial') },
      ]} onChange={mode => {
        if (busy || (mode === 'trial') === local) return
        setLocal(mode === 'trial')
        resetModel()
        setOnline(false)
        clear()
      }} />}
  </>
  if (canCalculate && local) return (
    <fieldset disabled={busy} className="@container min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {intro}
      <LocalTrialForm busy={busy} language={language} restoring={!!restore} onSubmit={commit} />
    </fieldset>
  )

  return (
    <fieldset disabled={busy} className="@container min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {intro}
      <TextArea rows={2} label={t('research.brainstorm.question')} placeholder={t('research.brainstorm.questionHint')}
        maxLength={1024} required value={question} onChange={e => { setQuestion(e.target.value); resetModel() }} />
      <div className="grid min-w-0 items-start gap-5 @[700px]:grid-cols-[minmax(0,1fr)_minmax(286px,0.72fr)]">
        <section className="@container min-w-0 space-y-3" aria-label={t('research.brainstorm.materials')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('research.brainstorm.materials')}</h3>
            <Button size="sm" variant="ghost" disabled={drafts.length >= 12}
              icon={<Plus size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => {
                pendingTitle.current = drafts.length
                setDrafts([...drafts, empty()])
                resetModel()
              }}>
              {t('research.brainstorm.add')}
            </Button>
          </div>
          {papers?.expectedPicks.length ? (
            <div className="border-t border-[var(--color-border)] pt-3">
              <Checkbox label={t('research.brainstorm.kind.paper')} checked={selectedPapers}
                description={t('research.brainstorm.paperHint', { count: papers.expectedPicks.length })}
                onChange={() => { setSelectedPapers(!selectedPapers); resetModel() }} />
              <details className="ml-6 min-w-0">
                <summary className={disclosure}>{t('research.library.revision')} · {papers.expectedPicks.length}</summary>
                <ol tabIndex={0} className={muted + ' scrollbar-autohide max-h-32 list-decimal overflow-auto pl-5 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'}>
                  {papers.expectedPicks.map(pick => (
                    <li key={pick.sourceId} className="break-all">
                      {pick.id} · {pick.revision} · {pick.sourceId} · {pick.sourceRevision ?? t('research.brainstorm.gap.metadata')}
                    </li>
                  ))}
                </ol>
              </details>
            </div>
          ) : null}
          {github?.subscriptions.length ? (
            <fieldset className="min-w-0 space-y-1.5">
              <legend className="mb-1 flex items-center gap-2 text-sm font-medium">
                {t('research.brainstorm.kind.github')}
                <span className={muted + ' tabular-nums'}>{chosen.length} / {github.subscriptions.length}</span>
              </legend>
              <div className="scrollbar-autohide max-h-40 space-y-2 overflow-y-auto p-1">
                {github.subscriptions.map(sub => (
                  <Checkbox key={sub.id} label={<span dir="auto">{sub.label}</span>}
                    description={sub.private ? t('research.brainstorm.private') : undefined}
                    checked={sourceIds.includes(sub.id)} onChange={() => {
                      setSourceIds(toggle(sourceIds, sub.id))
                      setOnline(false)
                      resetModel()
                    }} />
                ))}
              </div>
              <details className="ml-6">
                <summary className={disclosure}>{t('research.github.revision')}</summary>
                <p className={muted + ' break-all'}>{github.revision}</p>
              </details>
              {hasPrivate && <Checkbox label={t('research.brainstorm.online')} checked={online}
                description={t('research.brainstorm.onlineHint')}
                onChange={() => { setOnline(!online); resetModel() }} />}
            </fieldset>
          ) : null}
          {drafts.map((item, index) => (
            <div key={index} className="min-w-0 space-y-2 border-t border-[var(--color-border)] pt-3">
              <div className="grid min-w-0 items-end gap-2 @[440px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="flex min-w-0 items-end gap-1">
                  <Input size="md" containerClassName="min-w-0 flex-1" maxLength={120}
                    ref={node => { titles.current[index] = node }}
                    label={t('research.brainstorm.materialTitle', { n: index + 1 })}
                    aria-describedby={incomplete && !item.title.trim() ? sourceError : undefined}
                    value={item.title} onChange={e => edit(index, { title: e.target.value })} />
                  {drafts.length > 1 && (
                    <IconButton label={t('research.brainstorm.remove', { n: index + 1 })} hoverTone="danger"
                      icon={<X size={15} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => {
                        pendingTitle.current = Math.min(index, drafts.length - 2)
                        setDrafts(drafts.filter((_, i) => i !== index))
                        resetModel()
                      }} />
                  )}
                </div>
                <Input size="md" containerClassName="min-w-0" label={t('research.brainstorm.upstream')}
                  placeholder={t('research.library.source.identifier')} title={t('research.brainstorm.upstreamHint')}
                  maxLength={120}
                  value={item.upstream ?? ''} onChange={e => edit(index, { upstream: e.target.value })} />
              </div>
              <TextArea label={t('research.brainstorm.paste', { n: index + 1 })} rows={3}
                aria-describedby={overLimit || (incomplete && !item.text.trim()) ? sourceError : undefined}
                aria-invalid={item.text.length > MAX_RESEARCH_UNIT_CHARS || undefined}
                placeholder={t('research.brainstorm.materialHint')} value={item.text}
                onChange={e => edit(index, { text: e.target.value })} />
            </div>
          ))}
          {(overLimit || incomplete) && <div id={sourceError} className="space-y-1">
            {overLimit && <ErrorState size="sm" title={t('research.brainstorm.tooLarge')} />}
            {incomplete && <p role="status" className={muted}>{t('research.brainstorm.incomplete')}</p>}
          </div>}
          {(!papers?.expectedPicks.length || !github?.subscriptions.length) && (
            <div className="space-y-3 border-t border-[var(--color-border)] pt-3">
              {!papers?.expectedPicks.length && <Checkbox disabled label={t('research.brainstorm.kind.paper')}
                description={t('research.brainstorm.paperMissing')} />}
              {!github?.subscriptions.length && <Checkbox disabled label={t('research.brainstorm.kind.github')}
                description={t('research.brainstorm.githubMissing')} />}
            </div>
          )}
        </section>
        <Card surface="low" padding="md" className="min-w-0">
          <fieldset className="min-w-0 space-y-3">
            <legend className="flex items-center gap-2 text-sm font-semibold">
              <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              {t('research.brainstorm.limits')}
            </legend>
            <p className={muted}>{t('research.brainstorm.localHint')}</p>
            <div className="grid grid-cols-2 items-end gap-3">
              {limits.map(key => (
                <Input key={key} size="md" label={t(`research.brainstorm.budget.${key}`)} type="number" step={1}
                  containerClassName="min-w-0" aria-describedby={invalidBudget ? budgetError : undefined}
                  disabled={!!restore || (!model && (key === 'tokens' || key === 'calls'))}
                  min={bounds[key][0]} max={bounds[key][1]} tabularNums
                  value={Number.isNaN(budget[key]) ? '' : budget[key]}
                  onChange={e => {
                    setBudget({ ...budget, [key]: e.target.valueAsNumber })
                    resetModel()
                  }} />
              ))}
            </div>
            {!model && <p className={muted}>{t('research.brainstorm.noProvider')}</p>}
            {model && hasModel && (
              <fieldset className="min-w-0 space-y-2">
                <legend className="w-full border-t border-[var(--color-border)] pt-3 text-sm font-semibold">
                  {t('research.brainstorm.model', { model: model.label })}
                </legend>
                <p className={muted}>{t('research.brainstorm.modelHint')}</p>
                {kinds.map(kind => (
                  <Checkbox key={kind} label={t(`research.brainstorm.kind.${kind}`)}
                    checked={grants.includes(kind)} onChange={() => {
                      setModelKinds(toggle(modelKinds, kind))
                      setAllowPrivate(false)
                    }} />
                ))}
                {canVerify && grants.includes('github') && (
                  <Checkbox label={t('research.brainstorm.allowPrivate')} checked={allowPrivate}
                    onChange={() => setAllowPrivate(!allowPrivate)} />
                )}
                <SelectField label={t('research.brainstorm.strategy')} size="md" value={strategy}
                  onChange={value => { setStrategy(value); resetModel() }} options={(['batch', 'dispute'] as const).map(value => ({
                    value, label: t(`research.brainstorm.strategy.${value}`),
                  }))} />
              </fieldset>
            )}
            {invalidBudget && <div id={budgetError}><ErrorState size="sm" title={t('research.brainstorm.budgetHint')} /></div>}
          </fieldset>
        </Card>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-3 border-t border-[var(--color-border)] pt-3">
        <Button onClick={submit} loading={busy} disabled={!ready} className="max-w-full">
          {restore ? t('research.brainstorm.authorizeResume') : hasModel
            ? t('research.brainstorm.startModel', { calls: budget.calls, tokens: budget.tokens })
            : t('research.brainstorm.start')}
        </Button>
      </div>
    </fieldset>
  )
}
