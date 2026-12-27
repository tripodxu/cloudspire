import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as history from '../../services/boundedSessionHistory.js'
import { handleApiRequest } from '../../router.js'
import { withInsights } from '../../services/research/insights/access.js'
import { researchLifecycle } from '../../services/research/lifecycle.js'
import { sampleSession, scanBudget } from '../../services/research/insights/sample.js'
import { readStats } from '../../services/research/insights/stats.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'

const original = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLOUDSPIRE_LOCAL_ACCESS_TOKEN: process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN,
  CLOUDSPIRE_TRACE_API_CALLS: process.env.CLOUDSPIRE_TRACE_API_CALLS, CLOUDSPIRE_TRACE_DIR: process.env.CLOUDSPIRE_TRACE_DIR }
const local: ApiRequestContext = { requestKind: 'local-trusted', localRenderer: true }
const token = 'fixture-local'
let root: string
let id: string
let path: string
let selection: string
let events: string
const time = '2026-03-08T07:59:00.000Z'
const usage = { input_tokens: 12, output_tokens: 6, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 }
const reply = (index: number) => ({
  type: 'assistant', requestId: 'req-' + index, uuid: 'a' + index, timestamp: time, cwd: root,
  message: { id: 'msg-' + index, role: 'assistant', model: 'claude-sonnet-4', content: [{ type: 'text', text: 'reply ' + index }], usage },
})
const lines = (rows: unknown[]) => rows.map(item => JSON.stringify(item)).join('\n') + '\n'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'insights-'))
  process.env.CLAUDE_CONFIG_DIR = root
  process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN = token
  process.env.CLOUDSPIRE_TRACE_API_CALLS = '0'
  delete process.env.CLOUDSPIRE_TRACE_DIR
  id = randomUUID()
  selection = '/api/research/selection/' + id
  events = '/api/research/insights/' + id + '/events'
  const project = join(root, 'projects', 'project')
  await mkdir(project, { recursive: true })
  path = join(project, id + '.jsonl')
  await writeFile(path, lines([reply(1)]))
})

afterEach(async () => {
  researchLifecycle.revoke?.(id)
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(root, { recursive: true, force: true })
})

function request(pathname: string, body?: unknown, credential = token) {
  return new Request(new URL(pathname, 'http://127.0.0.1'), {
    method: body ? 'PATCH' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { origin: 'file://', authorization: 'Bearer ' + credential, 'content-type': 'application/json', 'sec-fetch-mode': 'cors' },
  })
}
function api(pathname: string, body?: unknown, context = local, credential = token) {
  const req = request(pathname, body, credential)
  return handleApiRequest(req, new URL(req.url), context)
}
async function enable() {
  const state = await (await api(selection)).json()
  expect(state.selection).toMatchObject({ version: 1, memory: 'standard', insights: false })
  const intent = { module: 'insights', value: true, requestId: randomUUID(), expectedRevision: state.revision }
  const result = await (await api(selection, intent)).json()
  expect(result.selection).toEqual({ ...state.selection, insights: true })
  return { intent, revision: result.moduleRevisions.insights as string, selectionRevision: result.revision as string }
}

