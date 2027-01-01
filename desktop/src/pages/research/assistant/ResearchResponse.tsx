import { BookOpen, Database, FolderSearch, X } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation } from '@/i18n'
import { BrainstormWorkspace } from '@/pages/research/brainstorm/Brainstorm'
import { ResearchTreeLauncher } from '@/pages/research/tree/ResearchTree'
import { clearResearch, confirmFollow, rememberTree, updateResearchReview, useResearchChannel } from './channel'
import type { Progress } from './run'
import type { LocalTable } from './trials'
import { OriginalPassages, RepositoryActivity, SourceVersion } from './LocalReading'
import { DatasetInventory } from './DatasetInventory'
import { FolderResources } from './FolderResources'
import { listedResources } from './folderDiscovery'
import { ResearchSources } from './ResearchSources'
import { inventoryGroups } from './inventoryScope'
import { openTableStudy } from './intent'
import { TableReport } from './TableReport'
import { TripleCheck } from './TripleCheck'
import { FolderReviewResult } from './FolderReviewResult'
import { PaperReview } from './PaperReview'
import { useResearchLanguage, useResearchTranslation } from '../tree/treeLanguage'
import { checks, numberLabel } from './tableReportContent'

type PairStats = Pick<NonNullable<LocalTable['pair']>['statistics'], 'paired' | 'diagnostics' | 'ordering' | 'valid' | 'rows'>
function PairMetrics({ stats, reference, estimate }: { stats: PairStats, reference: string, estimate: string }) {
  const t = useTranslation()
  if (!stats.paired) return null
  const { ordering } = stats
  const metrics = [
    [t('research.assistant.tableBias'), stats.paired.biasCompareMinusColumn],
    ['MAE', stats.paired.mae], ['RMSE', stats.paired.rmse],
    [t('research.assistant.tableCorrelation'), stats.diagnostics.estimate.pearson],
  ] as const
  return <>
    <p><bdi>{estimate}</bdi> − <bdi>{reference}</bdi> · {t('research.assistant.tablePairs', { valid: stats.valid, rows: stats.rows })}</p>
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2 @[26rem]:grid-cols-4">
      {metrics.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-[var(--color-text-secondary)]">{label}</dt>
          <dd className="font-medium tabular-nums">{numberLabel(value)}</dd>
        </div>
      ))}
    </dl>
    {ordering.pairs > 0 && <p className="text-xs tabular-nums text-[var(--color-text-secondary)]">
      {t('research.assistant.ranking', { flipped: ordering.discordant, pairs: ordering.pairs,
        tied: ordering.tiedReference + ordering.tiedEstimate + ordering.tiedBoth })}
    </p>}
  </>
}

function PairCheck({ pair }: { pair: NonNullable<LocalTable['pair']> }) {
  const t = useTranslation()
  const { review } = pair
  if (!review?.verified) return null
  const { signRobustness, firstHalf, secondHalf } = review
  return (
    <div className="space-y-1">
      {signRobustness && <p>{t(checks[signRobustness])}</p>}
      <details className="space-y-1 text-xs text-[var(--color-text-secondary)]">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.assistant.pairCheck', { excluded: review.excludedRows })}
        </summary>
        {firstHalf && secondHalf && <div className="space-y-1 tabular-nums">
          {[firstHalf, secondHalf].map((half, index) => (
            <p key={index}>{t(index === 0 ? 'research.assistant.pairFirst' : 'research.assistant.pairLast', {
              count: half.count, bias: numberLabel(half.bias), mae: numberLabel(half.mae),
            })}</p>
          ))}
        </div>}
        <p>{t('research.assistant.pairLimit')}</p>
      </details>
    </div>
  )
}

type LabelChange = NonNullable<LocalTable['change']>

