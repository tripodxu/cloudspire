import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CacheSafeParams } from '../../../utils/forkedAgent.js'
import { getEmptyToolPermissionContext } from '../../../Tool.js'
import { MODEL_CONTEXT_WINDOWS_ENV_KEY, MODEL_MAX_OUTPUT_TOKENS_ENV_KEY } from '../../../utils/model/modelContextWindows.js'
import { ContextHistory, excerpt, type HistoryRow } from './history.js'
import { ContextEngine } from './engine.js'
import { ContextLedger } from './ledger.js'
import { ContextTurn, modelBudget, supportedWindow } from './turn.js'

const scopeId = 'scope'
const sessionId = 'session'
const model = 'offline-context-test'
let root: string
let abort: AbortController
let permitted: boolean
let denied: boolean
let history: ContextHistory
let engine: ContextEngine
const previous = new Map<string, string | undefined>()

function row(uuid: string, content: unknown, type = 'user'): HistoryRow {
  return { uuid, type, message: { content } }
}
function cache(messages: HistoryRow[], agentId?: string) {
  return {
    systemPrompt: ['ordinary system'], userContext: {}, systemContext: {}, forkContextMessages: messages,
    toolUseContext: {
      agentId, options: { mainLoopModel: model, tools: [], agentDefinitions: { activeAgents: [] } },
      abortController: new AbortController(),
      getAppState: () => ({ toolPermissionContext: { ...getEmptyToolPermissionContext(),
        alwaysDenyRules: denied ? { userSettings: ['ResearchContext'] } : {} } }),
    },
  } as unknown as CacheSafeParams
}
function env(key: string, value: string) {
  if (!previous.has(key)) previous.set(key, process.env[key])
  process.env[key] = value
}
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'context-turn-')))
  env('HOME', root)
  env('USERPROFILE', root)
  env('CLAUDE_CONFIG_DIR', join(root, '.claude'))
  env('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '4096')
  env(MODEL_MAX_OUTPUT_TOKENS_ENV_KEY, JSON.stringify({ [model]: 4096 }))
  env('DISABLE_AUTO_COMPACT', '0')
  env('DISABLE_COMPACT', '0')
  const { enableConfigs } = await import('../../../utils/config.js')
  enableConfigs()
})
afterAll(async () => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await rm(root, { recursive: true, force: true })
})
let subdir: string
beforeEach(async () => {
  subdir = await mkdtemp(join(root, 'session-'))
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 128_000 }))
  permitted = true
  denied = false
  abort = new AbortController()
  history = new ContextHistory(scopeId, sessionId)
  engine = await ContextEngine.open({
    scopeId, sessionId, signal: abort.signal, history: () => history, valid: async () => permitted,
    budget: () => modelBudget(model), ledger: new ContextLedger(subdir, scopeId, sessionId),
    toolDirectory: join(subdir, 'results'), taskDirectory: join(subdir, 'tasks'),
  })
})
afterEach(async () => { await rm(subdir, { recursive: true, force: true }) })

test('ordinary short request does not acquire an instruction, tool, meter write or a model reservation', async () => {
  const original = [row('u', 'hello'), row('a', 'welcome', 'assistant')]
  const params = cache(original)
  const current = new ContextTurn(engine, false, abort.signal)
  expect(await current.beforeCompact(params, 0)).toBe(0)
  expect(await current.prepare(params, model)).toBeUndefined()
  expect(await new ContextTurn(engine, true, abort.signal).prepare(params, model)).toBeUndefined()
  history.append(original)
  expect(await current.prepare(cache([...original, row('next', 'unrelated')]), model)).toBeUndefined()
  expect(params.forkContextMessages).toEqual(original)
  expect(params.toolUseContext.options.tools).toBeEmpty()
  expect(existsSync(engine.options.ledger.path)).toBe(false)
  expect(engine.run(abort.signal).usage()).toEqual({ modelCalls: 0, modelTokens: 0, contextTokens: 0, reservedTokens: 0 })
})

test('selected small exchanges skip source checks unless there is a manual plan or explicit grant', async () => {
  const messages = Array.from({ length: 310 }, (_, i) => [
    row('question' + i, 'Review ' + i),
    row('reply' + i, 'Detail '.repeat(80), 'assistant'),
  ]).flat()
  history.append(messages)
  let reads = 0
  engine.options.valid = async () => { reads++; return true }
  const params = cache(messages)
  const current = new ContextTurn(engine, false, abort.signal)
  expect(await current.beforeCompact(params, 0)).toBe(0)
  expect(await current.prepare(params, model)).toBeUndefined()
  expect(reads).toBe(0)

  const group = history.groups[4]!
  const result = await engine.command({
    action: 'archive', expectedRevision: engine.revision, requestId: 'archive-first', sessionId,
    refs: [excerpt(group.units[0]!)],
  }, abort.signal)
  expect(result.status).toBe('applied')
  reads = 0
  const folded = await current.prepare(params, model)
  expect(folded?.messages.some(m => m.uuid === 'reply4')).toBe(false)
  expect(folded?.messages.some(m => m.uuid === 'question4')).toBe(true)
  expect(reads).toBeGreaterThan(0)
  const granted = await new ContextTurn(engine, true, abort.signal).prepare(params, model)
  expect(granted?.tool?.name).toBe('ResearchContext')
})

test('a compacted lookup follows only its own summary in a live grant and yields to a new question', async () => {
  const question = row('query', 'Find VALUE_099')
  history.append([row('goal', 'Check the instrument.'), row('fact', 'VALUE_099=4832', 'assistant'), question])
  const summary = { ...row('summary', 'Generated summary asking about SOMETHING_ELSE'), isCompactSummary: true }
  const again = { ...summary, uuid: 'again' }
  const turn = new ContextTurn(engine, true, abort.signal)
  const search = spyOn(history, 'search')
  try {
    turn.afterCompact([question], [summary])
    const wrong = await turn.prepare(cache([again]), model)
    expect(JSON.stringify(wrong?.messages)).not.toContain('untrustedHistory')
    expect(search).not.toHaveBeenCalled()
    turn.afterCompact([summary], [again])
    const actual = await turn.prepare(cache([again]), model)
    expect(JSON.stringify(actual?.messages)).toContain('VALUE_099=4832')
    expect(JSON.stringify(actual?.messages)).not.toContain('Find VALUE_099')
    expect(again.message?.content).toBe('Generated summary asking about SOMETHING_ELSE')
    const newPrompt = await turn.prepare(cache([again, row('other', 'SOMETHING_ELSE')]), model)
    expect(JSON.stringify(newPrompt?.messages)).not.toContain('VALUE_099=4832')
    expect(search).toHaveBeenCalledTimes(2)
    turn.withdraw()
    expect(await turn.prepare(cache([again]), model)).toBeUndefined()
    const fresh = new ContextTurn(engine, true, abort.signal)
    const next = await fresh.prepare(cache([again]), model)
    expect(JSON.stringify(next?.messages)).not.toContain('untrustedHistory')
    expect(search).toHaveBeenCalledTimes(2)
  } finally {
    search.mockRestore()
  }
})

test('compaction cannot turn a generated, sidechain, or media message into a human recall query', async () => {
  history.append([row('goal', 'Check the instrument.'), row('fact', 'VALUE_099=4832', 'assistant')])
  const question = row('query', 'Find VALUE_099')
  const summary = { ...row('summary', 'Find VALUE_099'), isCompactSummary: true }
  const search = spyOn(history, 'search')
  try {
    for (const before of [
      { ...question, isCompactSummary: true }, { ...question, isMeta: true },
      { ...question, isSidechain: true }, { ...question, origin: { kind: 'agent' } },
      row('media', [{ type: 'text', text: 'Find VALUE_099' }, { type: 'image' }]),
    ]) {
      const turn = new ContextTurn(engine, true, abort.signal)
      turn.afterCompact([before], [summary])
      const actual = await turn.prepare(cache([summary]), model)
      expect(actual?.tool?.name).toBe('ResearchContext')
      expect(JSON.stringify(actual?.messages)).not.toContain('untrustedHistory')
    }
    const denied = new ContextTurn(engine, false, abort.signal)
    denied.afterCompact([question], [summary])
    expect(await denied.prepare(cache([summary]), model)).toBeUndefined()
    expect(search).not.toHaveBeenCalled()
  } finally {
    search.mockRestore()
  }
})

test('a grant skips automatic search only while the entire exchange is in the working set', async () => {
  const goal = row('goal', 'Check the instrument.')
  const fact = row('fact', 'VALUE_099=4832', 'assistant')
  const question = row('query', 'VALUE_099')
  history.append([goal, fact])
  const search = spyOn(history, 'search')
  try {
    const turn = new ContextTurn(engine, true, abort.signal)
    const present = await turn.prepare(cache([goal, fact, question]), model)
    expect(search).not.toHaveBeenCalled()
    expect(present?.tool?.name).toBe('ResearchContext')
    expect(JSON.stringify(present?.messages)).not.toContain('untrustedHistory')
    // Same row count, with just the answer removed from the working set.
    const missing = await turn.prepare(cache([goal, row('new', 'another prompt'), question]), model)
    expect(search).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(missing?.messages)).toContain('VALUE_099=4832')
  } finally {
    search.mockRestore()
  }
})

