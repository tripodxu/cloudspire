import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, CornerDownRight } from 'lucide-react'
import { insightsApi, type AgentNode, type Selection } from '@/api/insights'
import { TotalsLine } from '@/components/chat/insights/Metrics'
import { Timeline } from '@/components/chat/insights/Timeline'
import { useResource } from '@/components/chat/insights/useResource'
import { useText } from '@/components/chat/insights/viewModel'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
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
  const states = {
    completed: t('session.activity.status.completed'), failed: t('session.activity.status.failed'),
    pending: t('session.activity.status.pending'), unknown: t('subagentRun.status.unknown'),
  }
  const bytes = (size: number | null) => size === null ? s('unknown') : formatBytes(size)
  const title = (agent: AgentNode) => agent.id === 'main' ? t('trajectory.subagent.main')
    : agent.name ? agent.name + ' · ' + agent.id : agent.id

  function branch(parent: string | null, level: number): ReactNode {
    return (
      <ol aria-label={parent ?? s('agentTree')}>
        {children.get(parent)?.map(agent => (
          <li key={agent.id} className="min-w-0">
            <div className="space-y-1.5 border-t border-[var(--color-border)] py-3"
              style={{ paddingInlineStart: Math.min(level, 4) * 12 }}>
              <div className="flex flex-wrap items-center gap-2">
                {parent && <CornerDownRight size={14} strokeWidth={1.75} aria-hidden="true" />}
                <h3 className="min-w-0 flex-1 break-all text-[13px] font-semibold">{title(agent)}</h3>
                <Badge tone={tones[agent.state]}>{states[agent.state]}</Badge>
                <Button variant="secondary" size="sm" aria-label={s('agentRequests', { name: title(agent) })}
                  onClick={event => {
                    trigger.current = event.currentTarget
                    setSelected(agent)
                  }}>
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
              <TotalsLine totals={agent.totals} />
              <p className="text-xs text-[var(--color-text-secondary)]">
                {t('workflows.meta.tools', { count: agent.tools })} · {agent.tools ? bytes(agent.toolBytes) : s('na')}
              </p>
            </div>
            {children.has(agent.id) && branch(agent.id, level + 1)}
          </li>
        ))}
      </ol>
    )
  }

  return (
    <>
      <div hidden={selected !== null}>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
          <span className="break-all">{data.priceSource}</span>
          {data.incomplete && <Badge tone="warning" wrap>{s('partial')}</Badge>}
        </div>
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
