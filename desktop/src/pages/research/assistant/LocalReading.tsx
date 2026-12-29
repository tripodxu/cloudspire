import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import type { PaperReading } from './paperReading'
import type { RepositoryReading } from './repositoryReading'
import type { ResearchSession } from './run'

const sections = ['abstract', 'methods', 'experiments', 'results', 'discussion', 'conclusion', 'introduction', 'body'] as const

export function OriginalPassages({ reading }: { reading: PaperReading }) {
  const t = useTranslation()
  return <div className="min-w-0 space-y-3 text-[13px] leading-5">
    <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.passageHint')}</p>
    {sections.map(section => {
      const matches = reading.papers.flatMap(({ title, items }) => items
        .filter(item => item.section === section)
        .map(item => ({ ...item, title })))
      if (!matches.length) return null
      return <section key={section} className="space-y-1.5">
        <h3 className="font-semibold">{t(`research.library.reader.${section}`)}</h3>
        {matches.map((item, index) => <figure className="space-y-1 border-s-2 border-[var(--color-border-strong)] ps-3" key={index}>
          <figcaption className="flex flex-wrap items-baseline gap-x-2 text-xs text-[var(--color-text-secondary)]">
            {reading.papers.length > 1 && <bdi className="font-medium text-[var(--color-text-primary)]">{item.title}</bdi>}
            <span>{t('research.library.reader.location', { page: item.page, paragraph: item.paragraph })}</span>
            {item.ocr && <span>{t('research.library.reader.ocr')}</span>}
          </figcaption>
          <blockquote dir="auto" className="whitespace-pre-wrap">{item.text}</blockquote>
        </figure>)}
      </section>
    })}
    {reading.papers.filter(p => !p.items.length).map((paper, index) =>
      <p key={index}><bdi>{paper.title}</bdi> · {t('research.assistant.noPassage')}</p>)}
    {reading.incomplete && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.passagesPartial')}</p>}
  </div>
}

function OriginalEvent({ item, worker }: { item: RepositoryReading['items'][number], worker: ResearchSession }) {
  const t = useTranslation()
  const [status, set] = useState<'ready' | 'checking' | 'failed'>('ready')
  async function open() {
    set('checking')
    try {
      await worker.openEvent(item)
      set('ready')
    } catch { set('failed') }
  }
  return <li className="space-y-0.5">
    <div className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]">
      <time dateTime={item.date}>{t('research.github.utcDate', { date: item.date })}</time>
      {item.url && <Button variant="link" size="xs" loading={status === 'checking'} onClick={() => void open()}>
        {t('research.github.original')}
      </Button>}
    </div>
    <blockquote dir="auto" className="whitespace-pre-wrap">{item.text}</blockquote>
    {status === 'failed' && <p role="alert">{t('research.github.unavailable')}</p>}
  </li>
}

export function RepositoryActivity({ rows, worker }: { rows: RepositoryReading[], worker: ResearchSession }) {
  const t = useTranslation()
  return <div className="min-w-0 space-y-3 text-[13px] leading-5">
    <h3 className="font-semibold">{t('research.assistant.recentActivity')}</h3>
    {rows.map(row => <section key={row.name} className="space-y-1.5">
      {rows.length > 1 && <h4 className="font-medium">{row.name}</h4>}
      <ol className="space-y-3">
        {row.items.map((item, i) => <OriginalEvent key={item.url ?? i} item={item} worker={worker} />)}
      </ol>
      {!row.items.length && <p>{t('research.github.noEvents')}</p>}
      {row.incomplete && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.partial')}</p>}
    </section>)}
    {!rows.length && <p>{t('research.assistant.partial')}</p>}
    <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.activityHint')}</p>
  </div>
}
