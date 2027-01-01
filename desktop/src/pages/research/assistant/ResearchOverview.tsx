import { useMemo, useState } from 'react'
import { ArrowLeft, Lightbulb, SlidersHorizontal } from 'lucide-react'
import { describeToolStep } from '@/components/chat/activityGroupModel'
import { Badge, StatusDot } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { useResearchLanguage, useResearchTranslation } from '@/pages/research/tree/treeLanguage'
import { BrainstormWorkspace } from '@/pages/research/brainstorm/Brainstorm'
import { ResearchTreeLauncher } from '@/pages/research/tree/ResearchTree'
import { useChatStore } from '@/stores/chatStore'
import { rememberTree, setResearchEnabled, useResearchChannel } from './channel'
import type { Progress } from './run'
import { needsChineseTranslation } from '../../../../../src/shared/researchLanguage'
import { presentObjective, studyPath, type StudyPath } from './studyPath'

const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const section = 'space-y-2 border-t border-[var(--color-border)] pt-4'

function AgentPlan({ path }: { path: StudyPath }) {
  const language = useResearchLanguage(path.question)
  const t = useResearchTranslation(language)
  const original = path.objectives.some(row =>
    [row.question, row.test, row.alternative].some(value => needsChineseTranslation(value, language)))
  return <>
    <h3 className="text-[15px] font-semibold" dir="auto">{path.question}</h3>
    {path.objectives.length > 0 && <section aria-label={t('research.brainstorm.subquestions')} className={section}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">{t('research.brainstorm.subquestions')}</h4>
        <Badge variant="outline">{t('research.tree.status.unverified')}</Badge>
      </div>
      {original && <p className={muted}>{t('research.tree.planOriginal')}</p>}
      {path.objectives.map(row => presentObjective(row, language)).map(item => <div key={item.id} className="space-y-1 border-s-2 border-[var(--color-border)] ps-3 py-1">
        <p dir="auto">{item.question}</p>
        <p className={muted}>{t('research.workspace.alternative')} · <bdi>{item.alternative}</bdi></p>
        <p className={muted}>{t('research.workspace.method')} · <bdi>{item.test}</bdi></p>
      </div>)}
    </section>}
    <section className={section}>
      <h4 className="font-medium">{t('research.workspace.path')}</h4>
      {!path.steps.length && <p className={muted}>{t('research.workspace.noReceipt')}</p>}
      <ol className="space-y-2">
        {path.steps.map(({ call, result }) => {
          const { action, detail } = describeToolStep(call, t, { result })
          const stopped = call.status === 'stopped'
          const waiting = !stopped && !result
          return <li key={call.toolUseId} className="flex items-baseline gap-2">
            <StatusDot tone={stopped || result?.isError ? 'warning' : detail ? 'brand' : 'neutral'} pulse={waiting} />
            <span>{action}</span>
            <span className={muted}>{stopped ? t('research.brainstorm.status.stopped')
              : detail || t('research.workspace.noReceipt')}</span>
          </li>
        })}
      </ol>
      {!!path.steps.length && <p className={muted}>{t('research.workspace.receiptOnly')}</p>}
    </section>
  </>
}

function Materials({ progress }: { progress: Progress }) {
  const t = useResearchTranslation(useResearchLanguage(progress.runs[0]?.view.report?.question))
  const { loaded, dataset, tableHeader, folder } = progress
  const sources = [...(loaded?.titles ?? []), ...(loaded?.repositories ?? []), dataset?.name, tableHeader?.name,
    ...(folder?.entries.map(entry => entry.name) ?? [])].filter(Boolean)
  return <>
    {sources.length > 0 && <section className={section}>
      <h4 className="font-medium">{t('research.workspace.sources')}</h4>
      <ul className={muted + ' max-h-40 overflow-auto'}>
        {sources.map((source, index) => <li dir="auto" key={index}>{source}</li>)}
      </ul>
    </section>}
    {progress.error && <ErrorState size="sm" title={t(progress.error)} />}
    {progress.runs.map(({ view, label }) => {
      const report = view.status === 'completed' && view.report
      return <section key={view.runId} className={section}>
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="font-medium">{label || t(`research.brainstorm.stage.${view.stage}`)}</h4>
          <Badge variant="outline">{t(`research.brainstorm.status.${view.status}`)}</Badge>
        </div>
        {report && <>
          <p dir="auto">{report.question}</p>
          <p className={muted}>{t('research.brainstorm.evidence')} · {report.evidence.length}
            {' · '}{t('research.brainstorm.conflictCounts', { conflicts: report.conflicts.length, gaps: report.gaps.length })}</p>
          {report.candidates.length > 0 && <h4 className="font-medium">{t('research.brainstorm.candidates')}</h4>}
          {report.candidates.map(item => <div key={item.id} className="space-y-1 border-s-2 border-[var(--color-border)] ps-3 py-1">
            <p dir="auto">{item.statement}</p>
            <p className={muted}>{t('research.brainstorm.candidate.counterexample')} · <bdi>{item.counterexample}</bdi></p>
            <p className={muted}>{t('research.brainstorm.candidate.uncertainty')} · <bdi>{item.uncertainty}</bdi></p>
            <p className={muted}>{t(`research.brainstorm.decision.${item.decision}`)}</p>
          </div>)}
        </>}
      </section>
    })}
    {progress.stage === 'ready' && !progress.error && <p className={muted}>{t('research.workspace.reportHint')}</p>}
  </>
}