function TableChange({ comparison }: { comparison: LabelChange }) {
  const t = useTranslation()
  const { change } = comparison.result
  const { interior } = change
  function endpoint(side: 'from' | 'to') {
    const point = change[side]
    // The requested label already has a validated offset. An absent row has
    // no observed time or ordinal, so show only the requested UTC instant.
    const utc = point.status === 'absent' ? new Date(comparison[side]).toISOString() : point.utc
    return (
      <div className="flex flex-wrap items-baseline gap-x-2">
        <dt className="text-xs text-[var(--color-text-secondary)]">
          {t(side === 'from' ? 'research.assistant.tableStart' : 'research.assistant.tableEnd')}
        </dt>
        <dd className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <time dateTime={utc}>{utc.replace('T', ' ').replace(/(?:\.000)?Z$/, ' UTC')}</time>
          {point.status !== 'absent' && <span className="text-xs text-[var(--color-text-secondary)]">
            {t('research.assistant.tableRow', { row: point.row })}
          </span>}
          <span className="ms-auto font-medium">{point.status === 'ok' ? point.value
            : t(point.status === 'absent' ? 'research.assistant.tableNoRow'
              : point.status === 'missing' ? 'research.assistant.tableMissing' : 'research.assistant.tableRejected')}</span>
        </dd>
      </div>
    )
  }
  return (
    <section className="min-w-0 space-y-1 tabular-nums">
      <div className="space-y-1 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
        <h4 className="flex flex-wrap items-baseline justify-between gap-x-2 font-medium">
          <span><bdi>{comparison.value}</bdi> · <bdi>{comparison.time}</bdi></span>
          {change.status === 'computed' ? <span>
            {t('research.assistant.tableChange', { delta: numberLabel(change.delta, 14).replace(/^-/, '−') })}
            <span className="text-xs font-normal text-[var(--color-text-secondary)]">
              {' · '}{t('research.assistant.tableElapsed', { minutes: change.elapsedMinutes })}
            </span>
          </span> : <span>{t('research.assistant.tableNoChange')}</span>}
        </h4>
        <dl className="space-y-1">
          {endpoint('from')}
          {endpoint('to')}
        </dl>
      </div>
      {interior && (interior.missing > 0 || interior.qualityRejected > 0) &&
        <p>{t('research.assistant.tableInterior', { missing: interior.missing, rejected: interior.qualityRejected })}</p>}
      <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.tableChangeLimit')}</p>
    </section>
  )
}

const pointOperators = { difference: '−', ratio: '÷', sum: '+', product: '×' } as const

function TablePoint({ point }: { point: NonNullable<LocalTable['point']> }) {
  const t = useTranslation()
  const { value, combine: { column, operation }, result } = point
  const angle = operation === 'directionTo' || operation === 'directionFrom'
  const label = operation === 'directionTo' ? t('research.assistant.pointTo')
    : operation === 'directionFrom' ? t('research.assistant.pointFrom')
    : operation === 'magnitude' ? t('research.assistant.pointMagnitude') : undefined
  const operator = operation === 'magnitude' || angle ? ',' : pointOperators[operation]
  return (
    <section className="space-y-1 tabular-nums">
      <div className="space-y-1 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
        <h4 className="font-medium">
          {label && <>{label} · </>}<bdi>{value}</bdi>{' '}{operator}{' '}<bdi>{column}</bdi>
          {result.status === 'computed' && <> = {angle ? result.value : numberLabel(result.value, 14)}{angle && '°'}</>}
        </h4>
        <p>
          <bdi>{point.time}</bdi>{' · '}
          <time dateTime={result.utc}>{result.utc.replace('T', ' ').replace(/(?:\.000)?Z$/, ' UTC')}</time>
          {result.row !== undefined && <> · {t('research.assistant.tableRow', { row: result.row })}</>}
        </p>
        {result.status === 'computed'
          ? <p><bdi>{value}</bdi> = {result.left} · <bdi>{column}</bdi> = {result.right}</p>
          : <p>{t(result.status === 'absent' ? 'research.assistant.tableNoRow'
            : result.status === 'qualityRejected' ? 'research.assistant.tableRejected'
            : result.status === 'missing' ? 'research.assistant.tableMissing'
            : result.status === 'zeroDivisor' ? 'research.assistant.pointDivisor'
            : result.status === 'zeroVector' ? 'research.assistant.pointVector'
            : 'research.assistant.pointOverflow')}</p>}
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">
        {t(angle ? 'research.assistant.pointAngle' : 'research.assistant.pointLimit')}
      </p>
    </section>
  )
}