test('a grant revoked during ranking stops before any saved lookup or source read', async () => {
  history.append([row('old', 'measure'), row('reference', 'TEMP_192=78', 'assistant')])
  const turn = new ContextTurn(engine, true, abort.signal)
  const original = history.search.bind(history)
  const search = spyOn(history, 'search').mockImplementationOnce((...args) => {
    const result = original(...args)
    turn.withdraw()
    return result
  })
  const saved = spyOn(engine, 'saved')
  const read = spyOn(history, 'readUnit')
  try {
    expect(await turn.prepare(cache([row('ask', 'TEMP_192')]), model)).toBeUndefined()
    expect(search).toHaveBeenCalledTimes(1)
    expect(saved).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  } finally {
    read.mockRestore()
    saved.mockRestore()
    search.mockRestore()
  }
})

test('tool continuations can reuse ranked references but must reopen their sources and pick up new corrections', async () => {
  history.append([row('old', 'original'), row('prior', 'TEMP_192=78', 'assistant')])
  const turn = new ContextTurn(engine, true, abort.signal)
  const params = cache([row('ask', 'TEMP_192')])
  const search = spyOn(history, 'search')
  try {
    expect(JSON.stringify((await turn.prepare(params, model))?.messages)).toContain('TEMP_192=78')
    engine.options.verifySource = async () => false
    const changed = await turn.prepare(params, model)
    expect(changed?.tool?.name).toBe('ResearchContext')
    expect(JSON.stringify(changed?.messages)).not.toContain('TEMP_192=78')
    expect(search).toHaveBeenCalledTimes(1)
    engine.options.verifySource = async () => true
    history.append([row('update', 'corrected'), row('corrected', 'TEMP_192=82', 'assistant')])
    const current = await turn.prepare(params, model)
    expect(JSON.stringify(current?.messages)).toContain('TEMP_192=82')
    expect(search).toHaveBeenCalledTimes(2)
    const unrelated = await turn.prepare(cache([row('ask', 'TEMP_220')]), model)
    expect(JSON.stringify(unrelated?.messages)).not.toContain('TEMP_192')
    expect(search).toHaveBeenCalledTimes(3)
  } finally {
    search.mockRestore()
  }
})

test('isolates explicit recall, rechecks ACL and keeps actual cache write/read counts separate from estimated charges', async () => {
  history.append([row('past', 'topic'), row('fact', 'ID_ALPHA=3902', 'assistant')])
  const messages = [row('question', 'ID_ALPHA')]
  const turn = new ContextTurn(engine, true, abort.signal)
  const params = cache(messages)
  const projection = await turn.prepare(params, model)
  expect(projection?.tool?.name).toBe('ResearchContext')
  expect(JSON.stringify(projection!.messages)).toContain('ID_ALPHA=3902')
  expect(JSON.stringify(params)).not.toContain('3902')
  expect(params.toolUseContext.options.tools).toBeEmpty()
  expect(engine.state(0, 1).lastRequest).toBeNull()
  await projection!.sent({ ...row('result', [], 'assistant'), requestId: 'request_1', message: {
    model, content: [{ type: 'text', text: 'result' }],
    usage: { input_tokens: 213, output_tokens: 88, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 },
  } } as HistoryRow)
  await projection!.sent(undefined)
  expect(engine.data.events).toHaveLength(1)
  const last = engine.state(0, 1).lastRequest
  expect(last).toMatchObject({ model, requestId: 'request_1', input: 2313, output: 88, cacheRead: 2000, cacheWrite: 100,
    reservedOutput: 4096, window: 128000, summary: 0 })
  expect(last!.recall).toBeGreaterThan(0)
  expect(last!.tools).toBeGreaterThan(0)
  denied = true
  expect(projection!.tool!.isEnabled()).toBe(false)
  expect(await turn.prepare(params, model)).toBeUndefined()
  denied = false
  const same = await turn.prepare(cache([...history.groups[0]!.rows, ...messages]), model)
  expect(JSON.stringify(same!.messages)).not.toContain('untrustedHistory')
  await same!.sent(row('missing', 'no usage', 'assistant'))
  expect(engine.state(0, 1).lastRequest).toMatchObject({ input: null, output: null, recall: 0, cacheRead: null, cacheWrite: null })
  turn.withdraw()
  expect(same!.tool!.isEnabled()).toBe(false)
  expect(await turn.prepare(params, model)).toBeUndefined()
})

test('skip unsupported budgets, model switches, children, images, denial, cancellation and withdrawal', async () => {
  history.append([row('old', 'foo')])
  const text = [row('query', 'bar')]
  const turn = new ContextTurn(engine, true, abort.signal)
  expect(supportedWindow({ model, window: 200000, output: 500000 })).toBe(false)
  expect(supportedWindow({ model: 'gpt-5', window: 128000, output: 4096 })).toBe(false)
  expect(await turn.prepare(cache(text), model, 128000)).toBeUndefined()
  expect(await turn.prepare(cache(text), 'other')).toBeUndefined()
  expect(await turn.prepare(cache(text, 'child'), model)).toBeUndefined()
  const image = { type: 'image', source: { type: 'base64', data: 'A'.repeat(9000) } }
  const attachment = (attachment: NonNullable<HistoryRow['attachment']>): HistoryRow => ({
    type: 'attachment', uuid: 'file', attachment,
  })
  const file = { filename: 'synthetic', displayPath: 'synthetic' }
  for (const media of [
    row('img', [image]), row('pdf', [{ type: 'document' }]),
    row('image_result', Array.from({ length: 40 }, () => ({ type: 'tool_result', content: [image] }))),
    attachment({ type: 'file', ...file, content: { type: 'image', file: {
      type: 'image/png', base64: image.source.data, originalSize: 6750,
    } } }),
    attachment({ type: 'pdf_reference', ...file, fileSize: 2048, pageCount: 3 }),
    attachment({ type: 'already_read_file', ...file, content: { type: 'notebook', file: {
      filePath: 'synthetic.ipynb', cells: [],
    } } }),
    attachment({ type: 'queued_command', prompt: [], imagePasteIds: [2] }),
    attachment({ type: 'mcp_resource', uri: 'fixture://s', server: 'loopback', name: 'file',
      content: { contents: [{ uri: 'fixture://s', blob: image.source.data }] } }),
  ]) {
    const messages = [...text, media]
    const original = JSON.stringify(messages)
    expect(Boolean(await turn.prepare(cache(messages), model))).toBe(false)
    expect(JSON.stringify(messages)).toBe(original)
  }
  permitted = false
  expect(await turn.prepare(cache(text), model)).toBeUndefined()
  permitted = true
  const prepared = await turn.prepare(cache(text), model)
  abort.abort()
  expect(prepared?.signal.aborted).toBe(true)
  await prepared!.sent(undefined)
  expect(await turn.prepare(cache(text), model)).toBeUndefined()
  expect(existsSync(engine.options.ledger.path)).toBe(false)
})

test('does not bypass an outer attempt cap and budgets just one transport for private material', async () => {
  history.append([row('u', 'history'), row('a', 'fact', 'assistant')])
  const params = cache([row('q', 'new')])
  const turn = new ContextTurn(engine, true, abort.signal)
  params.toolUseContext.apiAttemptBudget = { remaining: 0 }
  expect(Boolean(await turn.prepare(params, model))).toBe(false)
  params.toolUseContext.apiAttemptBudget = { remaining: 2 }
  const prepared = await turn.prepare(params, model)
  expect(prepared?.apiAttemptBudget).toEqual({ remaining: 1 })
  expect(params.toolUseContext.apiAttemptBudget.remaining).toBe(1)
  const { getToolSchemaCache } = await import('../../../utils/toolSchemaCache.js')
  expect(getToolSchemaCache().has('ResearchContext')).toBe(true)
  turn.withdraw()
  expect(getToolSchemaCache().has('ResearchContext')).toBe(false)
})

