import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import type { PaperReading } from './paperReading'
import { passageMatcher } from './passageMatch'
import type { RepositoryReading } from './repositoryReading'
import type { ResearchSession } from './run'

const sections = ['abstract', 'methods', 'experiments', 'results', 'discussion', 'conclusion', 'introduction', 'body'] as const

export function SourceVersion({ label, version }: { label: string; version: string }) {
  return <details className="text-xs text-[var(--color-text-secondary)]">
    <summary className="cursor-pointer focus-visible:outline-[var(--color-border-focus)]">
      {label} · SHA-256 <code>{version.slice(0, 12)}…</code>
    </summary>
    <code className="select-all break-all">{version}</code>
  </details>
}

export function OriginalPassages({ reading, question }: { reading: PaperReading, question?: string }) {
  const t = useTranslation()
  const match = passageMatcher(question, reading.queries)
  const completeLookup = !!reading.queries?.length && !reading.incomplete
  const all = sections.flatMap(section => reading.papers.flatMap(({ title, items, version }) => items
    .filter(item => item.section === section)
    .map(item => ({ ...item, title, version, section, hit: match?.(item.text) }))))
  const hits = all.filter(row => row.hit).sort((a, b) => b.hit!.score - a.hit!.score)
  const rest = all.length - hits.length

  function quote(item: typeof all[number], index: number) {
    const range = item.hit?.range
    return <figure className="space-y-1 border-s-2 border-[var(--color-border-strong)] ps-3" key={index}>
      <figcaption className="flex flex-wrap items-baseline gap-x-2 text-xs text-[var(--color-text-secondary)]">
        {(reading.papers.length > 1 || item.version) && <bdi className="font-medium text-[var(--color-text-primary)]">{item.title}</bdi>}
        {range && <span>{t(`research.library.reader.${item.section}`)}</span>}
        <span>{t('research.library.reader.location', { page: item.page, paragraph: item.paragraph })}</span>
        {item.ocr && <span>{t('research.library.reader.ocr')}</span>}
        {item.version && <SourceVersion label="PDF" version={item.version} />}
      </figcaption>
      <blockquote dir="auto" className="whitespace-pre-wrap">{range ? <>
        {item.text.slice(0, range[0])}
        <mark className="bg-[var(--color-search-highlight)] text-[var(--color-text-primary)]">{item.text.slice(...range)}</mark>
        {item.text.slice(range[1])}
      </> : item.text}</blockquote>
    </figure>
  }

  const remaining = sections.map(section => {
    const items = all.filter(item => !item.hit && item.section === section)
    if (!items.length) return null
    return <section key={section} className="space-y-1.5">
      <h3 className="font-semibold">{t(`research.library.reader.${section}`)}</h3>
      {items.map(quote)}
    </section>
  })
  return <div className="min-w-0 space-y-3 text-[13px] leading-5">
    {!!reading.queries?.length && <p className="break-words text-xs text-[var(--color-text-secondary)]">
      {t('research.assistant.lookupSummary', { terms: reading.queries.join(' · ') })}
    </p>}
    {reading.papers.some(row => row.version)
      ? !!all.length && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.mixedContext')}</p>
      : !reading.queries && <p className="text-xs text-[var(--color-text-secondary)]">{t(match && all.length && !hits.length
        ? 'research.assistant.passageNoMatch' : 'research.assistant.passageHint')}</p>}
    {!!hits.length && <section className="space-y-1.5">
      <h3 className="font-semibold">{t('research.assistant.passageMatches')}</h3>
      {hits.map(quote)}
    </section>}
    {hits.length && rest ? <details className="space-y-3">
      <summary className="cursor-pointer text-[var(--color-text-secondary)] focus-visible:outline-[var(--color-border-focus)]">
        {t('research.assistant.passageOthers', { count: rest })}
      </summary>
      {remaining}
    </details> : remaining}
    {reading.papers.filter(p => !p.items.length).map((paper, index) =>
      <div key={index}><bdi>{paper.title}</bdi> · <span>{t(paper.version ? 'research.assistant.mixedUnrelated'
        : completeLookup ? 'research.library.reader.empty' : 'research.assistant.noPassage')}</span>
        {paper.version && <SourceVersion label="PDF" version={paper.version} />}
      </div>)}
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
