import { promptTokens, type Totals, type Usage } from '@/api/insights'
import { hit, money, number, useText } from '@/components/chat/insights/viewModel'
import { useTranslation } from '@/i18n'

export function Metrics({ usage, source }: { usage: Usage; source?: string }) {
  const s = useText()
  const t = useTranslation()
  const unknown = s('unknown')
  const notApplicable = s('na')
  const prompt = promptTokens(usage)
  const rows = [
    [s('input'), number(usage.input, unknown)], [s('output'), number(usage.output, unknown)],
    [s('read'), number(usage.read, unknown)], [s('write'), number(usage.write, unknown)],
    [t('settings.activity.cacheHitRate'), hit(usage.read, prompt, unknown, notApplicable)],
    ...(source ? [[s('estimatedCost'), money(usage.cost, unknown)]] : []),
  ]
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 tabular-nums @[360px]:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0 [overflow-wrap:anywhere]">
            <dt className="text-xs text-[var(--color-text-secondary)]">{label}</dt>
            <dd className={value === unknown || value === notApplicable
              ? 'm-0 mt-1 text-[13px] leading-5 text-[var(--color-text-secondary)]'
              : 'm-0 mt-1 text-[15px] font-semibold leading-5 text-[var(--color-text-primary)]'}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-5 text-[var(--color-text-tertiary)]">
        {s('ratio', { read: number(usage.read, unknown), prompt: number(prompt, unknown) })}
        {source && <span className="block break-words">{source}</span>}
      </p>
    </div>
  )
}

export function TotalsLine({ totals, savings = true }: { totals: Totals; savings?: boolean }) {
  const s = useText()
  const t = useTranslation()
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs tabular-nums">
      <span>{t('settings.activity.tokenValue', { tokens: number(totals.tokens, s('unknown')) })}</span>
      {!!totals.advisors && <span>{s('advisors', { count: totals.advisors })}</span>}
      <span>{s('coverage', { measured: totals.measured, requests: totals.requests })}</span>
      <span>
        {t('contextIndicator.sessionCacheHit')} {hit(totals.cacheRead, totals.prompt, s('unknown'), s('na'))}
        {' '}({number(totals.cacheRead, s('unknown'))} / {number(totals.prompt, s('unknown'))})
      </span>
      <span>{s('estimatedCost')} {money(totals.cost, s('unknown'))} ({totals.priced}/{totals.requests})</span>
      <span>{s('savings')} {savings ? number(totals.saved, s('unknown')) : s('na')}</span>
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
