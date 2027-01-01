import { useEffect, useState, type ReactNode } from 'react'
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import type { UIMessage } from '@/types/chat'
import { useResearchLanguage, useResearchTranslation, type TreeTranslator } from '../tree/treeLanguage'
import { studyPages, type StudyPage } from './studyPages'
import type { StudyLink, TrialFailure } from './studyPath'
import { reopenStudySource, type StudyLocation, type VisibleSource } from './studySource'

type Reader = { turn: string; messages: readonly UIMessage[]; t: TreeTranslator }
const button = 'inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--color-surface-hover)] disabled:opacity-40'
const pageSize = 12
const emphasis = 'border-s-2 border-[var(--color-primary)] bg-[var(--color-primary)]/10 font-semibold'
const muted = 'border-s-2 border-transparent'

// Use the same unquoted, one-record-per-line convention as ResearchStudy.
// Never coerce identifiers, guess missing cells, or drop rows from the numbering.
function delimiter(lines: string[]) {
  const header = lines[0] ?? ''
  const sep = header.includes('\t') ? '\t' : ','
  const fields = header.split(sep).map(cell => cell.trim())
  if (fields.length < 2 || fields.length > 32 || fields.includes('') ||
      new Set(fields).size !== fields.length || lines.length < 2) return
  if (lines.every(line => !line.includes('"') && line.split(sep).length === fields.length)) return sep
}

function Position({ link, location, t }: { link: StudyLink; location?: StudyLocation; t: TreeTranslator }) {
  const code = location?.role === 'program'
  const line = code ? link.definition?.line : link.line ?? link.outputLine
  const end = code ? link.definition?.endLine : link.endLine
  const row = location?.row ?? link.row
  if (line) return t('research.proof.line', { from: line, to: end ?? line })
  if (row) return t('research.proof.row', { row })
  if (link.start !== undefined && link.end !== undefined) return t('research.proof.span', { from: link.start, to: link.end })
  return null
}

// A table row is one-based after its header. Text/command lines are
// one-based in the receipt, not PDF pages or offsets in the current file.
function Passage({ link, location, data, t }: {
  link: StudyLink; location: StudyLocation; data: VisibleSource; t: TreeTranslator
}) {
  const code = location.role === 'program'
  const row = location.row ?? link.row
  const start = code ? link.definition?.line : link.line ?? link.outputLine ?? (row && row + 1)
  const end = (code ? link.definition?.endLine : link.endLine) ?? start
  const indexed = !!row || !!location.rows || (link.via === 'calculation' && !code && location.role !== 'output')
  const lines = (indexed ? data.text.replace(/\r?\n$/, '') : data.text).split(/\r?\n/)
  const sep = indexed ? delimiter(lines) : undefined
  const count = lines.length - (sep ? 1 : 0)
  const index = (location.rows?.[0] ?? (start ?? 1) - 1) - (sep ? 1 : 0)
  const [offset, setOffset] = useState(() => Math.max(0, Math.min(index - 2, count - pageSize)))
  const slice = link.via === 'excerpt' && link.start !== undefined && link.end !== undefined
    ? data.text.slice(link.start, link.end) : undefined
  if ((end && end > lines.length) || (link.end && link.end > data.text.length)) return <p>{t('research.proof.unavailable')}</p>

  return <div className="min-w-0 space-y-2" data-testid="study-source">
    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
      <span>{t('research.proof.source')}</span>
      <code title={data.version} className="select-all">SHA-256 {data.version.slice(0, 12)}</code>
      <span className="tabular-nums"><Position t={t} link={link} location={location} /></span>
    </div>
    <div className="max-h-[36vh] select-text overflow-auto rounded-[var(--radius-md)] bg-[var(--color-background)] p-2 font-mono text-xs leading-5" dir="ltr">
      {slice !== undefined ? <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{slice}</pre> : sep ? (
        <table className="w-full border-collapse whitespace-pre text-left tabular-nums" aria-label={t('research.proof.source')}>
          <thead className="sticky top-0 bg-[var(--color-surface-hover)]">
            <tr>
              <th scope="col" className="px-2 py-1 text-right">#</th>
              {lines[0]!.split(sep).map((field, i) => <th key={i} scope="col" className="px-2 py-1 font-medium">{field}</th>)}
            </tr>
          </thead>
          <tbody>
            {lines.slice(offset + 1, offset + pageSize + 1).map((line, i) => {
              const number = offset + i + 1
              const selected = location.rows?.includes(number) || number === row
              return <tr key={number} data-selected-row={selected ? number : undefined} className={selected ? emphasis : muted}>
                <th scope="row" className="px-2 text-right font-normal text-[var(--color-text-secondary)]">{number}</th>
                {line.split(sep).map((value, j) => <td key={j} className="px-2 py-0.5"><bdi>{value}</bdi></td>)}
              </tr>
            })}
          </tbody>
        </table>
      ) : <>
        {indexed && offset > 0 && <div className="mb-1 whitespace-pre border-b border-[var(--color-border)]">{lines[0]}</div>}
        {lines.slice(offset, offset + pageSize).map((line, i) => {
          const number = offset + i + 1
          const highlighted = location.rows?.includes(number - 1) || (!!start && number >= start && number <= (end ?? start))
          return <div key={number} data-selected-row={indexed && highlighted ? number - 1 : undefined}
            className={highlighted ? 'w-fit min-w-full ' + emphasis : muted}>
            <span className="me-3 inline-block min-w-6 select-none text-right tabular-nums opacity-55">{indexed ? number === 1 ? '·' : number - 1 : number}</span>
            <bdi className="whitespace-pre">{line}</bdi>
          </div>
        })}
      </>}
    </div>
    {slice === undefined && count > pageSize &&
      <div className="flex items-center justify-end gap-1 text-xs tabular-nums">
        <button type="button" className={button} disabled={!offset} aria-label={t('research.proof.previous')}
          onClick={() => setOffset(Math.max(0, offset - pageSize))}><ChevronLeft size={15} /></button>
        {offset + 1}–{Math.min(offset + pageSize, count)} / {count}
        <button type="button" className={button} disabled={offset + pageSize >= count} aria-label={t('research.proof.next')}
          onClick={() => setOffset(offset + pageSize)}><ChevronRight size={15} /></button>
      </div>}
  </div>
}