function TableResult({ table }: { table: LocalTable }) {
  const t = useTranslation()
  const { pair, calendar, columns, rows, issue, change, point, quality, qualityRejected, report } = table
  const namesOnly = !!table.triple || !!point || !!change || issue === 'point' || issue === 'quality' ||
    issue === 'timeChange' || issue === 'unsupported' || issue === 'tripleRoles' || issue === 'tripleInvalid'
  const comparison = table.triple && !issue ? <TripleCheck triple={table.triple} />
    : !namesOnly && pair && <PairMetrics stats={pair.statistics} reference={pair.reference} estimate={pair.estimate} />
  return (
    <div className="min-w-0 space-y-2 text-[13px] leading-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 dir="auto" className="text-sm font-semibold">{table.name}</h3>
        <span className="text-xs text-[var(--color-text-secondary)]">
          {t('research.assistant.tableShape', { rows, columns: columns.length })}
        </span>
      </div>
      {!!table.missingValues?.length &&
        <p>{t('research.assistant.tableFill', { values: table.missingValues.join(', ') })}</p>}
      {quality && issue !== 'quality' && <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
        <bdi className="font-medium">{quality.column}</bdi>
        <span className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.tableQuality')}</span>
        {quality.allow.map(code => <code key={code} dir="auto" className="whitespace-pre-wrap rounded-[var(--radius-sm)] bg-[var(--color-surface-hover)] px-1.5 text-xs">{code}</code>)}
        {qualityRejected !== undefined && <span className="text-xs tabular-nums text-[var(--color-text-secondary)]">
          {t('research.assistant.tableExcluded', { count: qualityRejected })}
        </span>}
      </p>}
      {change && !issue && <TableChange comparison={change} />}
      {point && !issue && <TablePoint point={point} />}
      {report ? <TableReport source={report} table={table}>{comparison}</TableReport> : <>
        {pair && calendar && <h4 className="font-medium">{t('research.assistant.rawPairs')}</h4>}
        {pair?.automatic && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.pairAuto')}</p>}
        {comparison}
        {!namesOnly && pair && <PairCheck pair={pair} />}
      </>}
      {!namesOnly && calendar && <>
        {calendar.means.map(({ period, statistics }) => (
          <section key={period} className="space-y-1.5">
            <h4 className="font-medium">{t(period === 'year' ? 'research.assistant.annualMeans' : 'research.assistant.monthlyMeans', {
              first: statistics.first!, last: statistics.last!,
            })}</h4>
            <PairMetrics stats={statistics} reference={calendar.reference} estimate={calendar.estimate} />
          </section>
        ))}
        <p className="text-xs text-[var(--color-text-secondary)]">
          {t(calendar.cadence === 'day' ? 'research.assistant.equalDays' : 'research.assistant.equalMonths', { time: calendar.timeColumn })}
        </p>
      </>}
      {issue && <p>{t(issue === 'ambiguous' ? 'research.assistant.tableAmbiguous'
        : issue === 'tripleRoles' ? 'research.assistant.tripleRoles'
        : issue === 'tripleInvalid' ? 'research.assistant.tripleInvalid'
        : issue === 'calendar' ? 'research.assistant.calendarIssue'
        : issue === 'quality' ? 'research.assistant.tableQualityIssue'
        : issue === 'timeChange' ? 'research.assistant.tableChangeIssue'
        : issue === 'point' ? 'research.assistant.pointIssue'
        : issue === 'verification' ? 'research.assistant.pairMismatch'
        : issue === 'unsupported' ? 'research.assistant.tableUnsupported' : 'research.assistant.tableInvalid')}</p>}
      <details open={!pair && !calendar && !change && !point && !table.triple && columns.length <= 8}>
        <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t(namesOnly ? 'research.assistant.tableNames' : quality ? 'research.assistant.tableAccepted' : 'research.assistant.tableColumns')}
        </summary>
        {namesOnly ? <FieldNames fields={columns.map(c => c.name)} /> : <dl className="mt-1 max-h-64 space-y-2 overflow-y-auto">
          {columns.map(column => (
            <div key={column.name} className="flex flex-wrap justify-between gap-x-3">
              <dt dir="auto" className="font-medium">{column.name}</dt>
              <dd className="tabular-nums text-[var(--color-text-secondary)]">
                {t('research.assistant.tableCounts', { valid: column.valid, missing: column.missing })}
                {column.numeric && issue !== 'calendar' && ' · ' + t('research.assistant.tableRange', {
                  mean: numberLabel(column.mean), min: numberLabel(column.min), max: numberLabel(column.max),
                })}
              </dd>
            </div>
          ))}
        </dl>}
      </details>
    </div>
  )
}

