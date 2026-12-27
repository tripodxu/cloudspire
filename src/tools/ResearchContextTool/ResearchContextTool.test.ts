import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLargeToolResultMessage, generatePreview, PREVIEW_SIZE_BYTES } from '../../utils/toolResultStorage.js'
import type { ToolUseContext } from '../../Tool.js'
import { createTraceRequestSemantic, createTraceRequestSnapshot } from '../../services/api/traceCapture.js'
import { ContextEngine } from '../../services/research/context/engine.js'
import { ContextHistory, type HistoryRow } from '../../services/research/context/history.js'
import { ContextLedger } from '../../services/research/context/ledger.js'
import { contextTool } from './ResearchContextTool.js'

let root: string
let engine: ContextEngine
let adapter: ReturnType<typeof contextTool>
let allowed: boolean
let abort: AbortController
const sessionId = 'session'
const scopeId = 'project'
const quote = 'a'.repeat(4094) + '🌐source_fact_1\r\n完整原文'
const fileText = 'Report '.repeat(1500) + 'END'
let file: string
type Input = Parameters<typeof adapter.tool.call>[0]
function ctx(child = false) {
  return { abortController: new AbortController(), toolUseId: crypto.randomUUID(),
    ...(child && { agentId: 'subagent' }) } as unknown as ToolUseContext
}
async function call(input: Input, child?: boolean) {
  return (await adapter.tool.call(input, ctx(child))).data
}
async function read(input: Input) {
  const context = ctx()
  const toolUseId = context.toolUseId!
  const result = (await adapter.tool.call(input, context)).data
  expect(result.status).toBe('ok')
  const block = adapter.tool.mapToolResultToToolResultBlockParam(result, toolUseId)
  const receipt = block.content as string
  expect(receipt).not.toContain('source_fact_1')
  expect(receipt).not.toContain('Report')
  const rendered = await adapter.render(receipt, toolUseId)
  if (!rendered) throw new Error('Missing authorized evidence')
  return { receipt, toolUseId, content: rendered.content, value: JSON.parse(rendered.content) }
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'native-context-')))
  file = join(root, 'session', 'tool-results', 'read1.txt')
  await mkdir(join(root, 'session', 'tool-results'), { recursive: true })
  await withOutput(fileText)
})

async function withOutput(content: string) {
  await writeFile(file, content)
  const notice = buildLargeToolResultMessage({
    filepath: 'untrusted/path.txt', originalSize: content.length, isJson: false, ...generatePreview(content, PREVIEW_SIZE_BYTES),
  })
  const history = new ContextHistory(scopeId, sessionId)
  history.append([
    { uuid: 'u0', type: 'user', message: { content: 'start' } },
    { uuid: 'u1', type: 'user', message: { content: 'Review ledger' } },
    { uuid: 'a1', type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: 'read1' }] } },
    { uuid: 'r1', type: 'user', sourceToolAssistantUUID: 'a1', message: {
      content: [{ type: 'tool_result', tool_use_id: 'read1', content: notice }],
    } },
    { uuid: 'a2', type: 'assistant', message: { content: quote } },
    { uuid: 'u2', type: 'user', message: { content: 'another request' } },
    { uuid: 'u3', type: 'user', message: { content: 'current prompt' } },
  ])
  abort = new AbortController()
  allowed = true
  engine = await ContextEngine.open({
    scopeId, sessionId, signal: abort.signal, history: () => history, valid: async () => allowed,
    budget: () => ({ model: 'offline', window: 32_000, output: 4000 }),
    ledger: new ContextLedger(root, scopeId, sessionId),
    toolDirectory: join(root, 'session', 'tool-results'), taskDirectory: join(root, 'session', 'tasks'),
  })
  adapter = contextTool(engine, engine.run(abort.signal), abort.signal, () => allowed)
}

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('the transient readback identifies its tool before any sensitive bytes, including staged metadata', async () => {
  const search = await read({ action: 'search', query: 'source_fact_1' })
  const hit = search.value.evidence[0]
  const preview = await read({ action: 'preview-compact', handle: hit.handle })
  const page = await read({ action: 'decompress', toolUseId: 'read1', view: 'summary' })
  for (const item of [search, preview, page]) {
    expect(item.content.startsWith('{"tool":"ResearchContext","evidence":[')).toBe(true)
    expect(item.value.evidence[0].quote).toBeTruthy()
    expect(Object.keys(JSON.parse(item.receipt)).sort()).toEqual(['receipt', 'status'])
  }
  expect(preview.value.proposedText).toBeTruthy()
  expect(page.value.view).toBe('summary')
})

