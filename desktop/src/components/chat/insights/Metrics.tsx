import { promptTokens, totalTokens, type Totals, type Usage } from '@/api/insights'
import { hit, money, number, useText } from '@/components/chat/insights/viewModel'
import { seriesColor } from '@/features/tokenUsage/usageModel'
import { useTranslation } from '@/i18n'
import { formatCompactTokens } from '@/lib/sessionUsageMetrics'

export const usageKeys = ['input', 'output', 'read', 'write'] as const

export function PricingSource({ source }: { source: string }) {
  const s = useText()
  if (!source.trim()) return null
  return (
    <details className="ml-auto min-w-0 max-w-full text-xs leading-5 text-[var(--color-text-secondary)]">
      <summary className="w-fit cursor-pointer rounded-[var(--radius-sm)] hover:text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        {s('pricingSource')}
      </summary>
      <div className="mt-1 select-text [overflow-wrap:anywhere]">{source}</div>
    </details>
  )
}

/** Gaps stay empty. Never extrapolate an incomplete sample into a full circle. */
export function CompositionRing({ values, total, label, caption }: {
  values: number[]; total: number; label: string; caption: string
}) {
  if (!Number.isSafeInteger(total) || total <= 0 || values.some(value => !Number.isSafeInteger(value) || value < 0) ||
      values.reduce((sum, value) => sum + value, 0) > total) return null
  let offset = 0
  return (
    <div role="img" aria-label={label} className="relative grid size-24 shrink-0 place-items-center">
      <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 size-full -rotate-90" fill="none" strokeWidth="10">
        <circle cx="50" cy="50" r="43" stroke="var(--color-surface-container-high)" />
        {values.map((value, index) => {
          const start = offset
          const portion = value / total * 100
          offset += portion
          return value ? (
            <circle key={index} cx="50" cy="50" r="43" pathLength="100" stroke={seriesColor(index + 1)}
              strokeDasharray={portion + ' ' + (100 - portion)} strokeDashoffset={-start} />
          ) : null
        })}
      </svg>
      <span aria-hidden className="min-w-0 max-w-[70%] truncate text-[15px] font-semibold tabular-nums">{caption}</span>
    </div>
  )
}

export function Metrics({ usage, source }: { usage: Usage; source?: string }) {
  const s = useText()
  const t = useTranslation()
  const unknown = s('unknown')
  const notApplicable = s('na')
  const prompt = promptTokens(usage)
  const showRatio = prompt !== null && prompt > 0 && usage.read !== null
  const total = totalTokens(usage)
  const rows = [
    ...usageKeys.map(key => [s(key), number(usage[key], unknown)]),
    [t('settings.activity.cacheHitRate'), hit(usage.read, prompt, unknown, notApplicable)],
    ...(source ? [[s('estimatedCost'), money(usage.cost, unknown)]] : []),
  ]
  return (
    <div className="space-y-2">
      <div className="@container">
        <div className="flex flex-wrap items-center gap-4">
          {total !== null && total > 0 && (
            <CompositionRing total={total} values={usageKeys.map(key => usage[key]!)}
              caption={formatCompactTokens(total)}
              label={s('tokenParts', { count: number(total, unknown) })} />
          )}
          <dl className="grid min-w-0 flex-1 basis-[230px] grid-cols-2 gap-x-3 gap-y-2 tabular-nums @[480px]:grid-cols-3">
            {rows.map(([label, value], index) => (
              <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
                <dt className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]">
                  {index < usageKeys.length && total !== null && total > 0 && (
                    <span aria-hidden className="size-2 shrink-0 rounded-[var(--radius-xs)]" style={{ backgroundColor: seriesColor(index + 1) }} />
                  )}
                  {label}
                </dt>
                <dd className={value === unknown || value === notApplicable
                  ? 'm-0 mt-0.5 text-[13px] leading-5 text-[var(--color-text-secondary)]'
                  : 'm-0 mt-0.5 text-[15px] font-semibold leading-5 text-[var(--color-text-primary)]'}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      {showRatio && (
        <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
          {s('ratio', { read: number(usage.read, unknown), prompt: number(prompt, unknown) })}
        </p>
      )}
      {source && <PricingSource source={source} />}
    </div>
  )
}

export function TotalsLine({ totals, savings = true }: { totals: Totals; savings?: boolean }) {
  const s = useText()
  const t = useTranslation()
  const { tokens, cacheRead, prompt, cost, saved } = totals
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs tabular-nums">
      {tokens !== null && <span>{t('settings.activity.tokenValue', { tokens: number(tokens, '') })}</span>}
      {!!totals.advisors && <span>{s('advisors', { count: totals.advisors })}</span>}
      <span>{s('coverage', { measured: totals.measured, requests: totals.requests })}</span>
      {tokens === null && <span className="text-[var(--color-text-secondary)]">{s('unknown')}</span>}
      {cacheRead !== null && prompt !== null ? (
        <span>
          {t('contextIndicator.sessionCacheHit')} {hit(cacheRead, prompt, s('unknown'), s('na'))}
          {prompt > 0 && ` (${number(cacheRead, '')} / ${number(prompt, '')})`}
        </span>
      ) : <>
        {cacheRead !== null && <span>{s('read')} {number(cacheRead, '')}</span>}
        {prompt !== null && <span>{s('absolute')} {number(prompt, '')}</span>}
      </>}
      {(cost !== null || totals.priced > 0) && (
        <span>{s('estimatedCost')} {money(cost, s('unknown'))} ({totals.priced}/{totals.requests})</span>
      )}
      {savings && saved !== null && <span>{s('savings')} {number(saved, '')}</span>}
      {totals.breakdown && (
        <details className="basis-full">
          <summary className="cursor-pointer rounded-[var(--radius-sm)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
            {s('measuredParts')}
          </summary>
          <dl className="mt-1 flex flex-wrap gap-x-3">
            {(['input', 'output', 'read', 'write'] as const).map(key => (
              <div key={key} className="flex gap-1">
                <dt>{s(key)}</dt>
                <dd className="m-0">{number(totals.breakdown?.[key], s('unknown'))}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  )
}
