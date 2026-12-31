import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useSettingsStore } from '@/stores/settingsStore'
import type { BrainstormClient, RunView, SelectionView } from '@/pages/research/brainstorm/client'
import { resolveResearchSelection } from '../../../../../src/shared/research'
import { emptyResources } from '../../../../../src/shared/researchResources'
import {
  allowsTreeModel, currentFindings, treeCommand, type ResearchNode, type TreeCommand, type TreeView,
} from '../../../../../src/shared/researchTree'
import { branchDraft } from './BranchForms'
import { pendingChecks } from './record'
import { positionNodes } from './PathMap'
import { ResearchTreeLauncher } from './ResearchTree'
import { scheduleTreeRefresh } from './useTreeProject'

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

const selection: SelectionView = {
  version: 1, sessionId: 'chat', revision: 'lease', treeVersion: 1, available: ['brainstorm'], recent: [],
  selection: resolveResearchSelection({ version: 1, brainstorm: true }), model: { id: 'test', label: 'Fixture Model' },
}
const root: ResearchNode = { id: 'q', kind: 'question', text: 'Where do errors cluster?', status: 'pending', evidence: [], createdAt: 1 }
const direction: ResearchNode = { ...root, id: 'a', parentId: 'q', kind: 'direction', text: 'Class labels' }
const other: ResearchNode = { ...direction, id: 'b', text: 'Seasons', priority: true }
const ref = { kind: 'artifact', sourceId: 'edition', unitId: 'sample', scopeId: 'p', revision: 'r', start: 0, end: 9, digest: 'a'.repeat(64) } as const
const quote = { title: 'Measurements', quote: 'Wetlands.', ref, upstream: 'station' }
const study = { runId: 'job', status: 'completed', revision: 1, report: { question: 'Check labels', evidence: [quote] } } as RunView
function project(nodes = [root]): TreeView {
  return { id: 'tree', question: root.text, revision: 1, version: 2, updatedAt: 1, resources: emptyResources(),
    nodes, runs: [], active: [], localOnly: [], unavailable: [], reusable: [], resumable: [], sources: {} }
}

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const selected = () => screen.getByRole('treeitem', { selected: true })
const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const query = () => screen.findByRole('treeitem', { selected: true })
function setup(initial = project(), runs: RunView[] = [], auto = true, atNode?: { id: string; nodeId: string }) {
  let tree = structuredClone(initial)
  const client = {
    closed: false, trees: vi.fn(async () => []), createTree: vi.fn(async () => tree),
    translateTree: vi.fn(async () => ({ nodeId: root.id, text: '误差集中在哪里？' })),
    tree: vi.fn(async (id: string, input?: TreeCommand) => {
      expect(id).toBe(tree.id)
      if (!input) return tree
      const command = treeCommand.parse(input)
      expect(command.expectedRevision).toBe(tree.revision)
      const nodes = tree.nodes.slice()
      if (command.action === 'add') nodes.push({ ...direction, kind: command.kind, parentId: command.nodeId, text: command.text, id: 'added' })
      if (command.action === 'flag') {
        const index = nodes.findIndex(row => row.id === command.nodeId)
        nodes[index] = { ...nodes[index]!, [command.name]: command.value }
      }
      tree = { ...tree, nodes, revision: tree.revision + 1 }
      return tree
    }),
    current: () => true, get: vi.fn(async () => study), stop: vi.fn(async () => { tree = { ...tree, active: [] } }),
    verify: vi.fn(async () => ({ ...quote, original: quote.quote })), access: () => ({ signal: new AbortController().signal }),
  }
  const onReturn = vi.fn()
  const view = render(<ResearchTreeLauncher client={client as unknown as BrainstormClient} selection={selection}
    runs={runs} allowModel openInitially={auto} initialQuestion={atNode ? 'Does the boundary move?' : root.text}
    atNode={atNode} onReturn={onReturn} />)
  return { client, view, onReturn, set: (value: TreeView) => { tree = value } }
}
async function create() {
  await waitFor(() => expect(button('Create tree')).toBeEnabled())
  click('Create tree')
  await query()
}

beforeEach(() => {
  vi.clearAllMocks()
  useSettingsStore.setState({ locale: 'en' })
})
afterEach(cleanup)

it('uses Chinese controls for a Chinese research question while leaving the global locale unchanged', async () => {
  const question = '请复核不同时间尺度下的降水差异'
  const tree = { ...project([{ ...root, text: question }]), question }
  setup(tree, [], true, { id: tree.id, nodeId: root.id })
  await query()
  expect(await screen.findByRole('button', { name: '导出研究记录' })).toBeInTheDocument()
  expect(screen.getAllByText('待推进').length).toBeGreaterThan(0)
  expect(useSettingsStore.getState().locale).toBe('en')
})

