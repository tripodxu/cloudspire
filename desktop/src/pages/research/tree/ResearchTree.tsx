import { lazy, Suspense, useEffect, useState } from 'react'
import { Download, Network, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import type { Locale } from '@/i18n'
import { TreeLanguage, useResearchLanguage, useResearchTranslation, useTreeLanguage, useTreeTranslation } from './treeLanguage'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import type { TreeIndex } from '@/pages/research/assistant/intent'
import { OriginalDialog } from '@/pages/research/brainstorm/ReportView'
import type { BrainstormClient, RunView, SelectionView } from '@/pages/research/brainstorm/client'
import { currentFindings, excludedNodes, type TreeView } from '../../../../../src/shared/researchTree'
import { NodeDetails } from './NodeDetails'
import { PathMap, NodeStatus } from './PathMap'
import { TreePage } from './TreePage'
import { formatTree, nodeText, pendingChecks, ticketCorrections } from './record'
import { scheduleTreeRefresh, useTreeProject, type Location } from './useTreeProject'

const ProjectResources = lazy(() => import('./ProjectResources').then(m => ({ default: m.ProjectResources })))
const PaperOriginal = lazy(() => import('@/pages/research/brainstorm/PaperOriginal'))
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
type Panel = 'map' | 'findings' | 'resources'
type Props = {
  client: BrainstormClient
  selection: SelectionView
  runs: RunView[]
  initialQuestion?: string
  recorded?: TreeIndex
  atNode?: Location
  onReturn?: (index?: TreeIndex) => void
  openInitially?: boolean
  disabled?: boolean
  allowModel: boolean
  allowTranslation?: boolean
  language?: Locale
}

function calls(tree: TreeView) {
  const live = new Map(tree.active.map(r => [r.runId, r.calls]))
  return tree.runs.reduce((sum, run) => sum + (live.get(run.runId) ?? run.modelCalls), 0)
}

// Only keep a compact return point in the live session. Never send the summary
// back as a chat message or store a second copy of the project in the transcript.
function snapshot(tree: TreeView, nodeId: string) {
  const findings = currentFindings(tree)
  const checks = pendingChecks(tree)
  return {
    id: tree.id, question: tree.question, nodeId, nodeIds: tree.nodes.map(n => n.id), calls: calls(tree),
    running: tree.active.length > 0, total: findings.length, pending: checks.length,
    revisions: new Map(tree.runs.map(run => [run.runId, run.revision])),
    firstCheck: checks[0]?.id,
    findings: findings.slice(-3).map(({ id, status, text }) => ({ id, status, text })),
  }
}
type SavedProject = ReturnType<typeof snapshot>

function Findings({ tree, select }: { tree: TreeView, select: (id: string) => void }) {
  const t = useTreeTranslation()
  const findings = currentFindings(tree)
  const checks = pendingChecks(tree)
  return <div className="grid min-w-0 gap-5 @[660px]:grid-cols-2">
    {[[t('research.tree.findings'), findings] as const, [t('research.tree.needsReview'), checks] as const].map(([title, nodes]) =>
      <section key={title} className="min-w-0 space-y-1">
        <h3 className="text-sm font-semibold">{title} · {nodes.length}</h3>
        {!nodes.length && <p className={muted}>{t(nodes === findings ? 'research.tree.noFindings' : 'research.tree.noChecks')}</p>}
        <TreePage list size={12} items={nodes}>
          {node => <li key={node.id} className="space-y-1 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <NodeStatus node={node} />
              <Button size="sm" variant="ghost" onClick={() => select(node.id)}>{t('research.tree.locate')}</Button>
            </div>
            <p dir="auto" className="text-[13px] leading-5">{nodeText(node, tree, t)}</p>
          </li>}
        </TreePage>
      </section>)}
  </div>
}

function Workspace({ client, selection, allowModel, allowTranslation = allowModel, language: requested, runs, initialQuestion, atNode, previous, close }: Props & {
  previous?: Location, close: (next?: SavedProject) => void
}) {
  const [question, edit] = useState(atNode ? '' : initialQuestion ?? runs.find(r => r.report)?.report?.question ?? '')
  const [panel, setPanel] = useState<Panel>('map')
  const [pin, compare] = useState<string>()
  const { tree, headers, node, busy, error, source, open, create, refresh, change, select, verify,
    openGitHub, closeSource } = useTreeProject(client, previous)
  const language = useResearchLanguage(tree?.question ?? question, requested)
  const view = useTreeLanguage(client, language, tree, allowTranslation ? selection.model : undefined)
  const { t } = view
  const parent = node?.ticketId ? tree?.resources.tickets.find(r => r.plan.ticketId === node.ticketId)?.plan.nodeId : undefined
  const owner = parent ? tree?.nodes.find(item => item.id === parent) ?? node : node
  const focus = (id: string) => { select(id); setPanel('map') }
  const fallback = <LoadingState label={t('common.loading')} size="sm" />
  const finish = () => close(tree && node ? snapshot(tree, node.id) : undefined)
  return <TreeLanguage.Provider value={view}><Modal open onClose={finish} title={t('research.tree.title')} width={1120} typography="interface">
    <div className="@container min-w-0 text-[var(--color-text-primary)] [overflow-wrap:anywhere]" data-testid="research-tree">
      <div className="min-w-0 space-y-3">
        <div className="flex min-w-0 items-center gap-2">
          {(headers.length > 0 || tree) && <SelectField size="md" value={tree?.id ?? ''} label={t('research.tree.saved')}
            labelHidden containerClassName="min-w-0 flex-1" disabled={busy}
            onChange={id => { compare(undefined); setPanel('map'); edit(''); open(id) }}
            options={[{ value: '', label: t('research.tree.new') }, ...headers.map(row => ({
              value: row.id, label: row.question + ' · ' + new Date(row.updatedAt).toLocaleDateString(),
            }))]} />}
          {busy && <LoadingState variant="inline" size="sm" label={t('common.loading')} />}
          {(tree || headers.length > 0 || error) && <IconButton size="sm" tone="muted" disabled={busy}
            icon={<RefreshCw size={15} strokeWidth={1.75} />} label={t('research.tree.refresh')} onClick={() => refresh()} />}
          {tree && <IconButton size="sm" tone="muted" disabled={busy} label={t('research.tree.export')}
            icon={<Download size={15} strokeWidth={1.75} />}
            onClick={() => refresh({ export: fresh => downloadTextFile(formatTree(fresh, t), 'research-' + fresh.id + '.md') })} />}
        </div>
        {error && <p role="alert" className="text-[13px] leading-5 text-[var(--color-error)]">{t(error)} {t('research.tree.unsaved')}</p>}
        {!tree && <div className="mx-auto max-w-2xl space-y-3 py-3">
          <TextArea label={t('research.brainstorm.question')} rows={3} maxLength={1024} value={question}
            placeholder={t('research.brainstorm.questionHint')} onChange={e => edit(e.target.value)} />
          <p className={muted}>{t('research.tree.storage')}</p>
          <Button size="base" disabled={!question.trim() || question.length > 1024 || busy}
            icon={<Network size={15} strokeWidth={1.75} aria-hidden />} onClick={() => void create(question.trim())}>
            {t('research.tree.save')}
          </Button>
        </div>}
        {tree && node && owner && <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl appearance="chip" value={panel} label={t('research.tree.title')} onChange={setPanel}
              items={(['map', 'findings', 'resources'] as const).map(value => ({ value, label: t(`research.tree.${value}`) }))} />
            <span className={muted + ' tabular-nums'}>{t('research.tree.count', { count: tree.nodes.length, calls: calls(tree) })}</span>
          </div>
          {!!tree.unavailable.length && <p role="status" className={muted}>{t('research.tree.missing')} · {t('research.tree.noSource')}</p>}
          {tree.active.map(run => <div key={run.runId} role="status" className="flex flex-wrap items-center gap-2 text-[13px] tabular-nums">
            <Button variant="ghost" size="sm" onClick={() => focus(tree.nodes.find(n => n.runId === run.runId)!.id)}>
              {run.runId.slice(0, 8)} · {t(`research.brainstorm.stage.${run.stage}` as `research.brainstorm.stage.${RunView['stage']}`)}
            </Button>
            <span>{t('research.tree.running', { done: run.finished, total: run.started, calls: run.calls, tokens: run.tokens })}</span>
            <Button variant="danger-outline" size="sm" disabled={busy} onClick={() => refresh({ stop: run.runId })}>
              {t('common.stop')}
            </Button>
          </div>)}
          {panel === 'map' ? <div className="grid min-w-0 items-start gap-4 @[760px]:grid-cols-[minmax(0,1.6fr)_minmax(312px,1fr)]">
            <PathMap key={tree.id} tree={tree} selected={node} onSelect={select} />
            <section aria-label={t('research.tree.node')} className="min-w-0 @[760px]:max-h-[clamp(276px,52vh,610px)] @[760px]:overflow-auto @[760px]:pe-2">
              <NodeDetails key={node.id} tree={tree} node={node} pinned={tree.nodes.find(n => n.id === pin)}
                followUp={atNode?.id === tree.id && atNode.nodeId === node.id ? initialQuestion : undefined}
                model={allowModel ? selection.model : undefined} change={change} busy={busy} runs={runs}
                pin={compare} select={select} verify={verify} openExperiment={() => setPanel('resources')} />
            </section>
          </div> : panel === 'findings' ? <Findings tree={tree} select={focus} /> : <Suspense fallback={fallback}>
            <div className="space-y-1">
              <p className="text-sm font-medium" dir="auto">{nodeText(owner, tree, t)}</p>
              <ProjectResources key={owner.id} inline state={tree.resources} treeId={tree.id} nodeId={owner.id}
                ticketId={node.ticketId} corrections={ticketCorrections(tree)} onCorrection={focus}
                planningBlocked={owner.outdated || excludedNodes(tree, true).has(owner.id)}
                goal={tree.question} busy={busy} onChange={input => change({ action: 'resources', input, language })} />
            </div>
          </Suspense>}
          <p className={muted}>{t('research.tree.record')}</p>
        </>}
      </div>
    </div>
    {source && (source.original.ref.kind === 'paper' && selection.papers
      ? <Suspense fallback={fallback}><PaperOriginal sessionId={selection.sessionId} revision={selection.papers.revision}
          access={source.access} evidence={source.original.ref} onClose={closeSource} /></Suspense>
      : <OriginalDialog original={source.original} verifiedSample={source.sample} onClose={closeSource} busy={busy} onOpen={openGitHub} />)}
  </Modal></TreeLanguage.Provider>
}

export function ResearchTreeLauncher(props: Props) {
  const t = useResearchTranslation(useResearchLanguage(props.initialQuestion, props.language))
  const [open, setOpen] = useState(!!props.openInitially)
  const [last, remember] = useState<SavedProject>()
  const client = props.client
  useEffect(() => {
    if (open || !last?.running || client.closed) return
    let cancelled = false
    const cancel = scheduleTreeRefresh(last.nodeIds.length, () => {
      void client.tree(last.id).then(next => {
        if (!cancelled && !client.closed) remember(snapshot(next, last.nodeId))
      }, () => {
        if (!cancelled) remember(undefined)
      })
    })
    return () => { cancelled = true; cancel() }
  }, [client, open, last])

  if (props.selection.treeVersion !== 1 || client.closed) return null
  const revised = last && props.runs.some(run => run.revision > (last.revisions.get(run.runId) ?? run.revision))
  const recorded = props.recorded
  const initial = recorded?.nodeIds[0] ? { id: recorded.id, nodeId: recorded.nodeIds[0] } : undefined
  function locate(nodeId: string) {
    if (last) remember({ ...last, nodeId })
    setOpen(true)
  }
  function close(value?: SavedProject) {
    remember(value)
    props.onReturn?.(value && { id: value.id, nodeIds: value.nodeIds })
    setOpen(false)
  }
  return <div className="min-w-0 space-y-1">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button variant="secondary" size="base" disabled={props.disabled} onClick={() => setOpen(true)}
        icon={<Network size={15} strokeWidth={1.75} aria-hidden />}>{t('research.tree.title')}</Button>
      {!last && recorded && <span className={muted}>{t('research.workspace.recorded', { count: recorded.nodeIds.length })}</span>}
      {last && <span className={muted + ' min-w-0 truncate'} dir="auto">{last.question} · {t('research.tree.count', {
        count: last.nodeIds.length, calls: last.calls,
      })}</span>}
    </div>
    {last && !open && !revised && <div aria-live="polite" className="min-w-0">
      {props.onReturn && <p className={muted}>
        {t('research.tree.reply', { number: last.nodeIds.indexOf(last.nodeId) + 1 })}
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        {last.running && <LoadingState variant="inline" size="sm" label={t('common.loading')} />}
        {!!last.total && <span className={muted}>{t('research.tree.findings')} · {last.total}</span>}
        {last.firstCheck && <Button size="sm" variant="ghost" disabled={props.disabled}
          onClick={() => locate(last.firstCheck!)}>{t('research.tree.needsReview')} · {last.pending}</Button>}
      </div>
      {last.findings.map(row => <div key={row.id}>
        <Button size="sm" variant="ghost" className="max-w-full" disabled={props.disabled} onClick={() => locate(row.id)}>
          <span className="truncate" dir="auto">{t(`research.tree.status.${row.status}`)} · {row.text}</span>
        </Button>
      </div>)}
    </div>}
    {open && <Workspace {...props} previous={last ?? props.atNode ?? initial} atNode={last ? undefined : props.atNode} close={close} />}
  </div>
}
