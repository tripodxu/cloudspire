import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withResearchGuidance } from '@/lib/researchRequest'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import type { ChatState, UIMessage } from '@/types/chat'
import type { TreeCommand, TreeCreate } from '../../../../../src/shared/researchTree'
import { studyPath } from './studyPath'
import { watchStudy } from './watchStudy'
import type { ResearchWorkspace } from './workspace'

const human: UIMessage = { type: 'user_text', id: 'turn', content: 'Study the private folder /data/raw', timestamp: 0,
  modelContent: withResearchGuidance('Study the private folder /data/raw') }
const ids = ['pressure', 'temperature']
const goals = ids.map(id => ({ id, question: `Will ${id} increase?`, alternative: 'Station changes', test: 'Compare fixed sites' }))
const receipt = (letter: string) => letter.repeat(24)
const pair = (id: string, input: object, data: object): UIMessage[] => [
  { type: 'tool_use', id, toolName: 'ResearchStudy', toolUseId: id, input, timestamp: 1 },
  { type: 'tool_result', id: id + '-result', toolUseId: id, isError: false, timestamp: 2,
    content: [{ type: 'text', text: JSON.stringify({ ...data, next: 'private advice' }) }] },
]
function plan(objectives = goals, purpose = 'analysis') {
  return [human, ...pair('plan', { action: 'plan', purpose, objectives },
    { action: 'plan', status: 'planned', objectives: objectives.map(row => row.id) })]
}
const start = plan()
const reference = { id: receipt('a'), metric: 'mean' }
const check = { id: receipt('b'), quote: 'private quote' }
function review(name: string, verdict = 'refuted', metric = reference) {
  return pair(name, { action: 'review', assessments: [
    { id: 'pressure', verdict, claim: 'private claim', change: 'private change', basis: metric, check,
      ...(verdict === 'inconclusive' && { limitation: 'private gap' }) },
    { id: 'temperature', verdict: 'blocked', claim: 'private claim', limitation: 'private limitation' },
  ] }, { action: 'review', status: 'partial', blocked: 1, assessments: [
    { id: 'temperature', verdict: 'blocked', links: [] },
    { id: 'pressure', verdict, links: [{ ...metric, via: 'calculation', value: 12345.6789 },
      { id: check.id, via: 'excerpt', start: 3, end: 9, quote: check.quote }] },
  ] })
}

type Write = Extract<TreeCommand, { action: 'add' }>
type Node = { id: string; kind: string; text: string; status: string; parentId?: string }
let lifetime: AbortController
beforeEach(() => {
  lifetime = new AbortController()
  useSettingsStore.setState({ locale: 'en' })
})
afterEach(() => {
  lifetime.abort()
  useChatStore.setState({ sessions: {} })
})
function show(messages: UIMessage[], chatState: ChatState = 'tool_executing', awaitingStopIdle = false) {
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), chatState, messages, awaitingStopIdle } } })
}
function watch(initial: UIMessage[] = start, beforeWrite?: (command: Write) => Promise<void>) {
  let tree: { id: string, nodes: Node[], question: string, revision: number }
  const client = {
    createTree: vi.fn(async ({ question }: TreeCreate) => {
      const root = { id: 'root', kind: 'question', status: 'pending', text: question }
      return tree = { id: 'project', question, nodes: [root], revision: 1 }
    }),
    tree: vi.fn(async (id: string, command: Write) => {
      await beforeWrite?.(command)
      if (id !== tree.id || command.expectedRevision !== tree.revision) throw Error('Concurrent update')
      const node = { id: 'n' + tree.nodes.length, kind: command.kind, status: 'unverified',
        parentId: command.nodeId, text: command.text }
      return tree = { ...tree, nodes: [...tree.nodes, node], revision: tree.revision + 1 }
    }),
  }
  const connect = vi.fn(async () => ({ client, selection: { treeVersion: 1 } }))
  const update = vi.fn()
  show(initial)
  watchStudy('chat', 'turn', lifetime.signal, { connect } as unknown as ResearchWorkspace, update)
  const writes = () => client.tree.mock.calls.map(([, command]) => command)
  const saved = (n: number) => waitFor(() => {
    expect(writes()).toHaveLength(n)
    expect(update.mock.calls.at(-1)?.[0]).toEqual({ recording: false })
  })
  return { client, connect, update, writes, saved, nodes: () => tree.nodes }
}

