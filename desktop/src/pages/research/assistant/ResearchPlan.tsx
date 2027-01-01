import { useId, useMemo, useState } from 'react'
import { ChevronDown, ListChecks } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { useResearchLanguage, useResearchTranslation } from '../tree/treeLanguage'
import { useChatStore } from '@/stores/chatStore'
import { publicPaperUrl, publicRepositoryUrl } from '../../../../../src/shared/researchIndex'
import { ResearchSources } from './ResearchSources'
import { StudyEvidence, StudyReading } from './StudyEvidence'
import type { UIMessage } from '@/types/chat'
import type { TranslationKey } from '@/i18n'
import { folderReadingScope, type ResearchRequest } from './intent'
import { needsChineseTranslation } from '../../../../../src/shared/researchLanguage'
import { useResearchChannel } from './channel'
import { presentObjective, studyPath, type StudyPath } from './studyPath'

type Props = { sessionId: string; messages: readonly UIMessage[]; running: boolean }

const decisions = {
  supported: { key: 'research.plan.supported', tone: 'success' },
  refuted: { key: 'research.plan.refuted', tone: 'info' },
  inconclusive: { key: 'research.plan.inconclusive', tone: 'warning' },
  blocked: { key: 'research.plan.blocked', tone: 'neutral' },
} as const

export function ResearchPlan({ sessionId, messages, running }: Props) {
  const turn = useResearchChannel(s => s.active?.sessionId === sessionId && s.active.enabled ? s.active.turn : undefined)
  const interrupted = useResearchChannel(s => s.active?.sessionId === sessionId && !!s.active.progress?.error)
  const path = useMemo(() => !turn ? studyPath(messages) : undefined, [turn, messages])
  if ((!turn && !path) || turn?.request.catalogOnly) return <StudyReading messages={messages} />
  return <Plan key={JSON.stringify([sessionId, path?.id])} messages={messages} sessionId={sessionId} path={path} running={running}
    request={turn?.request} interrupted={!!turn && interrupted} />
}

function proposedSteps(request?: ResearchRequest): TranslationKey[] {
  if (request?.inventoryFollowUp) return ['research.plan.filterInventory', 'research.plan.listSources']
  if (request?.folderCheck) {
    const steps: TranslationKey[] = ['research.plan.scanFolder']
    if (request.folderCheck.citations) steps.push('research.review.catalogStep')
    if (request.folderCheck.forecast) steps.push('research.review.pairStep')
    return [...steps, 'research.plan.audit']
  }
  if (request?.folderScope === 'auto' || request?.resourceFollowUp) {
    const reading = folderReadingScope(request.question, request.innovate)
    return [
      request.resourceFollowUp ? 'research.plan.filterInventory' : 'research.plan.scanFolder',
      reading ? 'research.plan.locateSource' : 'research.plan.listSources',
    ]
  }
  if (request?.folderScope || request?.tableHeader || request?.dataset) {
    return ['research.plan.scope', 'research.plan.listSources']
  }
  if (request?.localOnly || request?.sync) return ['research.plan.scope', 'research.plan.audit']
  return ['research.plan.scope', 'research.plan.compare', 'research.plan.audit']
}