test('route rejects missing trust and malformed intents, compare-and-swap is idempotent and private', async () => {
  for (const context of [{}, { requestKind: 'remote-desktop' }, { requestKind: 'h5-browser' }, { requestKind: 'internal-sdk' }] as ApiRequestContext[]) {
    expect((await api(selection, undefined, context)).status).toBe(403)
  }
  expect((await api(selection, undefined, local, 'wrong')).status).toBe(403)
  const nonRenderer = request(selection)
  nonRenderer.headers.delete('sec-fetch-mode')
  expect((await handleApiRequest(nonRenderer, new URL(nonRenderer.url), local)).status).toBe(403)
  nonRenderer.headers.set('sec-fetch-mode', 'navigate')
  expect((await handleApiRequest(nonRenderer, new URL(nonRenderer.url), local)).status).toBe(403)
  expect((await api(events + '?revision=unknown')).status).toBe(403)
  expect((await api(selection, { module: 'memory', value: 'billion-context' })).status).toBe(400)
  const { intent, revision, selectionRevision } = await enable()
  expect((await (await api(selection, intent)).json()).revision).toBe(selectionRevision)
  expect((await api(selection, { ...intent, value: false })).status).toBe(409)
  expect((await api(selection, { ...intent, requestId: randomUUID() })).status).toBe(409)
  const wrongType = request(selection, intent)
  wrongType.headers.set('content-type', 'text/plain')
  expect((await handleApiRequest(wrongType, new URL(wrongType.url), local)).status).toBe(400)
  expect((await api('/api/research/unknown')).status).toBe(404)
  expect((await api(events + '/extra')).status).toBe(404)
  for (const suffix of ['&limit=101', '&view=snapshot&cursor=old', '&view=agents&cursor=next', '&view=trace&agentId=child']) {
    expect((await api(events + '?revision=' + revision + suffix)).status).toBe(400)
  }
  expect((await api(selection, { ...intent, padding: '测'.repeat(800) })).status).toBe(413)
  expect((await api(events + '?revision=' + revision + '&limit=1&limit=4')).status).toBe(400)
  expect((await api(events + '?revision=' + revision + '&view=trace')).status).toBe(200)
  expect((await api('/api/research/insights/stats?sessionId=' + id + '&revision=' + revision)).status).toBe(400)
  expect((await api('/api/research/insights/stats?scope=recent&timeZone=UTC&sessionId=' + id + '&revision=' + revision)).status).toBe(503)
  expect(await readdir(root)).toEqual(['projects'])
})

test('an opt-in trace page uses only the existing file without enabling capture or returning bodies', async () => {
  const { revision } = await enable()
  const route = events + '?revision=' + revision + '&view=trace'
  const trace = async () => (await api(route)).json()
  expect(await trace()).toMatchObject({ trace: 'disabled', events: [] })
  process.env.CLOUDSPIRE_TRACE_API_CALLS = '1'
  expect(await trace()).toMatchObject({ trace: 'missing', events: [] })
  const dir = join(root, 'cloudspire', 'traces')
  await mkdir(dir, { recursive: true })
  const file = join(dir, id + '.jsonl')
  const call = {
    sessionId: id, id: 'call', startedAt: time, source: 'proxy', status: 'ok', model: 'claude-sonnet-4',
    request: { body: { preview: 'private', bytes: 7 }, headers: { Authorization: 'private' } },
    response: { body: { preview: JSON.stringify({ usage, content: 'private' }) }, headers: { 'request-id': 'req-1' } },
  }
  const body = lines([{ type: 'call', record: call }, { type: 'call', record: { ...call, status: 'pending' } },
    { type: 'call', record: { ...call, sessionId: randomUUID(), id: 'inaccessible' } }])
  await writeFile(file, body)
  const page = await trace()
  expect(page.trace).toBe('available')
  expect(page.events).toMatchObject([{ requestId: 'req-1', trace: { bytes: 7, status: 'ok' },
    usage: { input: 12, output: 6, read: 5, write: 3 } }])
  expect(JSON.stringify(page)).not.toContain('private')
  process.env.CLOUDSPIRE_TRACE_API_CALLS = '0'
  expect(await trace()).toMatchObject({ trace: 'disabled', events: [] })
  expect(await readFile(file, 'utf8')).toBe(body)
  expect(await readdir(dir)).toEqual([id + '.jsonl'])
})

test('revoking the choice aborts work, revoked credentials discard late data', async () => {
  const { revision, selectionRevision } = await enable()
  const req = request(events)
  await expect(withInsights(req, id, revision, async () => {
    process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN = 'rotated'
    return 'private'
  })).rejects.toMatchObject({ statusCode: 403 })
  process.env.CLOUDSPIRE_LOCAL_ACCESS_TOKEN = token
  await expect(withInsights(req, id, revision, async read => {
    const off = await api(selection, { module: 'insights', value: false, expectedRevision: selectionRevision, requestId: randomUUID() })
    expect(off.status).toBe(200)
    expect(read.signal.aborted).toBe(true)
    return 'late'
  })).rejects.toMatchObject({ name: 'AbortError' })
  expect((await api(events + '?revision=' + revision)).status).toBe(403)
})

