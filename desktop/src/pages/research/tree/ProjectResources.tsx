import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { Switch } from '@/components/ui/Switch'
import { TextArea } from '@/components/ui/TextArea'
import { useTreeTranslation as useTranslation } from './treeLanguage'
import { TreePage } from './TreePage'
import { formatBytes } from '@/lib/formatBytes'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import skill from '../../../../../.agents/skills/research-tree/SKILL.md?raw'
import compute from '../../../../../scripts/research/research_compute.py?raw'
import gridWorker from '../../../../../scripts/research/research_grid.py?raw'
import gridGuide from '../../../../../src/skills/bundled/extreme-weather-diagnosis/references/07_grid_verification.md?raw'
import slurm from '../../../../../scripts/research/research_slurm.py?raw'
import ocean from '../../../../../scripts/research/examples/ocean.csv?raw'
import land from '../../../../../scripts/research/examples/land.csv?raw'
import mine from '../../../../../scripts/research/examples/mine.json?raw'
import polynomial from '../../../../../scripts/research/examples/polynomial.json?raw'
import {
  RESOURCE_RECEIPT_BYTES, computeReceiptSchema, metricUnits, receiptPayload, reservedTicket, resourceActionSchema,
  accountingPayload, slurmHandoff, resourceLedger, type ComputePlan, type ComputeReceipt, type ResourceAction,
  type ResourceAmount, type ResourcePool, type ResourceState, type ResourceTicket,
} from '../../../../../src/shared/researchResources'

type Props = {
  state: ResourceState
  treeId: string
  nodeId: string
  ticketId?: string
  corrections?: ReadonlyMap<string, { id: string; number: number }>
  onCorrection?: (id: string) => void
  goal?: string
  inline?: boolean
  planningBlocked?: boolean
  busy: boolean
  onChange: (action: ResourceAction) => Promise<boolean>
}
type Save = Props['onChange']
type Panel = 'jobs' | 'assets' | 'quota'
const small = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const summary = 'cursor-pointer rounded-[var(--radius-sm)] py-1 text-[13px] font-medium focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]'
const columns = 'grid min-w-0 gap-2 @[300px]:grid-cols-2'
const row = 'flex min-w-0 flex-wrap items-center gap-2'
const quantities = ['cpu', 'gpu', 'seconds', 'storageBytes'] as const
const methods = ['regional-errors', 'classification', 'integer-program', 'counterexample'] as const
const kinds = ['data', 'code', 'intermediate', 'result'] as const
const examples = {
  'regional-errors': ['ocean.csv', ocean], classification: ['land.csv', land],
  'integer-program': ['mine.json', mine], counterexample: ['polynomial.json', polynomial],
} as const

function ComputeGuide() {
  const t = useTranslation()
  const command = 'whitespace-pre-wrap rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-2 text-xs leading-5'
  return <details className="space-y-2">
    <summary className={summary}>{t('research.resources.guide')}</summary>
    <p className={small}>{t('research.resources.guideText')}</p>
    <p className={small}>{t('research.resources.gridGuide')}</p>
    <div className={row}>
      {Object.entries({ 'research_compute.py': compute, 'research_grid.py': gridWorker, 'research_slurm.py': slurm }).map(([name, script]) =>
        <Button key={name} size="sm" variant="secondary" icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
          onClick={() => downloadTextFile(script, name, 'text/x-python;charset=utf-8')}>
          {t('research.resources.download', { name })}
        </Button>)}
      <Button size="sm" variant="secondary" icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
        onClick={() => downloadTextFile(skill, 'SKILL.md', 'text/markdown;charset=utf-8')}>
        {t('research.resources.download', { name: 'SKILL.md' })}
      </Button>
      <Button size="sm" variant="secondary" icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
        onClick={() => downloadTextFile(gridGuide, '07_grid_verification.md', 'text/markdown;charset=utf-8')}>
        {t('research.resources.download', { name: '07_grid_verification.md' })}
      </Button>
    </div>
    <pre className={command}>{'python3 -I -B research_compute.py run PLAN.json INPUT NEW.json\n' +
      'python3 -I -B research_compute.py verify PLAN.json INPUT NEW.json'}</pre>
    <p className={small}>{t('research.resources.slurm')}</p>
    <pre className={command}>{'python3 -I -B research_slurm.py PLAN.json INPUT NEW.json\n' +
      'python3 -I -B research_slurm.py PLAN.json INPUT NEW.json --status --checks 3\n' +
      'python3 -I -B research_slurm.py PLAN.json INPUT NEW.json --status --handoff RETURN.json'}</pre>
  </details>
}

