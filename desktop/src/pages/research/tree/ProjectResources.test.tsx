import { createHash, webcrypto } from 'node:crypto'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useSettingsStore } from '@/stores/settingsStore'
import { ProjectResources } from '@/pages/research/tree/ProjectResources'
import {
  emptyResources, resourceStateSchema, type ComputePlan, type ComputeReceipt, type ResourceAction, type ResourceState,
} from '../../../../../src/shared/researchResources'

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

const resources = { cpu: 4, gpu: 0, seconds: 120, storageBytes: 1073741824 }
const plan = { version: 1, treeId: 'tree', nodeId: 'node', ticketId: 'ticket', site: 'local',
  method: 'classification', resources } as const
const pool = { site: 'local', mode: 'owned', resources, grant: resources, requestedAt: 1,
  nodeId: 'node', goal: 'Compare sites', status: 'approved' }
const ticket = { plan, createdAt: 10, updatedAt: 10, status: 'planned' }
const active = resourceStateSchema.parse({ version: 1, pools: [pool], tickets: [ticket], assets: [] })
const save = vi.fn(async (_action: ResourceAction) => true)
const props = { treeId: 'tree', nodeId: 'node', busy: false, goal: 'Compare sites', onChange: save }
const open = () => fireEvent.click(screen.getByText('Compute and storage'))

const oceanResult = {
  status: 'complete', unit: 'degC',
  overall: { count: 4, missing: 0, baselineMae: '2.25', candidateMae: '1.5',
    baselineRmse: '2.598076211353', candidateRmse: '1.732050807569', maeReduction: '0.75' },
  groups: [
    { count: 1, missing: 0, baselineMae: '1', candidateMae: '3', baselineRmse: '1', candidateRmse: '3',
      maeReduction: '-2', region: 'bay', station: 'A', season: 'summer' },
    { count: 2, missing: 0, baselineMae: '2', candidateMae: '1', baselineRmse: '2.2360679775', candidateRmse: '1',
      maeReduction: '1', region: 'bay', station: 'A', season: 'winter' },
    { count: 1, missing: 0, baselineMae: '4', candidateMae: '1', baselineRmse: '4', candidateRmse: '1',
      maeReduction: '3', region: 'estuary', station: 'B', season: 'winter' },
  ],
} satisfies ComputeReceipt['result']

const classification = {
  status: 'complete', train: 2, test: 4, baselineAccuracy: '0.5', candidateAccuracy: '0.75',
  groups: [
    { region: 'north', label: 'water', count: 1, baselineCorrect: 1, candidateCorrect: 1, baselineErrors: 0, candidateErrors: 0 },
    { region: 'south', label: 'water', count: 2, baselineCorrect: 0, candidateCorrect: 2, baselineErrors: 2, candidateErrors: 0 },
    { region: 'south', label: 'wetland', count: 1, baselineCorrect: 1, candidateCorrect: 0, baselineErrors: 0, candidateErrors: 1 },
  ],
} satisfies ComputeReceipt['result']

function makeReceipt(method: ComputePlan['method'], result: ComputeReceipt['result'], sourceDigest = '1'.repeat(64)): ComputeReceipt {
  const body = { plan: { ...plan, method }, sourceDigest, result, summary: 'Review',
    environment: { engine: 'cloudspire-compute-v1', python: '3.11', system: 'linux', jobId: '21' } as const }
  const fields = new Set<string>()
  JSON.stringify(body, (key, value) => { fields.add(key); return value })
  return { ...body, outputDigest: createHash('sha256').update(JSON.stringify(body, [...fields].sort())).digest('hex') }
}

function saved(file: ComputeReceipt) {
  const { result, plan: original, ...header } = file
  return resourceStateSchema.parse({ ...active, tickets: [{ ...ticket, status: 'finished', jobId: '21', plan: original,
    receipt: { ...header, outcome: result.status }, usage: { actualSeconds: 10, reference: 'sacct-21', exitCode: 0 } }] })
}