function Source({ messages, turn, t, link, location }: Reader & { link: StudyLink; location: StudyLocation }) {
  const [resolved, setResolved] = useState<{ messages: readonly UIMessage[]; data?: VisibleSource }>()
  useEffect(() => {
    let cancelled = false
    void reopenStudySource(messages, turn, location).catch(() => undefined).then(data => {
      if (!cancelled) setResolved({ messages, data })
    })
    return () => { cancelled = true }
  }, [location, messages, turn])
  if (resolved?.messages !== messages) return <p>{t('common.loading')}</p>
  return resolved.data
    ? <Passage t={t} link={link} location={location} data={resolved.data} />
    : <p>{t('research.proof.unavailable')} <Position t={t} link={link} location={location} /></p>
}

function Metric({ link, t }: { link: StudyLink; t: TreeTranslator }) {
  const { metric, value } = link
  if (!metric) return null
  if (link.via === 'calculation') {
    if (metric === 'change.delta' && value !== undefined) {
      return <strong title={metric}>{t('research.assistant.tableChange', { delta: String(value) })}</strong>
    }
    let label: string | undefined
    const statistic = (['minimum', 'maximum', 'mean', 'sum', 'valid', 'mseSkill'] as const).find(key => key === metric)
    if (statistic) {
      label = t(`research.proof.metric.${statistic}`)
    }
    const pair = /^(paired|baseline)\.(mae|rmse|biasCompareMinusColumn)$/.exec(metric)
    if (pair) {
      const group = t(pair[1] === 'paired' ? 'research.proof.metric.candidate' : 'research.proof.metric.baseline')
      const name = pair[2] === 'biasCompareMinusColumn' ? t('research.proof.metric.difference') : pair[2]!.toUpperCase()
      label = group + ' · ' + name
    }
    if (label) return <><span title={metric}>{label}</span><strong>{value}</strong></>
  }
  return <><code>{metric}</code><strong>{value}</strong></>
}

function Proofs({ links, ...reader }: Reader & { links: StudyLink[] }) {
  const { t } = reader
  const [active, setActive] = useState(0)
  const choices = links.flatMap((link, index) => {
    const locations: (StudyLocation | undefined)[] = link.locations?.length ? link.locations : [undefined]
    return locations.map(location => ({ index, link, location }))
  })
  const { link, location } = choices[active] ?? choices[0]!
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-1">
      {choices.map(({ index, link, location }, i) =>
        <button type="button" key={i} aria-pressed={active === i} onClick={() => setActive(i)}
          className={button + ' border border-transparent text-xs aria-pressed:border-[var(--color-border)] aria-pressed:font-semibold'}>
          {index + 1} · {t(`research.proof.${location?.role ?? link.via}`)}
        </button>)}
    </div>
    {link.metric && <p className="flex flex-wrap gap-2 text-sm tabular-nums">
      {t(`research.proof.${link.via}`)} <Metric link={link} t={t} /> {link.utc}
    </p>}
    {location
      ? <Source {...reader} key={location.anchor} link={link} location={location} />
      : <p><Position t={t} link={link} /> {t('research.proof.unavailable')}</p>}
  </div>
}