test('bounded tail and older requests use real trajectory locators, reject a rewritten history and do not change the file', async () => {
  const content = lines(Array.from({ length: 250 }, (_, i) => reply(i)))
  await writeFile(path, content)
  const { revision, selectionRevision } = await enable()
  const url = events + '?revision=' + revision + '&limit=100'
  const response = await api(url)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const page = await response.json()
  expect(page.events).toHaveLength(100)
  for (const [i, row] of page.events.entries()) {
    const detail = await api('/api/sessions/' + id + '/trajectory/rows/' + encodeURIComponent(row.rowId) + '?loc=' + row.loc[0].join('-'))
    expect((await detail.json()).entries[0]).toMatchObject({
      uuid: 'a' + (150 + i), requestId: row.requestId, message: { content: [{ text: 'reply ' + (150 + i) }] },
    })
  }
  const snapshot = async () => (await api(url + '&view=snapshot')).json()
  expect(page.sourceRevision).toMatch(/^[a-f0-9]{64}$/)
  expect(await snapshot()).toEqual({ version: 1, sessionId: id, revision, sourceRevision: page.sourceRevision })
  const next = url + '&cursor=' + page.cursor
  expect((await api(next.replace('limit=100', 'limit=99'))).status).toBe(409)
  expect((await api(next + '&view=trace')).status).toBe(409)
  expect((await api(url + '&cursor=foreign')).status).toBe(409)
  expect((await (await api(next)).json()).events[0].requestId).toBe('req-50')
  expect(await readFile(path, 'utf8')).toBe(content)
  // Even the same row ID and byte ranges can refer to rewritten content.
  await writeFile(path, content.replace('reply 150', 'other 150'))
  await utimes(path, new Date(time), new Date('2024-12-01T00:00:00Z'))
  expect((await snapshot()).sourceRevision).not.toBe(page.sourceRevision)
  await writeFile(path, lines([reply(10)]))
  expect((await api(next)).status).toBe(409)
  const off = await api(selection, { module: 'insights', value: false, expectedRevision: selectionRevision, requestId: randomUUID() })
  expect(off.status).toBe(200)
  const again = await enable()
  expect((await api(next.replace(revision, again.revision))).status).toBe(409)
})

test('only structured launches create dependencies. Tool bytes are UTF-8 and subagent cost stays separate', async () => {
  const launch = { ...reply(1), message: { ...reply(1).message, content: [
    { type: 'tool_use', id: 'launch', name: 'Agent', input: { task: '测试' } },
  ] } }
  const result = { type: 'user', uuid: 'result', timestamp: time, durationMs: 90,
    toolUseResult: { status: 'completed', agentId: 'child' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'launch', content: '回复' }] } }
  const synthetic = { ...reply(99), message: { ...reply(99).message, model: '<synthetic>' } }
  await writeFile(path, lines([launch, result, synthetic]))
  const dir = join(root, 'projects', 'project', id, 'subagents')
  await mkdir(dir, { recursive: true })
  for (const name of ['child', 'other']) {
    await writeFile(join(dir, 'agent-' + name + '.jsonl'), lines([
      { ...launch, isSidechain: true }, { ...result, isSidechain: true },
      { ...reply(name === 'child' ? 2 : 3), isSidechain: true },
    ]))
    await writeFile(join(dir, 'agent-' + name + '.meta.json'), JSON.stringify({ agentType: 'Explore', toolUseId: name === 'child' ? 'launch' : 'unmatched' }))
  }
  const { revision } = await enable()
  const page = await (await api(events + '?revision=' + revision + '&view=agents')).json()
  expect(page.agents).toContainEqual(expect.objectContaining({ id: 'child', owner: 'main', state: 'completed', resultBytes: 6, durationMs: 90 }))
  expect(page.agents).toContainEqual(expect.objectContaining({ id: 'other', owner: null }))
  expect(page.agents[0].totals.tokens).toBe(26)
  const child = await (await api(events + '?revision=' + revision + '&agentId=child')).json()
  expect(child.events[0].requestId).toBe('req-2')
  expect(child.events).toHaveLength(1)
  expect(page.agents[0].totals.requests).toBe(1)
  expect(page.agents[1].totals.tokens).toBe(26)
  expect(page.agents[1].tools).toBe(0)
  const session = { transcriptPath: path, id, title: 'Session', workDir: 'example', projectPath: 'project',
    createdAt: time, modifiedAt: time, messageCount: 3 }
  const stats = await readStats({ sessionId: id, revision, path, signal: new AbortController().signal }, 'UTC',
    { getMode: () => 'on', isSessionScopeReady: () => true, listSessions: () => ({ sessions: [session], total: 1 }) }, new Date(time))
  expect(stats.periods[0]).toMatchObject({ tokens: 78, requests: 3, prompt: 60, cacheRead: 15 })
  expect(stats.days[0]?.toolCallCount).toBe(1)
})

