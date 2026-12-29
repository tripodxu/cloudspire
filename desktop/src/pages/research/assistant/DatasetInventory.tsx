import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import type { ResearchDatasetMetadata } from '@/lib/desktopHost/researchDataset'
import { inventoryGroups } from './inventoryScope'

const failures = {
  unsupported: 'research.assistant.datasetUnsupported',
  invalid: 'research.assistant.datasetInvalid',
  limit: 'research.assistant.datasetLimit',
} as const

const timeIssues = {
  absent: 'research.assistant.datasetTimeAbsent',
  ambiguous: 'research.assistant.datasetTimeAmbiguous',
  unsupported: 'research.assistant.datasetTimeUnsupported',
  incomplete: 'research.assistant.datasetTimeIncomplete',
  limit: 'research.assistant.datasetTimeLimit',
} as const

function TimeRange({ time }: { time: ResearchDatasetMetadata['time'] }) {
  const t = useTranslation()
  const hasRange = time.source !== 'unknown' && !!time.start && !!time.end
  const measured = hasRange && time.source === 'coordinate'
  return (
    <section className="space-y-1 rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
      <h4 className="font-medium">
        {t(!hasRange ? 'research.assistant.datasetUnknownTime'
          : measured ? 'research.assistant.datasetCoordinate' : 'research.assistant.datasetDeclared')}
      </h4>
      {hasRange && <p dir="ltr" className="flex flex-wrap gap-x-2 tabular-nums">
        <time dateTime={time.start}>{time.start}</time>
        <span>–</span>
        <time dateTime={time.end}>{time.end}</time>
      </p>}
      {measured && <div className="space-y-1 text-xs leading-5 text-[var(--color-text-secondary)]">
        {(time.variable || time.units || time.calendar) && <p className="flex flex-wrap gap-x-3">
          {time.variable && <bdi>{time.variable}</bdi>}
          {time.units && <bdi>{time.units}</bdi>}
          {time.calendar && <span>{t('research.assistant.datasetCalendar')} <bdi>{time.calendar}</bdi></span>}
        </p>}
        <p>{t('research.assistant.datasetContinuity')}</p>
      </div>}
      {!measured && time.reason && <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
        {t(timeIssues[time.reason])}
      </p>}
    </section>
  )
}

function InventoryList({ title, more, rows, inline, names, question }: {
  title: string, more: string, rows: ReactNode[], inline?: boolean, names: { name: string }[], question?: string
}) {
  const { shown, rest } = inventoryGroups(rows, inline ? 8 : 4, names, question)
  const layout = inline ? 'flex flex-wrap gap-x-4 gap-y-1' : 'divide-y divide-[var(--color-border-separator)]'
  return (
    <section className="min-w-0 space-y-1">
      <h4 className="font-medium">{title} · {rows.length}</h4>
      {!!rows.length && <ul className={layout}>{shown}</ul>}
      {!!rest.length && <details className="space-y-1">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] text-xs text-[var(--color-text-secondary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {more} · {rest.length}
        </summary>
        <ul className={layout}>{rest}</ul>
      </details>}
    </section>
  )
}

export function DatasetInventory({ name, metadata, question }: {
  name: string, metadata: ResearchDatasetMetadata, question?: string
}) {
  const t = useTranslation()
  const { dimensions, variables, status, format, time } = metadata
  return (
    <div className="min-w-0 space-y-3 text-[13px] leading-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 dir="auto" className="text-sm font-semibold">{name.split(/[\\/]/).pop()}</h3>
        <span className="text-xs text-[var(--color-text-secondary)]">
          {format === 'unknown' ? t('research.assistant.datasetFormatUnknown') : format}
          {status === 'partial' && <> · {t('research.assistant.datasetPartial')}</>}
        </span>
      </div>
      {status === 'ok' || status === 'partial' ? <>
        <TimeRange time={time} />
        <InventoryList title={t('research.assistant.datasetDimensions')} more={t('research.assistant.datasetMoreDimensions')}
          names={dimensions} question={question}
          inline rows={dimensions.map(d => <li key={d.name} className="min-w-0 tabular-nums">
            <bdi>{d.name}</bdi> <span className="font-medium">{d.size}</span>
            {d.unlimited && <span className="text-xs text-[var(--color-text-secondary)]"> · {t('research.assistant.datasetUnlimited')}</span>}
          </li>)} />
        <InventoryList title={t('research.assistant.datasetVariables')} more={t('research.assistant.datasetMoreVariables')}
          names={variables} question={question}
          rows={variables.map(item => <li key={item.name} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
            <div className="min-w-0">
              <bdi className="font-medium">{item.name}</bdi>
              <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
                {item.type} · <bdi>{item.dimensions.length ? item.dimensions.join(' × ') : t('research.assistant.datasetScalar')}</bdi>
                {item.calendar && <> · {t('research.assistant.datasetCalendar')} <bdi>{item.calendar}</bdi></>}
              </p>
            </div>
            {item.units ? <bdi>{item.units}</bdi>
              : <span className="text-xs text-[var(--color-text-secondary)]">{t('research.assistant.datasetUnitUnknown')}</span>}
          </li>)} />
      </> : <p>{t(failures[status])}</p>}
      <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.assistant.datasetLocal')}</p>
    </div>
  )
}
