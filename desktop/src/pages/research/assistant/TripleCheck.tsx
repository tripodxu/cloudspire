import { useTranslation } from '@/i18n'
import type { LocalTable } from './trials'
import { numberLabel, tripleFindings } from './tableReportContent'
import { ForecastGroups } from './ForecastGroups'

export function TripleCheck({ triple, translate }: {
  triple: NonNullable<LocalTable['triple']>
  translate?: ReturnType<typeof useTranslation>
}) {
  const locale = useTranslation()
  const t = translate ?? locale
  const { reference, review, statistics } = triple
  const { paired, baseline } = statistics
  if (!review.verified || !paired || !baseline) return null
  const { scope, results, wins, limits, grouped } = tripleFindings(triple, t)
  const roles = [t('research.assistant.tripleBaseline'), t('research.assistant.tripleCandidate')]
  return (
    <section className="min-w-0 space-y-1.5 tabular-nums">
      <h4 className="font-medium">
        {t(translate ? 'research.review.observations' : 'research.assistant.tripleReference')} <bdi>{reference}</bdi>
      </h4>
      <p>{scope}</p>
      <div className="overflow-x-auto rounded-[var(--radius-control)] bg-[var(--color-surface-hover)] px-3 py-2">
        <table className="w-full text-end text-xs">
          <thead className="text-[var(--color-text-secondary)]">
            <tr>
              <th scope="col" className="text-start">{t('research.assistant.tripleSeries')}</th>
              <th scope="col">MAE</th><th scope="col">RMSE</th>
              <th scope="col">{t('research.assistant.tableBias')}</th>
            </tr>
          </thead>
          <tbody>
            {[baseline, paired].map((item, i) => (
              <tr key={item.compare}>
                <th scope="row" className="py-1 pe-2 text-start font-normal">
                  {roles[i]!.toLowerCase() !== item.compare.toLowerCase() && (
                    <span className="text-[var(--color-text-secondary)]">{roles[i]} </span>
                  )}
                  <bdi>{item.compare}</bdi>
                </th>
                <td>{numberLabel(item.mae)}</td>
                <td className="px-2">{numberLabel(item.rmse)}</td>
                <td>{numberLabel(item.biasCompareMinusColumn)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {results.map(({ metric, direction, change }) => <div key={metric}>
        <p>{direction}</p>
        {change && <p>{change}</p>}
      </div>)}
      {grouped && <ForecastGroups review={grouped} />}
      {wins && <details className="space-y-1 text-xs text-[var(--color-text-secondary)]">
        <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {wins}
        </summary>
        {results.map(({ metric, deletion }) => deletion && <p key={metric}>{deletion}</p>)}
        <p>{limits}</p>
      </details>}
    </section>
  )
}