it('translates only the selected historical node after explicit consent and exports the original', async () => {
  useSettingsStore.setState({ locale: 'zh' })
  const { client } = setup(project(), [], true, { id: 'tree', nodeId: root.id })
  await query()
  fireEvent.click(await screen.findByRole('button', { name: '翻译为中文' }))
  expect(client.translateTree).not.toHaveBeenCalled()
  expect(screen.getByText(/仅将当前节点.*Fixture Model/)).toBeInTheDocument()
  click('确认翻译此节点')
  expect(await screen.findByText('中文译文 · 仅供参考')).toBeInTheDocument()
  expect(client.translateTree).toHaveBeenCalledExactlyOnceWith('tree', {
    nodeId: root.id, expectedRevision: 1, modelId: 'test', confirm: true, language: 'zh',
  }, expect.any(AbortSignal))
  expect(selected()).toHaveTextContent('误差集中在哪里？')
  fireEvent.click(screen.getByText('查看原文'))
  expect(screen.getByText(root.text)).toBeVisible()
  click('导出研究记录')
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalled())
  const exported = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(exported).toContain(root.text)
  expect(exported).not.toContain('误差集中在哪里？')
})

it('waits for local opt-in, protects retries, attaches a selected record and restores the selected path on reopen', async () => {
  const { client } = setup(project(), [study], false)
  expect(client.trees).not.toHaveBeenCalled()
  click('Research tree')
  await create()
  expect(client.createTree).toHaveBeenCalledWith({ requestId: expect.any(String), question: root.text })
  expect(client.tree).not.toHaveBeenCalled()
  click('Add a branch or note')
  change('Node type', 'knowledge')
  change('New information or correction', 'Wetland labels changed')
  client.tree.mockRejectedValueOnce(new Error('lost response'))
  click('Save')
  await screen.findByRole('alert')
  click('Save')
  await screen.findByRole('treeitem', { selected: true, name: /Wetland labels changed/ })
  expect(client.tree.mock.calls[0]).toEqual(client.tree.mock.calls[1])
  click('Attach this study here')
  await waitFor(() => expect(client.tree).toHaveBeenLastCalledWith('tree', expect.objectContaining({
    nodeId: 'added', action: 'attach', runId: 'job', runRevision: 1, expectedRevision: 2,
  })))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tree')).toBeNull()
  click('Research tree')
  expect(await query()).toHaveTextContent('Wetland labels changed')
  expect(client.createTree).toHaveBeenCalledTimes(1)
})

it('keeps an unsaved note visible and offers export when the project is full', async () => {
  const { client } = setup()
  await create()
  click('Add a branch or note')
  change('New information or correction', 'Keep this observation')
  client.tree.mockRejectedValueOnce(new ApiError(507, {}))
  click('Save')
  expect(await screen.findByRole('alert')).toHaveTextContent(/export.*new tree/i)
  expect(screen.getByLabelText('New information or correction')).toHaveValue('Keep this observation')
  expect(selected()).toHaveTextContent(root.text)
  expect(client.tree).toHaveBeenCalledTimes(1)
})

