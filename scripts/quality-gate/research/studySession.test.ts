import { expect, test } from 'bun:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { startMockLlmServer } from '../mock-llm/server'
import type { MockReply } from '../mock-llm/scriptedModel'
import { parseStudyArgs, prepareStudy, runStudy, studyPrompt, summarizeStudyResult } from './studySession'
import { computeColumn, createStudyTools, studyNames } from './studySessionTools'
import { studyGateway } from './studySessionProvider'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cs-study-test-'))
  const source = join(root, 'public')
  const question = join(root, 'question.txt')
  const out = join(root, 'new report')
  mkdirSync(source)
  writeFileSync(question, 'Compare the observed and estimated values.')
  writeFileSync(join(source, '数据.csv'), 'obs,estimate\n1,4\n2,4\n3,4\n')
  const args = ['--input', source, '--question', question, '--out', out]
  return { root, source, question, out, args, cleanup: () => removeTestSandbox(root, 'study-test') }
}

test('a dry run never contacts a provider or creates output and both modes see the same inputs', async () => {
  const f = fixture()
  try {
    const options = parseStudyArgs(f.args)
    const data = prepareStudy(options)
    expect(studyPrompt(data, true)).toContain('a minimal validation plan with a baseline and stopping rule')
    expect(studyPrompt(data, false)).toContain(data.question)
    expect(studyPrompt(data, false)).not.toContain(f.root)
    let connected = false
    const receipt = await runStudy(options, async () => { connected = true; throw Error('unexpected') })
    expect(receipt.status).toBe('dry-run')
    const baseline = await runStudy({ ...options, baseline: true }, async () => { throw Error('unexpected') })
    expect(baseline.comparison).toEqual({
      design: 'guidance-and-tool-ablation', runtime: 'current', guidance: '7b043fd', tools: studyNames,
    })
    expect(receipt.comparison).toEqual({
      ...baseline.comparison, guidance: 'current', tools: [...studyNames, 'ResearchStudy'],
    })
    expect(receipt.sources).toEqual(baseline.sources)
    expect(connected).toBe(false)
    expect(existsSync(f.out)).toBe(false)
    expect(() => parseStudyArgs([...f.args, '--max-turns', '0'])).toThrow()
    expect(() => parseStudyArgs([...f.args, '--allow-live', '--allow-live'])).toThrow()
    expect(() => parseStudyArgs([...f.args, '--allow-live=true'])).toThrow()
    mkdirSync(f.out)
    expect(() => prepareStudy(options)).toThrow()
  } finally { f.cleanup() }
})

test('only explicit public text files are visible, with immutable inputs and separately named review data', () => {
  const f = fixture()
  try {
    const review = join(f.root, 'review')
    mkdirSync(review)
    writeFileSync(join(review, '数据.csv'), 'obs,estimate\n1,2\n')
    const options = parseStudyArgs([...f.args, '--review', review])
    const data = prepareStudy(options)
    const files = join(f.root, 'files')
    mkdirSync(files)
    const tools = createStudyTools(data.sources, files)
    expect(tools.read('input/数据.csv', 0).text).toContain('1,4')
    expect(tools.read('review/数据.csv', 0).text).toContain('1,2')
    expect(() => tools.read('../question.txt', 0)).toThrow()
    for (const name of ['../bad.py', 'AUX.txt', 'C:\\bad.py', '.config', 'a.ps1', 'r:alternate.md']) {
      expect(() => tools.write(name, 'untrusted')).toThrow()
    }
    tools.write('analysis.py', 'raise SystemExit(1)')
    expect(() => tools.write('analysis.py', 'overwritten')).toThrow()
    expect(readFileSync(join(files, 'analysis.py'), 'utf8')).toBe('raise SystemExit(1)')
    linkSync(f.question, join(f.source, 'linked.txt'))
    expect(() => prepareStudy(options)).toThrow()
  } finally { f.cleanup() }
})

test('numeric summary uses only paired nonmissing observations, reports gaps and rejects ambiguous rows', () => {
  const score = computeColumn('a,b\n1,2\n3,1\n,9\n', 'a', 'b')
  expect(score).toMatchObject({ rows: 3, valid: 2, missing: 1, mean: 2, paired: { mae: 1.5 } })
  expect(computeColumn('y\tx\n-2.5\t6\n2e0\t8\n', 'y')).toMatchObject({ sum: -0.5 })
  expect(computeColumn('y\tx\n2\t6\n3\t\n', 'y', 'x')).toMatchObject({ valid: 1, missing: 1, mean: 2 })
  for (const bad of ['a,a\n1,3', 'a,b\n1,3,4', 'a,b\n1,Inf', 'a,b\n,2']) {
    expect(() => computeColumn(bad, 'a', 'b')).toThrow()
  }
})