test('the actual readback is visible to the authorized request but absent from both diagnostic views', async () => {
  const { content, toolUseId, value } = await read({ action: 'search', query: 'source_fact_1' })
  const body = { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }] }
  const original = JSON.stringify(body)
  expect(original).toContain('source_fact_1')
  const preview = createTraceRequestSnapshot(body)
  const semantic = createTraceRequestSemantic(body, 'anthropic')
  for (const copy of [preview.preview, JSON.stringify(semantic)]) {
    expect(copy).toContain('ResearchContext')
    expect(copy).toContain('[REDACTED]')
    expect(copy).not.toContain('source_fact_1')
    expect(copy).not.toContain(value.evidence[0].handle)
  }
  expect(JSON.stringify(body)).toBe(original)
})

test('tool calls receive opaque receipts, exact UTF-16 reads are scoped to a single authorized turn', async () => {
  const search = await read({ action: 'search', query: 'source_fact_1' })
  const { handle, tools } = search.value.evidence[0]
  expect(tools).toEqual(['read1'])
  const first = await read({ action: 'decompress', handle })
  const second = await read({ action: 'decompress', handle, offset: first.value.nextOffset })
  expect(first.value.evidence[0].quote + second.value.evidence[0].quote).toBe(quote)
  expect(second.value.nextOffset).toBeNull()
  const next = contextTool(engine, engine.run(abort.signal), abort.signal, () => true)
  expect(await next.render(search.receipt, search.toolUseId)).toBeUndefined()
  expect(await adapter.render(search.receipt, 'other-call')).toBeUndefined()
  expect((await next.tool.call({ action: 'decompress', handle }, ctx())).data.status).toBe('unavailable')
  expect((await call({ action: 'decompress', handle, offset: 4095 })).status).toBe('unavailable')
  expect((await call({ action: 'decompress', handle, offset: 99999 })).status).toBe('unavailable')
  expect(await adapter.render('not-json', 'x')).toBeUndefined()
  expect(await adapter.render('x'.repeat(513), 'x')).toBeUndefined()
  allowed = false
  expect(await adapter.render(search.receipt, search.toolUseId)).toBeUndefined()
  expect((await call({ action: 'search', query: 'source_fact_1' })).status).toBe('unavailable')
})

test('a search hit on the ninth paired output leads back to its own shell file within eight tool hints', async () => {
  const rows: HistoryRow[] = []
  for (let i = 1; i <= 10; i++) {
    const id = 'shell_call_' + i
    const preview = 'log_marker_' + i
    const text = preview + '\nexact result ' + i + ' 🌐'
    const persistedOutputPath = join(root, sessionId, 'tool-results', 'b' + String(i).padStart(8, '0') + '.txt')
    await writeFile(persistedOutputPath, text)
    rows.push(
      { uuid: 'call.' + i, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id }] } },
      { uuid: 'output.' + i, type: 'user', sourceToolAssistantUUID: 'call.' + i,
        toolUseResult: { stdout: preview, stderr: '', interrupted: false, persistedOutputPath, persistedOutputSize: Buffer.byteLength(text) },
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: '<persisted-output>\n' + preview + '\n</persisted-output>' }] } },
    )
  }
  engine.history.append(rows)
  for (const i of [9, 3]) {
    const hit = (await read({ action: 'search', query: 'log_marker_' + i })).value.evidence[0]
    expect(hit.quote).toContain('log_marker_' + i)
    expect(hit.tools).toHaveLength(8)
    expect(new Set(hit.tools).size).toBe(8)
    expect(hit.tools[0]).toBe('shell_call_' + i)
    const page = await read({ action: 'decompress', toolUseId: hit.tools[0] })
    expect(page.value.evidence[0].quote).toBe('log_marker_' + i + '\nexact result ' + i + ' 🌐')
    expect(page.value.evidence[0].tools).toEqual(hit.tools)
  }
})

