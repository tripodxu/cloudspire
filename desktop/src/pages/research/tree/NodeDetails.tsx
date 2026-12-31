import { useMemo, useState } from 'react'
import { BookOpen, GitCompareArrows, Plus, Route, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { Switch } from '@/components/ui/Switch'
import { NodeTranslation, useTreeTranslation as useTranslation } from './treeLanguage'
import type { RunView, SelectionView } from '@/pages/research/brainstorm/client'
import { decisions, locator } from '@/pages/research/brainstorm/record'
import { currentFindings, excludedNodes, treePath, type ResearchNode, type TreeView } from '../../../../../src/shared/researchTree'
import { ExploreForm, NoteForm, type Change } from './BranchForms'
import { NodeStatus } from './PathMap'
import { TreePage } from './TreePage'
import { kindLabel, nodeText } from './record'

const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const summary = 'cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'

type Props = {
  tree: TreeView
  node: ResearchNode
  pinned?: ResearchNode
  model?: SelectionView['model']
  followUp?: string
  runs: RunView[]
  busy: boolean
  change: Change
  pin: (id?: string) => void
  select: (id: string) => void
  verify: (digest: string) => void
  openExperiment: () => void
}

function ContextLinks({ tree, node, select }: Pick<Props, 'tree' | 'node' | 'select'>) {
  const t = useTranslation()
  // An investigator or reviewer inherits the premise list of its own run.
  const run = node.runId && node.kind !== 'run'
    ? treePath(tree, node.id).reverse().find(n => n.kind === 'run' && n.runId === node.runId) : node
  const ids = new Set(run?.context)
  const inputs = ids.size ? tree.nodes.filter(n => ids.has(n.id)) : []
  const uses = tree.nodes.filter(n => n.context?.includes(node.id))
  return <>
    {([['premises', inputs], ['referencedBy', uses]] as const).map(([key, rows]) => !!rows.length && (
      <details key={key}>
        <summary className={summary}>{t(`research.tree.${key}`)} · {rows.length}</summary>
        <div className="max-h-44 space-y-1 overflow-auto">
          <TreePage items={rows}>{row => <Button key={row.id} block size="sm" variant="ghost" onClick={() => select(row.id)}>
            <NodeStatus node={row} />
            <bdi className="min-w-0 flex-1 truncate text-start">{nodeText(row, tree, t)}</bdi>
          </Button>}</TreePage>
        </div>
      </details>
    ))}
  </>
}

function NodeInfo({ tree, node, verify, select, follow }: Pick<Props, 'tree' | 'node' | 'verify' | 'select'> & {
  follow?: (runId: string) => void
}) {
  const t = useTranslation()
  const run = node.runId && tree.runs.find(row => row.runId === node.runId)
  const trial = run && run.trial
  const ticket = node.ticketId && tree.resources.tickets.find(ticket => ticket.plan.ticketId === node.ticketId)
  const hidden = !!node.runId && tree.unavailable.includes(node.runId)
  const findings = node.evidence.length ? currentFindings(tree) : []
  return <div className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <h4 className="font-semibold">{t(`research.tree.kind.${node.kind}`)}</h4>
      <NodeStatus node={node} />
      {node.runRevision && <span className={muted}>v{node.runRevision}</span>}
      {node.required && <span className={muted}>{t('research.tree.required')}</span>}
      {node.decision && node.decision !== 'open' && <span className={muted}>{t(`research.brainstorm.decision.${node.decision}`)}</span>}
    </div>
    <p dir="auto" className="whitespace-pre-wrap text-sm leading-6">{nodeText(node, tree, t, true)}</p>
    <NodeTranslation tree={tree} node={node} />
    {node.agentId && <p className={muted}>{t('research.tree.agent')} · <bdi>{node.agentId}</bdi></p>}
    <ContextLinks tree={tree} node={node} select={select} />
    {trial && <div className="space-y-1 text-[13px]">
      <p>{t(`research.brainstorm.trialResult.method.${trial.spec.method}`)} · {t(`research.brainstorm.trialResult.status.${trial.status}`)}</p>
      <p>{t(`research.brainstorm.trialResult.metric.${trial.spec.method}`)} · {trial.rain?.totalMm ?? trial.paired?.reduction ?? '—'}</p>
      <p className={muted}>{t(`research.brainstorm.trialResult.rule.${trial.spec.method}`)}</p>
    </div>}
    {run && !hidden && run.reasons.map(reason => <p key={reason} className={muted}>
      {t(reason === 'no-evidence' ? 'research.tree.noEvidence' :
        reason === 'no-model' && node.route ? 'research.tree.organised' :
          `research.brainstorm.reason.${reason}` as `research.brainstorm.reason.${RunView['reasons'][number]}`)}
    </p>)}
    {node.evidence.map((key, i) => {
      const id = tree.sources[key]
      const ref = run ? run.evidence.find(e => e.digest === key)
        : tree.runs.flatMap(row => row.evidence).find(e => e.digest === key)
      const linked = findings.filter(n => n.id !== node.id && n.evidence.includes(key))
      return <div key={key} className="space-y-1 border-s-2 border-[var(--color-border)] ps-2">
        <div className="flex flex-wrap gap-1">
          <Button variant="secondary" size="sm" disabled={!id || hidden}
            icon={<BookOpen size={13} strokeWidth={1.75} aria-hidden />} onClick={() => verify(key)}>
            {t('research.tree.evidence', { number: i + 1 })}
          </Button>
          {!hidden && follow && tree.reusable.some(r => r.runId === id) &&
            <Button variant="ghost" size="sm" onClick={() => follow(id!)}>{t('research.tree.askSource')}</Button>}
        </div>
        {ref && <details className={muted}>
          <summary className={summary}>{kindLabel(ref.kind, t)} · {ref.start}–{ref.end}</summary>
          <p dir="ltr">{locator({ ref })}</p>
        </details>}
        {!!linked.length && <details>
          <summary className={summary}>{t('research.tree.findings')} · {linked.length}</summary>
          <TreePage items={linked}>{row => <Button variant="ghost" size="sm" key={row.id} onClick={() => select(row.id)}>
            <span className="truncate">{nodeText(row, tree, t)}</span>
          </Button>}</TreePage>
        </details>}
      </div>
    })}
    {(run || ticket) && <details>
      <summary className={summary}>{t('research.tree.study')}</summary>
      <pre className={muted + ' max-h-52 overflow-auto whitespace-pre-wrap font-mono'} dir="ltr">
        {JSON.stringify(ticket || run, null, 2)}
      </pre>
    </details>}
  </div>
}

// A withdrawn premise can be a shared note from a different branch. Follow
// parent and context links in reverse creation order without recursive walks.
function revisions(tree: TreeView, node: ResearchNode) {
  if (!node.outdated) return []
  const affected = new Set([node.id])
  const reports = new Set<string>()
  for (let i = tree.nodes.length - 1; i >= 0; i--) {
    const row = tree.nodes[i]!
    if (!affected.has(row.id) || !row.outdated) continue
    if (row.parentId) affected.add(row.parentId)
    for (const id of row.context ?? []) affected.add(id)
    if (row.kind === 'run' && row.runId) reports.add(row.runId)
  }
  return tree.nodes.filter(row => {
    if (row.kind === 'correction' && row.parentId && affected.has(row.parentId)) {
      if (row.outdated) affected.add(row.id)
      return !row.outdated
    }
    return row.kind === 'run' && !!row.runId && reports.has(row.runId) && !row.outdated
  })
}

export function NodeDetails({ tree, node, pinned, model, busy, runs, change, pin, select, verify, openExperiment, followUp }: Props) {
  const t = useTranslation()
  const [mode, setMode] = useState<'add' | 'next' | undefined>(followUp ? node.outdated ? 'add' : 'next' : undefined)
  const [seed, source] = useState<string>()
  const path = treePath(tree, node.id)
  const numbers = useMemo(() => new Map(tree.nodes.map((n, i) => [n.id, i + 1])), [tree.nodes])
  const blocked = !!node.outdated || !!tree.active.length || excludedNodes(tree, true).has(node.id) ||
    !!node.runId && tree.unavailable.includes(node.runId)
  const self = pinned === node
  const resume = node.kind === 'run' && !blocked && tree.resumable.find(run =>
    run.runId === node.runId && (!run.modelId || run.modelId === model?.id))
  const attach = runs.filter(run => run.status === 'completed' && run.report && !run.restoreRequired)
  const follow = (id?: string) => { source(id); setMode('next') }
  return <fieldset disabled={busy} className="@container min-w-0 space-y-3">
    {path.length > 1 && <SelectField label={t('research.tree.map')} labelHidden size="md" value={node.id}
      options={path.map(n => ({ value: n.id, label: '#' + numbers.get(n.id) + ' · ' + nodeText(n, tree, t) }))}
      onChange={select} />}
    {pinned && !self && <div className="space-y-1 border-b border-[var(--color-border)] pb-3">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={() => select(pinned.id)}>{t('research.tree.pinned')}</Button>
        <IconButton size="sm" tone="muted" label={t('common.close')} onClick={() => pin()}
          icon={<X size={14} strokeWidth={1.75} />} />
      </div>
      <NodeInfo node={pinned} tree={tree} verify={verify} select={select} />
    </div>}
    <NodeInfo node={node} tree={tree} verify={verify} select={select} follow={blocked ? undefined : follow} />
    {node.outdated && <TreePage items={revisions(tree, node)}>{row =>
      <div className="flex min-w-0 items-center gap-2" key={row.id}>
        <Button size="sm" variant="secondary" onClick={() => select(row.id)}>
          {t(`research.tree.kind.${row.kind}`)} #{numbers.get(row.id)}
        </Button>
        <bdi className={muted + ' min-w-0 truncate'}>{nodeText(row, tree, t)}</bdi>
      </div>}
    </TreePage>}
    {node.ticketId && <Button size="sm" variant="secondary" onClick={openExperiment}>
      {t('research.tree.openExperiment')}
    </Button>}
    {resume && <details>
      <summary className={summary}>{t('research.tree.continueRun')}</summary>
      <div className="space-y-2 py-1">
        <p className={muted}>{t('research.tree.balance', { calls: resume.calls, tokens: resume.tokens })}</p>
        {resume.modelId && model && <p className={muted}>
          {t('research.tree.model', { model: model.label })} {resume.kinds.map(k => kindLabel(k, t)).join(' · ')}
        </p>}
        <Button variant="secondary" size="sm"
          onClick={() => void change({ action: 'resume', runId: resume.runId, modelId: resume.modelId })}>
          {t('research.brainstorm.authorizeResume')}
        </Button>
      </div>
    </details>}
    <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" disabled={blocked} aria-expanded={mode === 'next'}
        onClick={() => mode === 'next' ? setMode(undefined) : follow()}
        icon={<Route size={14} strokeWidth={1.75} aria-hidden />}>{t('research.tree.next')}</Button>
      <Button size="sm" variant="secondary" aria-expanded={mode === 'add'}
        onClick={() => setMode(mode === 'add' ? undefined : 'add')}
        icon={<Plus size={14} strokeWidth={1.75} aria-hidden />}>{t('research.tree.add')}</Button>
      <Button variant={self ? 'tonal' : 'ghost'} size="sm" aria-pressed={self} onClick={() => pin(self ? undefined : node.id)}
        icon={<GitCompareArrows size={14} strokeWidth={1.75} aria-hidden />}>{t('research.tree.compare')}</Button>
    </div>
    {self && <p className={muted}>{t('research.tree.comparing')}</p>}
    {mode === 'add' && <NoteForm change={change} revision={node.outdated ? followUp ?? '' : undefined} />}
    {mode === 'next' && !blocked && <ExploreForm key={seed ?? ''} tree={tree} selected={node} change={change}
      model={model} source={seed} followUp={followUp} />}
    <div className="space-y-2 border-t border-[var(--color-border)] pt-2">
      {node.kind !== 'question' && <SegmentedControl size="sm" appearance="chip" value={node.decision ?? 'open'}
        label={t('research.brainstorm.decision')} items={decisions.map(value => ({ value, label: t(`research.brainstorm.decision.${value}`) }))}
        onChange={decision => void change({ action: 'decide', decision })} />}
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {(['priority', 'paused', 'shared'] as const).map(name =>
          (node.kind !== 'question' || name === 'paused') && <Switch key={name} size="sm" label={t(`research.tree.${name}`)}
            checked={!!node[name]} disabled={name === 'shared' && (!node.text || node.outdated || node.decision === 'reject')}
            onChange={value => void change({ action: 'flag', name, value })} />)}
      </div>
    </div>
    {attach.map(run => {
      const linked = tree.runs.find(r => r.runId === run.runId)
      const newer = linked && run.revision > linked.revision
      const existing = tree.nodes.filter(n => n.kind === 'run' && n.runId === run.runId).at(-1)
      return <div className="space-y-1" key={run.runId}>
        <p className={muted} dir="auto">{run.report?.question} · {run.runId.slice(0, 8)}</p>
        <Button variant="secondary" size="sm" onClick={() => existing && !newer ? select(existing.id) :
          void change({ action: 'attach', runId: run.runId, runRevision: run.revision })}>
          {t(newer ? 'research.tree.updateReport' : existing ? 'research.tree.attached' : 'research.tree.attach')}
        </Button>
      </div>
    })}
  </fieldset>
}