function Plan({ messages, sessionId, path, request, running, interrupted }: {
  messages: readonly UIMessage[]; sessionId: string; path?: StudyPath; request?: ResearchRequest; running: boolean; interrupted: boolean
}) {
  const language = useResearchLanguage(request?.question ?? path?.question)
  const t = useResearchTranslation(language)
  const agent = useResearchChannel(s => s.active?.sessionId === sessionId && path && s.active.agent?.id === path.id
    ? s.active.agent : undefined)
  function appendSource(url: string) {
    useChatStore.getState().queueComposerPrefill(sessionId, { mode: 'append', text: url })
  }
  const id = useId()
  const [expanded, setExpanded] = useState(true)
  const goals = path?.objectives ?? []
  const original = goals.some(({ question, alternative, test }) =>
    [question, alternative, test].some(field => needsChineseTranslation(field, language)))
  const receipts = path?.receipts
  const review = path?.review
  const notice = path?.pause ? t(`research.plan.pause.${path.pause}`) : path?.job && t(path.job)
  const state = !review && path?.pause ? 'research.plan.paused' : !review && path?.job ? 'research.tree.status.unverified'
    : !review ? 'research.plan.only' : review.status === 'revise' ? 'research.plan.revise'
    : review.status === 'unverified' ? 'research.tree.status.unverified' : 'study.reviewed'
  const status = interrupted ? t('research.plan.incomplete') : !path ? t(request?.localOnly ? 'research.plan.local' : 'research.plan.source')
    : review?.status === 'checked' && review.open ? t('study.openItems', { total: goals.length, pending: review.open })
    : goals.length ? t(state) + ' · ' + t('research.plan.count', { count: goals.length })
    : t(running ? 'research.plan.preparing' : 'research.plan.missing')

  return <section aria-label={t('research.plan.title')} data-testid="research-plan"
    className="mt-2 min-w-0 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-xs leading-5 text-[var(--color-text-secondary)]">
    <div className="flex items-center gap-2">
      <Button size="sm" variant="ghost" onClick={() => setExpanded(value => !value)}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        icon={<ListChecks size={15} strokeWidth={1.75} aria-hidden />}>
        {t('research.plan.title')}
        <ChevronDown className={expanded ? '' : '-rotate-90'} size={13} aria-hidden />
      </Button>
      <span className="min-w-0 truncate" role="status">{status}</span>
      {!!receipts && <span className="ml-auto min-w-0 truncate pr-1 tabular-nums">{t('research.plan.receipts', { count: receipts })}</span>}
    </div>
    {expanded && <div id={id} className="max-h-[min(22vh,14rem)] overflow-y-auto px-2 pb-1 [overflow-wrap:anywhere]">
      {notice && <p aria-live="polite" className="mb-1 text-[var(--color-text-primary)]">{notice}</p>}
      <ResearchSources local={agent?.local} index={path?.sourceIndex} language={language}
        pending={!!agent?.searching || !!(running && path?.awaiting)}
        onUsePaper={item => appendSource(publicPaperUrl(item))}
        onUseRepository={item => appendSource(publicRepositoryUrl(item))} />
      <StudyReading messages={messages} />
      {goals.length ? <>
        {path?.reportsExpired && <p>{t('research.proof.expired')}</p>}
        {path?.fileRequested && review?.status === 'checked' && review.noReadBack &&
          <p>{t('research.plan.noReadBack')}</p>}
        {original && <p>{t('research.tree.planOriginal')}</p>}
        <ol className="list-decimal space-y-2 ps-4 marker:tabular-nums">
          {goals.map(goal => {
            const item = presentObjective(goal, language)
            const decision = review?.status === 'checked' && review.verdicts.get(item.id)
            const trial = path?.trials?.get(item.id)
            return <li key={item.id} className="ps-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <p className="min-w-0 font-medium text-[var(--color-text-primary)]" dir="auto">{item.question}</p>
                {path && <StudyEvidence messages={messages} turn={path.id} t={t} question={item.question}
                  key={decision ? JSON.stringify(decision.links?.map(link => link.id)) : 'pending'}
                  links={decision ? decision.links : undefined} failures={path.failures?.get(item.id)}
                  label={decision ? t(decisions[decision.verdict].key) : undefined}>
                  {decision ? <Badge tone={decisions[decision.verdict].tone}>{t(decisions[decision.verdict].key)}</Badge> : null}
                </StudyEvidence>}
                {review?.status === 'checked' && !decision && <Badge variant="outline">{t('research.plan.recheck')}</Badge>}
                {decision && decision.method && <span>{t(decision.method)}</span>}
                {decision && decision.selection && <span className="tabular-nums">
                  {t('research.plan.selectedRows', decision.selection)}
                </span>}
              </div>
              {trial && <p className="tabular-nums">
                {t(trial.key)}{trial.budget && <> · {t('research.plan.trialBudget', trial.budget)}</>}
              </p>}
              <p>{t('research.workspace.alternative')} · <bdi>{item.alternative}</bdi></p>
              <p>{t('research.workspace.method')} · <bdi>{item.test}</bdi></p>
            </li>
          })}
        </ol>
      </> : (!path || running) && !interrupted ? <ol aria-label={t('research.plan.proposed')}
        className="flex list-decimal flex-wrap gap-x-7 gap-y-0.5 ps-4">
        {proposedSteps(request).map(step => <li key={step}>{t(step)}</li>)}
      </ol> : <p>{t('research.workspace.noReceipt')}</p>}
    </div>}
  </section>
}