function download(data: unknown, name: string) {
  downloadTextFile(JSON.stringify(data, null, 2) + '\n', name, 'application/json;charset=utf-8')
}

function Quantities({ amount, edit }: { amount: ResourceAmount; edit: (next: ResourceAmount) => void }) {
  const t = useTranslation()
  return <div className={columns + ' @[540px]:grid-cols-4'}>
    {quantities.map(key => <Input key={key} label={t(`research.resources.${key}`)} size="md" type="number"
      min={key === 'gpu' ? 0 : 1} step={1} containerClassName="min-w-0" tabularNums
      value={Number.isNaN(amount[key]) ? '' : amount[key]}
      hint={key === 'storageBytes' && amount[key] > 0 ? formatBytes(amount[key]) : undefined}
      onChange={event => edit({ ...amount, [key]: event.target.valueAsNumber })} />)}
  </div>
}

function RequestForm({ pool, existing, goal, save }: { pool?: ResourcePool; existing?: ResourcePool[]; goal?: string; save: Save }) {
  const t = useTranslation()
  const [mode, setMode] = useState(pool?.mode ?? 'owned')
  const local = existing?.some(item => item.site === 'local') ? '' : 'local'
  const [site, setSite] = useState(pool?.site ?? local)
  const [text, setText] = useState(pool?.goal ?? goal ?? '')
  const [deliverables, setDeliverables] = useState(pool?.deliverables ?? '')
  const [resources, edit] = useState(pool?.resources ?? { cpu: 2, gpu: 0, seconds: 3600, storageBytes: 1073741824 })
  const action = { type: 'request', mode, goal: text, site: site.trim(), resources,
    ...mode === 'external' && deliverables.trim() && { deliverables: deliverables.trim() } } as const
  const duplicate = existing?.some(item => item.site === action.site)
  return <div className="space-y-2">
    {!pool && <div className={columns}>
      <SelectField label={t('research.resources.mode')} size="md" value={mode}
        onChange={value => { setMode(value); setSite(value === 'owned' ? local : '') }}
        options={(['owned', 'external'] as const).map(value => ({ value, label: t(`research.resources.${value}`) }))} />
      <Input label={t('research.resources.site')} size="md" maxLength={80} value={site} autoComplete="off"
        error={duplicate ? t('research.resources.duplicateSite') : undefined}
        onChange={event => setSite(event.target.value)} hint={t('research.resources.siteHint')} />
    </div>}
    <TextArea label={t('research.resources.goal')} value={text} maxLength={1024} rows={2}
      onChange={event => setText(event.target.value)} />
    {mode === 'external' && <TextArea label={t('research.resources.deliverables')} value={deliverables} maxLength={512}
      rows={2} onChange={event => setDeliverables(event.target.value)} />}
    <Quantities amount={resources} edit={edit} />
    <Button size="base" disabled={duplicate || !resourceActionSchema.safeParse(action).success} onClick={() => void save(action)}>
      {t(mode === 'owned' ? 'research.resources.saveOwned' : 'research.resources.request')}
    </Button>
  </div>
}