test('only paired file IDs can retrieve exact bytes and late deletion invalidates pending output', async () => {
  const first = await read({ action: 'decompress', toolUseId: 'read1' })
  expect(first.value.evidence[0].quote).toBe(fileText.slice(0, 4096))
  expect(first.value.nextByteOffset).toBe(4096)
  expect(first.value.totalBytes).toBe(Buffer.byteLength(fileText))
  const repeated = await read({ action: 'decompress', toolUseId: 'read1' })
  expect(repeated.value.duplicate).toBe(true)
  expect((await call({ action: 'decompress', toolUseId: 'other' })).status).toBe('unavailable')
  await unlink(file)
  expect(await adapter.render(first.receipt, first.toolUseId)).toBeUndefined()
  expect((await call({ action: 'decompress', toolUseId: 'read1' })).status).toBe('unavailable')
})

test('fact and stage updates use exact saved references, compaction requires a viewed handle', async () => {
  const { handle } = (await read({ action: 'search', query: 'source_fact_1' })).value.evidence[0]
  for (const [action, kind] of [['save', 'fact'], ['update', 'done']] as const) {
    expect((await call({ action, handle, ...(action === 'update' && { stage: 'done' as const }) })).status).toBe('applied')
    expect(engine.state(0, 1).plan[0]!.kind).toBe(kind)
  }
  expect((await call({ action: 'unpin', handle })).status).toBe('applied')
  expect((await call({ action: 'archive', handle })).status).toBe('applied')
  expect((await call({ action: 'restore', handle })).status).toBe('applied')
  expect((await call({ action: 'apply-compact', handle })).status).toBe('unavailable')
  const { value } = await read({ action: 'preview-compact', handle })
  expect(value.deltaTokens).toBeLessThan(0)
  expect(value.proposedText).toStartWith('[Excerpt ')
  expect((await call({ action: 'apply-compact', handle: value.preview })).status).toBe('applied')
  expect((await call({ action: 'apply-compact', handle: value.preview })).status).toBe('unavailable')
  expect(await readFile(engine.options.ledger.path, 'utf8')).not.toContain('source_fact_1')
})

test('schema, permissions, child isolation and cancellation block untrusted activation and writes', async () => {
  const { tool } = adapter
  for (const bad of [
    { action: 'enable' }, { action: 'search', query: 'x', memory: 'billion-context' },
    { action: 'decompress', toolUseId: '../file' }, { action: 'update', stage: 'private' },
    { action: 'pin', sessionId: 'other' }, { action: 'search', query: 'x'.repeat(513) },
  ]) expect(tool.inputSchema.safeParse(bad).success).toBe(false)
  const input: Input = { action: 'search', query: 'source_fact_1' }
  expect((await tool.checkPermissions(input, ctx())).behavior).toBe('allow')
  expect((await tool.checkPermissions({ action: 'archive' }, ctx())).behavior).toBe('ask')
  expect((await tool.checkPermissions(input, ctx(true))).behavior).toBe('deny')
  expect((await call(input, true)).status).toBe('unavailable')
  const result = await read(input)
  abort.abort()
  expect((await tool.checkPermissions(input, ctx())).behavior).toBe('deny')
  expect((await call(input)).status).toBe('unavailable')
  expect(await adapter.render(result.receipt, result.toolUseId)).toBeUndefined()
})

test('decompress follows an absolute UTF-16 offset across units of the same block only', async () => {
  const text = 'D'.repeat(65535) + '🌐second_unit_key' + 'continued'.repeat(80)
  engine.history.append([
    { uuid: 'u4', type: 'user', message: { content: 'a new query' } },
    { uuid: 'message.5', type: 'assistant', message: { content: [
      { type: 'text', text }, { type: 'text', text: 'different block' },
    ] } },
  ])
  const hit = await read({ action: 'search', query: 'second_unit_key' })
  const { handle, offset } = hit.value.evidence[0]
  expect(offset).toBeGreaterThanOrEqual(65535)
  const head = await read({ action: 'decompress', handle, offset: 65530 })
  expect(head.value.nextOffset).toBe(65535)
  const tail = await read({ action: 'decompress', handle, offset: head.value.nextOffset })
  expect(tail.value.evidence[0].offset).toBe(65535)
  expect(head.value.evidence[0].quote + tail.value.evidence[0].quote).toBe(text.slice(65530))
  expect(tail.value.nextOffset).toBeNull()
  expect((await call({ action: 'decompress', handle, offset: text.length })).status).toBe('unavailable')
})