it('follows a live submission beyond its plan and keeps contrary receipts under the matching goal on replay', async () => {
  const { client, connect, writes, saved, nodes } = watch()
  await saved(2)
  const first = [...start, ...review('r1')]
  show(first)
  await saved(4)
  show(structuredClone(first))
  show([...first, ...review('r2', 'supported')], 'idle')
  await saved(5)
  expect(connect).toHaveBeenCalledOnce()
  expect(client.createTree).toHaveBeenCalledOnce()
  expect(writes().map(row => row.expectedRevision)).toEqual([1, 2, 3, 4, 5])
  expect(nodes().slice(3)).toEqual(expect.arrayContaining([
    expect.objectContaining({ parentId: 'n1', kind: 'counterexample', text: 'Refuted by review · Calculation cited' }),
    expect.objectContaining({ parentId: 'n1', kind: 'case', text: 'Supported by review · Calculation cited' }),
    expect.objectContaining({ parentId: 'n2', kind: 'knowledge', text: 'Blocked · No linked evidence' }),
  ]))
  expect(writes().every(row => row.action === 'add')).toBe(true)
  expect(JSON.stringify([client.createTree.mock.calls, writes()])).not.toMatch(/private|12345|aaaaaaaaaaaa|\/data/)
})

it('recovers a batched withdrawal, recomputation and fresh review without retiring the plan or a second goal', async () => {
  const renewed = { ...reference, id: receipt('e') }
  const lost = pair('lost', { action: 'inspect', source: reference.id }, { action: 'inspect', status: 'unavailable' })
  const replacement = pair('recompute', { action: 'analyze', objective: 'pressure', source: receipt('f') },
    { action: 'analyze', status: 'computed', id: renewed.id, objective: 'pressure', sourceHash: '1'.repeat(12),
      statistics: { rows: 2, mean: 12345.6789 } })
  const { nodes, saved } = watch([...start, ...review('r1'), ...lost, ...replacement, ...review('r2', 'supported', renewed)])
  await saved(7)
  const previous = nodes().find(node => node.kind === 'counterexample')!
  const correction = nodes().find(node => node.kind === 'correction')!
  const computed = nodes().find(node => node.text === 'Recomputed, awaiting review')!
  expect(previous.parentId).toBe('n1')
  expect(correction).toMatchObject({ parentId: previous.id, text: 'Source updated · Needs review' })
  expect(computed.parentId).toBe(correction.id)
  expect(nodes().at(-1)).toMatchObject({ parentId: computed.id, kind: 'case', status: 'unverified' })
  expect(nodes().filter(node => node.parentId === 'n2')).toHaveLength(1)
})

it('records only the flagged revision and binds the accepted patch to its original objective', async () => {
  const repair = { id: receipt('c'), keep: ['temperature'], replace: ['pressure'] }
  const rejected = pair('r1', { action: 'review', assessments: [
    { id: 'pressure', verdict: 'supported', claim: 'private claim', basis: reference, check },
    { id: 'temperature', verdict: 'blocked', claim: 'private claim', limitation: 'private limitation' },
  ] }, { action: 'review', status: 'revise', repair,
    issues: [{ code: 'dependent', objective: 'pressure', advice: 'private suggestion' }] })
  const accepted = pair('r2', { action: 'review', resume: repair.id, assessments: [
    { id: 'pressure', verdict: 'inconclusive', claim: 'private result', basis: reference, limitation: 'private explanation' },
  ] }, { action: 'review', status: 'partial', blocked: 1, assessments: [
    { id: 'temperature', verdict: 'blocked', links: [] },
    { id: 'pressure', verdict: 'inconclusive', links: [{ ...reference, via: 'calculation', value: 12345.6789 }] },
  ] })
  const { nodes, saved } = watch([...start, ...rejected, ...accepted])
  await saved(5)
  expect(nodes().slice(3)).toEqual(expect.arrayContaining([
    expect.objectContaining({ parentId: 'n1', text: 'Review needs revision · Independent evidence is missing' }),
    expect.objectContaining({ parentId: 'n3', text: 'Inconclusive · Calculation cited' }),
    expect.objectContaining({ parentId: 'n2', text: 'Blocked · No linked evidence' }),
  ]))
  expect(JSON.stringify(nodes())).not.toMatch(/private|12345|Supported by review/)
})