function Allocation({ pool, treeId, save }: { pool: ResourcePool; treeId: string; save: Save }) {
  const t = useTranslation()
  const [grant, edit] = useState(pool.grant ?? pool.resources)
  const [reference, setReference] = useState('')
  const [until, setUntil] = useState('')
  const { site, status } = pool
  const reviewable = status === 'pending' || status === 'approved'
  const expiresAt = Date.parse(until)
  return <div className="space-y-2">
    <p className="text-sm" dir="auto">{pool.goal}</p>
    {pool.deliverables && <p className={small} dir="auto">{pool.deliverables}</p>}
    {pool.reference && <p className={small}>{t('research.resources.reference')} · {pool.reference}
      {pool.expiresAt && <> · {new Date(pool.expiresAt).toLocaleString()}</>}</p>}
    <div className={row}>
      {pool.mode === 'external' && <Button size="sm" variant="secondary" icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
        onClick={() => download({ treeId, nodeId: pool.nodeId, site, goal: pool.goal, requested: pool.resources,
          deliverables: pool.deliverables }, 'resource-request.json')}>
        {t('research.resources.exportRequest')}
      </Button>}
      {reviewable && <Button variant="danger-ghost" size="sm" onClick={() => void save({ type: 'revoke', site })}>
        {t('research.resources.revoke')}
      </Button>}
    </div>
    {pool.mode === 'external' && reviewable && <div className="space-y-2 border-t border-[var(--color-border)] pt-2">
      <h4 className="text-[13px] font-medium">{t('research.resources.review')}</h4>
      <Quantities amount={grant} edit={edit} />
      <div className={columns}>
        <Input label={t('research.resources.expires')} size="md" type="datetime-local" value={until}
          containerClassName="min-w-0" onChange={event => setUntil(event.target.value)} />
        <Input label={t('research.resources.reference')} size="md" value={reference} maxLength={256}
          onChange={event => setReference(event.target.value)} />
      </div>
      <div className={row}>
        <Button size="base" disabled={!reference.trim() || !(expiresAt > Date.now()) ||
          quantities.some(key => grant[key] > pool.resources[key] || !Number.isSafeInteger(grant[key]) || grant[key] < (key === 'gpu' ? 0 : 1))}
          onClick={() => void save({ type: 'decide', site, status: 'approved', grant, reference, expiresAt })}>
          {t('research.resources.approve')}
        </Button>
        {status === 'pending' && <Button variant="secondary" size="base" disabled={!reference.trim()}
          onClick={() => void save({ type: 'decide', site, status: 'rejected', reference })}>{t('research.resources.reject')}</Button>}
      </div>
    </div>}
    <details open={!reviewable || undefined}>
      <summary className={summary}>{t('research.resources.adjust')}</summary>
      <RequestForm pool={pool} save={save} />
    </details>
    {pool.history?.length && <details className="space-y-2">
      <summary className={summary}>{t('research.resources.history')}</summary>
      <TreePage items={[...pool.history].reverse()}>{item => <div key={pool.history!.indexOf(item)} className={small}>
        <p>{new Date(item.updatedAt ?? item.requestedAt).toLocaleString()} · {t(`research.resources.status.${item.status}`)}</p>
        <p dir="auto">{item.goal} {item.deliverables}</p>
        <p>{t('research.resources.requested')} · {t('research.resources.limits', {
          ...item.resources, bytes: formatBytes(item.resources.storageBytes),
        })}</p>
        {item.grant && <p>{t('research.resources.granted')} · {t('research.resources.limits', {
          ...item.grant, bytes: formatBytes(item.grant.storageBytes),
        })}</p>}
        <p>{item.reference} {item.expiresAt && new Date(item.expiresAt).toLocaleString()}</p>
      </div>}</TreePage>
    </details>}
  </div>
}

function FileIndex({ state, site, available, save }: {
  state: ResourceState; site: string; available: number; save: Save
}) {
  const t = useTranslation()
  const [kind, setKind] = useState<typeof kinds[number]>('data')
  const [locator, setLocator] = useState('')
  const [revision, setRevision] = useState('')
  const [bytes, setBytes] = useState('')
  const [chunk, setChunk] = useState('')
  const items = state.assets.filter(item => item.site === site).reverse()
  const action = { type: 'index', kind, locator, revision, site, bytes: Number(bytes),
    ...chunk && { chunkBytes: Number(chunk) } } as const
  return <div className="space-y-2">
    <p className={small}>{t('research.resources.indexHint')}</p>
    <div className={columns}>
      <SelectField label={t('research.resources.kind')} size="md" value={kind} onChange={setKind}
        options={kinds.map(value => ({ value, label: t(`research.resources.kind.${value}`) }))} />
      <Input label={t('research.resources.locator')} size="md" value={locator} maxLength={256}
        onChange={event => setLocator(event.target.value)} />
      <Input label={t('research.resources.revision')} size="md" value={revision} maxLength={256}
        onChange={event => setRevision(event.target.value)} />
      <Input label={t('research.resources.storageBytes')} size="md" value={bytes} type="number" min={1}
        onChange={event => setBytes(event.target.value)} hint={bytes ? formatBytes(Number(bytes)) : undefined} />
      <Input label={t('research.resources.chunk')} size="md" value={chunk} type="number" min={1}
        onChange={event => setChunk(event.target.value)} />
    </div>
    <Button size="base" disabled={!resourceActionSchema.safeParse(action).success || Number(bytes) > available || Number(chunk) > Number(bytes)}
      onClick={() => void save(action).then(saved => {
        if (saved) { setLocator(''); setRevision(''); setBytes(''); setChunk('') }
      })}>{t('research.resources.index')}</Button>
    <TreePage items={items}>{item => <p key={JSON.stringify([item.locator, item.revision])} className={small}>
      {t(`research.resources.kind.${item.kind}`)} · {item.locator} · {item.revision} · <span title={item.bytes + ' B'}>{formatBytes(item.bytes)}</span>
      {item.chunkBytes && <> · {t('research.resources.chunks', {
        count: Math.ceil(item.bytes / item.chunkBytes), size: formatBytes(item.chunkBytes),
      })}</>}
    </p>}</TreePage>
  </div>
}