test('native study summaries expose only typed status and counts, never tool arguments, evidence or issue text', () => {
  const data = {
    action: 'review', status: 'partial', issues: ['private text', { quote: 'private note' }],
    blocked: 3, receipts: [{ id: 'private id', text: 'private source' }], other: 'private key',
  }
  const safe = { action: 'review', status: 'partial', issueCount: 2, blocked: 3, receiptCount: 1 }
  expect(summarizeStudyResult('review', JSON.stringify(data))).toEqual(safe)
  expect(summarizeStudyResult('review', [{ type: 'text', text: JSON.stringify(data) }])).toEqual(safe)
  for (const body of [
    'not json', JSON.stringify({ ...data, action: 'private action' }), JSON.stringify({ ...data, status: 'private status' }),
    JSON.stringify({ ...data, blocked: 'private count' }), JSON.stringify({ ...data, issues: 'private issue' }),
    JSON.stringify({ ...data, status: 'computed' }), JSON.stringify({ ...data, action: 'plan', status: 'planned' }),
  ]) {
    expect(summarizeStudyResult('review', body)).toMatchObject({ action: 'review', status: 'invalid' })
    expect(JSON.stringify(summarizeStudyResult('review', body))).not.toContain('private')
  }
  expect(summarizeStudyResult('private action', 'private result', true)).toMatchObject({ action: 'unknown', status: 'error' })
  for (const [action, status] of [
    ['inspect', 'idle'], ['plan', 'planned'], ['compare', 'incompatible'], ['analyze', 'computed'],
    ['review', 'reviewed'], ['plan', 'unavailable'], ['compare', 'revise'],
  ] as const) {
    expect(summarizeStudyResult(action, JSON.stringify({ action, status }))).toEqual({
      action, status, issueCount: 0, blocked: 0, receiptCount: 0,
    })
  }
})

for (const baseline of [true, false]) test('the loopback gateway requires the exact ' +
  (baseline ? 'baseline' : 'candidate') + ' tool set and enforces model and turn limits', async () => {
  let attempts = 0
  const tools = (baseline ? studyNames : [...studyNames, 'ResearchStudy']).map(name => ({ name }))
  const control = new AbortController()
  const gateway = studyGateway({
    model: 'mock-model', close() {},
    async send() { attempts++; return new Response('ok') },
  }, 1, control.signal, baseline)
  try {
    const send = (extras: Record<string, unknown> = {}, key = gateway.key) => fetch(gateway.endpoint + '/v1/messages', {
      headers: { 'x-api-key': key }, method: 'POST',
      body: JSON.stringify({ model: 'mock-model', max_tokens: 8192, tools: [...tools].reverse(), ...extras }),
    })
    expect((await send({}, crypto.randomUUID())).status).toBe(403)
    for (const change of [
      { model: 'other' }, { max_tokens: 8193 }, { tools: [...tools, { name: 'Bash' }] }, { tools: [] },
      { tools: [...tools, { name: 'ResearchStudy' }] }, { tools: tools.slice(0, -1) },
      { tools: [...tools.slice(1), tools[1]] }, { tools: [...tools.slice(1), null] },
    ]) {
      expect((await send(change)).status).toBe(400)
    }
    expect(attempts).toBe(0)
    expect((await send()).status).toBe(200)
    expect((await send()).status).toBe(400)
    expect(attempts).toBe(1)
    expect(gateway.receipts[0]?.status).toBe(200)
    expect(gateway.blocked()).toBe(true)
  } finally { gateway.close() }
})

for (const route of ['direct', 'proxy']) test('uses an isolated ' + route + ' message endpoint without exposing adjacent files', async () => {
  const f = fixture()
  const mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Checked.' }],
  }))
  try {
    const env = createSandboxedTestEnvironment(join(f.root, 'disposable-home'))
    const config = join(env.CLAUDE_CONFIG_DIR, 'cloudspire')
    const path = join(config, 'providers.json')
    mkdirSync(config, { recursive: true })
    const saved = JSON.stringify({ activeId: 'demo', providers: [{
      id: 'demo', presetId: 'custom', name: 'Loopback only', apiKey: 'fake-loopback-key',
      supportsNestedToolResultMedia: route === 'direct', requestCompatibility: { maxOutputTokens: 2048 },
      baseUrl: mock.url + '/v1', models: { main: 'mock-model', opus: '', sonnet: '', haiku: '' },
    }] })
    writeFileSync(path, saved)
    writeFileSync(join(f.source, 'grid.nc'), 'binary-is-host-only')
    writeFileSync(join(f.source, 'credentials.json'), 'credential-is-host-only')
    writeFileSync(f.question, 'Inspect the material @' + path)
    const child = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'studySession.ts'),
      ...f.args, '--allow-live', '--max-turns', '2', '--seconds', '30', '--baseline'], {
      cwd: f.root, env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore',
    })
    const [exit, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ exit, errors: errors.trim().slice(0, 220) }).toEqual({ exit: 0, errors: '' })
    expect(JSON.parse(output)).toMatchObject({ status: 'completed', mode: '7b043fd', omitted: 2 })
    expect(mock.requests).toHaveLength(1)
    expect(mock.requests[0]?.path).toBe('/v1/messages')
    expect(mock.requests[0]?.body).toMatchObject({ max_tokens: 2048 })
    expect((mock.requests[0]?.body as { tools: { name: string }[] }).tools.map(t => t.name).sort()).toEqual([...studyNames].sort())
    const request = JSON.stringify(mock.requests[0]?.body)
    for (const value of ['fake-loopback-key', 'binary-is-host-only', 'credential-is-host-only']) {
      expect(request).not.toContain(value)
      expect(output).not.toContain(value)
    }
    expect(readFileSync(path, 'utf8')).toBe(saved)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 60_000)