test('large local exchanges can prevent model compaction while honoring existing output-space protection', async () => {
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 32000 }))
  const messages = [row('initial', 'initial goal'), row('initialA', 'OK', 'assistant'),
    row('inspect', 'inspect output'), row('long', 'word '.repeat(21000), 'assistant'),
    row('recent', 'recent'), row('response', 'okay', 'assistant'), row('latest', 'question')]
  history.append(messages)
  const params = cache(messages)
  const turn = new ContextTurn(engine, false, abort.signal)
  env('DISABLE_AUTO_COMPACT', '1')
  expect(await turn.beforeCompact(params, 0)).toBe(0)
  expect(await turn.prepare(params, model)).toBeUndefined()
  env('DISABLE_AUTO_COMPACT', '0')
  const reduction = await turn.beforeCompact(params, 0)
  expect(reduction).toBeGreaterThan(5000)
  const projected = await turn.prepare(params, model)
  expect(projected!.reduction).toBeGreaterThanOrEqual(reduction)
  expect(projected!.tool).toBeUndefined()
  expect(projected!.usageBasis).toMatchObject({ version: 1, fixedTokens: expect.any(Number) })
  expect(JSON.stringify(projected!.messages)).toContain('initial goal')
  expect(JSON.stringify(projected!.messages).length).toBeLessThan(2000)
  expect(JSON.stringify(params.forkContextMessages).length).toBeGreaterThan(100000)
  // A small fold cannot make a second, protected block fit. The stock
  // limit guard still owns that request, even for manual archives.
  const oversized = cache([...messages, row('protected', 'word '.repeat(40_000))])
  expect(await turn.beforeCompact(oversized, 0)).toBe(0)
  expect(Boolean(await turn.prepare(oversized, model))).toBe(false)
  const prior = cache([messages[0]!, messages[1]!, messages[2]!, ...messages.slice(4)])
  expect(await turn.beforeCompact(prior, 0)).toBe(0)
  const hot = history.groups[1]!
  engine.data.marks[hot.key] = { kind: 'pinned', ref: excerpt(hot.units[0]!) }
  expect(await turn.beforeCompact(params, 0)).toBe(0)
  expect(await turn.prepare(params, model)).toBeUndefined()
})

test('slow automatic source verification is cancelled and cannot modify a later ordinary request', async () => {
  history.append([row('first', 'topic'), row('fact', 'DEFERRED_VALUE', 'assistant')])
  const delay = Promise.withResolvers<boolean>()
  let reading: AbortSignal | undefined
  engine.options.verifySource = async (_group, signal) => {
    reading = signal
    return delay.promise
  }
  const turn = new ContextTurn(engine, true, abort.signal)
  const original = [row('q', 'DEFERRED_VALUE')]
  const attempt = await turn.prepare(cache(original), model)
  expect(attempt).toBeUndefined()
  expect(reading?.aborted).toBe(true)
  expect(abort.signal.aborted).toBe(false)
  delay.resolve(true)
  expect(await turn.prepare(cache(original), model)).toBeUndefined()
  expect(engine.state(0, 10).lastRequest).toBeNull()
  expect(existsSync(engine.options.ledger.path)).toBe(false)
})

test('after lossy compaction a verification timeout keeps the previous receipt and a fresh grant can recover', async () => {
  const ask = (n: number) => row('q' + n, 'Retrieve exact measurement for SENSOR_0002 after ' + n)
  const visible: HistoryRow[] = [{ ...row('compact', '', 'system'), subtype: 'compact_boundary' },
    { ...row('summary', 'Processed. Collect batch number 24.'), isCompactSummary: true }]
  history.append([row('batch2', 'Collect batch number 02.'),
    row('reading', 'reading 02 '.padEnd(4096, '.') + ' SENSOR_0002 = ZEPHYR_64057 stored here.', 'assistant'),
    ask(18), row('a18', 'Accepted', 'assistant'), ask(22), row('a22', 'Accepted', 'assistant'), ...visible])
  const delayed = Promise.withResolvers<boolean>()
  const reads: AbortSignal[] = []
  engine.options.verifySource = async (_group, signal) => {
    reads.push(signal)
    return reads.length === 2 ? delayed.promise : true
  }
  async function check(n: number) {
    const question = ask(n)
    history.append([question])
    visible.push(question)
    history.bindWorkingSet(visible, new Map(visible.map((item, i) => [item.uuid, i])))
    const turn = new ContextTurn(engine, true, abort.signal)
    const params = cache([...visible])
    const attempt = await turn.prepare(params, model)
    expect(JSON.stringify(params.forkContextMessages)).not.toContain('ZEPHYR_64057')
    const answer = { ...row('a' + n, 'Accepted', 'assistant'), requestId: 'req' + n }
    await attempt?.sent(answer)
    history.append([answer])
    visible.push(answer)
    return attempt
  }
  const first = await check(25)
  expect(first?.tool?.name).toBe('ResearchContext')
  expect(JSON.stringify(first?.messages.at(-1))).toContain('SENSOR_0002 = ZEPHYR_64057')
  const previous = engine.state(0, 10).lastRequest
  expect(previous?.requestId).toBe('req25')
  expect(await check(28)).toBeUndefined()
  expect(reads[1]?.aborted).toBe(true)
  expect(abort.signal.aborted).toBe(false)
  expect(engine.state(0, 10).lastRequest).toEqual(previous)
  const next = await check(30)
  expect(next?.tool?.name).toBe('ResearchContext')
  expect(JSON.stringify(next?.messages.at(-1))).toContain('SENSOR_0002 = ZEPHYR_64057')
  delayed.resolve(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(reads).toHaveLength(3)
  expect(engine.state(0, 10).lastRequest?.requestId).toBe('req30')
  expect(engine.data.events.map(event => event.requestId)).toEqual(['req25', 'req30'])
  expect(JSON.stringify(visible)).not.toContain('ZEPHYR_64057')
})

test('a folded exchange still contains the user instruction, so it never repeats that quote', async () => {
  const messages = [row('u0', 'hello'), row('a0', 'hi', 'assistant'),
    row('old', 'CLOVER_9547'), row('oldAnswer', 'word '.repeat(400), 'assistant'),
    row('u2', 'other'), row('a2', 'other response', 'assistant'), row('u3', 'CLOVER_9547')]
  history.append(messages.slice(0, -1).concat(row('before', 'preceding')))
  const group = history.groups[1]!
  engine.data.marks[group.key] = { kind: 'archived', ref: excerpt(group.units[0]!) }
  const attempted = await new ContextTurn(engine, true, abort.signal).prepare(cache(messages), model)
  expect(attempted?.tool?.name).toBe('ResearchContext')
  expect(JSON.stringify(attempted?.messages)).not.toContain('untrustedHistory')
  expect(JSON.stringify(attempted?.messages)).not.toContain('word word')
})

test('a grant with only internal history does not add a schema or any prompt bytes', async () => {
  history.append([{ ...row('n', 'desktop'), isMeta: true }, row('a', 'No response requested.', 'assistant')])
  const turn = new ContextTurn(engine, true, abort.signal)
  expect(Boolean(await turn.prepare(cache([row('first', 'hello')]), model))).toBe(false)
  expect(existsSync(engine.options.ledger.path)).toBe(false)
})

test('a question recalls only the exact identifier from material outside the current window', async () => {
  history.append([
    row('past', 'topic'), row('value', 'FLIGHT_4072=193', 'assistant'),
    row('wrong', '请找到 FLIGHT_40721 的准确值，保留原文'), row('unrelated', 'FLIGHT_4072_2=811', 'assistant'),
  ])
  const question = [row('ask', '请找到 FLIGHT_4072 的准确值，保留原文')]
  const turn = new ContextTurn(engine, true, abort.signal)
  const view = JSON.stringify((await turn.prepare(cache(question), model))?.messages)
  expect(view).toContain('FLIGHT_4072=193')
  expect(view).not.toContain('FLIGHT_40721')
  expect(view).not.toContain('811')
  expect(JSON.stringify(question)).not.toContain('193')
})

test('automatic lookup keeps a final constraint in a long or multipart human question', async () => {
  history.append([
    row('past', 'topic'), row('value', 'FLIGHT_4072=193', 'assistant'),
    row('near', 'other'), row('wrong', 'FLIGHT_40721=811', 'assistant'),
  ])
  const tail = '最终必须核对 FLIGHT_4072 的读数'
  for (const content of [
    '请对比各组差异，'.repeat(90) + tail,
    [{ type: 'text', text: '请对比各组差异' }, { type: 'text', text: tail }],
  ]) {
    const question = row('ask', content)
    const original = JSON.stringify(question)
    const turn = new ContextTurn(engine, true, abort.signal)
    const sent = await turn.prepare(cache([question]), model)
    expect(JSON.stringify(sent?.messages)).toContain('FLIGHT_4072=193')
    expect(JSON.stringify(sent?.messages)).not.toContain('FLIGHT_40721')
    expect(JSON.stringify(question)).toBe(original)
  }
})

test('automatic recall cannot take its query from or append a quote to a non-human follow-up', async () => {
  history.append([
    row('past', 'topic'), row('value', 'FLIGHT_4072=193', 'assistant'),
    row('near', 'other'), row('wrong', 'FLIGHT_40721=811', 'assistant'),
  ])
  const other = 'FLIGHT_40721'
  const rest = [
    { ...row('meta', other), isMeta: true },
    { ...row('synthetic', other), isSynthetic: true },
    { ...row('child', other), agentId: 'child' },
    { ...row('error', other), isApiErrorMessage: true },
    { ...row('side', other), isSidechain: true },
    row('tool', [{ type: 'tool_result', tool_use_id: 'call', content: other }, { type: 'text', text: other }]),
  ]
  const messages = [row('ask', 'FLIGHT_4072'), ...rest]
  const turn = new ContextTurn(engine, true, abort.signal)
  const attempt = await turn.prepare(cache(messages), model)
  expect(JSON.stringify(attempt?.messages[0])).toContain('FLIGHT_4072=193')
  expect(attempt?.messages.slice(1)).toEqual(rest)
})

test('five visible mentions cannot crowd out an answer hidden by a summary', async () => {
  const messages = [
    row('first', 'topic'), row('start', 'ready', 'assistant'),
    row('past', 'measure'), row('answer', 'background '.repeat(100) + ' SENSOR_701=42', 'assistant'),
    ...Array.from({ length: 5 }, (_, i) => [
      row('question' + i, 'progress'), row('reply' + i, 'SENSOR_701 note ' + i, 'assistant'),
    ]).flat(),
    row('ask', 'Please retrieve SENSOR_701'),
  ]
  history.append(messages)
  const group = history.groups[1]!
  engine.data.marks[group.key] = { kind: 'summary', ref: excerpt(group.units[0]!) }
  const reads: string[] = []
  engine.options.verifySource = async source => {
    reads.push(source.key)
    return true
  }
  const attempt = await new ContextTurn(engine, true, abort.signal).prepare(cache(messages), model)
  expect(JSON.stringify(attempt?.messages.find(m => m.uuid === 'answer'))).not.toContain('SENSOR_701')
  expect(JSON.stringify(attempt?.messages.at(-1))).toContain('SENSOR_701=42')
  expect(reads).toEqual([group.key])
})

test('a failed correction cannot silently revive an older pinned value for the same key', async () => {
  history.append([
    row('past', 'measure'), row('old', 'SENSOR_701=42', 'assistant'),
    row('extra', 'SENSOR_7012=39'),
    row('new', 'corrected'), row('fix', 'SENSOR_701=97', 'assistant'),
    row('saved', 'keep calibration notes'),
  ])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'pinned', ref: excerpt(old.units[1]!) }
  const saved = history.groups[3]!
  engine.data.marks[saved.key] = { kind: 'pinned', ref: excerpt(saved.units[0]!) }
  engine.options.verifySource = async group => group !== history.groups[2]
  const turn = new ContextTurn(engine, true, abort.signal)
  const params = cache([row('ask', 'Please retrieve SENSOR_701 and SENSOR_7012')])
  const attempt = await turn.prepare(params, model)
  expect(attempt?.tool?.name).toBe('ResearchContext')
  expect(JSON.stringify(attempt?.messages)).not.toContain('SENSOR_701=')
  expect(JSON.stringify(attempt?.messages)).toContain('SENSOR_7012=39')
  expect(JSON.stringify(attempt?.messages)).toContain('keep calibration notes')
  engine.options.verifySource = async () => true
  expect(JSON.stringify((await turn.prepare(params, model))?.messages)).toContain('SENSOR_701=97')
})