function FieldNames({ fields }: { fields: string[] }) {
  return (
    <ul className="flex max-h-64 min-w-0 flex-wrap gap-1.5 overflow-y-auto">
      {fields.map(field => (
        <li key={field} className="min-w-0 max-w-full rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-2 py-0.5 [overflow-wrap:anywhere]">
          <bdi>{field}</bdi>
        </li>
      ))}
    </ul>
  )
}

function TableHeaderInventory({ name, fields, question, compact, relative }: NonNullable<Progress['tableHeader']> & {
  question?: string, compact?: boolean, relative?: boolean
}) {
  const t = useTranslation()
  const { shown, rest } = inventoryGroups(fields, compact ? 6 : 16, fields, question)
  return (
    <div className="min-w-0 space-y-2 text-[13px] leading-5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 dir="auto" className="min-w-0 max-w-full text-sm font-semibold">{relative ? name : name.split(/[\\/]/).pop()}</h3>
        <Badge size="sm">{t('research.assistant.tableHeaderCount', { count: fields.length })}</Badge>
      </div>
      <FieldNames fields={shown} />
      {!!rest.length && <details className="min-w-0 space-y-2">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] text-xs text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.assistant.tableHeaderMore')} · {rest.length}
        </summary>
        <FieldNames fields={rest} />
      </details>}
      {!compact && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.datasetLocal')}</p>}
    </div>
  )
}

function FolderInventory({ folder, question }: { folder: NonNullable<Progress['folder']>, question?: string }) {
  const t = useTranslation()
  const { entries, more, resources, coverage } = folder
  const compact = entries.filter(entry => entry.kind === 'dataset').length > 1
  const matches = compact && question ? entries.filter(entry => {
    if (entry.kind === 'unavailable') return false
    const names = entry.kind === 'table' ? entry.fields
      : [...entry.metadata.dimensions, ...entry.metadata.variables].map(field => field.name)
    return inventoryGroups(names, 0, names, question).shown.length > 0
  }) : []
  return (
    <section className="min-w-0 space-y-2 text-[13px] leading-5">
      {resources && coverage ? <FolderResources resources={resources} coverage={coverage} more={more} reading={folder.reading} /> : <div className="text-xs text-[var(--color-text-secondary)]">
        <p>{t('research.assistant.folderScope')}</p>
        {more && <p>{t('research.assistant.folderMore')}</p>}
      </div>}
      {!resources && folder.paperNames && <div className="space-y-1">
        <p className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.mixedPdfNames')}</p>
        <FieldNames fields={folder.paperNames} />
      </div>}
      <div className="divide-y divide-[var(--color-border-separator)]">
        {entries.map((entry, index) => {
          const relative = !!resources?.some(row => row.name === entry.name)
          const name = relative ? entry.name : entry.name.split(/[\\/]/).pop()
          if (entry.kind === 'unavailable') return (
            <div key={index} className="flex flex-wrap items-baseline justify-between gap-x-2 py-2">
              <h3 dir="auto" className="text-sm font-semibold">{name}</h3>
              <span className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.folderUnavailable')}</span>
            </div>
          )
          if (entry.kind === 'table') return <div key={index} className="py-2">
            <TableHeaderInventory {...entry} question={question} compact relative={relative} />
          </div>
          const { format, status, variables } = entry.metadata
          const dataset = <DatasetInventory {...entry} question={question} />
          const focused = question && (!matches.length || matches.includes(entry))
          if (!compact || focused || (status !== 'ok' && status !== 'partial')) {
            return <div key={index} className="py-2">{dataset}</div>
          }
          return <details key={index} className="space-y-2 py-2">
            <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
              <bdi className="font-medium">{name}</bdi>
              <span className="text-xs text-[var(--color-text-secondary)]">
                {' · '}{format === 'unknown' ? t('research.assistant.datasetFormatUnknown') : format} · {t('research.assistant.datasetVariables')} · {variables.length}
                {status === 'partial' && <> · {t('research.assistant.datasetPartial')}</>}
              </span>
            </summary>
            {dataset}
          </details>
        })}
      </div>
    </section>
  )
}

