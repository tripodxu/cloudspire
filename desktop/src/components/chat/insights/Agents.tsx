import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, CornerDownRight } from 'lucide-react'
import { insightsApi, type AgentNode, type Selection } from '@/api/insights'
import { TotalsLine } from '@/components/chat/insights/Metrics'
import { Timeline } from '@/components/chat/insights/Timeline'
import { useResource } from '@/components/chat/insights/useResource'
import { number, useText } from '@/components/chat/insights/viewModel'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { SERIES_COUNT, seriesColor } from '@/features/tokenUsage/usageModel'
import { useTranslation } from '@/i18n'
import type { ChatNavigationTarget } from '@/lib/trajectory/chatTarget'
import { formatBytes } from '@/lib/formatBytes'
import { formatDurationMs } from '@/lib/trace/formatters'

type Props = {
  owner: Selection; revoke: () => void; refresh: () => void
  onLocate?: (target: ChatNavigationTarget) => void
}

const tones = { completed: 'success', failed: 'danger', pending: 'info', unknown: 'neutral' } as const

function branches(agents: AgentNode[]) {
  const nodes = new Map(agents.map(agent => [agent.id, agent]))
  // Only server-confirmed Agent/Task links may be drawn. Reject cycles even
  // in a partial tree, so an orphan can never disappear into a recursive loop.
  function parentOf(node: AgentNode) {
    if (node.id === 'main' || !node.toolId || !node.owner || !nodes.has(node.owner)) return null
    const seen = new Set([node.id])
    let next: string | null = node.owner
    while (next) {
      if (seen.has(next)) return null
      seen.add(next)
      next = nodes.get(next)?.owner ?? null
    }
    return node.owner
  }
  const children = new Map<string | null, AgentNode[]>()
  for (const agent of nodes.values()) {
    const parent = parentOf(agent)
    const siblings = children.get(parent) ?? []
    siblings.push(agent)
    children.set(parent, siblings)
  }
  return children
}

