import { useId, useMemo, useState } from 'react'
import { BookOpen, ChevronDown, ExternalLink, GitBranch, Github } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import type { Locale } from '@/i18n'
import { useResearchLanguage, useResearchTranslation, type TreeTranslator } from '../tree/treeLanguage'
import { openExternalHttpUrl } from '@/lib/docsLinks'
import {
  publicPaperUrl, publicRepositoryUrl, researchIndex, type IndexedPaper, type IndexSearch, type ResearchIndex,
} from '../../../../../src/shared/researchIndex'
import type { LocalDiscovery } from './localDiscovery'

type Props = {
  local?: LocalDiscovery
  index?: ResearchIndex
  pending?: boolean
  initiallyOpen?: boolean
  language?: Locale
  onUsePaper?: (item: IndexedPaper) => void
  onUseRepository?: (item: ResearchIndex['repositories'][number]) => void
}

const heading = 'font-medium text-[var(--color-text-primary)]'
const sectionHeading = heading + ' mb-1 flex items-center gap-1.5'
const list = 'divide-y divide-[var(--color-border)]'
const actions = 'flex min-w-0 flex-wrap items-center gap-x-2'

function IndexStatus({ search, count, t }: { search: IndexSearch; count: number; t: TreeTranslator }) {
  const retry = search.retryAt && new Date(search.retryAt)
  return <p>
    {search.query && <><bdi>{search.query}</bdi> · </>}
    {t(`research.sources.status.${search.status}`, { count })}
    {retry && Number.isFinite(retry.valueOf()) && <> · {t('research.sources.retry', { time: retry.toLocaleString() })}</>}
  </p>
}

function LocalList({ title, group, t }: { title: string; group: LocalDiscovery[keyof LocalDiscovery]; t: TreeTranslator }) {
  return <section>
    <h5 className={heading}>{title}</h5>
    {group.status !== 'ok' && <p>{t(`research.sources.status.${group.status}`)}</p>}
    {group.items.length > 0 && <ul className="list-disc ps-4">
      {group.items.map(row => <li key={row.id} dir="auto">{'title' in row ? row.title : row.name}</li>)}
    </ul>}
    {group.incomplete && group.status !== 'unavailable' && <p>{t('research.sources.partial')}</p>}
  </section>
}

function External({ url, label }: { url: string; label: string }) {
  return <Button size="sm" variant="link" className="min-w-0 max-w-full" onClick={() => void openExternalHttpUrl(url)}
    icon={<ExternalLink size={12} strokeWidth={1.75} aria-hidden />} iconPosition="end">
    <bdi className="min-w-0 truncate" dir="ltr">{label}</bdi>
  </Button>
}

function PublicList({ index, onUsePaper, onUseRepository, t }: Props & { index: ResearchIndex; t: TreeTranslator }) {
  const id = useId()
  const trail = index.trail
  return <>
    <section className="min-w-0">
      <h5 className={sectionHeading}><BookOpen size={14} strokeWidth={1.75} aria-hidden />{t('research.sources.publicPapers')}</h5>
      {index.searches.map((search, i) => <IndexStatus key={i} t={t} search={search}
        count={index.papers.filter(item => item.matches.includes(i)).length} />)}
      {trail && <div className="my-1 border-s-2 border-[var(--color-border)] ps-2">
        <p className={heading}>{t('research.sources.trail', { doi: trail.seed })}</p>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span>{t('research.sources.semantic')}</span>
          <IndexStatus search={trail} t={t} count={index.papers.length - 1} />
        </div>
      </div>}
      <ol className={list}>{index.papers.map((item, i) => {
        const title = id + '-paper-' + i
        const service = item.source === 'arxiv' ? t('research.sources.arxiv')
          : item.source === 'semanticscholar' ? t('research.sources.semantic') : t('research.sources.crossref')
        return <li key={item.doi ?? item.arxiv} className="space-y-0.5 py-2">
          {item.direction && <p className="mb-1 flex items-start gap-1.5">
            <GitBranch size={13} strokeWidth={1.75} aria-hidden className="mt-1 shrink-0" />
            {t(item.direction === 'reference' ? 'research.sources.reference' : 'research.sources.citation')}
          </p>}
          <p id={title} className="text-[13px] font-medium text-[var(--color-text-primary)]" dir="auto">{item.title}</p>
          <div className={actions}>
            <span>{service}{item.year && ' · ' + item.year}</span>
            <External url={publicPaperUrl(item)} label={item.arxiv ?? t('research.library.doi') + ' ' + item.doi} />
            {onUsePaper && <Button size="sm" variant="ghost" aria-describedby={title} onClick={() => onUsePaper(item)}>
              {t('research.sources.usePaper')}
            </Button>}
          </div>
          {item.matches.length > 0 && <p>{t('research.sources.matched')} · {item.matches.map(n => index.searches[n]?.query).join(' · ')}</p>}
          {item.abstract && <p dir="auto">{item.abstract}</p>}
        </li>
      })}</ol>
    </section>
    <section className="min-w-0">
      <h5 className={sectionHeading}>
        <Github size={14} strokeWidth={1.75} aria-hidden />{t('research.sources.publicRepos')} · {t('connectors.github.name')}
      </h5>
      <IndexStatus search={index.github} count={index.repositories.length} t={t} />
      <ol className={list}>{index.repositories.map((item, i) => <li key={item.name} className="space-y-0.5 py-2">
        <div className={actions}>
          <span id={id + '-repo-' + i} className="min-w-0 max-w-full">
            <External url={publicRepositoryUrl(item)} label={item.name} />
          </span>
          <span>{[item.language, item.license].filter(Boolean).join(' · ')}</span>
          {onUseRepository && <Button size="sm" variant="ghost" aria-describedby={id + '-repo-' + i}
            onClick={() => onUseRepository(item)}>
            {t('research.sources.useRepository')}
          </Button>}
        </div>
        {item.description && <p dir="auto">{item.description}</p>}
      </li>)}</ol>
    </section>
  </>
}