function JobForm({ ticket, save }: { ticket: ResourceTicket; save: Save }) {
  const t = useTranslation()
  const { ticketId } = ticket.plan
  const [job, setJob] = useState(ticket.jobId ?? '')
  const [status, setStatus] = useState<Exclude<ResourceTicket['status'], 'planned'>>(ticket.receipt ? 'finished' : 'submitted')
  const [seconds, setSeconds] = useState('')
  const [code, setCode] = useState('')
  const [reference, setReference] = useState('')
  const jobId = ticket.jobId ?? job.trim()
  const tracking = status === 'submitted' || status === 'unknown'
  const action: ResourceAction = tracking ? { type: 'track', ticketId, jobId: jobId || undefined, status } : {
    type: 'finish', ticketId, jobId, status, reference, actualSeconds: Number(seconds),
    ...code && { exitCode: Number(code) },
  }
  const acceptable = resourceActionSchema.safeParse(action).success && (tracking || !!seconds &&
    (status === 'cancelled' || !!code && (status === 'finished' ? Number(code) === 0 && ticket.receipt : Number(code) !== 0)))
  return <div className="space-y-2">
    <div className={columns}>
      <Input label={t('research.resources.jobId')} mono size="md" maxLength={128} value={ticket.jobId ?? job}
        disabled={!!ticket.jobId} onChange={event => setJob(event.target.value)} />
      <SelectField label={t('research.resources.jobStatus')} size="md" value={status} onChange={setStatus}
        options={(['submitted', 'unknown', 'finished', 'failed', 'cancelled'] as const).map(value => ({
          value, label: t(`research.resources.status.${value}`), disabled: value === 'finished' && !ticket.receipt,
        }))} />
      {!tracking && <>
        <Input label={t('research.resources.elapsed')} size="md" type="number" min={0}
          value={seconds} onChange={event => setSeconds(event.target.value)} />
        <Input label={t('research.resources.exit')} size="md" type="number"
          value={code} onChange={event => setCode(event.target.value)} />
        <Input label={t('research.resources.terminal')} size="md" maxLength={256} value={reference}
          containerClassName="col-span-full" onChange={event => setReference(event.target.value)} />
      </>}
    </div>
    {status === 'unknown' && <p className={small}>{t('research.resources.unknownHint')}</p>}
    <Button size="sm" variant="secondary" disabled={!acceptable} onClick={() => void save(action)}>{t('research.resources.record')}</Button>
  </div>
}

type Comparison = { baseline: string | number; candidate: string | number; worse: boolean }
type Group = { name: string; count: string | number; primary?: Comparison; secondary?: Comparison }
type Groups = Extract<ComputeReceipt['result'], { groups: unknown }>

// The worker rounds decimal metrics to 12 places. Preserve small differences even for large readings.
function compareMetric(baseline?: string, candidate?: string): Comparison | undefined {
  if (!baseline || !candidate) return
  return { baseline, candidate, worse: metricUnits(candidate) > metricUnits(baseline) }
}

function groupRows(result: Groups, overallLabel: string, areaLabel: string) {
  if ('overall' in result) {
    const metrics = (name: string, group: typeof result.overall): Group => ({
      name, count: group.count + ' / ' + group.missing,
      primary: compareMetric(group.baselineMae, group.candidateMae),
      secondary: compareMetric(group.baselineRmse, group.candidateRmse),
    })
    return {
      overall: metrics(overallLabel, result.overall),
      rows: result.grid ? [metrics(areaLabel, result.grid.byArea)] :
        result.groups.map(item => metrics([item.region, item.station, item.season].join(' / '), item)),
    }
  }
  const errors = (name: string, count: number, baseline: number, candidate: number): Group => ({
    name, count, primary: { baseline, candidate, worse: candidate > baseline },
  })
  return {
    overall: errors(overallLabel, result.test, result.groups.reduce((sum, x) => sum + x.baselineErrors, 0),
      result.groups.reduce((sum, x) => sum + x.candidateErrors, 0)),
    rows: result.groups.map(item => errors([item.region, item.label].join(' / '),
      item.count, item.baselineErrors, item.candidateErrors)),
  }
}