test('a replay is counted once but reusing a launch or result id does not establish an edge', async () => {
  const dir = join(root, 'projects', 'project', id, 'subagents')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'agent-child.jsonl'), lines([{ ...reply(3), isSidechain: true }]))
  await writeFile(join(dir, 'agent-child.meta.json'), JSON.stringify({ toolUseId: 'one' }))
  const launch = (n: number) => ({
    ...reply(n), message: { ...reply(n).message, content: [
      { type: 'tool_use', id: 'one', name: 'Agent', input: { task: 'read' } },
    ] },
  })
  const result = { type: 'user', uuid: 'answered', timestamp: time, toolUseResult: { status: 'failed' },
    message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'one', content: 'ok' },
      { type: 'tool_result', tool_use_id: 'two', content: 'unrelated' },
    ] } }
  const { revision } = await enable()
  const list = async (rows: object[]) => {
    await writeFile(path, lines(rows))
    return (await api(events + '?revision=' + revision + '&view=agents')).json()
  }
  const replay = await list([result, launch(1), { ...launch(1), uuid: 'other-block' }])
  expect(replay.agents).toMatchObject([
    { id: 'main', tools: 1, totals: { requests: 1 } },
    { id: 'child', owner: 'main', state: 'unknown', resultBytes: 2 },
  ])
  const reused = await list([launch(1), launch(2), result])
  expect(reused.incomplete).toBe(true)
  expect(reused.agents[0]).toMatchObject({ tools: 2, totals: { requests: 2 } })
  expect(reused.agents[1].owner).toBeNull()
  const conflicting = await list([launch(1), result, { ...result, uuid: 'again' }])
  expect(conflicting.incomplete).toBe(true)
  expect(conflicting.agents[1].owner).toBeNull()
})

test('nested delegation uses the exact owner, skips inherited prefixes and rejects ambiguous launches', async () => {
  const dir = join(root, 'projects', 'project', id, 'subagents')
  await mkdir(dir, { recursive: true })
  const launch = (n: number, key: string) => ({
    ...reply(n), message: { ...reply(n).message, content: [
      { type: 'tool_use', id: key, name: 'Task', input: { task: key } },
    ] },
  })
  const parent = launch(1, 'start')
  const child = launch(2, 'read')
  await writeFile(path, lines([parent]))
  const agent = async (name: string, metadata: object, rows: object[]) => {
    await writeFile(join(dir, 'agent-' + name + '.jsonl'), lines(rows.map(row => ({ ...row, isSidechain: true }))))
    await writeFile(join(dir, 'agent-' + name + '.meta.json'), JSON.stringify(metadata))
  }
  await agent('worker', { toolUseId: 'start' }, [parent, child])
  await agent('reader', { toolUseId: 'read', ownerAgentId: 'worker' }, [parent, child, reply(3)])
  const { revision } = await enable()
  const url = events + '?revision=' + revision
  const list = async () => (await api(url + '&view=agents')).json()
  const family = await list()
  expect(family.agents).toMatchObject([
    { id: 'main', tools: 1, totals: { requests: 1, tokens: 26 } },
    { id: 'worker', owner: 'main', tools: 1, totals: { requests: 1, tokens: 26 } },
    { id: 'reader', owner: 'worker', toolId: 'read', totals: { requests: 1, tokens: 26 } },
  ])
  const leaf = await (await api(url + '&agentId=reader')).json()
  expect(leaf.events).toMatchObject([{ requestId: 'req-3' }])
  const source = await (await api(url + '&view=snapshot&agentId=reader')).json()
  expect(source.sourceRevision).toBe(leaf.sourceRevision)
  expect(source.sourceRevision).not.toBe((await (await api(url + '&view=snapshot')).json()).sourceRevision)
  const first = leaf.events[0]
  const detail = await api('/api/sessions/' + id + '/trajectory/rows/' + encodeURIComponent(first.rowId) +
    '?agentId=reader&loc=' + first.loc[0].join('-'))
  expect((await detail.json()).entries[0].uuid).toBe('a3')
  await agent('second', { toolUseId: 'read', ownerAgentId: 'worker' }, [reply(4)])
  const ambiguous = await list()
  expect(ambiguous.incomplete).toBe(true)
  for (const candidate of ambiguous.agents.slice(2)) expect(candidate.owner).toBeNull()
})

