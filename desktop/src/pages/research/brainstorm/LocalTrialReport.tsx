import type { ReactNode } from 'react'
import { BookOpen } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { useTranslation } from '@/i18n'
import type { Report } from './client'
import { readTrial, type Quote } from './record'
import { TrialChanges, type TrialDelta } from './TrialChanges'

const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const detailValue = 'text-[15px] font-medium leading-7'
const tones = { met: 'success', 'not-met': 'neutral', insufficient: 'warning' } as const

function utc(ms: number) {
  return new Date(ms).toISOString().replace('T', ' ').replace(':00.000Z', '')
}

function metric(value: number, threshold = 0) {
  const rounded = Number(value.toFixed(6))
  // Do not round a near miss to the threshold or a small change to zero.
  return rounded === threshold || rounded === 0 ? value : rounded
}

export function LocalTrialReport({ report, busy, onVerify, actions, changes }: {
  report: Report; busy: boolean; onVerify: (source: Quote) => void
  actions?: ReactNode
  changes?: TrialDelta
}) {
  const t = useTranslation()
  const trial = readTrial(report)
  const source = report.evidence?.[0]
  if (!trial || !source) return <ErrorState size="sm" title={t('research.brainstorm.trialResult.invalid')} />

  const { spec, status, paired, rain, validRows, expectedRows, outsideRows, issues } = trial
  const end = Date.parse(spec.endTime)
  const hours = spec.method === 'rain-24h' ? 24 : (spec.count - 1) * spec.stepHours
  const interval = `${spec.method === 'rain-24h' ? '(' : '['}${utc(end - hours * 3_600_000)}, ${utc(end)}]`
  const unit = spec.method === 'rain-24h' ? 'mm' : spec.unit === 'degC' ? '°C'
    : spec.unit === '1' ? t('research.brainstorm.trialResult.unitless') : spec.unit
  const value = rain?.totalMm ?? paired?.reduction

  return (
    <section className="@container min-w-0 space-y-3 text-[13px] leading-5 tabular-nums [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
          <h3 className="text-[15px] font-semibold">{t(`research.brainstorm.trialResult.method.${spec.method}`)}</h3>
          <Badge tone={tones[status]} size="sm" wrap>{t(`research.brainstorm.trialResult.status.${status}`)}</Badge>
        </div>
        {actions}
      </div>
      {changes && <TrialChanges changes={changes} stage="result" />}
      <dl className="flex min-w-0 flex-wrap gap-x-6 gap-y-2">
        {value !== undefined && <div>
          <dt className={muted}>{t(`research.brainstorm.trialResult.metric.${spec.method}`)}</dt>
          <dd className="text-lg leading-7">
            <strong className="font-semibold">{metric(value, spec.threshold)} {unit}</strong>
          </dd>
        </div>}
        <div>
          <dt className={muted}>{t('research.brainstorm.trialResult.threshold')}</dt>
          <dd className={detailValue}>≥ {spec.threshold} {unit}</dd>
        </div>
        <div>
          <dt className={muted}>{t('research.brainstorm.trialResult.valid')}</dt>
          <dd className={detailValue}>{validRows} / {expectedRows}</dd>
        </div>
        {paired && <div>
          <dt className={muted}>{t('research.brainstorm.trialResult.lead')}</dt>
          <dd className={detailValue}>{paired.leadHours} h</dd>
        </div>}
      </dl>
      <div className={muted}>
        <p>{t('research.brainstorm.trialResult.window', { interval })}</p>
        <p>{t('research.brainstorm.trialResult.step', { hours: spec.method === 'rain-24h' ? 1 : spec.stepHours })}
          {' · '}{t('research.brainstorm.trialResult.outside', { count: outsideRows })}</p>
      </div>
      {paired && <table className="w-full table-fixed text-right" aria-label={t('research.brainstorm.trialResult.method.paired-mae')}>
        <thead className={muted}>
          <tr>
            <th scope="col" className="py-1.5 text-left font-medium">{unit}</th>
            <th scope="col" className="font-medium">{t('research.brainstorm.trialResult.baseline')}</th>
            <th scope="col" className="font-medium">{t('research.brainstorm.trialResult.candidate')}</th>
          </tr>
        </thead>
        <tbody>
          {([['MAE', paired.baselineMae, paired.candidateMae], ['RMSE', paired.baselineRmse, paired.candidateRmse]] as const)
            .map(([label, baseline, candidate]) => (
              <tr key={label} className="border-t border-[var(--color-border)]">
                <th scope="row" className="py-1.5 text-left font-medium">{label}</th>
                <td>{metric(baseline)}</td>
                <td>{metric(candidate)}</td>
              </tr>
            ))}
        </tbody>
      </table>}
      {issues.length > 0 && <div className="space-y-1.5">
        <h4 className="font-medium">{t('research.brainstorm.trialResult.fix')}</h4>
        <ul className="divide-y divide-[var(--color-border)]">
          {issues.map(({ code, line, count }) => (
            <li key={code} className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
              <span className="min-w-0 flex-1 basis-48">{t(`research.brainstorm.trialResult.issue.${code}`)}</span>
              <span className={muted}>
                {line !== undefined && t('research.brainstorm.trialResult.line', { line }) + ' · '}× {count}
              </span>
            </li>
          ))}
        </ul>
      </div>}
      <p className={muted}>{t(`research.brainstorm.trialResult.rule.${spec.method}`)}</p>
      {actions && <p className={muted}>{t('research.brainstorm.trialResult.saveHint')}</p>}
      <div className="flex flex-wrap items-start justify-between gap-2 border-t border-[var(--color-border)] pt-2">
        <details className="min-w-0 flex-1 basis-48">
          <summary className="cursor-pointer rounded-[var(--radius-sm)] py-1.5 font-medium focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {t('research.brainstorm.trialResult.digest')}
          </summary>
          <code className={muted + ' break-all'}>{trial.sourceDigest}</code>
        </details>
        <Button size="base" variant="secondary" aria-disabled={busy} className="aria-disabled:opacity-50"
          icon={<BookOpen size={14} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => !busy && onVerify(source)}>
          {t('research.brainstorm.trialResult.verify')}
        </Button>
      </div>
    </section>
  )
}