it('drafts a chat follow-up against the stable node and its ancestors without an implicit model call or a write', async () => {
  const { client, onReturn } = setup(project([root, direction, other]), [], true, { id: 'tree', nodeId: 'a' })
  expect(await query()).toHaveTextContent('Class labels')
  const draft = screen.getByLabelText('Question and shared notes for this run') as HTMLTextAreaElement
  expect(draft).toHaveValue([root.text, direction.text, 'Does the boundary move?'].join('\n'))
  expect(draft.selectionStart).toBe(draft.value.length)
  expect(screen.getByRole('switch', { name: /Fixture Model/ })).not.toBeChecked()
  expect(client.tree.mock.calls).toEqual([['tree']])
  expect(client.createTree).not.toHaveBeenCalled()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onReturn).toHaveBeenCalledWith({ id: 'tree', nodeIds: ['q', 'a', 'b'] })
  expect(screen.getByText(/Research tree #2/)).toBeVisible()
  click('Research tree')
  expect(await query()).toHaveTextContent('Class labels')
  expect(screen.queryByLabelText('Question and shared notes for this run')).toBeNull()
})

it('never moves an unavailable follow-up to the root, even when the last location is stale', async () => {
  const { client } = setup(project([root, direction]), [], true, { id: 'tree', nodeId: 'deleted' })
  await screen.findByRole('alert')
  expect(screen.queryByRole('treeitem')).toBeNull()
  expect(client.createTree).not.toHaveBeenCalled()
  expect(client.tree.mock.calls).toEqual([['tree']])
})

it('reveals priority paths, supports keyboard folding, comparison and a paused parent', async () => {
  setup(project([root, direction, other]))
  await create()
  fireEvent.keyDown(selected(), { key: 'ArrowRight' })
  expect(selected()).toHaveTextContent('Seasons')
  expect(screen.getByRole('option', { name: '#3 · Seasons' })).toBeInTheDocument()
  expect(selected()).toHaveFocus()
  click('Compare branches')
  fireEvent.keyDown(selected(), { key: 'ArrowDown' })
  expect(selected()).toHaveTextContent('Class labels')
  expect(button('Reference node')).toBeVisible()
  fireEvent.keyDown(selected(), { key: 'Home' })
  fireEvent.keyDown(selected(), { key: 'ArrowLeft' })
  expect(screen.getAllByRole('treeitem')).toHaveLength(1)
  expect(selected()).toHaveAttribute('aria-expanded', 'false')
  fireEvent.keyDown(selected(), { key: 'ArrowRight' })
  expect(screen.getAllByRole('treeitem')).toHaveLength(3)
  fireEvent.click(screen.getByRole('switch', { name: 'Pause further work' }))
  await waitFor(() => expect(button('Continue here')).toBeDisabled())
  fireEvent.keyDown(selected(), { key: 'End' })
  expect(button('Continue here')).toBeDisabled()
})

it('keeps the default dispatch local, omits paused branches and includes only accepted premises', async () => {
  const condition: ResearchNode = { ...direction, id: 'common', kind: 'knowledge', text: 'Equal dates', required: true }
  const { client } = setup(project([root, direction, { ...other, paused: true }, condition]))
  await create()
  click('Continue here')
  expect(screen.getByLabelText(/Research directions/)).toHaveValue('Class labels')
  expect(screen.getByRole('switch', { name: /Explore and review/ })).not.toBeChecked()
  click('Start exploration')
  await waitFor(() => expect(client.tree).toHaveBeenCalledWith('tree', expect.objectContaining({
    action: 'explore', modelId: undefined, calls: 0, tokens: 0, directions: ['Class labels'],
    context: ['common'], question: root.text + '\nEqual dates',
  })))
})

it('uses the current verified edition, handles follow-up from evidence and explicitly opts into a bounded run', async () => {
  const result: ResearchNode = { ...direction, kind: 'conclusion', runId: 'old', text: 'Check wetland sites', status: 'supported',
    evidence: [ref.digest], agentId: 'reviewer' }
  const data = project([root, result])
  data.sources = { [ref.digest]: 'job' }
  data.reusable = [{ runId: 'job', modelId: 'test', kinds: ['artifact'] }]
  const { client } = setup(data)
  await create()
  fireEvent.click(screen.getByRole('radio', { name: 'Findings' }))
  click('Locate selected node')
  expect(selected()).toHaveTextContent(result.text)
  click('Check source 1')
  expect(await screen.findByText('Measurements')).toBeInTheDocument()
  expect(client.get).toHaveBeenCalledWith('job')
  expect(client.verify).toHaveBeenCalledWith('job', quote, undefined)
  fireEvent.keyDown(document, { key: 'Escape' })
  click('Follow up on this source')
  expect(screen.getByLabelText('Use checked sources')).toHaveValue('job')
  expect(button('Start exploration')).toBeDisabled()
  fireEvent.click(screen.getByRole('switch', { name: /Explore and review/ }))
  expect(screen.getByText('Limits for this run · Calls 12 · Tokens 196608')).toBeVisible()
  change(/Research directions/, 'Wetlands\nWetlands')
  expect(button('Start exploration')).toBeDisabled()
  change(/Research directions/, 'Wetlands\nRivers')
  click('Start exploration')
  await waitFor(() => expect(client.tree).toHaveBeenCalledWith('tree', expect.objectContaining({
    modelId: 'test', calls: 12, concurrency: 2, sourceRunId: 'job', nodeId: 'a', directions: ['Wetlands', 'Rivers'],
  })))
})

it('exports a fresh permission-checked snapshot and never caches a revoked finding or its source', async () => {
  const node: ResearchNode = { ...direction, kind: 'conclusion', runId: 'job', status: 'supported', text: 'Restricted outcome' }
  const { set } = setup(project([root, node]))
  await create()
  const hidden = project([root, { ...node, status: 'blocked', text: '' }])
  hidden.unavailable.push('job')
  set(hidden)
  click('Export notebook')
  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledTimes(1))
  const text = vi.mocked(downloadTextFile).mock.calls[0]![0]
  expect(text).not.toContain(node.text)
  expect(text).toContain('same source versions')
  expect(screen.queryByText(node.text)).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Experiments & resources' }))
  expect(await screen.findByLabelText('Resource source')).toBeVisible()
})