// Counts describe the visible matches. Restricted, failed and pending reads
// must remain distinguishable from a successful lookup with no results.
export function ResearchSources({ local, index, pending, language, initiallyOpen = false, onUsePaper, onUseRepository }: Props) {
  const t = useResearchTranslation(useResearchLanguage(undefined, language))
  const id = useId()
  const [open, setOpen] = useState(initiallyOpen)
  const publicIndex = useMemo(() => index && researchIndex.safeParse(index).data, [index])
  if (!local && !index && !pending) return null
  const labels = []
  const count = (value: number, searched?: boolean) => searched ? value : '—'
  const searched = (row: IndexSearch) => row.status === 'ok' || row.status === 'empty'
  if (local) {
    labels.push(t('research.sources.localPapers') + ' ' + count(local.papers.items.length, searched(local.papers)))
    labels.push(t('research.sources.localRepos') + ' ' + count(local.repositories.items.length, searched(local.repositories)))
  }
  if (index) {
    labels.push(t('research.sources.publicPapers') + ' ' + count(publicIndex?.papers.length ?? 0, publicIndex?.searches.some(searched)))
    labels.push(t('research.sources.publicRepos') + ' ' + count(publicIndex?.repositories.length ?? 0, publicIndex && searched(publicIndex.github)))
  }
  if (pending) labels.push(t('research.sources.pending'))

  return <div className="min-w-0 text-xs leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]" data-testid="research-sources">
    <Button size="sm" variant="ghost" className="!h-auto min-w-0 max-w-full flex-wrap justify-start gap-y-0 py-0.5 text-start" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}
      icon={<ChevronDown size={13} strokeWidth={1.75} className={open ? '' : '-rotate-90'} aria-hidden />}>
      <span className="shrink-0 whitespace-nowrap">{t('research.sources.title')}</span>
      <span className="flex min-w-0 flex-wrap gap-x-3 whitespace-normal text-start font-normal tabular-nums" role="status">
        {labels.map((label, i) => <span key={i}>{label}</span>)}
      </span>
    </Button>
    {open && <div id={id} className="@container min-w-0 space-y-2 px-2 pb-1 pt-1">
      {local && <div className="grid min-w-0 gap-x-4 gap-y-2 @[26rem]:grid-cols-2">
        <LocalList t={t} title={t('research.sources.localPapers')} group={local.papers} />
        <LocalList t={t} title={t('research.sources.localRepos')} group={local.repositories} />
      </div>}
      {publicIndex ? <>
        {(publicIndex.papers.length > 0 || publicIndex.repositories.length > 0) && <p
          className="rounded-[var(--radius-sm)] bg-[var(--color-surface-container-low)] px-2 py-1">{t('research.sources.lead')}</p>}
        <div className="grid min-w-0 gap-x-4 gap-y-3 border-t border-[var(--color-border)] pt-2 @[36rem]:grid-cols-2">
          <PublicList index={publicIndex} t={t} onUsePaper={onUsePaper} onUseRepository={onUseRepository} />
        </div>
      </> : index && <p>{t('research.sources.status.unavailable')}</p>}
      {!local && !index && pending && <p>{t('research.sources.pending')}</p>}
    </div>}
  </div>
}