function GroupTable({ result }: { result: Groups }) {
  const t = useTranslation()
  const [onlyWorse, filter] = useState(false)
  const [page, select] = useState(0)
  const grid = 'grid' in result ? result.grid : undefined
  const overallLabel = t(grid ? 'research.resources.equalCells' : 'research.resources.overall')
  const areaLabel = t('research.resources.areaWeighted')
  const { rows, overall } = useMemo(() => groupRows(result, overallLabel, areaLabel), [result, overallLabel, areaLabel])
  const worse = rows.filter(item => item.primary?.worse || item.secondary?.worse)
  const selected = onlyWorse ? worse : rows
  const size = 24
  const pages = Math.ceil(selected.length / size)
  const regional = 'overall' in result
  const headers = regional
    ? [t(grid ? 'research.resources.weighting' : 'research.resources.regional'), t('research.resources.paired'), 'MAE', 'RMSE']
    : [t('research.resources.classification'), t('research.resources.test'), t('research.resources.errors')]
  const metric = (item?: Comparison) => item ? <span className={item.worse ? 'font-medium text-[var(--color-error)]' : undefined}>
    {item.baseline} → {item.candidate}
  </span> : '—'
  return <div className="min-w-0 space-y-2">
    {grid && <div className="space-y-1">
      <p className={small}>{grid.standardName} · {grid.validTime} · {t('research.resources.gridVersion', { version: grid.xarray })}</p>
      <p className={small}>
        {grid.forecastReferenceTime && <>{t('research.resources.forecastOrigin')} {grid.forecastReferenceTime} · </>}
        {grid.decision ? <>{t('research.resources.decision')} {grid.decision.cutoff}</> : t('research.resources.retrospective')}
      </p>
      <p className={small}>{t('research.resources.gridCoverage', { coverage: grid.coverage })} · {grid.weighting}</p>
      {grid.orderChanged && <Badge size="sm" wrap tone="warning">{t('research.resources.rankingChanges')}</Badge>}
    </div>}
    {!regional && <p className={small}>
      {t('research.resources.split', { train: result.train, test: result.test })} · {t('research.resources.accuracy')}{' '}
      {result.baselineAccuracy} → {result.candidateAccuracy}
    </p>}
    {!grid && worse.length > 0 && <Switch size="sm" checked={onlyWorse} label={t('research.resources.worseOnly', { count: worse.length })}
      onChange={value => { filter(value); select(0) }} />}
    <table className="w-full table-fixed text-start text-xs leading-5 tabular-nums">
      <caption className="pb-1 text-start font-medium">
        {t('research.resources.comparison')}{regional && <> · {result.unit}</>}
      </caption>
      <thead><tr>
        {headers.map(name => <th scope="col" key={name} className="p-1 text-start font-medium">{name}</th>)}
      </tr></thead>
      <tbody>
        {[overall, ...selected.slice(page * size, (page + 1) * size)].map((item, index) =>
          <tr key={index} className={index ? 'border-t border-[var(--color-border)]' : 'bg-[var(--color-surface-container)]'}>
            <th scope="row" className="p-1 text-start font-medium">
              <bdi>{item.name}</bdi>{' '}
              {(item.primary?.worse || item.secondary?.worse) &&
                <Badge size="sm" tone="danger" wrap>{t('research.resources.worse')}</Badge>}
            </th>
            <td className="p-1">{item.count}</td>
            <td className="p-1">{metric(item.primary)}</td>
            {regional && <td className="p-1">{metric(item.secondary)}</td>}
          </tr>)}
      </tbody>
    </table>
    {pages > 1 && <div className={row}>
      <Button variant="secondary" size="sm" disabled={page === 0} onClick={() => select(page - 1)}>
        {t('research.library.previous')}
      </Button>
      <SelectField size="sm" label={t('research.resources.page')} labelHidden value={String(page)}
        onChange={value => select(Number(value))}
        options={Array.from({ length: pages }, (_, i) => ({ value: String(i),
          label: (i * size + 1) + '–' + Math.min(selected.length, (i + 1) * size) + ' / ' + selected.length,
        }))} />
      <Button variant="secondary" size="sm" disabled={page + 1 === pages} onClick={() => select(page + 1)}>
        {t('research.library.next')}
      </Button>
    </div>}
  </div>
}

function ReceiptDetails({ result }: { result: ComputeReceipt['result'] }) {
  const t = useTranslation()
  if ('groups' in result) return <GroupTable result={result} />
  if (result.status === 'leakage') return <p className="text-xs leading-5 text-[var(--color-error)]">
    {t('research.resources.split', { train: result.train, test: result.test })} ·{' '}
    {t('research.resources.overlap', { samples: result.leakedSamples, blocks: result.leakedBlocks })}
  </p>
  if ('variables' in result) return <div className="space-y-1 text-xs leading-5 tabular-nums">
    <p>{t('research.resources.objective')} ({result.sense}) · {result.status === 'complete' ? result.objective : '—'}</p>
    {result.status === 'complete' && <>
      {result.baselineObjective !== undefined && <p>{t('research.resources.baseline')} · {result.baselineObjective}</p>}
      {result.candidateObjective !== undefined && <p>{t('research.resources.candidate')} · {result.candidateObjective}</p>}
    </>}
    <p>{result.variables.map((name, i) => result.status === 'complete' ? name + ' = ' + result.solution[i] : name).join(' · ')}</p>
  </div>
  return <p className="text-xs leading-5 tabular-nums">
    {t('research.resources.checked', { count: result.checked })} ·{' '}
    {result.status === 'counterexample' ? <>x = {result.witness} · p(x) = {result.value}</> : <>[{result.lower}, {result.upper}]</>}
  </p>
}