it('reports active branch counts and stops only the selected job', async () => {
  const data = project([root, { ...direction, runId: 'job', kind: 'run' }])
  data.active.push({ runId: 'job', stage: 'propose', started: 4, finished: 1, calls: 3, tokens: 300 })
  const { client } = setup(data)
  await create()
  expect(within(screen.getByRole('status')).getByText(/1\/4/)).toBeVisible()
  click('Stop')
  await waitFor(() => expect(screen.queryByText(/1\/4/)).toBeNull())
  expect(client.stop).toHaveBeenCalledWith('job')
})

it('keeps deep paths iterative and excludes rejected knowledge even when marked shared', () => {
  const rows = [root]
  for (let i = 0; i < 2000; i++) rows.push({ ...direction, id: 'd' + i, parentId: rows.at(-1)!.id })
  expect(positionNodes(rows, new Set()).points.at(-1)?.depth).toBe(2000)
  expect(positionNodes(rows, new Set(['d0'])).points).toHaveLength(2)
  const tree = project([root, { ...direction, decision: 'reject' }, { ...other, parentId: 'a', shared: true }])
  expect(branchDraft(tree, root)).toEqual({ question: root.text, directions: '', notes: [] })
})

it('resumes a stopped run only after showing the remaining allowance and confirming the same model', async () => {
  const run = { ...direction, kind: 'run' as const, runId: 'old', status: 'stopped' as const }
  const tree = project([root, run])
  tree.resumable.push({ runId: 'old', modelId: 'test', calls: 2, tokens: 24000, kinds: ['artifact'] })
  const { client } = setup(tree)
  await create()
  fireEvent.keyDown(selected(), { key: 'End' })
  fireEvent.click(screen.getByText('Resume this run'))
  expect(screen.getByText(/2 calls and 24000 tokens/)).toBeVisible()
  expect(client.tree).not.toHaveBeenCalled()
  click('Authorize and resume')
  await waitFor(() => expect(client.tree).toHaveBeenCalledWith('tree', expect.objectContaining({
    action: 'resume', nodeId: 'a', runId: 'old', modelId: 'test', expectedRevision: 1,
  })))
})

it('withdraws findings and suggested inputs across branches when a shared premise is rejected', () => {
  const input: ResearchNode = { ...direction, kind: 'knowledge', shared: true, decision: 'reject' }
  const job: ResearchNode = { ...other, kind: 'run', context: [input.id] }
  const result: ResearchNode = { ...job, id: 'c', context: [], kind: 'conclusion', parentId: job.id, shared: true, status: 'disputed' }
  const otherResult = { ...result, id: 'd', shared: false, parentId: root.id, text: 'Independent study' }
  const tree = project([root, input, job, result, otherResult])
  expect(currentFindings(tree)).toEqual([otherResult])
  expect(pendingChecks(tree)).toEqual([otherResult])
  expect(branchDraft(tree, root).notes).toEqual([])
  input.decision = 'open'
  expect(currentFindings(tree)).toEqual([result, otherResult])
})

it('keeps the original visible without offering a model translation for a local-only branch', async () => {
  useSettingsStore.setState({ locale: 'zh' })
  const local = { ...direction, text: 'Check the private observation', runId: 'private' }
  const tree = project([root, local])
  tree.localOnly = ['private']
  const { client } = setup(tree, [], true, { id: tree.id, nodeId: local.id })
  await query()
  expect(await screen.findByText('当前节点没有可用的翻译授权，已显示原文。')).toBeVisible()
  expect(screen.queryByRole('button', { name: '翻译为中文' })).not.toBeInTheDocument()
  expect(selected()).toHaveTextContent(local.text)
  expect(client.translateTree).not.toHaveBeenCalled()
})

