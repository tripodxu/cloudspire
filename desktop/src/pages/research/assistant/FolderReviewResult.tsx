import { useResearchLanguage, useResearchTranslation } from '../tree/treeLanguage'
import type { FolderReview } from './folderReview'
import { numberLabel } from './tableReportContent'
import { TripleCheck } from './TripleCheck'

function ForecastResult({ result, t }: {
  result: NonNullable<FolderReview['forecast']>
  t: ReturnType<typeof useResearchTranslation>
}) {
  if (result.status === 'blocked') return <p>{t('research.plan.blocked')} · {t(`research.review.${result.reason}`)}</p>
  const { triple, sources, variable, level, unit, keys, issuedAt, decisionTime, validTime, windowStart } = result
  const area = triple.statistics.byArea
  const entries = [
    [t('research.review.observations'), sources.reference],
    [t('research.assistant.tripleCandidate'), sources.estimate],
    [t('research.assistant.tripleBaseline'), sources.baseline],
  ] as const
  return (
    <div className="space-y-2 tabular-nums">
      <p className="font-medium"><bdi>{[variable, level, unit].filter(Boolean).join(' · ')}</bdi></p>
      <p className="text-xs text-[var(--color-text-secondary)]">
        {t('research.review.times', { start: issuedAt, cutoff: decisionTime, end: windowStart ? windowStart + ' – ' + validTime : validTime })}
      </p>
      {result.selection && <p className="break-words text-xs">
        {t('research.review.stationSample', { selected: sources.reference.rows.length, total: result.selection.total })}
        {' · '}<bdi>{result.selection.stations.join(', ')}</bdi>
      </p>}
      {result.limited && <p className="text-[var(--color-text-secondary)]">{t('research.review.limited')}</p>}
      {area && <div className="space-y-1">
        <p>{t('research.review.area', { coverage: numberLabel(100 * area.coverage),
          baseline: numberLabel(area.baseline.rmse), estimate: numberLabel(area.estimate.rmse) })}</p>
        {area.orderChanged && <p className="font-medium">{t('research.review.reversal')}</p>}
        <p className="text-xs text-[var(--color-text-secondary)]">{t('research.review.equal')}</p>
      </div>}
      <TripleCheck triple={triple} translate={t} />
      {result.sensitivity.map(example => {
        const i = sources.reference.rows.indexOf(example.row)
        const rows = [
          [sources.reference, { value: example.reference, mae: null, rmse: null }],
          [sources.baseline, example.baseline],
          [sources.estimate, example.estimate],
        ] as const
        return <details key={example.row} className="space-y-1 text-xs">
          <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.review.omit', { key: example.key })} · {example.metrics.join(' / ')}
          </summary>
          <div className="overflow-x-auto rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
            <table className="w-full text-end">
              <thead className="text-[var(--color-text-secondary)]">
                <tr>
                  <th scope="col" className="text-start">{t('research.review.origin')}</th>
                  <th scope="col">{t('research.review.raw')} ({unit})</th>
                  <th scope="col" aria-label={t('research.review.maeLabel', { unit })}>{t('research.review.mae')}</th>
                  <th scope="col" aria-label={t('research.review.rmseLabel', { unit })}>{t('research.review.rmse')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([source, data]) => <tr key={source.name}>
                  <th scope="row" className="py-1 pe-2 text-start font-normal"><bdi>{source.name} · {source.rows[i]}</bdi></th>
                  <td>{data.value}</td>
                  <td className="px-2">{numberLabel(data.mae)}</td><td>{numberLabel(data.rmse)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </details>
      })}
      <details className="space-y-1 text-xs text-[var(--color-text-secondary)]">
        <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.review.rows')} · <bdi>{keys.join(', ')}</bdi>
        </summary>
        <p>{t('research.review.mapping')}</p>
        {entries.map(([label, source]) =>
          <p key={label}>{label} · <bdi>{source.name}</bdi> · <bdi>{source.column}</bdi> · <bdi>{source.rows.join(', ')}</bdi></p>)}
        <p>{t('research.review.caution')}</p>
      </details>
    </div>
  )
}

export function FolderReviewResult({ review, question }: { review: FolderReview, question?: string }) {
  const t = useResearchTranslation(useResearchLanguage(question))
  return (
    <div className="space-y-3 text-[13px] leading-5">
      {review.scoreReplaced && <p>{t('research.review.scoreReplaced')}</p>}
      {review.forecast && <ForecastResult result={review.forecast} t={t} />}
      {review.citations && <section className="space-y-1">
        <h3 className="font-medium">{t('research.review.bibliography')}</h3>
        {!review.citations.length && <p>{t(review.citationsChanged ? 'research.review.changed' : 'research.review.noIndex')}</p>}
        {review.citationsReplaced && <p>{t('research.review.citationsReplaced')}</p>}
        {review.citations.map(({ index, entry, status, claimed, original }) =>
          <div key={JSON.stringify([index, entry])} className="space-y-1 border-s-2 border-[var(--color-border)] ps-3">
            <p><strong>{t(`research.review.${status}`)}</strong> · <bdi>{index}</bdi> · {entry}</p>
            {claimed && <p><bdi>{[claimed.title, claimed.doi, claimed.arxiv].filter(Boolean).join(' · ')}</bdi></p>}
            {original && <p><bdi>{original.name}</bdi> · L{original.line} · <bdi>
              {[original.title, original.doi, original.arxiv].filter(Boolean).join(' · ')}
            </bdi></p>}
            {original?.notice && <p className="font-medium">
              {t(`research.review.${original.notice.kind}`)} · L{original.notice.line}
            </p>}
          </div>)}
      </section>}
      {review.incomplete && <p>{t('research.review.incomplete')}</p>}
    </div>
  )
}