async function matchesDigest(bytes: ReturnType<typeof receiptPayload>, expected: string) {
  if (!bytes) return false
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') === expected
}

type Handoff = ReturnType<typeof slurmHandoff.parse> & { ticket: ResourceTicket }

function Ticket({ ticket, busy, save, startWindow, planningBlocked, focused, correction, onCorrection }: {
  ticket: ResourceTicket; busy: boolean; save: Save; startWindow: number; planningBlocked?: boolean; focused: boolean
  correction?: { id: string; number: number }; onCorrection?: Props['onCorrection']
}) {
  const t = useTranslation()
  const picker = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const [error, setError] = useState(false)
  const [preview, setPreview] = useState<ComputeReceipt>()
  const [pending, setPending] = useState<Handoff>()
  const { plan, receipt, status, usage } = ticket
  const { ticketId, resources } = plan
  const active = reservedTicket(ticket)
  const review = active && pending?.ticket === ticket ? pending : undefined
  const canExport = status !== 'planned' || !planningBlocked && resources.seconds <= startWindow
  const [sampleName, sample] = examples[plan.method]
  const pickLabel = t(receipt ? 'research.resources.reviewReceipt' : 'research.resources.import')
  const errorId = useId()
  useLayoutEffect(() => () => { sequence.current++ }, [ticket, busy])
  async function read(file: File) {
    const readId = ++sequence.current
    setError(false)
    setPreview(undefined)
    setPending(undefined)
    try {
      if (file.size > RESOURCE_RECEIPT_BYTES + 1024) throw Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (readId !== sequence.current) return
      const raw = JSON.parse(text)
      const handoff = raw?.format === 'cloudspire-slurm-v1' ? slurmHandoff.parse(raw) : undefined
      if (!handoff && file.size > RESOURCE_RECEIPT_BYTES) throw Error()
      const selected = handoff?.receipt ?? computeReceiptSchema.parse(raw)
      if (!await matchesDigest(receiptPayload(ticket, selected), selected.outputDigest)) throw Error()
      if (handoff && !await matchesDigest(accountingPayload(handoff.accounting, selected), handoff.accounting.checksum)) throw Error()
      if (readId !== sequence.current) return
      if (handoff && active) {
        setPending({ ...handoff, ticket })
        return
      }
      if (!receipt && !await save({ type: 'receipt', ticketId, receipt: selected })) return
      setPreview(selected)
    } catch { if (sequence.current === readId) setError(true) }
  }
  return <details open={focused || undefined} className="space-y-2 border-t border-[var(--color-border)] py-2">
    <summary className={summary}>
      {t(`research.resources.method.${plan.method}`)} · {ticket.jobId ?? ticketId.slice(0, 8)}{' '}
      <Badge size="sm" wrap tone={status === 'failed' ? 'danger' : status === 'unknown' ? 'warning' : 'neutral'}>
        {t(`research.resources.status.${status}`)}
      </Badge>
    </summary>
    <p className={small}>{ticketId} · {t('research.resources.limits', { ...resources, bytes: formatBytes(resources.storageBytes) })}</p>
    {correction && onCorrection && <Button variant="secondary" size="sm" onClick={() => onCorrection(correction.id)}>
      {t('research.tree.kind.correction')} #{correction.number}
    </Button>}
    <div className={row}>
      <Button size="sm" variant="secondary" disabled={!canExport} icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
        onClick={() => download(plan, 'PLAN.json')}>{t('research.resources.exportPlan')}</Button>
      <Button size="sm" variant="secondary" onClick={() => downloadTextFile(sample, sampleName, 'text/plain;charset=utf-8')}>
        {t('research.resources.example')}
      </Button>
      {(active || receipt) && <>
        <input type="file" hidden ref={picker} tabIndex={-1} accept=".json" aria-label={pickLabel}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file && !busy) void read(file)
          }} />
        <Button size="sm" variant="secondary" icon={<FolderOpen size={14} strokeWidth={1.75} aria-hidden />}
          aria-describedby={error ? errorId : undefined} onClick={() => picker.current?.click()}>{pickLabel}</Button>
      </>}
      {status === 'planned' && <Button size="sm" variant="danger-ghost"
        onClick={() => void save({ type: 'release', ticketId })}>{t('research.resources.release')}</Button>}
    </div>
    {!canExport && !planningBlocked && <p className={small}>{t('research.resources.unavailable')}</p>}
    {error && <p role="alert" id={errorId} className="text-xs text-[var(--color-error)]">{t('research.resources.badReceipt')}</p>}
    {receipt && <div className="space-y-1">
      <Badge size="sm" wrap tone={['incomplete', 'leakage'].includes(receipt.outcome) ? 'danger' : 'warning'}>
        {t(`research.resources.outcome.${receipt.outcome}`)}
      </Badge>
      {receipt.outcome !== 'leakage' && <p dir="auto" className="text-[13px]">{receipt.summary}</p>}
      {preview?.outputDigest === receipt.outputDigest && <>
        <ReceiptDetails key={preview.outputDigest} result={preview.result} />
        <p className={small}>{t('research.resources.preview')}</p>
      </>}
      <p className={small}>{receipt.environment.engine} · {receipt.environment.system} · {receipt.environment.python}</p>
      <p className={small}>{t('research.resources.sourceDigest')} · <code>{receipt.sourceDigest}</code></p>
      <p className={small}>{t('research.resources.outputDigest')} · <code>{receipt.outputDigest}</code></p>
    </div>}
    {usage && <p className={small}>{usage.reference} · {t('research.resources.elapsed')} {usage.actualSeconds}
      {usage.exitCode !== undefined && <> · {t('research.resources.exit')} {usage.exitCode}</>}</p>}
    {active && <>
      <p className={small}>{t('research.resources.receiptHint')}</p>
      {review ? <div className="space-y-2">
        <p role="status" className={small}>
          {t('research.resources.slurmStatus', { job: review.accounting.jobId, state: review.accounting.state })}
          {' · '}{t('research.resources.elapsed')} {review.accounting.actualSeconds}
          {' · '}{t('research.resources.exit')} {review.accounting.exitCode}
        </p>
        <p className={small}>{t('research.resources.outputDigest')} · <code>{review.receipt.outputDigest}</code></p>
        <div className={row}>
          <Button size="sm" variant="secondary" disabled={busy} onClick={async () => {
            if (!await save({ type: 'receipt', ticketId, receipt: review.receipt, accounting: review.accounting })) return
            setPreview(review.receipt)
            setPending(undefined)
          }}>{t('research.resources.record')}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPending(undefined)}>{t('common.cancel')}</Button>
        </div>
      </div> : <JobForm key={receipt?.outputDigest} ticket={ticket} save={save} />}
    </>}
  </details>
}