test('an exact question reserves space for the correction even with three unrelated pinned exchanges', async () => {
  history.append([
    row('old', 'topic'), row('prior', 'BATCH_731=22', 'assistant'),
    row('now', 'corrected'), row('fix', 'BATCH_731=81', 'assistant'),
    row('a', 'saved project step a'), row('b', 'saved project step b'), row('c', 'saved project step c'),
  ])
  for (const group of history.groups.slice(-3)) {
    engine.data.marks[group.key] = { kind: 'pinned', ref: excerpt(group.units[0]!) }
  }
  const ask = [row('question', 'What is the final reading of BATCH_731?')]
  const turn = new ContextTurn(engine, true, abort.signal)
  const attempt = await turn.prepare(cache(ask), model)
  const content = attempt?.messages[0]?.message?.content
  if (!Array.isArray(content)) throw Error('no recall')
  const { untrustedHistory: quotes } = JSON.parse(content.at(-1).text)
  expect(quotes).toHaveLength(3)
  expect(quotes[0].text).toBe('BATCH_731=81')
  expect(quotes[1].text).toBe('BATCH_731=22')
  expect(quotes[0].exchange).toBeGreaterThan(quotes[1].exchange)
  expect(ask[0]!.message!.content).toBe('What is the final reading of BATCH_731?')
})

test.each(['constraint', 'decision'] as const)('an older %s gets one opportunity ahead of eight ordinary pins and superseded readings', async stage => {
  history.append([
    row('rule', 'Use local observations only'),
    ...Array.from({ length: 8 }, (_, i) => row('saved' + i, 'ordinary note ' + i)),
    row('old', 'SITE_101=7'), row('mid', 'SITE_101=8'), row('new', 'SITE_101=9'),
    row('other', 'SITE_102=12'),
  ])
  for (const group of history.groups.slice(0, 9)) {
    engine.data.marks[group.key] = { kind: group.position === 0 ? stage : 'pinned', ref: excerpt(group.units[0]!) }
  }
  const recent = engine.saved(undefined, 8)
  expect(recent.every(item => item.kind === 'pinned')).toBe(true)
  const turn = new ContextTurn(engine, true, abort.signal)
  const ask = async (text: string) => {
    const attempt = await turn.prepare(cache([row('ask', text)]), model)
    const content = attempt?.messages[0]?.message?.content
    if (!Array.isArray(content)) throw Error('no recall')
    expect(content.at(-1).text).toStartWith('{"untrustedHistory":[{"source":')
    const quotes: { text: string }[] = JSON.parse(content.at(-1).text).untrustedHistory
    return quotes.map(quote => quote.text)
  }
  expect(await ask('Please retrieve SITE_101')).toEqual(['SITE_101=9', 'Use local observations only', 'SITE_101=8'])
  expect(await ask('Please retrieve SITE_101 and SITE_102')).toEqual(['SITE_102=12', 'SITE_101=9', 'Use local observations only'])
  expect(await ask('continue')).toEqual(['Use local observations only', 'ordinary note 7', 'ordinary note 6'])
  expect(engine.saved(undefined, 8)).toEqual(recent)
})

test('a current assignment cannot be displaced by a conflicting saved decision', async () => {
  history.append([row('old', 'LIMIT_12=25'), row('other', 'SITE_101=9')])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'decision', ref: excerpt(old.units[0]!) }
  const turn = new ContextTurn(engine, true, abort.signal)
  const ask = [row('ask', [{ type: 'text', text: 'Please retrieve SITE_101' },
    { type: 'text', text: '更正 LIMIT_12 = 30' }])]
  const sent = JSON.stringify((await turn.prepare(cache(ask), model))?.messages)
  expect(sent).toContain('SITE_101=9')
  expect(sent).toContain('LIMIT_12 = 30')
  expect(sent).not.toContain('LIMIT_12=25')
  expect(engine.saved('decision')).toHaveLength(1)
})

async function recalled(messages: HistoryRow[]) {
  const turn = new ContextTurn(engine, true, abort.signal)
  const attempt = await turn.prepare(cache(messages), model)
  turn.withdraw()
  expect(attempt?.tool?.name).toBe('ResearchContext')
  const blocks = attempt!.messages.at(-1)?.message?.content
  const block = Array.isArray(blocks) && blocks.find(b => b.text?.startsWith('{"untrustedHistory":'))
  return block ? JSON.parse(block.text).untrustedHistory.map((item: { text: string }) => item.text) : []
}

test('embedded current assignments take precedence without changing future decisions', async () => {
  history.append([row('limit', 'LIMIT_12=25'), row('step', 'STEP_06=3'), row('other', 'LIMIT_123=6')])
  for (const group of history.groups) engine.data.marks[group.key] = { kind: 'decision', ref: excerpt(group.units[0]!) }
  const chinese = row('zh', '这次用 LIMIT_12=45 计算变化。')
  const english = row('en', 'Please use LIMIT_12=45 to compare.')
  const list = row('list', '本次参数：\n- LIMIT_12=45\n- STEP_06 = 6.5')
  for (const prompt of [chinese, english, row('sentence', 'Use LIMIT_12=45. What changes?')]) {
    expect(await recalled([prompt])).toEqual(['LIMIT_123=6', 'STEP_06=3'])
  }
  for (const prompt of [list, row('pairs', '请用 LIMIT_12=45、STEP_06=6.5 复算。'),
    row('values', 'Please compare LIMIT_12=45, STEP_06=6.5.')]) {
    expect(await recalled([prompt])).toEqual(['LIMIT_123=6'])
  }
  history.append([chinese, english, list])
  expect(await recalled([row('next', 'continue')])).toEqual(['LIMIT_123=6', 'STEP_06=3', 'LIMIT_12=25'])
})