test('preview and extractive summaries retain the source page, duplicate suppression is per request', async () => {
  const content = 'head\n' + 'ok\n'.repeat(222) + 'ERROR critical value 176\n' + 'ok\n'.repeat(223) + 'end'
  await withOutput(content)
  const preview = await read({ action: 'decompress', view: 'preview', toolUseId: 'read1' })
  const first = preview.value.evidence[0]
  expect(first.quote).toStartWith('head')
  expect(first.quote.length).toBeLessThanOrEqual(240)
  expect(preview.value.view).toBe('preview')
  const summary = await read({ action: 'decompress', view: 'summary', handle: first.handle })
  expect(summary.value.view).toBe('summary')
  expect(summary.value.evidence.length).toBeLessThanOrEqual(3)
  expect(summary.value.evidence.some((e: {quote: string}) => e.quote.includes('ERROR critical value 176'))).toBe(true)
  for (const hit of summary.value.evidence) {
    expect(content.slice(hit.byteOffset, hit.byteOffset + hit.quote.length)).toBe(hit.quote)
  }
  const exact = await read({ action: 'decompress', handle: summary.value.evidence[0].handle })
  expect(exact.value.evidence[0].quote).toBe(content)
  const emitted = new Map<string, string>()
  expect((await adapter.render(exact.receipt, exact.toolUseId, emitted))?.content).toContain('critical value')
  const repeat = await adapter.render(exact.receipt, exact.toolUseId, emitted)
  expect(repeat!.content).not.toContain('critical value')
  expect(JSON.parse(repeat!.content).evidence[0].sameAs).toBe(exact.value.evidence[0].handle)
  expect((await adapter.render(exact.receipt, exact.toolUseId))?.content).toContain('critical value')
  await writeFile(file, 'changed source')
  expect((await call({ action: 'decompress', handle: first.handle })).status).toBe('stale')
  expect(await adapter.render(exact.receipt, exact.toolUseId, emitted)).toBeUndefined()
})

test('saved external facts are discoverable after restart, revalidated on read and scoped to the live group', async () => {
  const prefix = '前'.repeat(1400)
  await withOutput(prefix + 'exact persistent result 426\n')
  const start = Buffer.byteLength(prefix)
  const first = (await read({ action: 'decompress', toolUseId: 'read1', offset: start })).value.evidence[0]
  expect((await call({ action: 'save', handle: first.handle })).status).toBe('applied')
  const goal = (await read({ action: 'search', query: 'source_fact_1' })).value.evidence[0]
  expect((await call({ action: 'update', stage: 'goal', handle: goal.handle })).status).toBe('applied')
  expect(await readFile(engine.options.ledger.path, 'utf8')).not.toContain('persistent result')

  engine = await ContextEngine.open({ ...engine.options, ledger: new ContextLedger(root, scopeId, sessionId) })
  adapter = contextTool(engine, engine.run(abort.signal), abort.signal, () => allowed)
  const saved = await read({ action: 'search' })
  expect(saved.value.saved).toEqual(['goal', 'fact'])
  expect(saved.value.evidence[1]).toMatchObject({ byteOffset: start, quote: 'exact persistent result 426\n' })
  const page = await read({ action: 'decompress', handle: saved.value.evidence[1].handle })
  expect(page.value.evidence[0].quote).toBe(first.quote)
  const scoped = await read({ action: 'search', stage: 'goal' })
  expect(scoped.value.saved).toEqual(['goal'])
  expect(scoped.value.evidence).toHaveLength(1)
  await unlink(file)
  expect(await adapter.render(saved.receipt, saved.toolUseId)).toBeUndefined()
  const remaining = await read({ action: 'search' })
  expect(remaining.value.saved).toEqual(['goal'])
  expect(remaining.value.incomplete).toBe(true)
  expect(remaining.value.evidence[0].quote).toContain('source_fact_1')
  allowed = false
  expect(await adapter.render(remaining.receipt, remaining.toolUseId)).toBeUndefined()
})