function uploadReceipt(file: unknown, label = 'Recheck receipt and view details') {
  const bytes = new TextEncoder().encode(JSON.stringify(file)).buffer
  const input = new File([bytes], 'worker.json')
  Object.defineProperty(input, 'arrayBuffer', { value: async () => bytes })
  fireEvent.change(screen.getByLabelText(label), { target: { files: [input] } })
}

function openSaved(file: ComputeReceipt) {
  render(<ProjectResources {...props} inline state={saved(file)} />)
  fireEvent.click(screen.getByText(/21/, { selector: 'summary' }))
  uploadReceipt(file)
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  useSettingsStore.setState({ locale: 'en' })
  vi.clearAllMocks()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps site applications local and lets the operator export only the selected request', async () => {
  function Form() {
    const [state, setState] = useState<ResourceState>(emptyResources())
    return <ProjectResources {...props} state={state} onChange={async action => {
      if (action.type === 'request') setState(resourceStateSchema.parse({ ...state, pools: [{
        ...pool, mode: 'external', site: action.site, status: 'pending', grant: undefined, deliverables: action.deliverables,
      }] }))
      return save(action)
    }} />
  }
  render(<Form />)
  open()
  fireEvent.change(await screen.findByLabelText('Resource source'), { target: { value: 'external' } })
  fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: 'lab' } })
  fireEvent.change(screen.getByLabelText('Expected deliverables (optional)'), { target: { value: 'Regional MAE' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save request' }))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ type: 'request', site: 'lab', goal: 'Compare sites', mode: 'external' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Export request' }))
  expect(JSON.parse(String(vi.mocked(downloadTextFile).mock.calls[0]?.[0]))).toEqual({
    site: 'lab', goal: 'Compare sites', requested: resources, nodeId: 'node', treeId: 'tree', deliverables: 'Regional MAE',
  })
  expect(screen.getByRole('button', { name: 'Record approval' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Decision reference'), { target: { value: 'Confirmation 3' } })
  fireEvent.change(screen.getByLabelText('Expires (local time)'), { target: { value: '2099-01-10T12:15' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record approval' }))
  expect(save).toHaveBeenLastCalledWith({ type: 'decide', site: 'lab', status: 'approved', reference: 'Confirmation 3',
    grant: resources, expiresAt: Date.parse('2099-01-10T12:15') })
  fireEvent.click(screen.getByRole('radio', { name: 'Node experiments' }))
  expect(screen.getByRole('button', { name: 'Reserve experiment' })).toBeDisabled()
})

it('shows the two rankings and the measured coverage when a grid receipt is reopened', async () => {
  const overall = { count: 4, missing: 0, baselineMae: '2', candidateMae: '1.5', baselineRmse: '2',
    candidateRmse: '2.12132034356', maeReduction: '0.5' }
  const byArea = { ...overall, candidateMae: '2.7', candidateRmse: '2.846049894152', maeReduction: '-0.7' }
  const validTime = '2025-06-10T12:00:00Z'
  const grid = { standardName: 'air_temperature', validTime, forecastReferenceTime: '2025-06-10T00:00:00Z',
    weighting: 'cell_area', coverage: '1', matchedWeight: '20000000', totalWeight: '20000000',
    orderChanged: true, xarray: '2025.6.1', byArea } as const
  const groups = [{ ...overall, region: grid.standardName, station: 'grid', season: validTime }]
  openSaved(makeReceipt('regional-errors', { status: 'complete', unit: 'K', groups, overall, grid }))
  expect(await screen.findByText(/Ranking changes/)).toBeInTheDocument()
  expect(screen.getByText(/air_temperature · 2025-06-10T12:00:00Z · xarray 2025\.6\.1/)).toBeInTheDocument()
  expect(screen.getByText('Area weighted')).toBeInTheDocument()
  expect(screen.getByText('Equal cells')).toBeInTheDocument()
  expect(screen.getByText(/Coverage 1 · cell_area/)).toBeInTheDocument()
  expect(screen.getByText('2 → 2.7')).toBeInTheDocument()
  expect(screen.getByText('2 → 1.5')).toBeInTheDocument()
})

function handoff() {
  const receipt = makeReceipt('classification', classification)
  const record = { actualSeconds: 29, exitCode: 0, jobId: '21', outputDigest: receipt.outputDigest, signal: 0, state: 'COMPLETED' }
  const accounting = { ...record, checksum: createHash('sha256').update(JSON.stringify(record)).digest('hex') }
  return { format: 'cloudspire-slurm-v1', receipt, accounting }
}

it('previews verified Slurm accounting, then records usage and receipt together only on confirmation', async () => {
  render(<ProjectResources {...props} state={active} />)
  open()
  fireEvent.click(await screen.findByText(/Classification and split checks/, { selector: 'summary' }))
  const file = handoff()
  uploadReceipt(file, 'Import receipt')
  expect(await screen.findByText(/Slurm · 21 · COMPLETED/)).toHaveTextContent('Elapsed seconds 29')
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Record status' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
  expect(save).toHaveBeenCalledWith({ type: 'receipt', ticketId: 'ticket', receipt: file.receipt, accounting: file.accounting })
})

it('drops a previous pending handoff if another file has altered accounting', async () => {
  render(<ProjectResources {...props} state={active} />)
  open()
  fireEvent.click(await screen.findByText(/Classification and split checks/, { selector: 'summary' }))
  const file = handoff()
  uploadReceipt(file, 'Import receipt')
  await screen.findByText(/Slurm · 21 · COMPLETED/)
  file.accounting.actualSeconds++
  uploadReceipt(file, 'Import receipt')
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByText(/Slurm · 21 · COMPLETED/)).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('binds a plan to the selected node and refuses to complete a job without a receipt', async () => {
  const { rerender } = render(<ProjectResources {...props} state={active} />)
  open()
  expect(await screen.findByRole('button', { name: 'Reserve experiment' })).toBeDisabled()
  fireEvent.click(screen.getByText(/Classification and split checks/, { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: 'Export compute plan' }))
  expect(JSON.parse(String(vi.mocked(downloadTextFile).mock.calls[0]?.[0]))).toEqual(plan)
  expect(screen.getByRole('option', { name: 'Reported finished' })).toBeDisabled()
  const bad = new File(['{}'], 'receipt.json')
  Object.defineProperty(bad, 'arrayBuffer', { value: async () => new TextEncoder().encode('{}').buffer })
  fireEvent.change(screen.getByLabelText('Import receipt'), { target: { files: [bad] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('512 KiB')
  expect(save).not.toHaveBeenCalled()
  rerender(<ProjectResources {...props} nodeId="sibling" state={active} />)
  expect(screen.queryByText(/Classification and split checks/, { selector: 'summary' })).toBeNull()
})

it('opens directly inside the experiments tab and validates batch sizes before reserving a ticket', async () => {
  const state = { ...active, tickets: [] }
  const { rerender } = render(<ProjectResources {...props} inline state={state} />)
  expect(screen.queryByText('Compute and storage', { selector: 'summary' })).toBeNull()
  const reserve = screen.getByRole('button', { name: 'Reserve experiment' })
  fireEvent.change(screen.getByLabelText('GPUs'), { target: { value: '1' } })
  expect(reserve).toBeDisabled()
  fireEvent.change(screen.getByLabelText('GPUs'), { target: { value: '0' } })
  fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'counterexample' } })
  expect(screen.getByRole('status')).toHaveTextContent('Available batches at these limits · 2')
  rerender(<ProjectResources {...props} inline planningBlocked state={state} />)
  expect(reserve).toBeDisabled()
  rerender(<ProjectResources {...props} inline state={state} />)
  fireEvent.click(reserve)
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    type: 'reserve', method: 'counterexample', site: 'local', ticketId: expect.any(String),
    resources: { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1048576 },
  }))
  rerender(<ProjectResources {...props} busy inline state={state} />)
  expect(reserve).toBeDisabled()
  rerender(<ProjectResources {...props} inline planningBlocked state={active} />)
  fireEvent.click(screen.getByText(/Classification and split checks/, { selector: 'summary' }))
  expect(screen.getByRole('button', { name: 'Export compute plan' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Release unused ticket' })).toBeEnabled()
})

it('requires accounting evidence and a clean exit in addition to the imported receipt', async () => {
  const state = resourceStateSchema.parse({ ...active, tickets: [{ ...ticket, status: 'unknown', jobId: '12',
    receipt: { outcome: 'complete', summary: 'Check manually', sourceDigest: 'a'.repeat(64), outputDigest: 'b'.repeat(64),
      environment: { engine: 'cloudspire-compute-v1', python: '3.11', system: 'linux', jobId: '12' } },
  }] })
  render(<ProjectResources {...props} inline state={state} />)
  fireEvent.click(screen.getByText(/Classification and split checks/, { selector: 'summary' }))
  expect(screen.getByText('Calculation complete, pending review')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Release unused ticket' })).toBeNull()
  const record = screen.getByRole('button', { name: 'Record status' })
  fireEvent.change(screen.getByLabelText('Elapsed seconds'), { target: { value: '18' } })
  fireEvent.change(screen.getByLabelText('Exit code'), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('Job accounting reference'), { target: { value: 'sacct-12' } })
  expect(record).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Exit code'), { target: { value: '0' } })
  fireEvent.click(record)
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    type: 'finish', ticketId: 'ticket', jobId: '12', status: 'finished', actualSeconds: 18,
    reference: 'sacct-12', exitCode: 0,
  }))
})

it('provides the packaged Python scripts and a matching input without opening an external service', async () => {
  render(<ProjectResources {...props} state={active} />)
  open()
  fireEvent.click(await screen.findByText('Run on your computer or a lab cluster'))
  fireEvent.click(screen.getByRole('button', { name: 'Download research_compute.py' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download research_slurm.py' }))
  fireEvent.click(screen.getByText(/Classification and split checks/, { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download sample input' }))
  fireEvent.click(screen.getByRole('button', { name: 'Download SKILL.md' }))
  const files = vi.mocked(downloadTextFile).mock.calls
  expect(files[0]).toEqual([expect.stringContaining('cloudspire-compute-v1'), 'research_compute.py', expect.any(String)])
  expect(files[1]).toEqual([expect.stringContaining('sbatch'), 'research_slurm.py', expect.any(String)])
  const instructions = screen.getByText(/research_slurm\.py PLAN\.json INPUT NEW\.json/, { selector: 'pre' })
  const calls = instructions.textContent!.trim().split('\n')
  expect(calls[1]).toMatch(/ --status --checks 3$/)
  expect(calls[2]).toMatch(/ --status --handoff RETURN\.json$/)
  expect(files[1]?.[0]).toContain('verification-required')
  expect(files[3]?.[0]).toContain('--status --verify')
  expect(files[2]).toEqual([expect.stringContaining('region,block,sample,split'), 'land.csv', expect.any(String)])
  expect(files[3]).toEqual([expect.stringContaining('name: research-tree'), 'SKILL.md', 'text/markdown;charset=utf-8'])
  expect(save).not.toHaveBeenCalled()
})

it('disallows duplicate sites and will not export a new plan beyond its grant', async () => {
  const expired = resourceStateSchema.parse({ ...active, pools: [{ ...pool, mode: 'external', expiresAt: 1,
    reference: 'Confirmation 4', history: [{ ...pool, mode: 'external', reference: 'Confirmation 3' }] }] })
  render(<ProjectResources {...props} state={expired} />)
  open()
  expect(await screen.findByText('Expired')).toBeInTheDocument()
  fireEvent.click(screen.getByText(/Classification and split checks/, { selector: 'summary' }))
  expect(screen.getByRole('button', { name: 'Export compute plan' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Release unused ticket' })).toBeEnabled()
  fireEvent.click(screen.getByRole('radio', { name: 'Allocation' }))
  fireEvent.click(screen.getByText('Previous allocations and decisions'))
  expect(screen.getByText(/Confirmation 3/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('Current site'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Site ID'), { target: { value: 'local' } })
  expect(screen.getByRole('button', { name: 'Set local limits' })).toBeDisabled()
  expect(save).not.toHaveBeenCalled()
})

it('allows a lost job ID, forwards receipts only for the open node, and drops a stale file read', async () => {
  const { rerender } = render(<ProjectResources {...props} state={active} />)
  open()
  fireEvent.click(await screen.findByText(/Classification and split checks/, { selector: 'summary' }))
  fireEvent.change(screen.getByLabelText('Job status'), { target: { value: 'unknown' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record status' }))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ type: 'track', status: 'unknown', ticketId: 'ticket' }))
  const receipt = makeReceipt('classification', classification)
  const bytes = new TextEncoder().encode(JSON.stringify(receipt)).buffer
  const upload = (read: () => Promise<ArrayBuffer>) => {
    const file = new File([bytes], 'result.json')
    Object.defineProperty(file, 'arrayBuffer', { value: read })
    fireEvent.change(screen.getByLabelText('Import receipt'), { target: { files: [file] } })
  }
  upload(async () => bytes)
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ type: 'receipt', ticketId: 'ticket', receipt }))
  let finish!: (data: ArrayBuffer) => void
  upload(() => new Promise(resolve => { finish = resolve }))
  rerender(<ProjectResources {...props} nodeId="other" state={active} />)
  await act(async () => finish(bytes))
  expect(save).toHaveBeenCalledTimes(2)
})

it('shows the imported ocean groups, then reopens matching data locally without another write', async () => {
  const file = makeReceipt('regional-errors', oceanResult)
  function Form() {
    const [state, setState] = useState(resourceStateSchema.parse({ ...active, tickets: [{ ...ticket, plan: file.plan }] }))
    return <ProjectResources {...props} inline state={state} onChange={async action => {
      if (action.type === 'receipt') setState(saved(action.receipt))
      return save(action)
    }} />
  }
  const { unmount } = render(<Form />)
  fireEvent.click(screen.getByText(/Regional model errors/, { selector: 'summary' }))
  uploadReceipt(file, 'Import receipt')
  expect(await screen.findByRole('table')).toHaveAccessibleName('Baseline → Candidate · degC')
  expect(screen.getByRole('row', { name: /Overall/ })).toHaveTextContent('2.25 → 1.5')
  expect(screen.getByRole('row', { name: /bay \/ A \/ summer/ })).toHaveTextContent('Worse')
  expect(screen.getByRole('row', { name: /bay \/ A \/ winter/ })).toHaveTextContent('2.2360679775 → 1')
  fireEvent.click(screen.getByLabelText('Show only worse groups (1)'))
  expect(screen.queryByText('bay / A / winter')).toBeNull()
  expect(screen.getByText('bay / A / summer')).toBeVisible()
  expect(save).toHaveBeenCalledTimes(1)
  unmount()
  render(<ProjectResources {...props} inline state={saved(file)} />)
  fireEvent.click(screen.getByText(/21/, { selector: 'summary' }))
  expect(screen.queryByRole('table')).toBeNull()
  uploadReceipt(file)
  expect(await screen.findByText('bay / A / winter')).toBeVisible()
  const modified = { ...oceanResult, groups: oceanResult.groups.map(row => ({ ...row, station: 'tampered' })) }
  for (const invalid of [{ ...file, result: modified }, makeReceipt('regional-errors', modified),
    makeReceipt('regional-errors', oceanResult, '8'.repeat(64)), { ...file, plan: { ...file.plan, nodeId: 'sibling' } }]) {
    uploadReceipt(invalid)
    expect(await screen.findByRole('alert')).toHaveTextContent('output digest')
    expect(screen.queryByRole('table')).toBeNull()
  }
  expect(save).toHaveBeenCalledTimes(1)
})

it('distinguishes missing from zero and exposes the final group on a 1024-group receipt', async () => {
  const groups = Array.from({ length: 1024 }, (_, i) => ({
    region: 'estuary', station: 'A' + i, season: 'summer', count: 0, missing: 1,
  }))
  openSaved(makeReceipt('regional-errors', {
    status: 'incomplete', unit: 'degC', overall: { count: 0, missing: 1024 }, groups,
  }))
  expect(await screen.findByRole('table')).toBeVisible()
  expect(screen.getAllByRole('row')).toHaveLength(26)
  fireEvent.change(screen.getByLabelText('Group page'), { target: { value: '42' } })
  expect(screen.getByRole('row', { name: /A1023/ })).toHaveTextContent('0 / 1——')
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
  expect(save).not.toHaveBeenCalled()
})

it('highlights worse classes even if overall accuracy improves', async () => {
  openSaved(makeReceipt('classification', classification))
  expect(await screen.findByRole('table')).toBeVisible()
  expect(screen.getByText(/Accuracy 0.5 → 0.75/)).toBeVisible()
  const row = screen.getByRole('row', { name: /south \/ wetland/ })
  expect(row).toHaveTextContent('Worse')
  expect(row).toHaveTextContent('0 → 1')
})

it('reports leakage without displaying scores and refuses score-bearing leakage receipts', async () => {
  const result = { status: 'leakage', train: 2, test: 4, leakedSamples: 1, leakedBlocks: 2 } as const
  const file = makeReceipt('classification', result)
  openSaved(file)
  expect(await screen.findByText(/Overlapping samples 1 · Blocks 2/)).toBeVisible()
  expect(screen.queryByRole('table')).toBeNull()
  uploadReceipt({ ...file, result: { ...result, baselineAccuracy: '1' } })
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(screen.queryByText(/Accuracy/)).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('shows the exact objective, solution and counterexample only for the chosen file', async () => {
  openSaved(makeReceipt('integer-program', {
    status: 'complete', variables: ['open', 'north', 'south'], sense: 'max', objective: 27,
    baselineObjective: 25, solution: [1, 8, 1],
  }))
  expect(await screen.findByText('Objective (max) · 27')).toBeVisible()
  expect(screen.getByText('open = 1 · north = 8 · south = 1')).toBeVisible()
  cleanup()
  openSaved(makeReceipt('counterexample', { status: 'counterexample', checked: 13, witness: 2, value: '-1' }))
  expect(await screen.findByText(/x = 2 · p\(x\) = -1/)).toBeVisible()
  cleanup()
  openSaved(makeReceipt('counterexample', { status: 'bounded', checked: 5, lower: 1, upper: 5 }))
  expect(await screen.findByText('Integers checked 5 · [1, 5]')).toBeVisible()
  expect(save).not.toHaveBeenCalled()
})

it('indexes TB-sized assets by reference, pages the list and never reads the referenced path', async () => {
  const size = 2_000_000_000_000
  const state = resourceStateSchema.parse({ ...active, tickets: [],
    pools: [{ ...pool, grant: { ...resources, storageBytes: 4_000_000_000_000 } }],
    assets: Array.from({ length: 7 }, (_, index) => ({
      site: 'local', kind: 'data', locator: 'source-' + index, revision: 'r1', bytes: 1, nodeId: 'node',
    })),
  })
  render(<ProjectResources {...props} state={state} />)
  open()
  fireEvent.click(await screen.findByRole('radio', { name: 'File index' }))
  expect(screen.queryByText(/source-0/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByText(/source-0/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Site reference'), { target: { value: 'dataset/14' } })
  fireEvent.change(screen.getByLabelText('Version or digest'), { target: { value: 'r4' } })
  fireEvent.change(screen.getByLabelText('Storage (B)'), { target: { value: String(size) } })
  fireEvent.click(screen.getByRole('button', { name: 'Index reference' }))
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    type: 'index', site: 'local', kind: 'data', locator: 'dataset/14', revision: 'r4', bytes: size,
  }))
})