// Listing follow-ups reuse the retained snapshot. Build a view containing
// only matching metadata so previous readings and runs stay out of this turn.
function listResources(progress: Progress, question: string): Progress | undefined {
  const folder = progress.folder
  if (!folder?.resources || !folder.coverage) return
  // The public inventory omits search queries. A fallback still identifies a
  // directed lookup and cannot become a match in a narrower metadata view.
  const directed = folder.resources.some(row => row.fallback)
  const listing = listedResources({ resources: folder.resources, queries: [], directed }, question)
  if (!listing) return
  const { resources } = listing
  return { stage: 'ready', runs: [], folder: {
    entries: [], resources, coverage: folder.coverage, more: folder.more,
  } }
}

export default function ResearchResponse({ sessionId }: { sessionId: string }) {
  const slot = useResearchChannel(s => s.active?.sessionId === sessionId ? s.active : undefined)
  const locale = useTranslation()
  const checkLanguage = useResearchLanguage(slot?.turn?.request.question)
  const local = useResearchTranslation(checkLanguage)
  const t = slot?.turn?.request.folderCheck || slot?.progress?.figures ? local : locale
  if (!slot) return null
  const { busy } = slot
  const request = slot.turn?.request
  const listing = request?.inventoryFollowUp && !busy && slot.progress?.stage === 'ready' && !slot.progress.error
    ? listResources(slot.progress, request.question) : undefined
  const progress = listing ?? slot.progress
  const worker = listing ? undefined : slot.worker
  const selected = progress?.loaded
  const current = progress?.runs[progress.runs.length - 1]?.view
  const waiting = request?.confirmFollow
  const label = current?.status === 'running' ? t(`research.brainstorm.stage.${current.stage}`) : progress?.stage === 'github' ? t('research.assistant.github')
    : progress?.stage === 'reading' ? t('research.assistant.reading') : t('research.brainstorm.connecting')
  const target = slot.turn?.target
  const modelMatches = !!target && !!worker?.selection?.model?.label.startsWith(target.provider + ' · ' + target.model + ' · ')
  const heading = progress?.tableHeader
  const folder = progress?.folder
  const headersOnly = !!heading || !!folder?.entries.length && folder.entries.every(entry => entry.kind === 'table')
  const lookup = request?.inventoryFollowUp && !listing ? request.question : undefined
  const proposed = worker?.folderHypothesis
  const tested = !busy && !progress?.error && progress?.folderStudy?.proposal === proposed ? progress?.folderStudy : undefined
  const sign = tested && progress?.tables?.[0]?.pair?.review?.signRobustness
  const hypothesis = tested?.proposal ?? (!busy && !progress?.error && progress?.stage === 'ready' && !selected && !progress.runs.length &&
    folder && !folder.more && folder.entries.length === 1 && proposed?.source === folder.entries[0] &&
    request?.localOnly && (request.inventoryFollowUp || request.folderScope || request.tableFollowUp) &&
    /假[设設]|\bhypothes[ie]s\b/iu.test(request.question) && openTableStudy(request.question) === 'propose'
      ? proposed : undefined)
  const combined = !!progress?.paperReading && !!progress.tables?.length
  const isDataset = !!request?.dataset || !!request?.tableHeader || !!heading || !!progress?.dataset ||
    !!folder || (busy && request?.folderScope === 'data') ||
    progress?.error === 'research.assistant.emptyDataFolder' || progress?.error === 'research.assistant.emptySourceFolder' ||
    progress?.error === 'research.assistant.datasetError'
  const Icon = folder?.coverage || request?.folderCheck ? FolderSearch : isDataset ? Database : BookOpen
  const title = request?.tree ? t('research.tree.title')
    : request?.folderCheck ? t('research.review.title')
    : folder?.coverage || request?.catalogOnly ? t('research.assistant.resourceTitle')
    : isDataset ? t('research.assistant.datasetTitle')
    : combined ? t('research.assistant.tablePapers')
    : progress?.figures ? t('research.library.title')
    : progress?.paperReading ? t('research.assistant.passages')
    : progress?.repositoryReading ? t('research.github.title')
    : progress?.tables ? t('research.assistant.tableTitle')
    : request?.samples.length ? t('research.brainstorm.trialInput.trial')
    : request?.innovate ? t('research.brainstorm.title')
      : request?.repositories.length ? t('research.github.title') : t('research.library.title')
  return (
    <section data-testid="research-assistant-response" data-stage={waiting ? 'confirm' : progress?.stage ?? 'starting'}
      className="@container mx-auto w-full min-w-0 max-w-[var(--chat-content-max-width)] space-y-3 py-4 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">
      {request?.question && <div className="flex justify-end">
        <p dir="auto" className="max-w-[88%] whitespace-pre-wrap rounded-[var(--radius-xl)] bg-[var(--color-surface-hover)] px-3 py-2 text-sm leading-6">{request.question}</p>
      </div>}
      <header className="flex min-w-0 items-center gap-2">
        <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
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
        {!progress?.repositoryReading && selected.incomplete && (selected.inserted !== undefined || !selected.repositories.length || request?.innovate) && (
          <p>{t('research.assistant.partial')}</p>
        )}
        {!busy && !progress?.error && !progress?.paperReading && !request?.innovate && selected.readable > 0 &&
          <p>{t('research.assistant.imported')}</p>}
        {!busy && (folder || !!progress?.tables?.length) && !!selected.titles.length && !selected.readable &&
          <p>{t('research.assistant.noText')}</p>}
      </div>}
      {busy && <LoadingState label={label} variant="inline" size="sm" />}
      {progress?.error && <p role="alert" className="text-sm leading-6 text-[var(--color-error)]">{t(progress.error)}</p>}
      {!busy && !progress?.error && lookup && <p className="text-[13px] leading-5 text-[var(--color-text-secondary)]">
        {t(headersOnly ? 'research.assistant.headerSnapshot' : 'research.assistant.inventorySnapshot')}
      </p>}
      {!busy && !progress?.error && progress?.dataset && <DatasetInventory {...progress.dataset} question={lookup} />}
      {!busy && !progress?.error && heading && <TableHeaderInventory {...heading} question={lookup} />}
      {!busy && progress?.local && <ResearchSources local={progress.local} language={slot.turn?.language} initiallyOpen />}
      {!busy && folder && <FolderInventory folder={folder} question={lookup} />}
      {!busy && !progress?.error && progress?.folderReview && <FolderReviewResult review={progress.folderReview} question={request?.question} />}
      {!busy && !progress?.error && progress?.stage === 'ready' && !progress.paperReading && !folder?.reading &&
        worker?.hasFolderSelection && folder?.resources?.some(item => item.kind === 'paper' && item.matched.length) &&
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.assistant.resourceReadNext')}</p>}
      {!busy && folder?.paperNames && !proposed && request && openTableStudy(request.question) &&
        <p className="text-[13px] leading-5">{t('research.assistant.mixedSelect')}</p>}
      {hypothesis && <section className="space-y-1.5 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2 text-[13px] leading-5">
        <h3 className="font-semibold">{t(tested ? 'research.assistant.mixedTestTitle' : 'research.assistant.proposalTitle')}</h3>
        <p><bdi className="font-medium">{hypothesis.estimate} − {hypothesis.reference}</bdi>
          {' · '}{t('research.assistant.proposalClaim')}</p>
        <p>{t('research.assistant.proposalCheck')}</p>
        {hypothesis.headerVersion && <SourceVersion label={hypothesis.source.name + ' · ' + t('research.assistant.mixedHeaderVersion')}
          version={hypothesis.headerVersion} />}
        {tested ? <>
          <SourceVersion label={t('research.assistant.mixedTestVersion')} version={tested.tableVersion} />
          <p className="font-medium">{t(!sign ? 'research.assistant.reportInconclusive'
            : sign === 'positive' || sign === 'negative' ? 'research.assistant.reportSupported' : 'research.assistant.reportRejected')}</p>
        </> : <>
          <p className="text-xs text-[var(--color-text-secondary)]">{t(folder?.paperNames
            ? 'research.assistant.mixedTestNext' : 'research.assistant.proposalNext')}</p>
          <code className="select-all font-medium">{t('research.assistant.proposalCommand')}</code>
        </>}
      </section>}
      {!busy && !!progress?.tables?.length && <>
        {progress.tables.map((table, i) => <TableResult key={i} table={table} />)}
        {progress.tables.some(table => !table.change && !table.point && table.issue !== 'timeChange' &&
          table.issue !== 'point' && table.issue !== 'quality' && table.issue !== 'unsupported') &&
          <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.assistant.tableCaution')}</p>}
      </>}
      {!busy && combined && <p className="text-[13px] leading-5">{t('research.assistant.tablePapersLimit')}</p>}
      {!busy && !progress?.error && progress?.figures && worker?.paperReader && request &&
        <PaperReview key={worker.paperReader.sessionId + ':' + worker.paperReader.revision} reader={worker.paperReader} result={progress.figures} question={request.question}
          localOnly={worker.restricted || request.localOnly || !slot.enabled} />}
      {!busy && folder && progress?.paperReading && <h3 className="text-sm font-semibold">{t('research.assistant.passages')}</h3>}
      {!busy && progress?.paperReading && <OriginalPassages reading={progress.paperReading} question={combined && !tested ? request?.question : undefined} />}
      {!busy && worker && progress?.repositoryReading && <RepositoryActivity rows={progress.repositoryReading} worker={worker} />}
      {!busy && progress?.recordError && <p role="alert" className="text-xs text-[var(--color-error)]">
        {t('research.tree.unsaved')} {t(progress.recordError)}
      </p>}
      {!busy && !progress?.error && slot.enabled && worker?.client && worker.selection?.treeVersion === 1 && <ResearchTreeLauncher
        client={worker.client} selection={worker.selection} runs={progress?.runs.map(run => run.view) ?? []}
        initialQuestion={request?.tree ? request.question : undefined} openInitially={request?.tree}
        recorded={slot.index} atNode={request?.atNode} onReturn={index => rememberTree(worker, index)}
        allowModel={modelMatches && !worker.restricted} />}
      {!busy && worker?.client && worker.selection && progress?.runs.map(run => (
        <div key={run.view.runId} className="min-w-0 space-y-2">
          {run.label && <h3 className="text-sm font-semibold">{run.label}</h3>}
          <BrainstormWorkspace client={worker.client!} selection={worker.selection!} embedded={run}
            onReviewed={view => updateResearchReview(worker, view)} />
        </div>
      ))}
    </section>
  )
}