export function StudyEvidence({ label, question, links, failures, children, ...reader }: Reader & {
  label?: string; question: string; links?: StudyLink[]; failures?: TrialFailure[]; children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const { t } = reader
  if (!links?.length && !failures?.length) return children
  const title = t(links?.length ? 'research.proof.open' : 'research.proof.failures')
  return <>
    <button type="button" className="inline-flex items-center gap-1 rounded hover:underline"
      aria-label={[label, title, question].filter(Boolean).join(' · ')} aria-haspopup="dialog"
      onClick={() => setOpen(true)} title={title}>
      {children ?? title} <BookOpen size={13} aria-hidden />
    </button>
    {open && <Modal open onClose={() => setOpen(false)} title={title} width={640} typography="interface">
      <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
        <p className="font-medium" dir="auto">{question}</p>
        {!!links?.length && <Proofs links={links} {...reader} />}
        {!!failures?.length && <div className="space-y-1 border-t border-[var(--color-border)] pt-2 text-xs">
          <h4 className="font-semibold">{t('research.proof.failures')}</h4>
          {failures.map((f, i) => <div className="flex flex-wrap gap-2" key={f.source}>
            <span>{i + 1} · {t(`research.proof.${f.step}`, { number: f.repairs })}</span>
            <span>{t(f.state === 'failed' ? 'study.trialFailed' : 'study.trialMismatch')}</span>
            {f.reason && <span>{t(`research.proof.${f.reason}`)}</span>}
          </div>)}
        </div>}
      </div>
    </Modal>}
  </>
}

// Library pages have their own revision and scope. Show what was actually
// read without silently attributing the page to a similarly titled claim.
export function StudyReading({ messages }: { messages: readonly UIMessage[] }) {
  const first = messages.findLastIndex(m => m.type === 'user_text' && !m.pending && !m.optimisticQueued)
  const user = messages[first]
  if (user?.type !== 'user_text' || !messages.some((m, index) => index > first &&
      m.type === 'tool_use' && !m.parentToolUseId && m.toolName === 'ResearchLibrary')) return null
  return <Reading key={user.id} turn={user.id} question={user.content} messages={messages} />
}

function Reading({ messages, turn, question }: { messages: readonly UIMessage[]; turn: string; question: string }) {
  const t = useResearchTranslation(useResearchLanguage(question))
  const [resolved, setResolved] = useState<{ messages: readonly UIMessage[]; pages: StudyPage[] }>()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    // Defer validation until streaming settles. Never send the PDF, the
    // quote, or any image to a provider when opening a prior receipt.
    const timer = setTimeout(() => {
      void studyPages(messages, turn).then(pages => {
        if (!cancelled) setResolved({ messages, pages })
      }).catch(() => { if (!cancelled) setResolved(undefined) })
    }, 100)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [messages, turn])
  if (resolved?.messages !== messages || !resolved.pages.length) return null
  return <>
    <button type="button" className={button + ' text-xs text-[var(--color-text-secondary)]'}
      aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <BookOpen size={13} aria-hidden />{t('research.proof.pages')} · {resolved.pages.length}
    </button>
    {open && <Modal open onClose={() => setOpen(false)} title={t('research.proof.pages')} width={620} typography="interface">
      <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
        <p className="text-xs text-[var(--color-text-secondary)]">{t('research.proof.independent')}</p>
        {resolved.pages.map(({ title, page, revision, section, quote }, index) =>
          <article key={index} className="space-y-1 border-t border-[var(--color-border)] pt-3">
            <h4 className="font-medium" dir="auto">{title}</h4>
            <p className="text-xs text-[var(--color-text-secondary)]">
              {t(`research.proof.${section}`, { page })} · <code title={revision}>{revision.slice(0, 12)}</code>
            </p>
            <blockquote className="select-text whitespace-pre-wrap" dir="auto">{quote}</blockquote>
          </article>)}
      </div>
    </Modal>}
  </>
}