it('a shared manual note stays local if its ancestor is a local-only study', () => {
  const studyNode = { ...direction, runId: 'private' }
  const note: ResearchNode = { ...other, kind: 'knowledge', shared: true, parentId: studyNode.id }
  const tree = project([root, studyNode, note])
  tree.localOnly.push('private')
  expect(allowsTreeModel(tree, root.id, [])).toBe(true)
  expect(allowsTreeModel(tree, root.id, [note.id])).toBe(false)
})

it('can trace a finding to a premise from another branch and back to the run that used it', async () => {
  const premise: ResearchNode = { ...direction, kind: 'knowledge', text: 'Grouping by site' }
  const run: ResearchNode = { ...other, kind: 'run', runId: 'job', context: [premise.id], text: 'Compare sites' }
  const finding: ResearchNode = { ...direction, id: 'finding', parentId: run.id, runId: 'job',
    kind: 'conclusion', text: 'Differences by season', status: 'disputed' }
  setup(project([root, premise, run, finding]))
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Differences by season/ }))
  fireEvent.click(screen.getByText('Nodes used in this run · 1'))
  fireEvent.click(screen.getByRole('button', { name: /Grouping by site/ }))
  expect(selected()).toHaveTextContent('Grouping by site')
  fireEvent.click(screen.getByText('Runs using this node · 1'))
  fireEvent.click(screen.getByRole('button', { name: /Compare sites/ }))
  expect(selected()).toHaveTextContent('Compare sites')
})

it('keeps an auto-filled direction local until the restricted text is removed', async () => {
  const tree = project([root, { ...direction, runId: 'private' }])
  tree.localOnly.push('private')
  setup(tree)
  await create()
  click('Continue here')
  expect(screen.getByLabelText(/Research directions/)).toHaveValue(direction.text)
  expect(screen.queryByRole('switch', { name: /Fixture Model/ })).not.toBeInTheDocument()
  change(/Research directions/, 'Independent question')
  expect(screen.getByRole('switch', { name: /Fixture Model/ })).not.toBeChecked()
})

it('returns live findings to the conversation and opens their exact branch without repeating the run', async () => {
  const job: ResearchNode = { ...direction, runId: 'job', kind: 'run', status: 'running' }
  const running = project([root, job])
  running.active.push({ runId: 'job', stage: 'propose', started: 4, finished: 1, calls: 3, tokens: 300 })
  const { set, client } = setup(running)
  await create()
  fireEvent.keyDown(document, { key: 'Escape' })
  const finding: ResearchNode = { ...job, id: 'result', parentId: job.id, kind: 'conclusion', status: 'supported', text: 'Seasons matter' }
  const rejected: ResearchNode = { ...finding, id: 'old', text: 'Old result', decision: 'reject' }
  set(project([root, { ...job, status: 'completed' }, rejected, finding]))
  const link = await screen.findByRole('button', { name: /Supported.*Seasons matter/ }, { timeout: 3000 })
  expect(screen.queryByText('Old result')).toBeNull()
  fireEvent.click(link)
  expect(await query()).toHaveTextContent('Seasons matter')
  expect(client.tree.mock.calls.every(([, input]) => !input)).toBe(true)
  expect(client.createTree).toHaveBeenCalledTimes(1)
})

it('links a reviewed version beside the original even while a different node is selected', async () => {
  const data = project([root, { ...direction, kind: 'run', runId: 'job', runRevision: 1 }, other])
  data.runs.push({ runId: 'job', revision: 1, workflowRunId: 'job', stage: 'report', status: 'completed',
    reasons: [], evidence: [], modelCalls: 2, modelTokens: 900, reservedTokens: 0, concurrency: 1 })
  const { client } = setup(data, [{ ...study, revision: 2 }])
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Seasons/ }))
  expect(selected()).toHaveTextContent(other.text)
  click('Add revision and keep history')
  await waitFor(() => expect(client.tree).toHaveBeenCalledWith('tree', expect.objectContaining({
    action: 'attach', nodeId: root.id, runRevision: 2, runId: 'job',
  })))
})

it('pauses refresh in the background, catches up once, and backs off for large projects', () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const refresh = vi.fn()
  const toggle = (state: DocumentVisibilityState) => {
    visibility.mockReturnValue(state)
    document.dispatchEvent(new Event('visibilitychange'))
  }
  try {
    const cancel = scheduleTreeRefresh(10, refresh)
    toggle('hidden')
    vi.advanceTimersByTime(60_000)
    expect(refresh).not.toHaveBeenCalled()
    toggle('visible')
    toggle('hidden')
    toggle('visible')
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    cancel()
    const stop = scheduleTreeRefresh(2000, refresh)
    vi.advanceTimersByTime(3000)
    expect(refresh).toHaveBeenCalledTimes(1)
    stop()
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(1)
  } finally {
    visibility.mockRestore()
    vi.useRealTimers()
  }
})