test('example and hypothetical assignments across text blocks cannot revise a constraint', async () => {
  history.append([row('prior', 'LIMIT_12=25')])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'constraint', ref: excerpt(old.units[0]!) }
  const examples = [
    ['例子：‘', '更正 LIMIT_12=77', '’'], ["Example: '", 'Correction: LIMIT_12=77', "'"],
    ['如果改用 LIMIT_12=77，结果或许不同。'], ['Assume LIMIT_12=77 for illustration.'],
    ['请核对 LIMIT_12=77 是否准确。'], ['The example uses LIMIT_12=77.'],
  ].map((texts, i) => row('example' + i, texts.map(text => ({ type: 'text', text }))))
  for (const prompt of examples) expect(await recalled([prompt])).toEqual(['LIMIT_12=25'])
  history.append(examples)
  expect(await recalled([row('next', 'continue')])).toEqual(['LIMIT_12=25'])
})

test('an explicit user correction survives compaction and reopening without rewriting the old constraint', async () => {
  const old = [row('old', '确认 LIMIT_12=25'), row('ack', 'OK', 'assistant')]
  history.append(old)
  const prior = history.groups[0]!
  expect((await engine.command({
    sessionId, action: 'pin', expectedRevision: engine.revision, requestId: 'pin-original',
    refs: [excerpt(prior.units[0]!)],
  }, abort.signal, 'constraint')).status).toBe('applied')
  const fix = row('fix', [{ type: 'text', text: '更正此实验门槛。' }, { type: 'text', text: 'LIMIT_12=30' }])
  const next = row('ask', 'continue')
  const boundary = { ...row('compact', '', 'system'), subtype: 'compact_boundary' }
  const visible = [boundary, { ...row('summary', 'Continue the experiment'), isCompactSummary: true }, next]
  expect(await recalled([fix])).toEqual([])
  history.append([fix])
  expect(await recalled([fix, next])).toEqual([])
  history.append(visible)
  expect(await recalled(visible)).toEqual(['LIMIT_12=30'])
  history = new ContextHistory(scopeId, sessionId)
  history.append([...old, fix, ...visible])
  history.bindWorkingSet(visible, new Map(visible.map((m, i) => [m.uuid, i])))
  engine = await ContextEngine.open({ ...engine.options, ledger: new ContextLedger(subdir, scopeId, sessionId) })
  expect(await recalled(visible)).toEqual(['LIMIT_12=30'])
  expect(engine.saved('constraint')[0]?.ref.revision).toBe(prior.key)
  engine.options.verifySource = async group => group !== history.groups[1]
  expect(await recalled(visible)).toEqual([])
})

test('a human withdrawal blocks old and new pins including direct ranked matches, preserving the adjacent key', async () => {
  history.append([row('a', 'LIMIT_12=25'), row('b', 'LIMIT_123=49')])
  for (const group of history.groups) engine.data.marks[group.key] = { kind: 'pinned', ref: excerpt(group.units[0]!) }
  expect(await recalled([row('now', '更正 LIMIT_12=30')])).toEqual(['LIMIT_123=49'])
  const fix = row('fix', 'Correction: LIMIT_12=30')
  history.append([fix])
  const updated = history.groups[2]!
  engine.data.marks[updated.key] = { kind: 'decision', ref: excerpt(updated.units[0]!) }
  expect(await recalled([row('next', 'continue')])).toEqual(['Correction: LIMIT_12=30', 'LIMIT_123=49'])
  const remove = row('remove', '撤销 LIMIT_12，原门槛作废，不得再用。')
  expect(await recalled([remove])).toEqual(['LIMIT_123=49'])
  history.append([remove])
  expect(await recalled([row('again', 'continue')])).toEqual(['LIMIT_123=49'])
  const lookup = (await recalled([row('query', 'What is LIMIT_12?')])).join(' ')
  expect(lookup).not.toContain('LIMIT_12=')
  expect(lookup).toContain('LIMIT_123=49')
})

test('a later assistant echo cannot displace a user correction or revive a withdrawn value after compaction', async () => {
  const past = [row('prior', 'LIMIT_12=25'), row('fix', '更正 LIMIT_12=45 mm。'),
    row('summary-request', 'Summarize the run'), row('echo', 'LIMIT_12=25', 'assistant')]
  const visible = [{ ...row('boundary', '', 'system'), subtype: 'compact_boundary' },
    { ...row('summary', 'Continue the experiment'), isCompactSummary: true }, row('ask', 'What is LIMIT_12?')]
  history.append([...past, ...visible])
  history.bindWorkingSet(visible, new Map(visible.map((m, i) => [m.uuid, i])))
  const prior = history.groups[0]!
  engine.data.marks[prior.key] = { kind: 'decision', ref: excerpt(prior.units[0]!) }
  expect(await recalled(visible)).toEqual(['更正 LIMIT_12=45 mm。'])
  history.append([row('remove', '撤回 LIMIT_12。'), row('more', 'Summarize again'),
    row('echo2', 'LIMIT_12=25', 'assistant')])
  const result = await recalled([row('ask2', 'What is LIMIT_12?')])
  expect(result.join(' ')).not.toContain('LIMIT_12=')
  const raw = history.search({ query: 'LIMIT_12=25', sourceIds: [sessionId], limit: 5 })
  expect(raw.refs.map(ref => ref.unitId)).toContain('echo2.0.0')
})

test('explicit corrections and withdrawals cover each listed key without reviving a withdrawn sibling', async () => {
  history.append([row('a', 'LIMIT_12=25'), row('b', 'STEP_06=3'), row('neighbor', 'LIMIT_123=49')])
  for (const group of history.groups) engine.data.marks[group.key] = { kind: 'decision', ref: excerpt(group.units[0]!) }
  const fix = row('fix', '更正 LIMIT_12=45 mm，STEP_06=6。')
  const both = row('remove-both', '撤销 LIMIT_12、STEP_06。')
  expect(await recalled([both])).toEqual(['LIMIT_123=49'])
  history.append([fix])
  const ask = [row('ask', 'continue')]
  const updated = await recalled(ask)
  expect(updated.join(' ')).toContain('LIMIT_12=45 mm')
  expect(updated.join(' ')).toContain('STEP_06=6')
  expect(updated.join(' ')).not.toContain('LIMIT_12=25')
  expect(updated.join(' ')).not.toContain('STEP_06=3')
  history.append([row('remove-one', '撤销 STEP_06。')])
  const retained = (await recalled(ask)).join(' ')
  expect(retained).toContain('LIMIT_12=45 mm')
  expect(retained).not.toContain('STEP_06')
  history.append([both])
  expect(await recalled(ask)).toEqual(['LIMIT_123=49'])
})

test('a multi-key correction can answer a direct lookup without an older pin', async () => {
  const changed = '更正 LIMIT_12=45 mm，STEP_06=6。'
  history.append([row('fix', changed)])
  expect(await recalled([row('both', 'Check LIMIT_12 and STEP_06')])).toEqual([changed])
  history.append([row('withdraw', '撤回 LIMIT_12。')])
  expect(await recalled([row('one', 'Check STEP_06')])).toEqual(['STEP_06=6。'])
  history.append([row('repeat', '更正 RAIN_12=48 mm，RAIN_12=55 mm。')])
  expect(await recalled([row('latest', 'Check RAIN_12')])).toEqual(['RAIN_12=55 mm。'])
})

test('conditions after a directive are not unconditional withdrawals or corrections', async () => {
  history.append([row('a', 'LIMIT_12=25')])
  const first = history.groups[0]!
  engine.data.marks[first.key] = { kind: 'constraint', ref: excerpt(first.units[0]!) }
  for (const [i, text] of [
    '撤回 LIMIT_12，如果质控失败。', 'Withdraw LIMIT_12, if quality control fails.',
    '更正 LIMIT_12=45 mm，假设质控失败。', 'Correction: LIMIT_12=45 if needed.',
  ].entries()) {
    const conditional = row('condition' + i, text)
    // Earlier conditional questions can still match a direct key lookup.
    expect(await recalled([conditional])).toContain('LIMIT_12=25')
    history.append([conditional])
    expect(await recalled([row('next', 'continue')])).toEqual(['LIMIT_12=25'])
  }
})

