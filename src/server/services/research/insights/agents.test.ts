import { afterEach, beforeEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentDirectory, readAgents } from './agents.js'
import type { SessionRead } from './timeline.js'

const saved = process.env.CLAUDE_CONFIG_DIR
let root: string
let read: SessionRead

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'insights-tree-'))
  process.env.CLAUDE_CONFIG_DIR = root
  const sessionId = randomUUID()
  read = {
    sessionId, revision: 'fixture', signal: new AbortController().signal,
    path: join(root, 'projects', 'sample', sessionId + '.jsonl'),
  }
  await mkdir(agentDirectory(read), { recursive: true })
})

afterEach(async () => {
  if (saved == null) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = saved
  await rm(root, { recursive: true, force: true })
})

const lines = (rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const use = (id: string, name = 'Agent') => ({ type: 'tool_use', id, name, input: {} })
const response = (id: string, ...content: object[]) => ({
  type: 'assistant', uuid: id, requestId: 'req-' + id, message: {
    id, role: 'assistant', model: 'claude-sonnet-4', content, stop_reason: content.length ? 'tool_use' : 'end_turn',
    usage: { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
})
const question = { type: 'user', uuid: 'q', message: { role: 'user', content: 'follow up' } }
const failure = {
  type: 'assistant', uuid: 'failure', isApiErrorMessage: true,
  message: { id: 'failed', model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', content: [] },
}
const reply = (id: string, agentId: string) => ({
  type: 'user', uuid: 'result-' + id, toolUseResult: { status: 'completed', agentId },
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
})

async function child(id: string, meta: object, ...records: object[]) {
  const path = join(agentDirectory(read), 'agent-' + id)
  await writeFile(path + '.jsonl', lines(records.map(record => ({ ...record, agentId: id, isSidechain: true }))))
  await writeFile(path + '.meta.json', JSON.stringify(meta))
}

async function report(...records: object[]) {
  await writeFile(read.path, lines(records))
  return readAgents(read)
}

test('family activity uses a shared time axis without counting inherited, replayed or undated messages as new events', async () => {
  const timestamp = '2026-02-14T09:00:00.000Z'
  const launch = { ...response('first', use('start')), timestamp }
  const done = { ...response('answer'), timestamp: '2026-02-14T09:01:00.000Z' }
  await child('worker', { toolUseId: 'start' }, launch, done, done, question)
  const tree = await report(launch, { ...response('unknown'), timestamp: 'invalid' })
  expect(tree.activityRange).toEqual({ start: Date.parse(timestamp), end: Date.parse(done.timestamp) })
  const [main, worker] = tree.agents.map(agent => agent.activity!)
  expect(main!.counts[0]).toBe(1)
  expect(worker!.counts.at(-1)).toBe(1)
  for (const row of [main!, worker!]) {
    expect(row.counts.reduce((sum, count) => sum + count, 0)).toBe(1)
    expect(row.undated).toBe(1)
  }
})

test('ownerless legacy metadata cannot pick a parent by a colliding tool ID', async () => {
  const rootLaunch = response('first', use('start'), use('same'))
  await child('worker', { toolUseId: 'start' }, response('nested', use('same')))
  await child('leaf', { toolUseId: 'same' }, response('answer'))
  const ambiguous = await report(rootLaunch)
  expect(ambiguous.agents.find(node => node.id === 'leaf')).toMatchObject({ owner: null, toolId: null })
  expect(ambiguous.incomplete).toBe(true)

  const explicit = await report(rootLaunch, reply('same', 'leaf'))
  expect(explicit.agents.find(node => node.id === 'leaf')).toMatchObject({ owner: 'main', toolId: 'same' })
  await child('leaf', { ownerAgentId: 'worker', toolUseId: 'same' }, response('answer'))
  const nested = await report(rootLaunch)
  expect(nested.agents.find(node => node.id === 'leaf')).toMatchObject({ owner: 'worker', toolId: 'same' })
})

test('completion and synthetic errors belong to one turn, including replay after recovery', async () => {
  const first = response('first')
  const earlier = [first, question, { ...first, uuid: 'old-block' }]
  expect((await report(...earlier)).agents[0]?.state).toBe('unknown')
  expect((await report(...earlier, failure)).agents[0]).toMatchObject({
    state: 'failed', totals: { requests: 1, tokens: 3 },
  })
  const recovered = await report(...earlier, failure, response('final'), question, failure, first)
  expect(recovered.agents[0]).toMatchObject({ state: 'completed', totals: { requests: 2, tokens: 6 } })
})

test('an earlier successful handoff does not hide a new child turn or its failure', async () => {
  const records = [response('start', use('run')), reply('run', 'child')]
  const result = async (...events: object[]) => {
    await child('child', { toolUseId: 'run' }, response('done'), question, ...events)
    return (await report(...records)).agents[1]
  }
  expect(await result()).toMatchObject({ owner: 'main', state: 'unknown' })
  expect(await result(failure)).toMatchObject({ owner: 'main', state: 'failed', totals: { requests: 1 } })
})

test('malformed tool batches cannot transfer a top-level status to the only readable tool', async () => {
  await child('child', { toolUseId: 'run' }, response('done'))
  const result = reply('run', 'child')
  const batch = {
    ...result, toolUseResult: { status: 'failed' },
    message: { role: 'user', content: [...result.message.content, { type: 'tool_result', content: 'other' }] },
  }
  const tree = await report(response('first', use('run')), batch)
  expect(tree.agents[1]).toMatchObject({ owner: 'main', state: 'completed' })
  expect(tree.incomplete).toBe(true)
})

test('a synthetic tool block or two different calls with a single ID cannot prove a launch', async () => {
  await child('child', { toolUseId: 'run' }, response('done'))
  const synthetic = { ...failure, message: { ...failure.message, content: [use('run')] } }
  expect((await report(synthetic)).agents[1]?.owner).toBeNull()
  const duplicate = await report(response('first', use('run', 'Read'), use('run')))
  expect(duplicate.agents[1]?.owner).toBeNull()
  expect(duplicate.incomplete).toBe(true)
})

test('a launch result applies to the initial child turn but not to a resumed child', async () => {
  const launch = response('start', use('run'))
  const state = async (status: string) => {
    const result = { ...reply('run', 'child'), toolUseResult: { status, agentId: 'child' } }
    return (await report(launch, result)).agents[1]?.state
  }
  await child('child', { toolUseId: 'run' }, question)
  expect(await state('async_launched')).toBe('pending')
  expect(await state('failed')).toBe('failed')
  await child('child', { toolUseId: 'run' }, response('before'), question, response('working', use('file', 'Read')))
  expect(await state('completed')).toBe('unknown')
  await child('child', { toolUseId: 'run' }, response('before'), question, response('after'))
  expect(await state('failed')).toBe('completed')
})

test('two launches sharing a tool ID in one message are ambiguous even with the same tool name', async () => {
  await child('child', { toolUseId: 'run' }, response('done'))
  const launch = (task: string) => ({ ...use('run'), input: { task } })
  const tree = await report(response('start', launch('one'), launch('two')))
  expect(tree.agents[1]?.owner).toBeNull()
  expect(tree.agents[0]?.toolBytes).toBeNull()
  expect(tree.incomplete).toBe(true)
})