it('keeps opposing body evidence and a shared sample visible in an inconclusive literature review', async () => {
  const papers = ['supports', 'supports', 'contradicts'].map((relation, i) => ({
    relation, id: receipt(String(i)), paper: { title: 'private title' }, quote: 'private quotation',
  }))
  const evidence = pair('literature', { action: 'review', assessments: [
    { id: 'pressure', verdict: 'inconclusive', claim: 'private claim', limitation: 'private limitation', papers },
  ] }, { action: 'review', status: 'partial', blocked: 0, assessments: [
    { id: 'pressure', verdict: 'inconclusive',
      links: papers.map(({ id }) => ({ id, via: 'paper', paper: 'located', section: 'body', line: 3, endLine: 4 })),
      synthesis: { groups: [[0, 1], [2]], leads: [], supports: 1, contradicts: 1, background: 0, incomparable: 0, conflict: true } },
  ] })
  const { nodes, saved } = watch([...plan(goals.slice(0, 1), 'literature'), ...evidence])
  await saved(2)
  const node = nodes().at(-1)!
  expect(node).toMatchObject({ parentId: 'n1', kind: 'counterexample', status: 'unverified' })
  expect(node.text).toContain('Inconclusive')
  expect(node.text).toContain('Evidence conflicts')
  expect(node.text).toContain('Papers sharing evidence count as one group')
  expect(node.text).not.toMatch(/private|Supported by review|Refuted by review/)
})

it('rejects broken paper partitions and prevents shared data from being counted as independent support', () => {
  const start = plan(goals.slice(0, 1), 'literature')
  function result(groups: number[][], cohort?: string, length = 2, count = groups.length) {
    const papers = ['a', 'b'].map(key => ({
      id: receipt(key), paper: { title: 'private title' }, quote: 'private body', relation: 'supports', cohort,
    }))
    const links = papers.slice(0, length).map(({ id }) => ({ id, via: 'paper', paper: 'located', section: 'body', line: 2, endLine: 3 }))
    const evidence = pair('evidence', { action: 'review', assessments: [
      { id: 'pressure', verdict: 'supported', claim: 'private claim', papers },
    ] }, { action: 'review', status: 'reviewed', blocked: 0, assessments: [
      { id: 'pressure', verdict: 'supported', links,
        synthesis: { groups, leads: [], supports: count, contradicts: 0, background: 0, incomparable: 0, conflict: false } },
    ] })
    return studyPath([...start, ...evidence])?.review?.status
  }
  expect(result([[0], [1]])).toBe('checked')
  expect(result([[0, 1]])).toBe('unverified')
  expect(result([[0], [0]])).toBe('unverified')
  expect(result([[0], [1]], 'same-sample')).toBe('unverified')
  expect(result([[0], [1]], undefined, 1)).toBe('unverified')
  expect(result([[0], [1]], undefined, 2, 3)).toBe('unverified')
})

it('does not treat a failed run as a scientific refutation or reveal the command during a repair', async () => {
  function trial(id: string, source: string, parent?: string) {
    const target = { objective: 'pressure', source, step: parent ? 'repair' : 'control', parent }
    return pair(id, { action: 'trial', ...target, change: parent && 'private change' },
      { action: 'trial', status: 'recorded', remaining: parent ? 6 : 7,
        trial: { ...target, state: parent ? 'observed' : 'mismatch', repairs: parent ? 1 : 0,
          reason: parent ? undefined : 'sample', stdout: 'private output', command: 'private command' } })
  }
  const { nodes, saved } = watch([...start, ...trial('first', receipt('a')), ...trial('retry', receipt('b'), receipt('a'))])
  await saved(4)
  const [control, retry] = nodes().slice(3)
  expect(control).toMatchObject({ parentId: 'n1', text: expect.stringContaining('Reproduction mismatch') })
  expect(retry).toMatchObject({ parentId: control!.id, text: expect.stringContaining('Run recorded') })
  expect(JSON.stringify(nodes())).not.toMatch(/private|counterexample|aaaaaaaaaaaa/)
})

it('keeps inline paths, quoted source material and raw prompts out of the plan and all subsequent notes', async () => {
  const objectives = [
    { ...goals[0]!, question: 'Check /private/station.csv' },
    { ...goals[1]!, alternative: '“private table extract”' },
    { ...goals[0]!, id: 'other', test: human.content },
  ]
  const { nodes, saved, client } = watch(plan(objectives))
  await saved(3)
  expect(nodes()[1]!.text).toContain('Research plan #1')
  expect(nodes()[2]!.text).toContain(goals[1]!.question)
  expect(nodes()[3]!.text).toContain(goals[0]!.alternative)
  expect(JSON.stringify([client.createTree.mock.calls, nodes()])).not.toMatch(/private|\/data|station.csv/)
})

it('ignores assistant claims, subagents, mismatches and rejected repairs, and stops on an ambiguous replay', async () => {
  const { client, saved } = watch()
  await saved(2)
  const [request] = review('claim')
  const [, other] = review('claim', 'supported')
  const forged = pair('patch', { action: 'review', resume: receipt('9'), assessments: [
    { id: 'pressure', verdict: 'blocked', claim: 'private', limitation: 'private' },
  ] }, { action: 'review', status: 'revise', issues: [{ objective: 'pressure', code: 'conflict' }] })
  const rows: UIMessage[] = [...start, { type: 'assistant_text', id: 'a', timestamp: 2, content: 'Refuted by review' },
    ...review('child').map(item => ({ ...item, parentToolUseId: 'other' })), request!, other!, ...forged]
  show(rows)
  show([...rows, other!])
  show([...rows, ...review('r')])
  await Promise.resolve()
  expect(client.tree).toHaveBeenCalledTimes(2)
})