it('does not let a late poll reopen the last study over a new question', async () => {
  const active = project([root, { ...direction, kind: 'run', runId: 'job', status: 'running' }])
  active.active.push({ runId: 'job', stage: 'propose', started: 1, finished: 0, calls: 1, tokens: 20 })
  const { client } = setup(active)
  await create()
  let complete!: (value: TreeView) => void
  client.tree.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  fireEvent(document, new Event('visibilitychange'))
  expect(client.tree).toHaveBeenCalledWith(active.id)
  change('Open a project', '')
  const question = screen.getByRole('textbox')
  fireEvent.change(question, { target: { value: 'A different study' } })
  await act(async () => complete(project([root, direction])))
  expect(screen.queryByRole('treeitem')).toBeNull()
  expect(screen.getByRole('textbox')).toHaveValue('A different study')
})

it('finds archived node numbers inside collapsed paths regardless of priority and returns keyboard focus', async () => {
  setup(project([root, { ...direction, agentId: 'checker-d1' }, other]))
  await create()
  fireEvent.keyDown(selected(), { key: 'ArrowLeft' })
  expect(screen.getAllByRole('treeitem')).toHaveLength(1)
  click('Find a node')
  const field = screen.getByRole('textbox', { name: 'Find a node' })
  expect(field).toHaveFocus()
  fireEvent.change(field, { target: { value: '#2' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(selected()).toHaveTextContent(direction.text)
  fireEvent.change(field, { target: { value: 'CHECKER-D1' } })
  expect(screen.getByText('1/1')).toBeVisible()
  fireEvent.change(field, { target: { value: 'Pending' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(selected()).toHaveTextContent(other.text)
  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
  expect(selected()).toHaveTextContent(direction.text)
  fireEvent.change(field, { target: { value: 'not-in-this-tree' } })
  expect(button('Next match')).toBeDisabled()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: 'Find a node' })).toBeNull()
  expect(selected()).toHaveFocus()
})

it('withdraws stale shared premises from an open draft without erasing edits or carrying model consent forward', async () => {
  const note: ResearchNode = { ...direction, id: 'common', kind: 'knowledge', required: true, text: 'Old condition' }
  const { client, set } = setup(project([root, direction, note]))
  await create()
  click('Continue here')
  change(/Question and shared notes/, 'Check station alignment')
  fireEvent.click(screen.getByRole('switch', { name: /Explore and review/ }))
  expect(screen.getByRole('switch', { name: 'Old condition' })).toBeChecked()
  set({ ...project([root, direction, { ...note, decision: 'reject' }]), revision: 2 })
  click('Refresh project')
  const discard = await screen.findByRole('button', { name: 'Remove unavailable inputs' })
  expect(screen.queryByRole('switch', { name: 'Old condition' })).toBeNull()
  expect(screen.getByRole('treeitem', { name: /Old condition/ })).toBeVisible()
  expect(button('Start exploration')).toBeDisabled()
  fireEvent.click(discard)
  expect(screen.getByRole('switch', { name: /Explore and review/ })).not.toBeChecked()
  click('Start exploration')
  await waitFor(() => expect(client.tree).toHaveBeenLastCalledWith('tree', expect.objectContaining({
    action: 'explore', question: 'Check station alignment', context: [], modelId: undefined, calls: 0, expectedRevision: 2,
  })))
})

it('renders a window onto a large project while keyboard jumps still follow the complete branch order', async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({ ...direction, text: 'Route ' + i, id: 'route-' + i }))
  setup(project([root, ...rows]))
  await create()
  expect(screen.getAllByRole('treeitem').length).toBeLessThan(100)
  fireEvent.keyDown(selected(), { key: 'End' })
  expect(selected()).toHaveTextContent('Route 1199')
  expect(selected()).toHaveFocus()
  fireEvent.keyDown(selected(), { key: 'ArrowUp' })
  expect(selected()).toHaveTextContent('Route 1198')
  fireEvent.keyDown(selected(), { key: 'Home' })
  expect(selected()).toHaveTextContent(root.text)
  fireEvent.keyDown(selected(), { key: 'ArrowLeft' })
  expect(screen.getAllByRole('treeitem')).toHaveLength(1)
})

it('pages long lists of findings and locates a later result on the original map', async () => {
  const rows: ResearchNode[] = Array.from({ length: 61 }, (_, index) => ({
    ...direction, kind: 'conclusion', status: 'supported', id: 'c' + index, text: 'Finding ' + (index + 1),
  }))
  setup(project([root, ...rows]))
  await create()
  fireEvent.click(screen.getByRole('radio', { name: 'Findings' }))
  expect(screen.getAllByRole('listitem')).toHaveLength(12)
  expect(screen.queryByText('Finding 13')).toBeNull()
  click('Next page')
  expect(screen.getByText('13–24 / 61')).toBeVisible()
  const target = screen.getByText('Finding 13').closest('li')!
  fireEvent.click(within(target).getByRole('button', { name: 'Locate selected node' }))
  expect(selected()).toHaveTextContent('Finding 13')
})

it('opens the exact ticket from an experiment node, even on a retired site and a later page', async () => {
  const record: ResearchNode = { ...direction, kind: 'experiment', ticketId: 'archived', text: 'Old measurement' }
  const data = project([root, record])
  const resources = { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1_048_576 }
  data.resources.pools = ['lab', 'other'].map(site => ({
    site, mode: 'owned', status: 'revoked', nodeId: root.id, requestedAt: 1, resources, goal: root.text,
  }))
  data.resources.tickets = Array.from({ length: 9 }, (_, i) => ({
    createdAt: i, updatedAt: i, status: 'cancelled',
    plan: { version: 1, treeId: data.id, site: 'other', nodeId: root.id, ticketId: i ? 'new-' + i : record.ticketId!,
      method: 'regional-errors', resources },
  }))
  setup(data)
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Old measurement/ }))
  click('Open experiment plan and receipt')
  expect(await screen.findByLabelText('Current site')).toHaveValue('other')
  const ticket = screen.getByText(/archived/, { selector: 'summary' }).closest('details')!
  expect(ticket).toHaveAttribute('open')
  fireEvent.click(within(ticket).getByRole('button', { name: 'Export compute plan' }))
  expect(JSON.parse(String(vi.mocked(downloadTextFile).mock.calls[0]![0]))).toEqual(data.resources.tickets[0]!.plan)
})