test('bounds family enumeration and row scans and keeps a missing session out of local totals', async () => {
  const { revision } = await enable()
  const read = { sessionId: id, revision, path, signal: new AbortController().signal }
  await writeFile(path, lines([reply(0), reply(1), reply(2)]))
  const sample = await sampleSession(read, { ...scanBudget(), rows: 1 })
  expect(sample.incomplete).toBe(true)
  expect(sample.totals).toMatchObject({ requests: 1, tokens: 26 })
  const missing = randomUUID()
  const session = { transcriptPath: path, id, title: 'Available', workDir: 'example', projectPath: 'project',
    createdAt: time, modifiedAt: time, messageCount: 3 }
  const sessions = [session, session, { ...session, id: missing, transcriptPath: path.replace(id, missing), title: 'Gone' }]
  const stats = await readStats(read, 'UTC', {
    getMode: () => 'on', isSessionScopeReady: () => true, listSessions: () => ({ sessions, total: sessions.length }),
  }, new Date(time))
  expect(stats.incomplete).toBe(true)
  expect(stats.sessions.map(row => row.name)).toEqual(['Available'])
  expect(stats.periods[0]).toMatchObject({ requests: 3, tokens: 78 })
  const dir = join(root, 'projects', 'project', id, 'subagents')
  await mkdir(dir, { recursive: true })
  await Promise.all(Array.from({ length: 33 }, (_, i) => writeFile(join(dir, 'agent-' + i + '.jsonl'),
    lines([{ ...reply(10 + i), isSidechain: true }]))))
  const family = await (await api(events + '?revision=' + revision + '&view=agents')).json()
  expect(family.incomplete).toBe(true)
  expect(family.agents).toHaveLength(33)
  expect(family.agents.slice(1).every((row: { owner: string | null }) => row.owner === null)).toBe(true)
  const child = await (await api(events + '?revision=' + revision + '&agentId=0')).json()
  expect(child.incomplete).toBe(true)
  expect(child.events).toHaveLength(1)
})

test('uses local calendar cutoffs across DST and month changes without leaking buckets between families', async () => {
  const now = new Date('2026-03-09T07:01:00Z') // 00:01 in Los Angeles after the spring transition
  const times = [
    '2026-03-09T07:00:00Z', '2026-03-09T06:59:00Z', // adjacent local dates
    '2026-03-03T08:00:00Z', '2026-03-03T07:59:00Z', // ages 6, 7
    '2026-02-08T08:00:00Z', '2026-02-08T07:59:00Z', // ages 29, 30
    '2025-03-09T08:00:00Z', '2025-03-09T07:59:00Z', // ages 365, 366
    '2026-03-10T07:00:00Z', 'missing',
  ]
  const sessions = [id, randomUUID()].map(sid => ({
    id: sid, projectPath: 'project', transcriptPath: join(root, 'projects', 'project', sid + '.jsonl'),
    createdAt: time, modifiedAt: time, title: sid, workDir: 'example', messageCount: times.length,
  }))
  const content = lines(times.map((timestamp, i) => ({ ...reply(i), timestamp })))
  for (const session of sessions) await writeFile(session.transcriptPath, content)
  const result = await readStats({ sessionId: id, revision: 'rev', path, signal: new AbortController().signal },
    'America/Los_Angeles', { getMode: () => 'on', isSessionScopeReady: () => true,
      listSessions: () => ({ sessions, total: sessions.length }) }, now)
  expect(result.periods.map(total => total.requests)).toEqual([2, 6, 10])
  expect(result.periods.map(total => total.tokens)).toEqual([52, 156, 260])
  expect(result.days.map(day => day.date)).toEqual([
    '2025-03-09', '2026-02-07', '2026-02-08', '2026-03-02', '2026-03-03', '2026-03-08', '2026-03-09',
  ])
  expect(result.days.every(day => day.sessionCount === 2 && day.messageCount === 2)).toBe(true)
  expect(result.incomplete).toBe(true)
})