it('serializes checks received during a pending write and fences late results after the turn closes', async () => {
  let resume!: () => void
  const lock = new Promise<void>(resolve => { resume = resolve })
  const { writes, saved } = watch(start, () => lock)
  await waitFor(() => expect(writes()).toHaveLength(1))
  const rows = [...start, ...review('one')]
  show(rows)
  show(structuredClone(rows))
  show(rows, 'idle')
  show([...rows, ...review('during-final-write', 'supported')], 'idle')
  expect(writes()).toHaveLength(1)
  resume()
  await saved(4)
  show([...rows, ...review('late', 'supported')])
  await Promise.resolve()
  expect(writes()).toHaveLength(4)
})

it('continues through a foreground idle interval while the owning CLI still has a pending job', async () => {
  const { writes, saved } = watch()
  await saved(2)
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), messages: start, cliRunState: 'running' } } })
  const rows = [...start, ...review('background-review')]
  useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), messages: rows, cliRunState: 'idle' } } })
  await saved(4)
  show([...rows, ...review('late', 'supported')])
  expect(writes()).toHaveLength(4)
})

it.each(['disable', 'stop', 'next turn', 'removed session'])('does not issue a queued write after %s', async scenario => {
  let resume!: () => void
  const lock = new Promise<void>(resolve => { resume = resolve })
  const { writes, update, client } = watch([...start, ...review('r')], () => lock)
  await waitFor(() => expect(writes()).toHaveLength(1))
  if (scenario === 'disable') lifetime.abort()
  if (scenario === 'stop') show(start, 'idle', true)
  if (scenario === 'next turn') show([...start, { ...human, id: 'next' }])
  if (scenario === 'removed session') useChatStore.setState({ sessions: {} })
  const calls = update.mock.calls.length
  resume()
  await client.tree.mock.results[0]!.value
  await Promise.resolve()
  expect(writes()).toHaveLength(1)
  expect(update).toHaveBeenCalledTimes(calls)
})

it('does not retry an unconfirmed write or rebind the workspace', async () => {
  const { client, saved, update, connect } = watch()
  await saved(2)
  client.tree.mockRejectedValueOnce(new Error('response lost'))
  const rows = [...start, ...review('r')]
  show(rows)
  await waitFor(() => expect(update.mock.calls.at(-1)?.[0]).toEqual({ recording: false, error: 'research.brainstorm.failed' }))
  show(structuredClone(rows))
  expect(connect).toHaveBeenCalledOnce()
  expect(client.tree).toHaveBeenCalledTimes(3)
})

it('stops when a replacement transcript changes the original plan despite reusing the turn ID', async () => {
  const { client, saved, update } = watch()
  await saved(2)
  show([...plan([...goals].reverse()), ...review('other')])
  expect(update.mock.calls.at(-1)?.[0]).toEqual({ recording: false, error: 'research.brainstorm.changed' })
  expect(client.tree).toHaveBeenCalledTimes(2)
})

it.each(['revision', 'status', 'parent'])('rejects a conflicting %s in the tree reply before issuing its next write', async problem => {
  const { client, saved, update, nodes } = watch()
  await saved(2)
  client.tree.mockImplementationOnce(async (id, command) => ({
    id, question: goals[0]!.question, revision: problem === 'revision' ? 5 : 4,
    nodes: [...nodes(), {
      id: 'foreign', kind: command.kind, text: command.text,
      parentId: problem === 'parent' ? 'root' : command.nodeId,
      status: problem === 'status' ? 'supported' : 'unverified',
    }],
  }))
  show([...start, ...review('r')])
  await waitFor(() => expect(update.mock.calls.at(-1)?.[0]).toMatchObject({ recording: false, error: expect.any(String) }))
  expect(client.tree).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(update.mock.calls)).not.toContain('foreign')
})

it('bounds repeated checks without losing the first contrary result', async () => {
  const rows = [...start]
  for (let i = 0; i < 16; i++) rows.push(...review('r' + i, i % 2 ? 'inconclusive' : 'supported'))
  rows.push(...review('contrary'))
  const { nodes, saved } = watch(rows)
  await saved(12)
  expect(nodes().at(-1)).toMatchObject({ kind: 'counterexample', parentId: 'n1' })
})
