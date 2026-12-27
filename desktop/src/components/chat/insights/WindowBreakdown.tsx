import { useState, type ReactNode } from 'react'
import type { SessionContextSnapshot, SessionUsageSnapshot } from '@/api/sessions'
import { ContextCategoryBar } from '@/components/chat/ContextUsageDetails'
import { Metrics } from '@/components/chat/insights/Metrics'
import { number, useText } from '@/components/chat/insights/viewModel'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { useTranslation } from '@/i18n'
import { pickUsedContextCategory } from '@/stores/contextUsageStore'

type Piece = { label: string; tokens: number }
const PAGE_SIZE = 50

function Section({ title, items, total, meter, children }: {
  title: string
  items?: Piece[]
  total?: number
  meter?: ReactNode
  children?: ReactNode
}) {
  const s = useText()
  const t = useTranslation()
  const [page, setPage] = useState(0)
  if (!items?.length) return (
    <div className="py-2.5">
      <div className="flex justify-between gap-4">
        <span>{title}</span>
        <span className="text-xs tabular-nums text-[var(--color-text-tertiary)]">
          {total == null ? s('unknown') : t('settings.activity.tokenValue', { tokens: number(total, s('unknown')) })}
        </span>
      </div>
      {meter}
    </div>
  )
  const subtotal = items.reduce((sum, item) => sum + item.tokens, 0)
  const tokens = total ?? subtotal
  const pageCount = Math.ceil(items.length / PAGE_SIZE)
  const current = Math.min(page, pageCount - 1)
  return (
    <details className="py-1.5">
      <summary className="cursor-pointer rounded-[var(--radius-sm)] py-1 focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        <span className="float-right text-xs tabular-nums text-[var(--color-text-secondary)]">
          {t('settings.activity.tokenValue', { tokens: number(tokens, s('unknown')) })}
        </span>
        {title} · {items.length}
        {meter}
      </summary>
      {subtotal !== tokens && (
        <p className="mt-1 pl-4 text-xs text-[var(--color-text-tertiary)]">
          {s('itemEstimate', { count: number(subtotal, s('unknown')) })}
        </p>
      )}
      {pageCount > 1 && <div role="group" aria-label={title} className="flex flex-wrap items-center gap-2 py-1 text-xs">
        <Button variant="ghost" size="sm" disabled={current === 0}
          onClick={() => setPage(current - 1)}>{t('trace.windowPrevious')}</Button>
        <span role="status">{t('workspace.pdf.pageOfTotal', { page: current + 1, total: pageCount })}</span>
        <Button variant="ghost" size="sm" disabled={current + 1 === pageCount}
          onClick={() => setPage(current + 1)}>{t('trace.windowNext')}</Button>
      </div>}
      <dl className="mt-1 space-y-1 pl-4 text-xs text-[var(--color-text-secondary)]">
        {items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(({ label, tokens }, index) => (
          <div key={index} className="flex justify-between gap-3">
            <dt className="min-w-0 break-all">{label}</dt>
            <dd className="shrink-0 tabular-nums">{number(tokens, s('unknown'))}</dd>
          </div>
        ))}
      </dl>
      {children && <div className="pl-4">{children}</div>}
    </details>
  )
}

