import { BookOpen, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation } from '@/i18n'
import { BrainstormWorkspace } from '@/pages/research/brainstorm/Brainstorm'
import { clearResearch, confirmFollow, useResearchChannel } from './channel'

export default function ResearchResponse({ sessionId }: { sessionId: string }) {
  const t = useTranslation()
  const slot = useResearchChannel(s => s.active?.sessionId === sessionId ? s.active : undefined)
  if (!slot) return null
  const { progress, worker, busy } = slot
  const request = slot.turn?.request
  const selected = progress?.loaded
  const current = progress?.runs[progress.runs.length - 1]?.view
  const waiting = request?.confirmFollow
  const label = current?.status === 'running' ? t(`research.brainstorm.stage.${current.stage}`) : progress?.stage === 'github' ? t('research.assistant.github')
    : progress?.stage === 'reading' ? t('research.assistant.reading') : t('research.brainstorm.connecting')
  const title = request?.samples.length ? t('research.brainstorm.trialInput.trial')
    : request?.innovate ? t('research.brainstorm.title')
      : request?.repositories.length ? t('research.github.title') : t('research.library.title')
  return (
    <section data-testid="research-assistant-response" data-stage={waiting ? 'confirm' : progress?.stage ?? 'starting'}
      className="@container mx-auto w-full min-w-0 max-w-[var(--chat-content-max-width)] space-y-3 py-4 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">
      {request?.question && <div className="flex justify-end">
        <p dir="auto" className="max-w-[88%] whitespace-pre-wrap rounded-[var(--radius-xl)] bg-[var(--color-surface-hover)] px-3 py-2 text-sm leading-6">{request.question}</p>
      </div>}
      <header className="flex min-w-0 items-center gap-2">
        <BookOpen size={16} strokeWidth={1.75} aria-hidden="true" />
        <h2 className="text-sm font-semibold">{title}</h2>
        {progress?.model && <span className="min-w-0 truncate text-xs text-[var(--color-text-secondary)]">{progress.model}</span>}
        <div className="ms-auto">
          {busy
            ? <Button size="sm" variant="secondary" onClick={() => clearResearch(sessionId, true)}>{t('common.stop')}</Button>
            : <IconButton icon={<X size={15} strokeWidth={1.75} />} size="sm" tone="muted"
                label={t('common.close')} onClick={() => clearResearch(sessionId, true)} />}
        </div>
      </header>
      {waiting && request && <div className="space-y-2 text-sm leading-6">
        <p>{t(request.sync ? 'research.assistant.askSync' : 'research.assistant.askFollow', { names: request.repositories.join(', ') })}</p>
        <Button size="base" onClick={() => confirmFollow(sessionId)}>{t('research.github.follow')}</Button>
      </div>}
      {selected && <div className="space-y-1 text-[13px] leading-5 text-[var(--color-text-secondary)]">
        {!!selected.titles.length && <details>
          <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.assistant.selected', { count: selected.titles.length, readable: selected.readable })}
            {selected.titles.length === 1 && ' · ' + selected.titles[0]}
          </summary>
          <ul className="mt-1 list-disc space-y-1 ps-5">
            {selected.titles.map((name, i) => <li dir="auto" key={i}>{name}</li>)}
          </ul>
        </details>}
        {!!selected.repositories.length && <p>{request?.innovate && <>{t('research.github.title')} · </>}{selected.repositories.join(', ')} · {
          selected.inserted === undefined ? t('research.github.offline') : t('research.github.notice', { count: selected.inserted })
        }</p>}
        {selected.incomplete && (selected.inserted !== undefined || !selected.repositories.length || request?.innovate) && (
          <p>{t('research.assistant.partial')}</p>
        )}
        {!busy && !progress?.error && !request?.innovate && selected.readable > 0 &&
          <p>{t('research.assistant.imported')}</p>}
      </div>}
      {busy && <LoadingState label={label} variant="inline" size="sm" />}
      {progress?.error && <p role="alert" className="text-sm leading-6 text-[var(--color-error)]">{t(progress.error)}</p>}
      {!busy && worker?.client && worker.selection && progress?.runs.map(run => (
        <div key={run.view.runId} className="min-w-0 space-y-2">
          {run.label && <h3 className="text-sm font-semibold">{run.label}</h3>}
          <BrainstormWorkspace client={worker.client!} selection={worker.selection!} embedded={run} />
        </div>
      ))}
    </section>
  )
}
