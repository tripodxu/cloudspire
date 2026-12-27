import { useId, useMemo, useState, type ReactNode } from 'react'
import { BookOpen, PencilLine } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import type { Candidate, LocalTrial, Original, Report, ReviewInput, SelectionView } from '@/pages/research/brainstorm/client'
import { localTrialSchema } from '../../../../../src/shared/researchLocalTrial'
import { LocalTrialReport } from '@/pages/research/brainstorm/LocalTrialReport'
import type { TrialDelta } from './TrialChanges'
import {
  decisions, disputeLabel, facts, fields, locator, rankings, sourceKind, steps, type Links, type Quote,
} from '@/pages/research/brainstorm/record'

type Props = {
  report: Report
  papers?: SelectionView['papers']
  busy: boolean
  onReview: (change: Pick<ReviewInput, 'candidateId' | 'decision' | 'statement'>) => void
  onVerify: (item: Quote) => void
  onDraft?: (spec: LocalTrial) => void
  trialActions?: ReactNode
  trialChanges?: TrialDelta
}

const focus = 'cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'
const text = 'whitespace-pre-wrap break-words text-[13px] leading-5 [overflow-wrap:anywhere]'
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const heading = 'whitespace-pre-wrap text-sm font-medium leading-6 [overflow-wrap:anywhere]'
const section = 'min-w-0 space-y-2 border-t border-[var(--color-border)] pt-3'
const tabs = ['works', 'conflicts', 'candidates', 'evidence'] as const

function displayTitle(item: Quote, papers: Props['papers']) {
  if (item.ref.kind !== 'paper') return item.title
  const pick = papers?.expectedPicks.find(row =>
    row.sourceId === item.ref.sourceId && row.sourceRevision === item.ref.revision)
  if (!pick) return item.title
  // Only move the exact edition suffix attached by the host into the disclosure.
  // A title may itself contain separators, or be the only label for an old record.
  const suffix = ' · ' + pick.id + ' · ' + pick.revision
  return item.title.endsWith(suffix) ? item.title.slice(0, -suffix.length).trim() || item.title : item.title
}

function SourceDetails({ item, upstream, edition }: {
  item: Pick<Quote, 'ref'>; upstream?: string; edition?: string
}) {
  const t = useTranslation()
  return (
    <details className="min-w-0">
      <summary className={focus}>{t('research.library.revision')}</summary>
      {edition && <p dir="auto" className={muted + ' [overflow-wrap:anywhere]'}>{edition}</p>}
      {upstream && <p className={muted + ' break-all'}>{upstream}</p>}
      <p className={muted + ' break-all'}>{locator(item)}</p>
    </details>
  )
}