test('100 sessions × 100 requests: local calendar boundary, retries, replays, missing usage, pricing and savings', async () => {
  const read = { sessionId: id, revision: 'r', path, signal: new AbortController().signal }
  const sessions = Array.from({ length: 100 }, (_, i) => {
    const sid = randomUUID()
    return { transcriptPath: join(root, 'projects', 'project', sid + '.jsonl'), id: sid, title: 'Session ' + i, workDir: 'example',
      createdAt: time, modifiedAt: time, messageCount: 100, projectPath: 'project' }
  })
  const entries = Array.from({ length: 100 }, (_, i) => reply(i)).reverse()
  const content = lines([...entries, reply(1), { ...reply(1), message: { ...reply(1).message, usage: { output_tokens: 1 } } },
    { ...reply(101), message: { id: 'unknown' } },
    { type: 'system', subtype: 'microcompact_boundary', uuid: 'm', timestamp: time, microcompactMetadata: { preTokens: 140, tokensSaved: 30 } }])
  await Promise.all(sessions.map(row => writeFile(row.transcriptPath, content)))
  const index = { getMode: () => 'on' as const, isSessionScopeReady: () => true, listSessions: () => ({ sessions, total: 100 }) }
  const now = new Date('2026-03-08T10:00:00Z')
  const stats = await readStats(read, 'America/Los_Angeles', index, now)
  expect(stats.days[0]?.date).toBe('2026-03-07')
  expect(stats.periods[0].tokens).toBeNull()
  expect(stats.periods[1]).toMatchObject({ requests: 10100, measured: 10000, priced: 10000, tokens: 260000, prompt: 200000, cacheRead: 50000, saved: 3000 })
  expect(stats.projects[0]?.tokens).toBe(260000)
  expect(stats.periods[1].breakdown).toEqual({ input: 120000, output: 60000, read: 50000, write: 30000 })
  expect(stats.sessions).toHaveLength(100)
  expect(stats.incomplete).toBe(true)
  const east = await readStats(read, 'Asia/Shanghai', index, now)
  expect(east.periods[0]).toEqual(stats.periods[1])
  expect(east.days[0]?.date).toBe('2026-03-08')
  await expect(readStats(read, 'invalid', index)).rejects.toMatchObject({ statusCode: 400 })
}, 20_000)

test('advisors have their own model, repeated blocks do not reopen the latest Agent or count a message twice', async () => {
  const read = { sessionId: id, revision: 'r', path, signal: new AbortController().signal }
  const parent = reply(1)
  const first = { ...parent, message: { ...parent.message, stop_reason: null, usage: { ...usage, output_tokens: 1 } } }
  const advisor = { type: 'advisor_message', model: 'claude-opus-4-8', ...usage }
  const final = { ...reply(2), message: { ...reply(2).message, stop_reason: 'end_turn', usage: {
    ...usage, iterations: [{ type: 'message', input_tokens: 99999 }, advisor, { ...advisor, cache_read_input_tokens: undefined }],
  } } }
  await writeFile(path, lines([first, final, { ...final, uuid: 'replay' }, first]))
  const sample = await sampleSession(read, scanBudget())
  expect(sample.lastStop).toBe('end_turn')
  expect(sample.totals).toMatchObject({ requests: 4, advisors: 2, measured: 2, priced: 2, tokens: 52, cacheRead: 15, prompt: 60 })
  const sessions = [{ transcriptPath: path, id, title: 'One', workDir: 'example', projectPath: 'project',
    createdAt: time, modifiedAt: time, messageCount: 2 }]
  const stats = await readStats(read, 'UTC', {
    getMode: () => 'on', isSessionScopeReady: () => true, listSessions: () => ({ sessions, total: 1 }),
  }, new Date(time))
  expect(stats.models.find(model => model.id === 'claude-opus-4-8')).toMatchObject({ requests: 2, measured: 1, tokens: 26 })
  expect(stats.periods[0]).toEqual(sample.totals)
  expect(stats.days[0]?.messageCount).toBe(2)
  expect(stats.incomplete).toBe(true)
})