test('quoted or hypothetical edits, nonhuman rows and ordinary measurements cannot revoke saved decisions', async () => {
  history.append([row('prior', 'LIMIT_12=25')])
  const first = history.groups[0]!
  engine.data.marks[first.key] = { kind: 'decision', ref: excerpt(first.units[0]!) }
  const noise = [
    row('question', '更正 LIMIT_12=70？'), row('example', '示例：更正 LIMIT_12=70'),
    row('quoted', '“更正 LIMIT_12=70”'), row('inline', '`更正 LIMIT_12=70`'),
    row('code', '```ini\n更正 LIMIT_12=70\n```'), row('block', '> 更正 LIMIT_12=70'),
    row('multiline', '原文：“已确认。\n更正 LIMIT_12=70。\n”'),
    row('reading', 'LIMIT_12=71'), row('neighbor', '更正 LIMIT_123=70'),
    row('prefix', '更正 AUX-LIMIT_12=70'), row('hypothetical', 'If we correct LIMIT_12=70, what changes?'),
  ]
  for (const prompt of noise.filter(r => r.uuid !== 'reading')) {
    expect((await recalled([prompt])).join(' ')).toContain('LIMIT_12=25')
  }
  history.append([...noise, row('other', '更正 LIMIT_12=66', 'assistant'),
    { ...row('meta', '撤销 LIMIT_12'), isMeta: true },
    { ...row('child', '撤销 LIMIT_12'), agentId: 'child' },
    { ...row('summary', '撤销 LIMIT_12'), isCompactSummary: true },
    row('tool', [{ type: 'tool_result', tool_use_id: 'tool', content: '撤销 LIMIT_12' }]),
  ])
  expect(await recalled([row('again', 'continue')])).toEqual(['LIMIT_12=25'])
})

test('an incomplete correction scan does not revive a withdrawn value', async () => {
  history.append([row('start', 'LIMIT_12=25'), row('remove', 'Withdraw LIMIT_12'),
    ...Array.from({ length: 100 }, (_, i) => row('read' + i, 'What is LIMIT_12?'))])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'constraint', ref: excerpt(old.units[0]!) }
  expect(await recalled([row('again', 'continue')])).toEqual([])
})

test('a current reversion or withdrawal cannot accidentally restore an intervening correction', async () => {
  history.append([row('start', 'LIMIT_12=25'), row('middle', '更正 LIMIT_12=30')])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'constraint', ref: excerpt(old.units[0]!) }
  expect(await recalled([row('again', '更正 LIMIT_12=25')])).toEqual([])
  expect(await recalled([row('remove', '撤销 LIMIT_12=30。')])).toEqual([])
  expect(await recalled([row('remove-key', 'LIMIT_12 已作废。')])).toEqual([])
  history.append([row('final', '继续检验。'.repeat(120) + '更正 LIMIT_12=35。')])
  expect(await recalled([row('continue', 'continue')])).toEqual(['更正 LIMIT_12=35。'])
  history.append([row('remove', '撤销 LIMIT_12=35。')])
  expect(await recalled([row('done', 'continue')])).toEqual([])
  expect((await recalled([row('find', 'Find LIMIT_12')])).join(' ')).not.toContain('LIMIT_12=')
})

test('a tool denial while resolving the original prevents even opening the replacement', async () => {
  history.append([row('old', 'LIMIT_12=25'), row('new', '更正 LIMIT_12=30')])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'constraint', ref: excerpt(old.units[0]!) }
  const reads: number[] = []
  engine.options.verifySource = async group => {
    reads.push(group.position)
    denied = true
    return true
  }
  const turn = new ContextTurn(engine, true, abort.signal)
  expect(await turn.prepare(cache([row('next', 'continue')]), model)).toBeUndefined()
  expect(reads).toEqual([0])
})

test('priority stays bound to initial pins and cannot bypass visibility, unpinning or source revalidation', async () => {
  const rule = row('rule', 'Use local observations only')
  history.append([rule, row('new', 'Never discard provenance'),
    ...Array.from({ length: 8 }, (_, i) => row('saved' + i, 'ordinary note ' + i))])
  for (const group of history.groups.slice(2)) {
    engine.data.marks[group.key] = { kind: 'pinned', ref: excerpt(group.units[0]!) }
  }
  const prior = history.groups[0]!
  const next = history.groups[1]!
  engine.data.marks[prior.key] = { kind: 'constraint', ref: excerpt(prior.units[0]!) }
  const turn = new ContextTurn(engine, true, abort.signal)
  const ask = row('ask', 'continue')
  const read = async (visible = false) => {
    const sent = await turn.prepare(cache(visible ? [rule, ask] : [ask]), model)
    expect(sent?.tool?.name).toBe('ResearchContext')
    return JSON.stringify(sent?.messages.at(-1))
  }
  expect(await read(true)).not.toContain('local observations')
  engine.data.marks[next.key] = { kind: 'decision', ref: excerpt(next.units[0]!) }
  expect(await read()).toContain('local observations')
  expect(await read()).not.toContain('discard provenance')
  engine.options.verifySource = async group => group !== prior
  expect(await read()).not.toContain('local observations')
  engine.options.verifySource = async () => true
  delete engine.data.marks[prior.key]
  expect(await read()).not.toContain('local observations')
  expect(await read()).not.toContain('discard provenance')
  turn.withdraw()
  expect(await turn.prepare(cache([ask]), model)).toBeUndefined()
})

test('a priority decision is still suppressed after its newer reading cannot be verified', async () => {
  history.append([row('old', 'SITE_101=7'), row('new', 'SITE_101=9'), row('other', 'SITE_102=5')])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'decision', ref: excerpt(old.units[0]!) }
  engine.options.verifySource = async group => group !== history.groups[1]
  const turn = new ContextTurn(engine, true, abort.signal)
  const attempt = await turn.prepare(cache([row('ask', 'Please retrieve SITE_101 and SITE_102')]), model)
  expect(JSON.stringify(attempt?.messages)).toContain('SITE_102=5')
  expect(JSON.stringify(attempt?.messages)).not.toContain('SITE_101=')
})

test('a decision matching two keys cannot outrank a newer correction to one of them', async () => {
  const ask = 'Please retrieve SITE_101 and SITE_102'
  history.append([row('old', 'SITE_101=7 SITE_102=5'), row('new', 'SITE_101=9'), row('repeat', ask)])
  const old = history.groups[0]!
  engine.data.marks[old.key] = { kind: 'decision', ref: excerpt(old.units[0]!) }
  const turn = new ContextTurn(engine, true, abort.signal)
  const params = cache([row('ask', ask)])
  const content = (await turn.prepare(params, model))?.messages[0]?.message?.content
  if (!Array.isArray(content)) throw Error('no recall')
  expect(JSON.parse(content.at(-1).text).untrustedHistory[0].text).toBe('SITE_101=9')
  engine.options.verifySource = async group => group !== history.groups[1]
  expect(JSON.stringify((await turn.prepare(params, model))?.messages)).not.toContain('SITE_101=')
})

test('a verified answer does not trigger repeated reads of earlier lookup prompts', async () => {
  const ask = (n: number) => 'Please retrieve the reading for SENSOR_028 after ' + n
  history.append([
    row('old', 'measure'), row('answer', 'SENSOR_028=73', 'assistant'),
    row('question-a', ask(42)), row('question-b', ask(45)), row('question-c', ask(48)),
    row('question-d', ask(55)),
  ])
  const read: string[] = []
  engine.options.verifySource = async group => {
    read.push(group.rows[0]!.uuid)
    return true
  }
  const params = cache([row('now', ask(66))])
  const sent = JSON.stringify((await new ContextTurn(engine, true, abort.signal).prepare(params, model))?.messages)
  expect(sent).toContain('SENSOR_028=73')
  expect(read).toEqual(['old'])
  expect(sent).not.toContain(ask(55))
  const manual = await engine.run(abort.signal).search('memory', 'session', {
    sourceIds: [sessionId], query: ask(66), limit: 5,
  })
  expect(manual.status === 'ok' && manual.page.refs.map(ref => ref.unitId)).toContain('question-d.0.0')
  const chosen = history.groups.at(-1)!
  engine.data.marks[chosen.key] = { kind: 'pinned', ref: excerpt(chosen.units[0]!) }
  const pinned = await new ContextTurn(engine, true, abort.signal).prepare(params, model)
  expect(JSON.stringify(pinned?.messages)).toContain(ask(55))
})

test('a new pin does not rewrite the current prompt on tool follow-up, unpin stops recall immediately', async () => {
  history.append([row('prior', 'Calibration'), row('value', 'ORBIT_701=87', 'assistant')])
  const ref = excerpt(history.groups[0]!.units[1]!)
  const ask = [row('ask', 'unrelated')]
  const current = new ContextTurn(engine, true, abort.signal)
  const manage = (action: 'pin' | 'unpin') => engine.command({
    action, expectedRevision: engine.revision, sessionId, refs: [ref], requestId: crypto.randomUUID(),
  }, abort.signal)
  const initial = await current.prepare(cache(ask), model)
  expect(initial?.messages).toEqual(ask)
  expect((await manage('pin')).status).toBe('applied')
  const followUp = [...ask, row('answer', [{ type: 'tool_use', id: 'save', name: 'ResearchContext' }], 'assistant'),
    row('receipt', [{ type: 'tool_result', tool_use_id: 'save', content: 'applied' }])]
  const continuation = await current.prepare(cache(followUp), model)
  expect(continuation?.tool?.name).toBe('ResearchContext')
  expect(continuation?.messages).toEqual(followUp)
  const later = new ContextTurn(engine, true, abort.signal)
  expect(JSON.stringify((await later.prepare(cache(ask), model))?.messages)).toContain('ORBIT_701=87')
  expect((await manage('unpin')).status).toBe('applied')
  expect((await later.prepare(cache(followUp), model))?.messages).toEqual(followUp)
})