it('counts each agent check once and retains an unresolved revision or a failed review', () => {
  const branch: ResearchNode = { ...direction, runId: 'job', status: 'unverified' }
  const hypothesis: ResearchNode = { ...branch, id: 'h', parentId: branch.id, kind: 'hypothesis' }
  const review: ResearchNode = { ...branch, id: 'r', parentId: hypothesis.id, kind: 'review' }
  const plan: ResearchNode = { ...review, id: 'p', kind: 'plan' }
  const counter: ResearchNode = { ...review, id: 'counter', kind: 'counterexample' }
  const finding: ResearchNode = { ...review, id: 'c', kind: 'conclusion', status: 'supported', parentId: review.id }
  const data = project([root, branch, hypothesis, plan, counter])
  expect(pendingChecks(data)).toEqual([hypothesis])
  data.nodes.push(review, finding)
  expect(pendingChecks(data)).toEqual([])
  finding.status = 'disputed'
  expect(pendingChecks(data)).toEqual([finding])
  finding.outdated = true
  const fix: ResearchNode = { ...finding, id: 'fix', kind: 'correction', status: 'blocked', outdated: false, parentId: finding.id }
  data.nodes.push(fix)
  expect(pendingChecks(data)).toEqual([fix])
  const revised = { ...hypothesis, parentId: fix.id, id: 'h2' }
  data.nodes.push(revised)
  expect(pendingChecks(data)).toEqual([revised])
  const manual: ResearchNode = { ...other, kind: 'counterexample', status: 'unverified', parentId: revised.id }
  data.nodes.push(manual)
  expect(pendingChecks(data)).toEqual([revised, manual])
})