function Fields({ items }: { items: [string, string][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-[minmax(0,0.85fr)_minmax(0,2fr)] gap-x-3 gap-y-1.5 [overflow-wrap:anywhere]">
      {items.filter(([, value]) => value).map(([label, value]) => (
        <div className="contents" key={label}>
          <dt className={muted}>{label}</dt>
          <dd dir="auto" className={text}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return (
    <section className="space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      <ul className="list-disc space-y-1 pl-5">
        {items.map((item, i) => <li dir="auto" key={i} className={text}>{item}</li>)}
      </ul>
    </section>
  )
}

function Editor({ item, onClose, onReview }: {
  item: Candidate; onClose: () => void; onReview: Props['onReview']
}) {
  const t = useTranslation()
  const [decision, setDecision] = useState(item.decision)
  const [statement, setStatement] = useState(item.statement)
  return (
    <Modal open onClose={onClose} title={t('research.brainstorm.review')} typography="interface" footer={
      <>
        <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        <Button disabled={!statement.trim()} onClick={() => {
          onReview({ candidateId: item.id, decision, statement: statement.trim() })
          onClose()
        }}>{t('common.save')}</Button>
      </>
    }>
      <div className="space-y-3">
        <TextArea label={t('research.brainstorm.statement')} value={statement} maxLength={1500} rows={5}
          onChange={e => setStatement(e.target.value)} hint={t('research.brainstorm.editHint')} />
        <SelectField value={decision} label={t('research.brainstorm.decision')} onChange={setDecision}
          options={decisions.map(value => ({ value, label: t(`research.brainstorm.decision.${value}`) }))} />
      </div>
    </Modal>
  )
}

export function OriginalDialog({ original, onClose, busy, onOpen, verifiedSample }: {
  original: Original; onClose: () => void; busy?: boolean; onOpen?: () => void; verifiedSample?: boolean
}) {
  const t = useTranslation()
  const { start, end } = original.ref
  const pane = 'max-h-[42vh] overflow-auto rounded-[var(--radius-md)] border border-[var(--color-border)] p-3 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'
  return (
    <Modal open width={760} onClose={onClose} title={t('research.brainstorm.source')} typography="interface">
      <div className="space-y-3">
        <h3 dir="auto" className="break-all text-sm font-medium">{original.title}</h3>
        <SourceDetails item={original} />
        <p className={muted}>{t(verifiedSample ? 'research.brainstorm.sampleVerified' : 'research.brainstorm.verified')}</p>
        {original.github && onOpen && <div className="flex flex-wrap items-center gap-2">
          <span className={muted + ' break-all'}>{original.github.repo} {original.github.sha}</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={onOpen}>{t('research.github.original')}</Button>
        </div>}
        {/* Nine-column tab stops align issue_time and valid_time with YYYY-MM-DDTHH:mmZ without changing the TSV. */}
        {verifiedSample ? (
          <pre role="region" dir="ltr" tabIndex={0} aria-label={t('research.brainstorm.trialResult.verify')}
            className={pane + ' whitespace-pre font-mono text-[13px] leading-5 [tab-size:9]'}>{original.original}</pre>
        ) : (
          <div dir="auto" tabIndex={0} className={pane + ' ' + text}>
            {original.original.slice(0, start)}
            <mark ref={node => node?.scrollIntoView?.({ block: 'center' })}
              className="bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]">{original.quote}</mark>
            {original.original.slice(end)}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function ReportView(props: Props) {
  if (props.report.localTrial !== undefined) {
    return <LocalTrialReport report={props.report} busy={props.busy} onVerify={props.onVerify}
      actions={props.trialActions} changes={props.trialChanges} />
  }
  return <ResearchReport {...props} />
}

function TrialOffer({ item, busy, onDraft }: {
  item: Candidate
  busy: boolean
  onDraft: (spec: LocalTrial) => void
}) {
  const t = useTranslation()
  const id = useId()
  if (item.edited !== false || typeof item.original !== 'string' || !item.original.trim() || item.statement !== item.original ||
      (item.decision !== 'open' && item.decision !== 'keep')) return null
  const parsed = localTrialSchema.safeParse(item.trialDraft)
  if (!parsed.success) return null
  const spec = parsed.data
  const time = new Date(spec.endTime).toISOString().replace('T', ' ').replace(':00.000Z', '')
  return (
    <Card surface="low" padding="md" className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 [overflow-wrap:anywhere]" id={id}>
        <p className={muted}>{t('research.brainstorm.trialDraft.review')}</p>
        <p className={heading}>{spec.method === 'rain-24h'
          ? t('research.brainstorm.trialDraft.rain', { threshold: spec.threshold })
          : t('research.brainstorm.trialDraft.paired', {
            threshold: spec.threshold, unit: spec.unit === '1' ? t('research.brainstorm.trialResult.unitless') : spec.unit,
          })}</p>
        <p className={muted}>{spec.method === 'paired-mae' &&
          t('research.brainstorm.trialDraft.pairs', { count: spec.count, hours: spec.stepHours }) + ' · '}
          {t('research.brainstorm.trialDraft.end', { time })}</p>
      </div>
      <Button variant="secondary" size="sm" aria-describedby={id} aria-disabled={busy}
        className="aria-disabled:opacity-50" onClick={() => !busy && onDraft(spec)}>
        {t('research.brainstorm.trialDraft.open')}
      </Button>
    </Card>
  )
}

function ResearchReport({ report, busy, onReview, onVerify, papers, onDraft }: Props) {
  const t = useTranslation()
  const [tab, setTab] = useState<(typeof tabs)[number]>('works')
  const [editing, setEditing] = useState<Candidate>()
  const [left, setLeft] = useState('')
  const [right, setRight] = useState('')
  const sources = useMemo(() => new Map(report.evidence.map((item, i) => [item.ref.digest, { item, n: i + 1 }])), [report])
  const comparison = left && right ? [left, right] : []
  const options = report.candidates.map((item, i) => ({ value: item.id, label: `${i + 1} · ${item.statement}` }))

  function citations(links: Links) {
    return (
      <div role="group" aria-label={t('research.brainstorm.source')} className="flex flex-wrap items-center gap-2">
        {links.map(({ claimId, ref, relation }) => {
          const source = sources.get(ref.digest)
          const key = [claimId, relation, ref.digest].join('/')
          if (!source) return <Badge key={key} tone="warning">{t('research.brainstorm.gap.unavailable')}</Badge>
          const label = t(`research.brainstorm.relation.${relation}`) + ' [' + source.n + ']'
          const title = t(`research.brainstorm.origin.${sourceKind(source.item)}`) + ' · ' + displayTitle(source.item, papers)
          return (
            <Button key={key} size="sm" aria-disabled={busy} className="aria-disabled:opacity-50" variant={relation === 'background' ? 'ghost' : 'secondary'}
              icon={<BookOpen size={14} strokeWidth={1.75} aria-hidden="true" />}
              aria-label={label + ' · ' + t('research.brainstorm.source') + ' · ' + title}
              title={title + ' · ' + locator(source.item)} onClick={() => !busy && onVerify(source.item)}>
              {label}
            </Button>
          )
        })}
      </div>
    )
  }

  return (
    <div className="@container min-w-0 space-y-4 border-t border-[var(--color-border)] pt-4 [overflow-wrap:anywhere]">
      <div className="space-y-1.5">
        <h3 dir="auto" className="whitespace-pre-wrap text-[18px] font-semibold leading-6">{report.question}</h3>
        <p className={muted}>{t('research.brainstorm.caution')}</p>
      </div>
      <SegmentedControl as="tablist" size="sm" appearance="chip" label={t('research.brainstorm.results')} value={tab} onChange={setTab}
        items={tabs.map(value => ({
          value, label: value === 'conflicts'
            ? t('research.brainstorm.conflictCounts', { conflicts: report.conflicts.length, gaps: report.gaps.length })
            : t(`research.brainstorm.${value}`) + ' · ' + report[value].length,
        }))} />
      <div role="tabpanel" aria-label={t(`research.brainstorm.${tab}`)} tabIndex={0}
        className="min-w-0 space-y-4 rounded-[var(--radius-md)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        {tab === 'works' && <>
          <List title={t('research.brainstorm.subquestions')} items={report.subquestions} />
          {report.queries.length > 0 && <details>
            <summary className={focus}>{t('research.brainstorm.queries')} · {report.queries.length}</summary>
            <p dir="auto" className={muted}>{report.queries.join(' · ')}</p>
          </details>}
          {!report.works.length && <EmptyState size="sm" title={t('research.brainstorm.noMatches')} />}
          {report.works.map(work => (
            <article key={work.id} className={section}>
              <p dir="auto" className={heading}>{work.text}</p>
              <Fields items={facts.map(key => [t(`research.brainstorm.facts.${key}`), work[key].join(' · ')])} />
              {citations(work.links)}
            </article>
          ))}
        </>}
        {tab === 'conflicts' && <>
          <p className={muted}>{t(report.conflicts.length ? 'research.brainstorm.conflictHint' : 'research.brainstorm.noConflict')}</p>
          {report.conflicts.map((item, index) => (
            <article key={index} className={section}>
              <p dir="auto" className={heading}>{item.claim}</p>
              {citations(item.links)}
            </article>
          ))}
          <List title={t('research.brainstorm.gaps')} items={report.gaps} />
          <List title={t('research.brainstorm.combinations')} items={report.combinations} />
        </>}
        {tab === 'candidates' && <>
          {!options.length && <EmptyState size="sm" title={t('research.brainstorm.noCandidates')} />}
          {options.length > 2 && <div className="grid min-w-0 gap-3 @[460px]:grid-cols-2">
            {[left, right].map((value, index) => (
              <SelectField key={index} value={value} size="md" containerClassName="min-w-0" label={t('research.brainstorm.compare', { n: index + 1 })}
                onChange={index ? setRight : setLeft}
                options={[{ value: '', label: t('research.brainstorm.all') }, ...options.filter(option => option.value !== (index ? left : right))]} />
            ))}
          </div>}
          <div className={options.length > 1 ? 'grid min-w-0 gap-3 @[680px]:grid-cols-2' : ''}>
            {(comparison.length ? comparison.map(id => report.candidates.find(item => item.id === id)!) : report.candidates)
              .map(item => (
                <Card key={item.id} as="article" surface="low" className="min-w-0 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={item.decision === 'keep' ? 'success' : 'neutral'}>{t(`research.brainstorm.decision.${item.decision}`)}</Badge>
                    <Badge>{t(item.edited ? 'research.brainstorm.edited' : 'research.brainstorm.inference')}</Badge>
                    <Button className="ml-auto" size="base" variant="secondary" disabled={busy}
                      icon={<PencilLine size={14} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => setEditing(item)}>
                      {t('research.brainstorm.review')}
                    </Button>
                  </div>
                  <p dir="auto" className={heading}>{item.statement}</p>
                  {item.edited && <>
                    <p className={muted + ' border-t border-[var(--color-border)] pt-3'}>{t('research.brainstorm.originalOnly')}</p>
                    <List title={t('research.brainstorm.inference')} items={[item.original]} />
                  </>}
                  {item.disputed && <Badge tone="warning">{t(disputeLabel(item, sources))}</Badge>}
                  {citations(item.links)}
                  <Fields items={fields.map(key => [t(`research.brainstorm.candidate.${key}`), item[key]])} />
                  <List title={t('research.brainstorm.critiques')} items={item.critiques} />
                  <details className={section}>
                    <summary className={focus}>{t('research.brainstorm.plan')}</summary>
                    <Fields items={steps.map(key => [t(`research.brainstorm.plan.${key}`), item.plan[key]])} />
                  </details>
                  {onDraft && item.trialDraft !== undefined && <TrialOffer item={item} busy={busy || !!editing} onDraft={onDraft} />}
                  <details className="space-y-2">
                    <summary className={focus}>{t('research.brainstorm.ranking')}</summary>
                    <Fields items={rankings.map(key => [t(`research.brainstorm.rank.${key}`), item.reasons[key]])} />
                  </details>
                </Card>
              ))}
          </div>
          {editing && <Editor item={editing} onReview={onReview} onClose={() => setEditing(undefined)} />}
        </>}
        {tab === 'evidence' && <>
          {!report.evidence.length && <EmptyState size="sm" title={t('research.brainstorm.noMatches')} />}
          {report.evidence.map((item, i) => (
            <article key={item.ref.digest} className={section}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge>{t(`research.brainstorm.origin.${sourceKind(item)}`)}</Badge>
                <h4 dir="auto" className="min-w-0 flex-1 basis-44 text-sm font-medium [overflow-wrap:anywhere]">[{i + 1}] {displayTitle(item, papers)}</h4>
                <Button aria-disabled={busy} className="aria-disabled:opacity-50" variant="secondary" size="base"
                  icon={<BookOpen size={14} strokeWidth={1.75} aria-hidden="true" />}
                  aria-label={t('research.brainstorm.source') + ' · [' + (i + 1) + '] ' + displayTitle(item, papers)}
                  onClick={() => !busy && onVerify(item)}>
                  {t('research.brainstorm.source')}
                </Button>
              </div>
              <blockquote dir="auto" className={text + ' border-s-2 border-[var(--color-border-strong)] ps-3'}>
                {item.quote}
              </blockquote>
              <SourceDetails item={item} upstream={item.upstream} edition={item.ref.kind === 'paper' ? item.title : undefined} />
            </article>
          ))}
        </>}
      </div>
    </div>
  )
}