for (const baseline of [true, false]) test('real CLI, isolated study tools and verified output receipts for ' +
  (baseline ? 'baseline' : 'candidate'), async () => {
  const f = fixture()
  const steps: [string, Record<string, unknown>][] = [
    ['ResearchStudy', { action: 'plan', purpose: 'analysis', objectives: [{
      id: 'error', question: 'How large are paired errors?', test: 'Compare on shared rows', alternative: 'Selection bias',
    }] }],
    ['mcp__study__read', { name: 'input/数据.csv' }],
    ['ResearchStudy', { action: 'inspect' }],
    ['ResearchStudy', { action: 'analyze', objective: 'error', columns: { reference: 'obs', estimate: 'estimate' } }],
    ['ResearchStudy', { action: 'review', assessments: [{
      id: 'error', verdict: 'blocked', claim: 'Independent replication is pending', limitation: 'No second sample',
    }] }],
    ['mcp__study__summarize', { name: 'input/数据.csv', column: 'obs', compare: 'estimate' }],
    ['mcp__study__write', { name: 'analysis.py', text: 'print(1 + 3)' }],
  ]
  const scripted = baseline ? steps.filter(([name]) => name !== 'ResearchStudy') : steps
  const names = new Set<string>()
  const mock = startMockLlmServer((request): MockReply => {
    for (const tool of request.tools ?? []) if (tool.name) names.add(tool.name)
    const results = (request.messages ?? []).flatMap(message =>
      Array.isArray(message.content) ? message.content.filter(block => block.type === 'tool_result') : [])
    const n = results.length
    const step = scripted[n]
    const input = { ...step?.[1] }
    if (input.action === 'analyze') {
      // Resolve the handle from the real tool response. The model fixture does not know it in advance.
      const inspect = results.at(-1)?.content
      if (typeof inspect === 'string') input.source = JSON.parse(inspect).receipts?.[0]?.id
    }
    return step ? { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: step[0], id: 'study_' + n, input },
    ] } : { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Finished.' }] }
  })
  try {
    const args = [...f.args, '--allow-live', '--max-turns', '9', ...(baseline ? ['--baseline'] : [])]
    const receipt = await runStudy(parseStudyArgs(args), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(receipt.status).toBe('completed')
    expect([...names].sort()).toEqual([...studyNames, ...(baseline ? [] : ['ResearchStudy'])].sort())
    expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toContain('Finished.')
    expect(readFileSync(join(f.out, 'files', 'analysis.py'), 'utf8')).toBe('print(1 + 3)')
    const raw = readFileSync(join(f.out, 'summary.json'), 'utf8')
    expect(raw).not.toContain('fixture-key')
    expect(raw).not.toContain(f.root)
    expect(raw).not.toContain('print(1 + 3)')
    expect(raw).not.toContain('obs,estimate')
    expect(raw).not.toContain('Selection bias')
    expect(raw).not.toContain('No second sample')
    const saved = JSON.parse(raw)
    expect(saved.calls.map((item: { tool: string }) => item.tool)).toEqual(scripted.map(([name]) => name))
    if (!baseline) {
      expect(saved.calls[0]).toMatchObject({ action: 'plan', status: 'planned' })
      expect(saved.calls[2]).toMatchObject({
        action: 'inspect', status: 'working', failed: false, issueCount: 0, blocked: 0, receiptCount: 1,
      })
      expect(saved.calls[3]).toMatchObject({ action: 'analyze', status: 'computed' })
      expect(saved.calls[4]).toMatchObject({ action: 'review', status: 'partial', blocked: 1 })
    }
    expect(saved.permissions.available).toEqual([...names].sort())
    expect(saved.tools.map((event: { tool: string }) => event.tool)).toEqual(['read', 'summarize', 'write'])
    expect(saved.output[0].sha256).toHaveLength(64)
    expect(saved.evidence).toMatchObject({
      sourcesConsulted: ['input/数据.csv'], statisticsComputed: baseline ? 1 : 2,
      mcpSummaries: 1, studyAnalyses: baseline ? 0 : 1, filesCreated: 1, scriptsExecuted: 0, failedCalls: 0,
    })
    expect(saved.usage.output_tokens).toBeGreaterThan(0)
    expect(saved).toMatchObject({ resultError: false, stopReason: 'end_turn' })
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 60_000)