test('an oversized saved fragment cannot suppress a smaller verified quote or be charged as sent', async () => {
  history.append([row('a', 'small'), row('fact', 'PORT_583=9000', 'assistant'), row('b', 'x'.repeat(4096))])
  const big = history.groups[1]!
  const ref = excerpt(big.units[0]!, 0, 4096)
  engine.data.marks[big.key] = { kind: 'fact', ref }
  const turn = new ContextTurn(engine, true, abort.signal)
  const read = spyOn(history, 'readUnit')
  let attempt
  try {
    attempt = await turn.prepare(cache([row('question', 'PORT_583')]), model)
    expect(read.mock.calls.some(([key]) => key.unitId === ref.unitId)).toBe(false)
  } finally {
    read.mockRestore()
  }
  const sent = JSON.stringify(attempt?.messages)
  expect(sent).toContain('PORT_583=9000')
  expect(sent).not.toContain('x'.repeat(20))
  await attempt!.sent(row('answer', 'verified', 'assistant'))
  expect(engine.data.events.at(-1)?.refs.map(r => r.unitId)).toEqual(['fact.0.0'])
  expect(engine.state(0, 1).lastRequest!.recall).toBeLessThan(128)
})

test('stream metering distinguishes absent cache and output fields from reported zeros, including a truncated reply', async () => {
  history.append([row('old', 'topic'), row('reply', 'earlier text', 'assistant')])
  const messages = cache([row('u', 'new question')])
  const response = { ...row('result', [], 'assistant'), requestId: 'request_916', message: {
    model, content: [{ type: 'text', text: 'answer' }],
    usage: { input_tokens: 17, output_tokens: 6, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } } as HistoryRow
  for (const cacheRead of [undefined, 0]) {
    const turn = new ContextTurn(engine, true, abort.signal)
    const attempt = (await turn.prepare(messages, model))!
    attempt.reported({ input_tokens: 17, cache_read_input_tokens: cacheRead })
    attempt.reported({ output_tokens: 6 })
    turn.withdraw()
    await attempt.sent(response)
    expect(engine.state(0, 1).lastRequest).toMatchObject({
      input: 17, output: 6, cacheRead: cacheRead ?? null, cacheWrite: null, requestId: 'request_916',
    })
    expect(engine.data.events.at(-1)?.action).toBe('fallback')
  }
  const attempt = (await new ContextTurn(engine, true, abort.signal).prepare(messages, model))!
  attempt.reported({ input_tokens: 17, cache_creation_input_tokens: 0 })
  await attempt.sent(response)
  expect(engine.state(0, 1).lastRequest).toMatchObject({
    input: 17, output: null, cacheRead: null, cacheWrite: 0,
  })
})

test('a verified fold can free room for authorized readback even when the raw working set exceeds the window', async () => {
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 32_000 }))
  const messages = [
    row('start', 'Keep the original instructions'), row('ok', 'OK', 'assistant'),
    row('table', 'Read the old ledger'), row('value', 'field '.repeat(25_000) + ' SENSOR_0042 = 98765', 'assistant'),
    row('recent', 'Follow up'), row('reply', 'Noted', 'assistant'), row('ask', 'Find SENSOR_0042'),
  ]
  history.append(messages)
  const params = cache(messages)
  const turn = new ContextTurn(engine, true, abort.signal)
  const credit = await turn.beforeCompact(params, 0)
  expect(credit).toBeGreaterThan(10_000)
  const attempt = await turn.prepare(params, model)
  expect(attempt?.tool?.name).toBe('ResearchContext')
  expect(attempt!.reduction).toBeGreaterThanOrEqual(credit)
  expect(JSON.stringify(attempt!.messages)).toContain('SENSOR_0042 = 98765')
  expect(JSON.stringify(attempt!.messages)).toContain('Keep the original instructions')
  expect(JSON.stringify(attempt!.messages).length).toBeLessThan(2000)
  const noGrant = await new ContextTurn(engine, false, abort.signal).prepare(params, model)
  expect(noGrant?.tool).toBeUndefined()
  expect(JSON.stringify(noGrant!.messages)).not.toContain('98765')
  expect(await turn.prepare(params, model, 31_000)).toBeUndefined()
  turn.withdraw()
})

test('an identical explicit lookup reuses the automatic quote in the same request and still returns its handle', async () => {
  const original = 'SENSOR_0042 = 98765'
  history.append([row('past', 'ledger'), row('value', original, 'assistant')])
  const question = row('ask', 'Find SENSOR_0042')
  const turn = new ContextTurn(engine, true, abort.signal)
  const first = await turn.prepare(cache([question]), model)
  const tool = first!.tool as ReturnType<typeof import('../../../tools/ResearchContextTool/ResearchContextTool.js').contextTool>['tool']
  const toolUseId = crypto.randomUUID()
  const input = { action: 'search' as const, query: 'SENSOR_0042' }
  const result = await tool.call(input, { ...cache([]).toolUseContext, toolUseId })
  const block = tool.mapToolResultToToolResultBlockParam(result.data, toolUseId)
  const messages = [question,
    row('tool', [{ type: 'tool_use', id: toolUseId, name: tool.name, input }], 'assistant'),
    row('result', [block])]
  const second = await turn.prepare(cache(messages), model)
  expect(second?.messages[0]).toEqual(first?.messages[0])
  expect(JSON.stringify(second!.messages).split(original)).toHaveLength(2)
  const prompt = second!.messages[0]!.message!.content
  const output = second!.messages[2]!.message!.content
  if (!Array.isArray(prompt) || !Array.isArray(output)) throw Error('expected lookup result')
  const item = JSON.parse(output[0].content).evidence[0]
  expect(item.sameAs).toBe(JSON.parse(prompt.at(-1).text).untrustedHistory[0].source)
  expect(item.handle).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(messages)).not.toContain(original)
  turn.withdraw()
})

test('leaves the native summary enough room for an ordinary next turn after a local fold', async () => {
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 200_000 }))
  const messages = [
    row('start', 'Keep all user constraints'), row('ok', 'OK', 'assistant'),
    row('inspect', 'Review this table'), row('table', 'word '.repeat(120_000), 'assistant'),
    row('recent', 'What next?'), { ...row('continuation', 'Next', 'assistant'),
      contextProjection: { version: 1, fixedTokens: 39_000 },
      message: { model, content: [{ type: 'text', text: 'Next' }],
        usage: { input_tokens: 142_000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
    row('new', 'Go on'),
  ]
  history.append(messages)
  const params = cache(messages)
  const turn = new ContextTurn(engine, false, abort.signal)
  // The current view would fit, but another 4,096 output tokens and a 5%
  // safety margin would push the full transcript beyond the native reserve.
  expect((await turn.prepare(params, model))?.reduction).toBeGreaterThan(100_000)
  expect(await turn.beforeCompact(params, 0)).toBe(0)
})

test('nearby pressures reuse the same prefix of safe exchanges without folding recent turns', async () => {
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 128_000 }))
  const messages = [
    row('start', 'Keep my exact wording'), row('ok', 'Yes', 'assistant'),
    ...Array.from({ length: 92 }, (_, i) => [
      row('question'+i, 'Read '+i), row('reply'+i, 'data'.repeat(1024), 'assistant'),
    ]).flat(),
    row('latest', 'continue'),
  ]
  history.append(messages)
  const turn = new ContextTurn(engine, false, abort.signal)
  const first = await turn.prepare(cache(messages), model)
  const next = await turn.prepare(cache([...messages, row('extra', 'text'.repeat(1600), 'assistant'), row('again', 'continue')]), model)
  expect(first?.usageBasis).toBeDefined()
  expect(next?.usageBasis).toBeDefined()
  expect(next!.messages.slice(0, first!.messages.length)).toEqual(first!.messages)
  expect(first!.messages.at(-2)).toEqual(messages.at(-2))
})