function Experiments({ state, nodeId, ticketId, busy, onChange, available, startWindow, site, planningBlocked,
  corrections, onCorrection }: Props & {
  site: string; available: ResourceAmount; startWindow: number
}) {
  const t = useTranslation()
  const [method, setMethod] = useState<ComputePlan['method']>('regional-errors')
  const [resources, edit] = useState({ cpu: 1, gpu: 0, seconds: 60, storageBytes: 1048576 })
  const items = state.tickets.filter(ticket => ticket.plan.site === site && ticket.plan.nodeId === nodeId).reverse()
  // A link from an old experiment should work even when it is several pages back.
  const index = ticketId ? items.findIndex(item => item.plan.ticketId === ticketId) : -1
  if (index > 0) items.unshift(...items.splice(index, 1))
  const batches = Math.min(...quantities.map(key => key === 'gpu' && resources.gpu === 0 ? Infinity :
    resources[key] > 0 && Number.isSafeInteger(resources[key]) ? Math.floor(available[key] / resources[key]) : 0))
  return <div className="space-y-2">
    <SelectField label={t('research.brainstorm.trialInput.method')} size="md" value={method} onChange={setMethod}
      options={methods.map(value => ({ value, label: t(`research.resources.method.${value}`) }))} />
    <Quantities amount={resources} edit={edit} />
    <div className={row}>
      <Button size="base" disabled={!batches || planningBlocked} onClick={() => void onChange({
        type: 'reserve', ticketId: crypto.randomUUID(), site, method, resources,
      })}>{t('research.resources.reserve')}</Button>
      <span role="status" className={small}>{planningBlocked ? t('research.tree.planningBlocked') : batches
        ? t('research.resources.batches', { count: batches }) : t('research.resources.insufficient')}</span>
    </div>
    <TreePage key={items.length} items={items}>{ticket =>
      <Ticket key={ticket.plan.ticketId} ticket={ticket} busy={busy} save={onChange} startWindow={startWindow}
        correction={corrections?.get(ticket.plan.ticketId)} onCorrection={onCorrection}
        focused={ticket.plan.ticketId === ticketId} planningBlocked={planningBlocked} />}</TreePage>
  </div>
}