test('saved search rechecks explicit amendments at render time while deliberate historical reads retain original evidence', async () => {
  const append = (uuid: string, content: string) => engine.history.append([{ type: 'user', uuid, message: { content } }])
  const save = async (query: string, stage: 'constraint' | 'decision') => {
    const { handle } = (await read({ action: 'search', query })).value.evidence[0]
    expect((await call({ action: 'update', handle, stage })).status).toBe('applied')
    return handle
  }
  append('old', 'LIMIT_12=25')
  const old = await save('LIMIT_12', 'constraint')
  append('adjacent', 'LIMIT_123=44')
  await save('LIMIT_123', 'decision')
  const pending = await read({ action: 'search' })
  expect(pending.value.saved).toEqual(['decision', 'constraint'])
  const current = await adapter.render(pending.receipt, pending.toolUseId, new Map(),
    { type: 'user', uuid: 'current', message: { content: '撤回 LIMIT_12。' } })
  expect(current?.refs).toHaveLength(1)
  expect(current?.content).not.toContain('LIMIT_12=25')
  expect(JSON.parse(current!.content).incomplete).toBeTrue()
  append('fix', '更正 LIMIT_12=30')
  const replay = await adapter.render(pending.receipt, pending.toolUseId)
  expect(replay?.refs).toHaveLength(1)
  expect(JSON.parse(replay!.content)).toMatchObject({
    incomplete: true, saved: ['decision'], evidence: [{ quote: 'LIMIT_123=44' }],
  })
  expect(replay!.content).not.toContain(old)
  const recent = await save('LIMIT_12', 'constraint')
  const constraints = await read({ action: 'search', stage: 'constraint' })
  expect(constraints.value).toMatchObject({ incomplete: true, saved: ['constraint'], evidence: [{ handle: recent }] })
  expect(constraints.content).not.toContain('LIMIT_12=25')
  append('withdraw', 'Revoke LIMIT_12.')
  const filtered = await adapter.render(constraints.receipt, constraints.toolUseId)
  expect(filtered?.refs).toEqual([])
  expect(JSON.parse(filtered!.content)).toMatchObject({ incomplete: true, saved: [], evidence: [] })
  expect((await read({ action: 'search', stage: 'constraint' })).value.evidence).toEqual([])
  expect((await read({ action: 'search', query: 'LIMIT_12' })).content).toContain('LIMIT_12=25')
  expect((await read({ action: 'decompress', handle: old })).value.evidence[0].quote).toBe('LIMIT_12=25')
  expect(engine.saved('constraint')).toHaveLength(2)
  const other = pending.value.evidence[0].handle
  expect((await call({ action: 'unpin', handle: other })).status).toBe('applied')
  expect((await adapter.render(pending.receipt, pending.toolUseId))?.refs).toEqual([])
  allowed = false
  expect(await adapter.render(pending.receipt, pending.toolUseId)).toBeUndefined()
})

test('saved search pages cannot be reused on other filters or after a revision change', async () => {
  for (let i = 0; i < 7; i++) {
    engine.history.append([{ type: 'user', uuid: 'pin' + i, message: { content: 'saved value ' + i } }])
    const { handle } = (await read({ action: 'search', query: 'saved value ' + i })).value.evidence[0]
    expect((await call({ action: 'update', stage: 'next', handle })).status).toBe('applied')
  }
  const { cursor, evidence } = (await read({ action: 'search', stage: 'next' })).value
  expect(evidence).toHaveLength(5)
  expect(cursor).toBeString()
  const saved = spyOn(engine, 'saved')
  try {
    expect((await call({ action: 'search', cursor })).status).toBe('unavailable')
    expect(saved).not.toHaveBeenCalled()
  } finally {
    saved.mockRestore()
  }
  const tail = await read({ action: 'search', cursor, stage: 'next' })
  expect(tail.value.evidence.map((item: { quote: string }) => item.quote)).toEqual(['saved value 1', 'saved value 0'])
  expect((await call({ action: 'unpin', handle: evidence[0].handle })).status).toBe('applied')
  expect((await call({ action: 'search', cursor, stage: 'next' })).status).toBe('unavailable')
})