export default function ResearchOverview({ sessionId, onBack }: { sessionId: string; onBack: () => void }) {
  const slot = useResearchChannel(s => s.active?.sessionId === sessionId && s.active.enabled ? s.active : undefined)
  const messages = useChatStore(s => s.sessions[sessionId]?.messages)
  const path = useMemo(() => messages && studyPath(messages), [messages])
  const language = useResearchLanguage(path?.question ?? slot?.progress?.runs[0]?.view.report?.question)
  const t = useResearchTranslation(language)
  const [advanced, setAdvanced] = useState(false)
  if (!slot) return null
  const { progress, worker, workspace, agent, busy, modules } = slot
  const study = workspace?.study
  const error = agent?.error ?? progress?.recordError
  const target = slot.turn?.target
  const allowModel = !!target && !worker?.restricted &&
    !!study?.selection.model?.label.startsWith(target.provider + ' · ' + target.model + ' · ')
  const blocked = !!busy || !!agent?.recording
  const live = advanced && !blocked && study && !study.client.closed
  return <div className="min-w-0 space-y-4 text-sm leading-6 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="secondary" size="base" onClick={onBack}
        icon={<ArrowLeft size={15} strokeWidth={1.75} aria-hidden />}>{t('research.workspace.back')}</Button>
      {study && <Button variant="ghost" size="base" disabled={blocked} aria-pressed={!!live}
        icon={<SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden />}
        onClick={() => setAdvanced(!advanced)}>{t(live ? 'research.workspace.progress' : 'research.workspace.advanced')}</Button>}
    </header>
    {live ? <BrainstormWorkspace key={study.selection.revision} client={study.client} selection={study.selection} /> : <>
      {modules?.brainstorm === 'connecting' ? <LoadingState variant="inline" label={t('research.workspace.connecting')} />
        : !study && <ErrorState size="sm" title={t('research.workspace.unavailable')} retryLabel={t('common.retry')}
            onRetry={() => workspace ? void workspace.retry() : setResearchEnabled(sessionId, true)} />}
      {error && <ErrorState size="sm" title={t('research.tree.unsaved')} detail={t(error)} />}
      {study && workspace && <ResearchTreeLauncher client={study.client} selection={study.selection}
        disabled={blocked} recorded={slot.index} allowModel={allowModel} language={language}
        allowTranslation={!!study.selection.model && !worker?.restricted && (!slot.turn || allowModel)}
        onReturn={index => rememberTree(worker ?? workspace, index)}
        runs={progress?.runs.map(run => run.view) ?? []} />}
      {busy && <LoadingState variant="inline" label={t(progress?.stage === 'github' ? 'research.assistant.github'
        : progress?.stage === 'reading' ? 'research.assistant.reading' : 'research.brainstorm.status.running')} />}
      {progress ? <Materials progress={progress} /> : path && !slot.turn ? <AgentPlan path={path} /> : !busy && (
        <div className="mx-auto flex max-w-lg flex-col items-center gap-2 py-8 text-center">
          <Lightbulb size={22} strokeWidth={1.75} className="text-[var(--color-text-secondary)]" aria-hidden />
          <h3 className="font-medium">{t('research.workspace.awaiting')}</h3>
          <p className={muted}>{t('research.workspace.empty')}</p>
        </div>
      )}
    </>}
  </div>
}