test('dashboard rechecks visibility, file versions, new child directories and revocation before reuse', async () => {
  const grant = new AbortController()
  const read = { sessionId: id, revision: 'v1', path, signal: new AbortController().signal, grant: grant.signal }
  const second = randomUUID()
  const p = path.replace(id, second)
  const first = reply(1)
  await writeFile(p, lines([reply(2)]))
  const sessions = [id, second].map((sid, i) => ({ id: sid, transcriptPath: i ? p : path, title: 'Name ' + i,
    workDir: 'test', projectPath: 'project', createdAt: time, modifiedAt: time, messageCount: 1 }))
  let ready = true
  const index = { getMode: () => 'on' as const, isSessionScopeReady: () => ready,
    listSessions: () => ({ sessions, total: sessions.length }) }
  const load = (zone = 'UTC', now = new Date(time)) => readStats(read, zone, index, now)
  const scans = spyOn(history, 'streamBoundedHistory')
  try {
    const start = await load()
    expect(start.periods[0]?.tokens).toBe(52)
    expect(scans).toHaveBeenCalledTimes(2)
    expect(await load()).toEqual(start)
    expect(scans).toHaveBeenCalledTimes(2)
    sessions[0]!.title = 'Renamed'
    // A title change is visible without parsing any messages. Even
    // equal-length replacements must invalidate just their own source.
    await writeFile(path, lines([{ ...first, message: { ...first.message, usage: { ...usage, input_tokens: 15 } } }]))
    expect((await load()).sessions[0]).toMatchObject({ name: 'Renamed', tokens: 29 })
    expect(scans).toHaveBeenCalledTimes(3)
    await writeFile(path, lines([reply(1), reply(3)]))
    expect((await load()).periods[0]?.tokens).toBe(78)
    expect(scans).toHaveBeenCalledTimes(4)
    const dir = join(root, 'projects', 'project', id, 'subagents')
    await mkdir(dir, { recursive: true })
    const child = join(dir, 'agent-child.jsonl')
    await writeFile(child, lines([{ ...reply(4), agentId: 'child', isSidechain: true }]))
    expect((await load()).periods[0]?.tokens).toBe(104)
    await writeFile(child, lines([]))
    expect((await load()).periods[0]?.tokens).toBe(78)
    await rm(p)
    expect((await load()).periods[0]?.tokens).toBe(52)
    ready = false
    await expect(load()).rejects.toMatchObject({ statusCode: 503 })
    ready = true
    const restored = await load('America/Los_Angeles', new Date('2026-03-08T10:00:00Z'))
    expect(restored.days[0]?.date).toBe('2026-03-07')
    expect(restored.periods[0]?.tokens).toBeNull()
    const count = scans.mock.calls.length
    grant.abort()
    await expect(load()).rejects.toThrow()
    expect(scans).toHaveBeenCalledTimes(count)
  } finally {
    grant.abort()
    scans.mockRestore()
  }
})

test('dashboard computes local days again across midnight and never shares aggregates with a new grant', async () => {
  const sessions = [{ transcriptPath: path, id, title: 'One', workDir: 'sample', projectPath: 'project',
    createdAt: time, modifiedAt: time, messageCount: 1 }]
  const index = { getMode: () => 'on' as const, isSessionScopeReady: () => true, listSessions: () => ({ sessions, total: 1 }) }
  const base = { sessionId: id, revision: 'v', path, signal: new AbortController().signal }
  const grant = new AbortController()
  const next = new AbortController()
  const scans = spyOn(history, 'streamBoundedHistory')
  try {
    const read = { ...base, grant: grant.signal }
    const today = new Date(time)
    const tomorrow = new Date(+today + 86_400_000)
    expect((await readStats(read, 'UTC', index, today)).periods[0]?.tokens).toBe(26)
    const later = await readStats(read, 'UTC', index, tomorrow)
    expect(later.periods[0]?.tokens).toBeNull()
    expect(later.periods[1]?.tokens).toBe(26)
    const reads = scans.mock.calls.length
    await readStats({ ...base, grant: next.signal }, 'UTC', index, tomorrow)
    expect(scans).toHaveBeenCalledTimes(reads + 1)
    const cancel = new AbortController()
    cancel.abort()
    await expect(readStats({ ...read, signal: cancel.signal }, 'UTC', index, tomorrow)).rejects.toThrow()
  } finally {
    scans.mockRestore()
    grant.abort()
    next.abort()
  }
})