export function WindowBreakdown({ children, context, detail, usage, live = false, openRecorded }: {
  children: ReactNode
  live?: boolean
  openRecorded?: () => void
  context?: SessionContextSnapshot | null
  detail?: SessionContextSnapshot | null
  usage?: SessionUsageSnapshot
}) {
  const t = useTranslation()
  const s = useText()
  const last = context?.apiUsage
  // Inspection may omit per-section details on public builds. Its measured
  // category totals are still useful. The summary-only Messages bar is not.
  const parts = detail?.messageBreakdown
  const adjusted = detail && !detail.summaryOnly && context && detail.totalTokens !== context.totalTokens
    ? pickUsedContextCategory(detail, context.totalTokens) : undefined
  const category = (name: string, fallback?: number) => {
    const matches = (item: SessionContextSnapshot['categories'][number]) =>
      !item.isDeferred && (item.name === name || item.name === '[ANT-ONLY] ' + name)
    const original = detail?.summaryOnly ? undefined : detail?.categories.find(matches)
    const entry = adjusted ? adjusted.find(matches) : original
    return {
      // A clamped category may vanish from the bar. Do not resurrect it
      // from the stale detail subtotal. Item estimates remain inspectable.
      total: entry?.tokens ?? (original ? 0 : fallback),
      meter: entry && entry.tokens > 0 && context && context.rawMaxTokens > 0
        ? <ContextCategoryBar category={entry} maxTokens={context.rawMaxTokens} /> : null,
    }
  }
  const compactOff = context && 'isAutoCompactEnabled' in context && context.isAutoCompactEnabled === false
  const measured = last && (last.input_tokens > 0 || last.cache_creation_input_tokens > 0 || last.cache_read_input_tokens > 0)
  // Inspection defaults missing cache counters to zero. Inactive, restored
  // sessions may also use a local compaction checkpoint as the usage anchor.
  // Only the original request ledger can disambiguate those padded counters.
  const normalized = (value: number | undefined) => value && Number.isSafeInteger(value) && value > 0 ? value : null
  const fromProcess = usage?.source === 'current_process' || (live && !usage?.source)
  const cumulative = usage && (usage.totalInputTokens > 0 || usage.totalCacheReadInputTokens > 0 || usage.totalCacheCreationInputTokens > 0)
  return (
    <div className="grid gap-5 @[650px]:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] @[650px]:gap-6">
      <div className="min-w-0">
        {children}
        <p className="mt-1 text-xs leading-5 tabular-nums text-[var(--color-text-secondary)]">
          {context && context.rawMaxTokens > 0 ? s('remaining', { count: number(Math.max(0, context.rawMaxTokens - context.totalTokens), s('unknown')) }) : s('unknown')}
          {!context?.autoCompactThreshold && <span className="block">{s('threshold')} · {s(compactOff ? 'na' : 'unknown')}</span>}
        </p>
        <h3 className="mt-4 mb-1 flex items-center gap-2 border-t border-[var(--color-border)] pt-4 text-[13px] font-semibold">
          {s('components')} <Badge variant="outline">{t('contextIndicator.estimate')}</Badge>
        </h3>
        {parts && <p className="mb-1 text-xs leading-5 text-[var(--color-text-secondary)]">{s('compositionNote')}</p>}
        <div className="divide-y divide-[var(--color-border)] text-[13px]">
          <Section title={s('system')} {...category('System prompt')}
            items={detail?.systemPromptSections?.map(item => ({ label: item.name, tokens: item.tokens }))} />
          <Section title={s('messages')} {...category('Messages')} items={parts ? [
            { label: t('trajectory.kind.user'), tokens: parts.userMessageTokens },
            { label: t('trajectory.kind.assistant'), tokens: parts.assistantMessageTokens },
            { label: s('toolInput'), tokens: parts.toolCallTokens },
            { label: s('toolResult'), tokens: parts.toolResultTokens },
            { label: s('attachments'), tokens: parts.attachmentTokens },
          ] : undefined}>
            {!!parts?.toolCallsByType?.length && <Section title={s('toolInput')} items={parts.toolCallsByType.map(item =>
              ({ label: item.name, tokens: item.callTokens }))} />}
            {!!parts?.toolCallsByType?.length && <Section title={s('toolResult')} items={parts.toolCallsByType.map(item =>
              ({ label: item.name, tokens: item.resultTokens }))} />}
            {!!parts?.attachmentsByType?.length && <Section title={s('attachments')} items={parts.attachmentsByType.map(item =>
              ({ label: item.name, tokens: item.tokens }))} />}
          </Section>
          <Section title={s('tools')} {...category('System tools')}
            items={detail?.systemTools?.map(item => ({ label: item.name, tokens: item.tokens }))} />
          <Section title={s('skills')} {...category('Skills', detail?.skills?.tokens)}
            items={detail?.skills?.skillFrontmatter?.map(item => ({ label: item.name + ' · ' + item.source, tokens: item.tokens }))} />
          <Section title={s('mcp')} {...category('MCP tools')}
            items={detail?.mcpTools?.filter(item => item.isLoaded !== false).map(item => ({ label: item.serverName + ' · ' + item.name, tokens: item.tokens }))} />
          <Section title={s('files')} {...category('Memory files')}
            items={detail?.memoryFiles?.map(item => ({ label: item.path, tokens: item.tokens }))} />
          {!!detail?.agents?.length && <Section title={s('agents')} {...category('Custom agents')}
            items={detail.agents.map(item => ({ label: item.agentType + ' · ' + item.source, tokens: item.tokens }))} />}
        </div>
      </div>
      <div className="@container min-w-0 space-y-5 border-t border-[var(--color-border)] pt-5 @[650px]:border-t-0 @[650px]:border-l @[650px]:pt-0 @[650px]:pl-6">
        <section>
          <h3 className="mb-3 flex flex-wrap items-center gap-2 text-[13px] font-semibold">
            {s('last')} {measured && (live ? <Badge variant="outline">{s('recorded')}</Badge>
              : <Badge variant="outline">{t('contextIndicator.estimate')}</Badge>)}
          </h3>
          {measured ? <Metrics usage={{
            input: live ? last.input_tokens ?? null : normalized(last.input_tokens),
            output: live ? last.output_tokens ?? null : normalized(last.output_tokens),
            read: normalized(last.cache_read_input_tokens),
            write: normalized(last.cache_creation_input_tokens), cost: null,
          }} /> : <p>{s('unknown')}</p>}
        </section>
        <section className="border-t border-[var(--color-border)] pt-4">
          <h3 className="mb-3 text-[13px] font-semibold">{s(fromProcess ? 'runtimeTotals' : 'cumulative')}</h3>
          {cumulative ? <>
            <Metrics usage={{
              input: normalized(usage.totalInputTokens), output: normalized(usage.totalOutputTokens),
              read: normalized(usage.totalCacheReadInputTokens), write: normalized(usage.totalCacheCreationInputTokens),
              cost: usage.hasUnknownModelCost === false && Number.isFinite(usage.totalCostUSD) && usage.totalCostUSD > 0
                ? usage.totalCostUSD : null,
            }} source={s(usage.source === 'transcript' ? 'transcriptCost' : 'processCost')} />
          </> : <p>{s('unknown')}</p>}
          {fromProcess && openRecorded && (
            <Button className="mt-2 max-w-full" size="sm" variant="secondary" onClick={openRecorded}>
              {s('openRecorded')}
            </Button>
          )}
        </section>
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{s('windowNote')}</p>
      </div>
    </div>
  )
}