export function Agents({ owner, revoke, refresh, onLocate }: Props) {
  const t = useTranslation()
  const s = useText()
  const load = useCallback((signal: AbortSignal) => insightsApi.agents(owner, signal), [owner])
  const { data, error } = useResource(load, revoke)
  const [selected, setSelected] = useState<AgentNode | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const back = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    if (selected) back.current?.focus()
    else trigger.current?.focus()
  }, [selected])
  if (error) return <ErrorState title={s(error)} onRetry={refresh} retryLabel={t('common.retry')} />
  if (!data) return <LoadingState label={s('agentTree')} />
  if (!data.agents.length) return <EmptyState size="sm" title={s('unknown')} />

  const children = branches(data.agents)
  const measured = data.agents.filter(agent => agent.totals.tokens !== null && agent.totals.measured > 0)
    .sort((a, b) => b.totals.tokens! - a.totals.tokens!)
  const tokens = measured.reduce((sum, agent) => sum + agent.totals.tokens!, 0)
  const colors = new Map(measured.map((agent, index) => [agent.id, seriesColor(Math.min(index + 1, SERIES_COUNT))]))
  const coverage = s('coverage', {
    measured: data.agents.reduce((sum, agent) => sum + agent.totals.measured, 0),
    requests: data.agents.reduce((sum, agent) => sum + agent.totals.requests, 0),
  })
  const fleetUsage = s('fleetUsage', { count: number(tokens, s('unknown')) })
  const states = {
    completed: t('session.activity.status.completed'), failed: t('session.activity.status.failed'),
    pending: t('session.activity.status.pending'), unknown: t('subagentRun.status.unknown'),
  }
  const bytes = (size: number | null) => size === null ? s('unknown') : formatBytes(size)
  const title = (agent: AgentNode) => agent.id === 'main' ? t('trajectory.subagent.main')
    : agent.name ? agent.name + ' · ' + agent.id : agent.id
  const activity = data.agents.flatMap(agent => agent.activity ? [{ agent, ...agent.activity }] : [])
  const peak = Math.max(0, ...activity.flatMap(row => row.counts))
  const range = data.activityRange
  const clock = (ms: number) => new Date(ms).toLocaleString()
  function inspect(agent: AgentNode, source: HTMLButtonElement) {
    trigger.current = source
    setSelected(agent)
  }

  function branch(parent: string | null, level: number): ReactNode {
    return (
      <ol aria-label={parent ?? s('agentTree')} className={parent && level <= 4
        ? 'mt-2 ml-2 space-y-2 border-l border-[var(--color-border)] pl-3' : 'mt-2 space-y-2'}>
        {children.get(parent)?.map(agent => (
          <li key={agent.id} className="min-w-0">
            <Card padding="sm" className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                {parent && <CornerDownRight size={14} strokeWidth={1.75} aria-hidden="true" />}
                <h3 className="min-w-0 flex-1 break-all text-[13px] font-semibold">{title(agent)}</h3>
                <Badge tone={tones[agent.state]}>{states[agent.state]}</Badge>
                <Button variant="secondary" size="sm" aria-label={s('agentRequests', { name: title(agent) })}
                  onClick={event => inspect(agent, event.currentTarget)}>
                  {s('timeline')}
                </Button>
              </div>
              {agent.id !== 'main' && (parent && agent.toolId ? (
                <div className="space-y-0.5 break-all text-xs text-[var(--color-text-secondary)]">
                  <p>{s('agentParent', { id: parent, tool: agent.toolId })}</p>
                  <p>{s('agentTransfer', {
                    input: bytes(agent.inputBytes), result: bytes(agent.resultBytes),
                    time: agent.durationMs === null ? s('unknown') : formatDurationMs(agent.durationMs),
                  })}</p>
                </div>
              ) : <Badge variant="outline">{s('agentDetached')}</Badge>)}
              {tokens > 0 && agent.totals.tokens !== null && colors.has(agent.id) && (
                <div aria-hidden className="h-1 overflow-hidden rounded-full bg-[var(--color-surface-container-high)]">
                  <div className="h-full" style={{ backgroundColor: colors.get(agent.id), width: agent.totals.tokens / tokens * 100 + '%' }} />
                </div>
              )}
              <TotalsLine totals={agent.totals} />
              <p className="text-xs text-[var(--color-text-secondary)]">
                {t('workflows.meta.tools', { count: agent.tools })} · {agent.tools ? bytes(agent.toolBytes) : s('na')}
              </p>
            </Card>
            {children.has(agent.id) && branch(agent.id, level + 1)}
          </li>
        ))}
      </ol>
    )
  }

  return (
    <>
      <div hidden={selected !== null}>
        <Card className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-semibold">{s('fleet')} · {data.agents.length}</h3>
            {data.incomplete && <Badge tone="warning" wrap>{s('partial')}</Badge>}
            <span className="ml-auto break-all text-xs text-[var(--color-text-tertiary)]">{data.priceSource}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-[var(--color-text-secondary)]">
            <span>{coverage}</span>
            <span>{t('workflows.meta.tools', { count: data.agents.reduce((sum, agent) => sum + agent.tools, 0) })}</span>
            {measured.length > 0 && <span>{fleetUsage}</span>}
          </div>
          {tokens > 0 && (
            <div role="img" aria-label={fleetUsage} className="flex h-3 overflow-hidden rounded-[var(--radius-sm)]">
              {measured.map(agent => (
                <span key={agent.id} title={title(agent) + ' · ' + t('settings.activity.tokenValue', { tokens: number(agent.totals.tokens, '') })}
                  style={{ backgroundColor: colors.get(agent.id), width: agent.totals.tokens! / tokens * 100 + '%' }} />
              ))}
            </div>
          )}
        </Card>
        {range && peak > 0 && (
          <Card className="mt-2 space-y-2" padding="sm">
            <h3 className="text-[13px] font-semibold">{s('activity')}</h3>
            <div className="flex flex-wrap justify-between gap-1 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
              <span>{clock(range.start)}</span>
              {range.start !== range.end && <span>{clock(range.end)}</span>}
            </div>
            <div className="scrollbar-autohide max-h-60 overflow-y-auto p-1">
              {activity.map(({ agent, counts }) => {
                const name = title(agent)
                const count = counts.reduce((sum, n) => sum + n, 0)
                return (
                  <button key={agent.id} type="button" aria-label={s('activityRow', { name, count })}
                    className="grid w-full cursor-pointer grid-cols-[minmax(0,25%)_minmax(0,1fr)_auto] items-center gap-2 rounded-[var(--radius-sm)] py-1.5 text-left text-xs hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                    onClick={event => inspect(agent, event.currentTarget)}>
                    <span className="truncate" title={name}>{name}</span>
                    <span aria-hidden className="flex h-4 gap-px">
                      {counts.map((n, index) => {
                        const start = range.start + index * (range.end - range.start) / counts.length
                        const end = range.start + (index + 1) * (range.end - range.start) / counts.length
                        return <span key={index} className="min-w-0 flex-1 rounded-[var(--radius-xs)]"
                          title={n ? clock(start) + ' – ' + clock(end) + ' · ' + t('session.messages', { count: n }) : undefined}
                          style={n ? { backgroundColor: seriesColor(1), opacity: 0.25 + n / peak * 0.75 }
                            : { backgroundColor: 'var(--color-surface-container-high)' }} />
                      })}
                    </span>
                    <span className="tabular-nums">{count > 0 ? count : '—'}</span>
                  </button>
                )
              })}
            </div>
            <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
              {s('activityScope', { count: activity.reduce((sum, row) => sum + row.undated, 0) })}
            </p>
          </Card>
        )}
        {branch(null, 0)}
      </div>
      {selected && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Button ref={back} variant="ghost" size="sm" icon={<ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => setSelected(null)}>
              {s('agentTree')}
            </Button>
            <span className="min-w-0 break-all font-semibold">{title(selected)}</span>
          </div>
          <Timeline onLocate={onLocate} owner={owner} revoke={revoke} refresh={refresh} agentId={selected.id === 'main' ? undefined : selected.id} />
        </div>
      )}
    </>
  )
}