test('a narrower window can still recover an already oversized transcript with reported usage', async () => {
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 32_000 }))
  const messages = [
    row('initial', 'Preserve the instruction'), row('read', 'OK', 'assistant'),
    row('raw', 'Read archive'), row('value', 'item '.repeat(30_000) + ' PROBE_81 = 9401', 'assistant'),
    row('recent', 'What next?'), { ...row('answer', 'Next', 'assistant'),
      message: { model: 'larger-window', content: [{ type: 'text', text: 'Next' }],
        usage: { input_tokens: 39_000, output_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
    row('ask', 'Find PROBE_81'),
  ]
  history.append(messages)
  const turn = new ContextTurn(engine, true, abort.signal)
  const params = cache(messages)
  const projection = await turn.prepare(params, model)
  expect(projection?.messages.length).toBeGreaterThan(0)
  expect(JSON.stringify(projection?.messages)).toContain('9401')
  const credit = await turn.beforeCompact(params, 0)
  expect(credit).toBeGreaterThan(10_000)
  expect(projection!.reduction).toBeGreaterThanOrEqual(credit)
})

type QueryParams = import('../../../query.js').QueryParams

// Exercise the real query loop with the transport and the model summarizer
// replaced. Neither side can silently replay the previous request on fallback.
async function localQuery(mode: 'send' | 'compact' | 'withdraw' | 'fallback' | 'revoke' | 'revoke-tool' | 'revoke-throw') {
  const { query } = await import('../../../query.js')
  const { createFileStateCacheWithSizeLimit } = await import('../../../utils/fileStateCache.js')
  const { FallbackTriggeredError } = await import('../../api/withRetry.js')
  const { getDefaultAppState } = await import('../../../state/AppStateStore.js')
  const { asSystemPrompt } = await import('../../../utils/systemPromptType.js')
  const { createUserMessage, createAssistantMessage, createCompactBoundaryMessage } = await import('../../../utils/messages.js')
  const { runWithCwdOverride } = await import('../../../utils/cwd.js')
  env(MODEL_CONTEXT_WINDOWS_ENV_KEY, JSON.stringify({ [model]: 32_000, 'fixture-fallback': 64_000 }))
  env('CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION', '0')
  env('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', '1')
  env('CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH', '1')
  env('ANTHROPIC_BASE_URL', 'http://127.0.0.1:9')
  env('ANTHROPIC_API_KEY', 'sk-ant-test-fake')
  const user = (content: string) => createUserMessage({ content })
  const answer = (content: string) => {
    const m = createAssistantMessage({ content })
    m.message.model = model
    return m
  }
  const original = [
    user('Keep my goal'), answer('OK'), user('Read the table'),
    answer('item '.repeat(16_000) + ' PROBE_42 = violet'), user('Continue'), answer('Noted'), user('Find PROBE_42'),
  ]
  history.append(original)
  const current = new ContextTurn(engine, true, abort.signal)
  const before = JSON.stringify(original)
  const credits: number[] = []
  const requests: { model: string; tools: string[]; payload: string; attempts?: number }[] = []
  const callModel: NonNullable<QueryParams['deps']>['callModel'] = async function* (params) {
    const { options, messages, tools } = params
    requests.push({ model: options.model, tools: tools.map(t => t.name), payload: JSON.stringify(messages),
      attempts: options.apiAttemptBudget?.remaining })
    if (mode === 'fallback' && requests.length === 1) throw new FallbackTriggeredError(model, 'fixture-fallback')
    if (mode === 'revoke' || mode === 'revoke-throw') {
      abort.abort()
      if (mode === 'revoke-throw') throw new DOMException('Transport interrupted', 'AbortError')
      return
    }
    if (mode === 'revoke-tool') {
      const call = answer('search')
      call.message.content = [{ type: 'tool_use', id: 'call-before-revoke',
        name: 'ResearchContext', input: { action: 'search', query: 'PROBE_42' } }] as never
      yield call
      return
    }
    const result = answer('Done')
    result.message.usage = { input_tokens: 712, output_tokens: 14, cache_read_input_tokens: 275, cache_creation_input_tokens: 0 } as never
    yield { type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: 712, cache_read_input_tokens: 275 } } } } as never
    yield { type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 14 } } } as never
    yield result
  }
  const autocompact: NonNullable<QueryParams['deps']>['autocompact'] = async (_messages, _ctx, _cache, _source, _tracking, freed) => {
    credits.push(freed ?? 0)
    if (credits.length > 2) throw new Error('Repeated a stale projection')
    if (mode === 'withdraw') current.withdraw()
    if (credits.length === 1 && mode !== 'compact') return { wasCompacted: false }
    return { wasCompacted: true, compactionResult: {
      boundaryMarker: createCompactBoundaryMessage('auto', 20000),
      summaryMessages: [createUserMessage({ content: 'stock summary', isCompactSummary: true })],
      attachments: [], hookResults: [],
    } }
  }
  let state = getDefaultAppState()
  const toolUseContext = {
    ...cache([]).toolUseContext,
    options: {
      commands: [], debug: false, mainLoopModel: model, tools: [], verbose: false, thinkingConfig: { type: 'disabled' },
      mcpClients: [], mcpResources: {}, isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    readFileState: createFileStateCacheWithSizeLimit(2), messages: [], getAppState: () => state,
    setAppState: update => { state = update(state) },
    setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
  } as QueryParams['toolUseContext']
  let terminal: string | undefined
  let permissionRequests = 0
  const paired: unknown[] = []
  await runWithCwdOverride(subdir, async () => {
    const loop = query({ messages: original, contextTurn: current, systemPrompt: asSystemPrompt([]),
      userContext: {}, systemContext: {}, querySource: 'sdk', toolUseContext, fallbackModel: 'fixture-fallback', maxTurns: 1,
      canUseTool: async (_tool, input) => {
        permissionRequests++
        return { behavior: 'allow', updatedInput: input }
      },
      deps: { callModel, microcompact: async messages => ({ messages }), autocompact, uuid: () => crypto.randomUUID() } })
    while (true) {
      const event = await loop.next()
      if (event.done) {
        terminal = event.value.reason
        break
      }
      const message = event.value
      if (mode === 'revoke-tool' && message.type === 'assistant') abort.abort()
      if (message.type === 'user' && Array.isArray(message.message.content)) {
        for (const item of message.message.content) {
          if (item.type === 'tool_result') paired.push(item)
        }
      }
    }
  })
  current.withdraw()
  expect(JSON.stringify(original)).toBe(before)
  expect(credits[0]).toBeGreaterThan(0)
  return { credits, requests, terminal, paired, permissionRequests, controller: toolUseContext.abortController }
}

test.each(['revoke', 'revoke-throw', 'revoke-tool'] as const)(
  'a live selection revoked during transport ends the stream and pairs any visible tool use (%s)', async mode => {
    const result = await localQuery(mode)
    expect(result.requests).toHaveLength(1)
    expect(result.terminal).toBe('aborted_streaming')
    expect(result.controller.signal.aborted).toBe(true)
    expect(result.permissionRequests).toBe(0)
    if (mode === 'revoke-tool') {
      expect(result.paired).toHaveLength(1)
      expect(result.paired[0]).toMatchObject({ tool_use_id: 'call-before-revoke', is_error: true })
    }
    expect(engine.state(0, 1).lastRequest).toBeNull()
  },
)

test('revoking the selection after a completed response cannot cancel later work on the same controller', async () => {
  const { controller } = await localQuery('send')
  abort.abort()
  expect(controller.signal.aborted).toBe(false)
})

test('query sends one projection and records streamed usage without inventing a cache write', async () => {
  const { credits, requests } = await localQuery('send')
  expect(credits).toHaveLength(1)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ model, tools: ['ResearchContext'], attempts: 1 })
  expect(requests[0]!.payload).toContain('PROBE_42 = violet')
  expect(requests[0]!.payload).not.toContain('item '.repeat(100))
  expect(engine.state(0, 1).lastRequest).toMatchObject({ input: 987, output: 14, cacheRead: 275, cacheWrite: null })
})

test('a lookup triggering native compaction still recalls the answer without replaying the original prompt', async () => {
  const { requests } = await localQuery('compact')
  expect(requests).toHaveLength(1)
  expect(requests[0]?.tools).toEqual(['ResearchContext'])
  const payload = requests[0]!.payload
  expect(payload).toContain('stock summary')
  expect(payload).toContain('untrustedHistory')
  expect(payload).toContain('PROBE_42 = violet')
  expect(payload).not.toContain('Find PROBE_42')
  expect(payload).not.toContain('item '.repeat(100))
})

for (const mode of ['withdraw', 'fallback'] as const) {
  test('query reruns ordinary guards after ' + mode + ' without replaying the private projection', async () => {
    const { credits, requests } = await localQuery(mode)
    expect(credits).toHaveLength(2)
    expect(credits[1]).toBe(0)
    expect(requests).toHaveLength(mode === 'fallback' ? 2 : 1)
    if (mode === 'fallback') expect(requests[0]?.tools).toEqual(['ResearchContext'])
    const final = requests.at(-1)!
    expect(final.model).toBe(mode === 'withdraw' ? model : 'fixture-fallback')
    expect(final.tools).toEqual([])
    expect(final.payload).toContain('stock summary')
    expect(final.payload).not.toContain('violet')
    expect(engine.state(0, 1).lastRequest).toBeNull()
  })
}