it('keeps a failed ticket correction local and can still run it without a model', async () => {
  const failed: ResearchNode = { ...direction, kind: 'experiment', ticketId: 'failed', status: 'blocked', text: 'Exit 7' }
  const repair: ResearchNode = { ...direction, id: 'fix', parentId: failed.id, kind: 'correction', text: 'Check the exit code' }
  const data = project([root, failed, repair])
  const resources = { cpu: 1, gpu: 0, seconds: 60, storageBytes: 1_048_576 }
  data.resources.pools = [{ site: 'lab', mode: 'owned', status: 'approved', nodeId: root.id, requestedAt: 1,
    resources, grant: resources, goal: root.text }]
  data.resources.tickets = [{ createdAt: 1, updatedAt: 2, status: 'failed', usage: { exitCode: 7, actualSeconds: 5, reference: 'log' },
    plan: { version: 1, treeId: data.id, site: 'lab', nodeId: root.id, ticketId: 'failed', method: 'regional-errors', resources } }]
  const { client } = setup(data)
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Exit 7/ }))
  click('Open experiment plan and receipt')
  fireEvent.click(await screen.findByRole('button', { name: 'Correction #3' }))
  expect(selected()).toHaveTextContent(repair.text)
  click('Continue here')
  expect(screen.getByLabelText('Question and shared notes for this run')).toHaveValue(root.text + '\n' + repair.text)
  expect(screen.queryByRole('switch', { name: /Fixture Model/ })).toBeNull()
  expect(screen.getByText('Organize locally without a model')).toBeVisible()
  expect(client.tree).not.toHaveBeenCalled()
  expect(pendingChecks(data)).toEqual([repair])
  change(/Research directions/, 'Check the job log')
  click('Start exploration')
  await waitFor(() => expect(client.tree).toHaveBeenCalledWith('tree', expect.objectContaining({
    action: 'explore', nodeId: repair.id, question: root.text + '\n' + repair.text,
    directions: ['Check the job log'], modelId: undefined, calls: 0, tokens: 0,
  })))
})

it('removes the model option when a ticket result is copied to a separate branch', async () => {
  const measured: ResearchNode = { ...direction, kind: 'experiment', ticketId: 'local', text: 'Private station\nbias 2.75' }
  const { client } = setup(project([root, measured, other]))
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Seasons/ }))
  click('Continue here')
  const model = () => screen.queryByRole('switch', { name: /Fixture Model/ })
  expect(model()).not.toBeChecked()
  const question = 'Question and shared notes for this run'
  change(question, 'Compare Private station bias 2.75 across seasons')
  expect(model()).toBeNull()
  change(question, 'Compare independent public observations')
  expect(model()).not.toBeChecked()
  change(/Research directions/, 'Review Private station  bias 2.75')
  expect(model()).toBeNull()
  expect(client.tree).not.toHaveBeenCalled()
})

it('keeps a chat follow-up on a superseded finding as a correction draft and links to the revised premise', async () => {
  const old: ResearchNode = { ...direction, outdated: true }
  const result: ResearchNode = { ...old, parentId: old.id, id: 'claim', kind: 'conclusion', text: 'Old conclusion' }
  const fix: ResearchNode = { ...direction, parentId: old.id, id: 'fix', kind: 'correction', text: 'New split' }
  const { client } = setup(project([root, old, result, fix]), [], true, { id: 'tree', nodeId: result.id })
  expect(await query()).toHaveTextContent(result.text)
  expect(button('Continue here')).toBeDisabled()
  expect(screen.getByLabelText('Node type')).toHaveValue('correction')
  expect(screen.getByLabelText('New information or correction')).toHaveValue('Does the boundary move?')
  expect(screen.queryByRole('switch', { name: /Fixture Model/ })).toBeNull()
  click('Correction #4')
  expect(selected()).toHaveTextContent('New split')
  expect(button('Continue here')).toBeEnabled()
  expect(client.tree.mock.calls).toEqual([['tree']])
})

it('follows a revised shared note across branches without suggesting an unrelated correction', async () => {
  const note: ResearchNode = { ...direction, kind: 'knowledge', outdated: true }
  const run: ResearchNode = { ...direction, id: 'run', parentId: other.id, kind: 'run', context: [note.id], outdated: true }
  const old: ResearchNode = { ...run, id: 'dependent', parentId: run.id, kind: 'conclusion', context: [], text: 'Old finding' }
  const previous: ResearchNode = { ...direction, id: 'previous', kind: 'correction', parentId: note.id, outdated: true }
  const fix: ResearchNode = { ...direction, id: 'latest', kind: 'correction', parentId: previous.id, text: 'Corrected method' }
  const unrelated: ResearchNode = { ...fix, id: 'independent', parentId: 'separate' }
  const separate: ResearchNode = { ...direction, id: 'separate', outdated: true }
  setup(project([root, note, other, run, old, previous, fix, separate, unrelated]))
  await create()
  fireEvent.click(screen.getByRole('treeitem', { name: /Old finding/ }))
  expect(screen.queryByRole('button', { name: 'Correction #6' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Correction #9' })).toBeNull()
  click('Correction #7')
  expect(selected()).toHaveTextContent(fix.text)
})