function Site({ pool, ...props }: Props & { pool: ResourcePool }) {
  const t = useTranslation()
  const [panel, setPanel] = useState<Panel>(pool.status === 'approved' || props.ticketId ? 'jobs' : 'quota')
  const [, refresh] = useState(0)
  useEffect(() => {
    if (pool.status !== 'approved' || !pool.expiresAt || pool.expiresAt <= Date.now()) return
    const expiresAt = pool.expiresAt
    let timeout: number
    const schedule = () => {
      const left = expiresAt - Date.now()
      if (left > 0) timeout = window.setTimeout(() => {
        refresh(value => value + 1)
        schedule()
      }, Math.min(left, 1000))
    }
    schedule()
    return () => window.clearTimeout(timeout)
  }, [pool.status, pool.expiresAt])
  const { available, used, reserved, expired, startWindow } = resourceLedger(props.state, pool.site, Date.now())
  const status = expired && pool.status === 'approved' ? 'expired' : pool.status
  const totals = { requested: pool.resources, granted: pool.grant, reserved, available }
  return <>
    <div className="space-y-1 rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-3 text-xs leading-5 tabular-nums">
      <div className={row}>
        <span className="font-medium">{t(`research.resources.${pool.mode}`)}</span>
        <Badge tone={status === 'approved' ? 'info' : 'warning'} size="sm" wrap>{t(`research.resources.status.${status}`)}</Badge>
      </div>
      {(['requested', 'granted', 'reserved', 'available'] as const).map(key => {
        const amount = totals[key]
        return amount && <div key={key} className="flex flex-wrap justify-between gap-x-2">
          <span>{t(`research.resources.${key}`)}</span>
          <span title={amount.storageBytes + ' B'}>{t('research.resources.limits', { ...amount, bytes: formatBytes(amount.storageBytes) })}</span>
        </div>
      })}
      <p className={small}>{t('research.resources.used', { seconds: used.seconds, bytes: formatBytes(used.storageBytes) })}</p>
    </div>
    <SegmentedControl label={t('research.resources.title')} value={panel} onChange={setPanel} size="sm" appearance="chip"
      items={(['quota', 'jobs', 'assets'] as const).map(value => ({ value, label: t(`research.resources.${value}`) }))} />
    {panel === 'quota' ? <Allocation key={pool.updatedAt ?? pool.requestedAt} pool={pool} treeId={props.treeId} save={props.onChange} />
      : panel === 'jobs' ? <Experiments {...props} available={available} site={pool.site} startWindow={startWindow} />
      : <FileIndex state={props.state} site={pool.site} available={available.storageBytes} save={props.onChange} />}
  </>
}

function Editor({ onChange, busy, ...props }: Props) {
  const t = useTranslation()
  const [site, choose] = useState(() => props.state.tickets.find(row =>
    row.plan.ticketId === props.ticketId && row.plan.nodeId === props.nodeId)?.plan.site ?? props.state.pools[0]?.site ?? '')
  const [failure, setFailure] = useState<'receipt' | 'save'>()
  const pool = props.state.pools.find(item => item.site === site)
  const save: Save = async action => {
    if (busy) return false
    setFailure(undefined)
    try {
      if (await onChange(action)) {
        if (action.type === 'request') choose(action.site)
        return true
      }
    } catch { /* The caller owns the detailed API error. */ }
    setFailure(action.type === 'receipt' ? 'receipt' : 'save')
    return false
  }
  return <fieldset className="min-w-0 space-y-3 py-2" disabled={busy}>
    {props.state.pools.length > 0 && <SelectField label={t('research.resources.activeSite')} size="md" value={site}
      onChange={next => { setFailure(undefined); choose(next) }}
      options={[...props.state.pools.map(item => ({ value: item.site, label: item.site })),
        { value: '', label: t('research.resources.addSite') }]} />}
    <p className={small}>{t('research.resources.scope')}</p>
    {pool ? <Site key={pool.site} pool={pool} {...props} busy={busy} onChange={save} />
      : <RequestForm goal={props.goal} existing={props.state.pools} save={save} />}
    {failure && <p role="alert" className="text-xs text-[var(--color-error)]">
      {t(failure === 'receipt' ? 'research.resources.badReceipt' : 'research.resources.saveFailed')}
    </p>}
    <ComputeGuide />
  </fieldset>
}

export function ProjectResources(props: Props) {
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  const layout = '@container min-w-0 [overflow-wrap:anywhere]'
  const editor = <Editor key={JSON.stringify([props.treeId, props.nodeId, props.ticketId])} {...props} />
  if (props.inline) return <div className={layout}>{editor}</div>
  return <details className={layout} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className={summary}>{t('research.resources.title')}</summary>
    {open && editor}
  </details>
}