test.each(['main', 'owner', 'metadata'])('a changed %s invalidates child timeline continuations and original reads', async change => {
  const dir = join(root, 'projects', 'project', id, 'subagents')
  await mkdir(dir, { recursive: true })
  const worker = join(dir, 'agent-worker.jsonl')
  const meta = join(dir, 'agent-reader.meta.json')
  await writeFile(path, lines([reply(1)]))
  await writeFile(worker, lines([{ ...reply(2), isSidechain: true }]))
  await writeFile(join(dir, 'agent-worker.meta.json'), JSON.stringify({ toolUseId: 'start' }))
  await writeFile(join(dir, 'agent-reader.jsonl'), lines([1, 2, 3, 4, 5].map(n => ({ ...reply(n), isSidechain: true }))))
  await writeFile(meta, JSON.stringify({ ownerAgentId: 'worker', toolUseId: 'read' }))
  const { revision } = await enable()
  const url = events + '?revision=' + revision + '&agentId=reader&limit=1'
  const page = await (await api(url)).json()
  const snapshot = async () => (await (await api(url + '&view=snapshot')).json()).sourceRevision
  expect(page.cursor).toBeTruthy()
  expect(await snapshot()).toBe(page.sourceRevision)
  if (change === 'main') await writeFile(path, lines([reply(3)]))
  else if (change === 'owner') await writeFile(worker, lines([{ ...reply(3), isSidechain: true }]))
  else await writeFile(meta, JSON.stringify({ toolUseId: 'read' }))
  expect(await snapshot()).not.toBe(page.sourceRevision)
  expect((await api(url + '&cursor=' + page.cursor)).status).toBe(409)
})

test('a same-size edit with the original mtime cannot reuse a stale row or a continuation', async () => {
  const content = lines([reply(1), reply(2), reply(3)])
  const stamp = new Date(time)
  await writeFile(path, content)
  await utimes(path, stamp, stamp)
  const { revision } = await enable()
  const url = events + '?revision=' + revision + '&limit=1'
  const page = await (await api(url)).json()
  expect(page.cursor).toBeTruthy()
  await writeFile(path, content.replaceAll('reply ', 'other '))
  await utimes(path, stamp, stamp)
  const current = await (await api(url + '&view=snapshot')).json()
  expect(current.sourceRevision).not.toBe(page.sourceRevision)
  expect((await api(url + '&cursor=' + page.cursor)).status).toBe(409)
})

test('tool totals need both sizes for every call. A missing result is not a zero-byte result', async () => {
  const { revision } = await enable()
  const first = reply(1)
  const pair = [
    { ...first, message: { ...first.message, content: [{ type: 'tool_use', name: 'Read', id: 'one', input: {} }] } },
    { type: 'user', uuid: 'result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'one', content: '' }] } },
  ]
  const report = async (n: number) => {
    await writeFile(path, lines(pair.slice(0, n)))
    const page = await (await api(events + '?revision=' + revision + '&view=agents')).json()
    return page.agents[0]
  }
  expect(await report(1)).toMatchObject({ tools: 1, toolBytes: null })
  expect(await report(2)).toMatchObject({ tools: 1, toolBytes: 2 })
})

test('cost ties remain stable across daily groupings and a warmed read does not accumulate duplicate abort listeners', async () => {
  const grant = new AbortController()
  const read = { sessionId: id, revision: 'rev', path, signal: new AbortController().signal, grant: grant.signal }
  const ids = ['10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002']
  const sessions = ids.map(sid => ({ id: sid, transcriptPath: path.replace(id, sid), title: sid,
    workDir: 'test', projectPath: 'project', createdAt: time, modifiedAt: time, messageCount: 6 }))
  for (const [i, session] of sessions.entries()) {
    await writeFile(session.transcriptPath, lines(Array.from({ length: 6 }, (_, n) => ({
      ...reply(n), timestamp: i && n >= 3 ? '2026-03-07T12:00:00Z' : time,
    }))))
  }
  const index = { getMode: () => 'on' as const, isSessionScopeReady: () => true,
    listSessions: () => ({ sessions: [...sessions].reverse(), total: sessions.length }) }
  const add = spyOn(grant.signal, 'addEventListener')
  const remove = spyOn(grant.signal, 'removeEventListener')
  try {
    for (let i = 0; i < 8; i++) {
      const result = await readStats(read, 'UTC', index, new Date(time))
      expect(result.sessions.map(session => session.id)).toEqual(ids)
      expect(result.periods[1]).toMatchObject({ tokens: 312, requests: 12, measured: 12, priced: 12 })
      expect(result.sessions[0]!.cost).toBeCloseTo(0.0008325, 12)
    }
    expect(add.mock.calls.length - remove.mock.calls.length).toBe(1)
    grant.abort()
    expect(add.mock.calls.length).toBe(remove.mock.calls.length)
  } finally {
    grant.abort()
    add.mockRestore()
    remove.mockRestore()
  }
})
