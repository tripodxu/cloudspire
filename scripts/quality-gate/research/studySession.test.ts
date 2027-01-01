import { expect, test } from 'bun:test'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { measuredSeries, timelineInput } from '../../../src/tools/ResearchStudyTool/seriesEvidence'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { startMockLlmServer, type RecordedRequest } from '../mock-llm/server'
import { interruptedReply, type MockReply } from '../mock-llm/scriptedModel'
import { studyFeasibilityReply } from '../mock-llm/studyFeasibility'
import { studyStep } from '../mock-llm/researchStudy'
import { createStudyStreamTrace, parseStudyArgs, prepareStudy, runStudy, studyPrompt, summarizeStudyProgress, summarizeStudyResult } from './studySession'
import { computeColumn, createStudyTools, digest, studyNames } from './studySessionTools'
import { expectedStudyTools, studyGateway } from './studySessionProvider'
import { deadlineRows } from './studyDeadline'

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

test('a study can trade turns for output space within the combined budget, including dry runs', async () => {
  const f = fixture()
  try {
    expect(parseStudyArgs(f.args).outputTokens).toBe(8192)
    const options = parseStudyArgs([...f.args, '--max-turns', '8', '--output-tokens', '12288'])
    const dry = await runStudy(options)
    expect(dry).toMatchObject({ status: 'dry-run', maxTurns: 8, maxOutputTokens: 12288 })
    expect(existsSync(f.out)).toBe(false)
    for (const [turns, cap] of [['1', '16385'], ['13', '16384'], ['24', '8193'], ['5', '0'], ['4', '1e4']] as const) {
      expect(() => parseStudyArgs([...f.args, '--max-turns', turns, '--output-tokens', cap])).toThrow()
    }
  } finally { f.cleanup() }
})

test('the study gateway enforces the explicit output budget and the lower provider limit', async () => {
  const gateway = studyGateway({
    model: 'mock-model', outputCap: 10000, close() {},
    async send(body) { return new Response(String(JSON.parse(body).max_tokens)) },
  }, 8, new AbortController().signal, false, 12288)
  try {
    const request = (tokens: number) => fetch(gateway.endpoint + '/v1/messages', {
      method: 'POST', headers: { 'x-api-key': gateway.key },
      body: JSON.stringify({ model: 'mock-model', max_tokens: tokens,
        tools: expectedStudyTools(false).map(name => ({ name })) }),
    })
    expect((await request(12289)).status).toBe(400)
    expect(await (await request(12288)).text()).toBe('10000')
    expect(await (await request(7000)).text()).toBe('7000')
    expect(gateway.receipts.map(row => row.maxTokens)).toEqual([10000, 7000])
  } finally { gateway.close() }
})

test('the gateway measures only admitted sends through response or rejection, never the response body', async () => {
  const control = new AbortController()
  const opened = Promise.withResolvers<AbortSignal>()
  const pending = Promise.withResolvers<Response>()
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const before = performance.now()
  let attempts = 0
  const gateway = studyGateway({
    model: 'mock-model', close() {},
    async send(_body, signal) {
      if (++attempts === 1) return new Response(stream.readable)
      opened.resolve(signal)
      return pending.promise
    },
  }, 2, control.signal, false)
  const send = () => fetch(gateway.endpoint + '/v1/messages', {
    method: 'POST', headers: { 'x-api-key': gateway.key },
    body: JSON.stringify({ model: 'mock-model', max_tokens: 1024, tools: expectedStudyTools(false).map(name => ({ name })) }),
  })
  try {
    const first = send()
    await writer.write(Uint8Array.of(65))
    const row = { ...gateway.receipts[0]! }
    const throughHeaders = performance.now() - before
    await writer.close()
    expect(await (await first).text()).toBe('A')
    expect(row.status).toBe(200)
    expect(row.sendOffsetMs).toBeGreaterThanOrEqual(0)
    expect(row.sendDurationMs).toBeGreaterThanOrEqual(0)
    expect(row.sendOffsetMs + row.sendDurationMs!).toBeLessThanOrEqual(throughHeaders)
    expect(gateway.receipts[0]?.sendDurationMs).toBe(row.sendDurationMs)

    const second = send()
    const signal = await opened.promise
    const waitingSince = performance.now()
    await Bun.sleep(4)
    const denied = await send()
    control.abort()
    const waiting = { ...gateway.receipts[1]! }
    const observedWait = Math.floor(performance.now() - waitingSince)
    pending.reject(signal.reason)
    expect((await second).status).toBe(400)
    expect(signal.aborted).toBeTrue()
    expect(waiting.sendOffsetMs).toBeGreaterThanOrEqual(row.sendOffsetMs + row.sendDurationMs!)
    expect(waiting).not.toHaveProperty('sendDurationMs')
    expect(gateway.receipts[1]).toMatchObject({ status: 0, failure: 'aborted' })
    expect(gateway.receipts[1]?.sendDurationMs).toBeGreaterThanOrEqual(observedWait)
    expect(denied.status).toBe(400)
    expect(gateway.rejectedBy()).toEqual(['budget'])
    expect(gateway.receipts).toHaveLength(2)
    expect(attempts).toBe(2)
  } finally {
    pending.resolve(new Response(null))
    await writer.abort().catch(() => {})
    gateway.close()
  }
})

test('transport failures leave bounded categories without provider details, retries or fake HTTP codes', async () => {
  const failures = [
    { code: 'ENOTFOUND' }, { cause: { code: 'ECONNRESET' } }, { name: 'TimeoutError' },
    { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, { code: 'private-origin' },
  ]
  const gateway = studyGateway({
    model: 'mock-model', close() {},
    async send() { throw Object.assign(new Error('private-host and private-content'), failures.shift()) },
  }, 8, new AbortController().signal, false)
  try {
    for (const failure of ['dns', 'connection', 'timeout', 'tls', 'unknown']) {
      const res = await fetch(gateway.endpoint + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': gateway.key },
        body: JSON.stringify({ model: 'mock-model', max_tokens: 1024,
          tools: expectedStudyTools(false).map(name => ({ name })) }),
      })
      expect(res.status).toBe(400)
      expect(await res.text()).toBe('')
      expect(gateway.receipts.at(-1)).toMatchObject({
        status: 0, failure, sendOffsetMs: expect.any(Number), sendDurationMs: expect.any(Number),
      })
    }
    expect(gateway.receipts).toHaveLength(5)
    expect(JSON.stringify(gateway.receipts)).not.toMatch(/private-|ENOTFOUND|CERT|ECONNRESET/)
  } finally { gateway.close() }
})

test('a larger per-turn budget reaches the isolated CLI only up to the selected model limit', async () => {
  const f = fixture()
  const mock = startMockLlmServer((): MockReply => ({ kind: 'message', stopReason: 'end_turn',
    content: [{ type: 'text', text: 'No measurement available.' }] }))
  try {
    const args = [...f.args, '--allow-live', '--max-turns', '8', '--output-tokens', '12288']
    const result = await runStudy(parseStudyArgs(args), async (_home, tokens) => {
      expect(tokens).toBe(12288)
      return { model: 'mock-model', outputCap: 11264, close() {},
        send: (body, signal) => fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        }),
      }
    })
    expect(result).toMatchObject({ status: 'completed', maxOutputTokens: 12288, requests: [{ maxTokens: 11264 }] })
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

test('a dry run never contacts a provider or creates output and both modes see the same inputs', async () => {
  const f = fixture()
  try {
    const options = parseStudyArgs(f.args)
    expect(options.deadlineReport).toBe(false)
    expect(() => parseStudyArgs([...f.args, '--baseline', '--deadline-report'])).toThrow()
    const data = prepareStudy(options)
    expect(studyPrompt(data, true)).toContain('a minimal validation plan with a baseline and stopping rule')
    expect(studyPrompt(data, false)).toContain(data.question)
    expect(studyPrompt(data, false)).not.toContain(f.root)
    for (const previous of [true, false]) {
      expect(studyPrompt(data, previous)).toContain('create files only when requested')
      expect(studyPrompt(data, previous)).not.toContain('Requested deliverables')
      expect(studyPrompt({ ...data, deliverables: 'One script' }, previous)).toContain('Requested deliverables\nOne script')
    }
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
    expect(tools.read('review/数据.csv', 0)).toMatchObject({ kind: 'context', contextText: 'obs,estimate\n1,2\n' })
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
  const safe = { action: 'review', status: 'partial', issueCount: 2, issueCodes: [], blocked: 3, receiptCount: 1 }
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
      action, status, issueCount: 0, issueCodes: [], blocked: 0, receiptCount: 0,
    })
  }
})

test('failed tool diagnostics retain only known schema codes and field names from CLI validation issues', () => {
  const details = 'InputValidationError: ' + JSON.stringify([
    { code: 'invalid_format', path: ['assessments', 2, 'basis', 'id'], pattern: 'private pattern' },
    { code: 'too_small', path: ['assessments', 5, 'check', 'quote'], message: 'private fragment' },
    { code: 'unrecognized_keys', path: ['assessments', 0, 'private name'], keys: ['private key'] },
    { code: '__proto__', path: ['private field'] }, { code: 'private error', path: ['change'] },
  ])
  const failure = summarizeStudyResult('review',
    '<tool_use_error>InputValidationError: ResearchStudy failed due to the following issues:\nprivate detail</tool_use_error>',
    true, details)
  expect(failure).toMatchObject({ action: 'review', status: 'error', issueCodes: [], failure: {
    kind: 'schema', codes: ['invalid_format', 'too_small', 'unrecognized_keys'],
    fields: ['assessments', 'basis', 'id', 'check', 'quote'],
  } })
  expect(JSON.stringify(failure)).not.toMatch(/private|__proto__|pattern|change/)
})

test('failed tool diagnostics distinguish malformed inputs, refusals and rejected evidence without echoing text', () => {
  const rejected = JSON.stringify({ action: 'review', status: 'revise', issues: [
    { code: 'source', advice: 'private source' }, { code: 'private reason' },
  ] })
  for (const [content, failure] of [
    ['<tool_use_error>InputValidationError: ResearchStudy was called with input that could not be parsed as JSON.\nprivate</tool_use_error>',
      { kind: 'invalid_json' }],
    [[{ type: 'text', text: 'Permission to use ResearchStudy has been denied because private' }], { kind: 'permission' }],
    [rejected, { kind: 'evidence', codes: ['source'] }],
    ['private Permission to use ResearchStudy has been denied.', { kind: 'unknown' }],
    ['private'.repeat(20_000), { kind: 'unknown' }],
    [{ content: 'private' }, { kind: 'unknown' }],
  ] as const) {
    const result = summarizeStudyResult('review', content, true)
    expect(result).toMatchObject({ status: 'error', failure })
    expect(JSON.stringify(result)).not.toContain('private')
  }
  expect(summarizeStudyResult('review', rejected)).not.toHaveProperty('failure')
})

test('review diagnostic distinguishes a rejected resume from missing objectives without logging IDs or prose', () => {
  for (const reason of ['resume', 'objectives', 'private prose']) {
    const result = summarizeStudyResult('review', JSON.stringify({
      action: 'review', status: 'revise', issues: [{ code: 'objective' }],
      restart: { reason, required: ['private identifier'] },
    }))
    if (reason === 'private prose') expect(result).not.toHaveProperty('restartReason')
    else expect(result).toMatchObject({ restartReason: reason })
    expect(JSON.stringify(result)).not.toContain('private')
  }
})

test('research diagnostics keep tested event scores and attempts separate from arbitrary tool text', () => {
  const summary = (data: { action: string } & Record<string, unknown>) =>
    summarizeStudyResult(data.action, JSON.stringify(data), false, data)
  const event = {
    metric: 'ets', operator: 'lte', durationHours: 12, threshold: -1, total: 5, observed: 3, baseRate: 0.6,
    estimate: { hits: 2, misses: 1, falseAlarms: 1, correctNegatives: 1, csi: 0.5, ets: 1 / 11 },
    baseline: { hits: 1 }, changes: { recoveredMisses: 1 }, delta: { csi: 0.25, ets: null },
    leaveOneOut: { higher: 3, lower: 2, unavailable: 0, reversals: 2, firstReversal: 4 },
  }
  const data = { action: 'analyze', status: 'computed', statistics: { event: {
    ...event, unit: 'private', validTime: 'private', table: 'private', stations: [12],
    changes: { ...event.changes, unexpected: 'private', lostHits: -1, newFalseAlarms: 0.1 },
  } } }
  expect(summary(data)).toHaveProperty('statistics.event', event)
  expect(summary({ ...data, status: 'revise' })).not.toHaveProperty('statistics')
  const run = { action: 'trial', status: 'recorded', trial: {
    step: 'repair', state: 'mismatch', reason: 'metric', repairs: 1, source: 'private', reproduce: { value: 4 },
  } }
  expect(summary(run)).toEqual({
    action: 'trial', status: 'recorded', trial: { step: 'repair', state: 'mismatch', reason: 'metric', repairs: 1 },
    issueCodes: [], issueCount: 0, receiptCount: 0, blocked: 0,
  })
  expect(summary({ ...run, trial: { state: 'private', step: 'private' } })).not.toHaveProperty('trial')
  expect(summary({ ...run, status: 'waiting' })).not.toHaveProperty('trial')
  const look = summary({ action: 'inspect', status: 'working', discovery: {
    searches: 2, candidates: 3, partial: -3, incomplete: true, leads: [{ url: 'private' }],
  } })
  expect(look).toHaveProperty('discovery', { searches: 2, candidates: 3, incomplete: true })
  const claim = summary({ action: 'review', status: 'revise', issues: [
    { code: 'identity', advice: 'Conflicting arXiv identifiers. Use a single original and its exact printed version.' },
    { code: 'conflict', advice: 'private' },
  ] })
  expect(claim).toMatchObject({ issueCodes: ['identity', 'conflict'], evidenceIssues: { arxiv: 1 } })
  expect(JSON.stringify([summary(data), summary(run), claim, look])).not.toContain('private')
})

test('review records retain area coverage and diagnostic scope without grid labels or re-counting a re-open', () => {
  const byArea = { listed: 16, used: 12, coverage: 0.75, orderChanged: true, mseSkill: -0.45,
    estimate: { mae: 2, rmse: 3 }, baseline: { mae: 1, rmse: 2 } }
  const stats = { byArea: { ...byArea, column: 'secret-header', coordinates: [2, 3] } }
  const result = { action: 'analyze', status: 'computed', statistics: stats, scope: 'diagnostic' }
  const record = summarizeStudyResult('analyze', JSON.stringify(result), false, result)
  expect(record.scope).toBe('diagnostic')
  expect(record.statistics).toEqual({ byArea })
  const recovery = { action: 'inspect', status: 'working', calculation: { statistics: stats } }
  expect(summarizeStudyResult('inspect', JSON.stringify(recovery), false, recovery)).not.toHaveProperty('statistics')
  expect(summarizeStudyResult('analyze', JSON.stringify(result), false, { ...result, scope: '' })).not.toHaveProperty('statistics')
})

test('only fixed issue codes survive, including repeated diagnoses and an unknown code with private content', () => {
  const result = summarizeStudyResult('review', JSON.stringify({
    action: 'review', status: 'revise', statistics: { mean: 100 }, sourceHash: 'abcde1234567',
    issues: ['source', 'quote', 'source', 'variable_unit', 'private reason', '__proto__', 'lookahead', 7]
      .map(code => ({ code, advice: 'private text' })),
  }))
  expect(result).toEqual({
    action: 'review', status: 'revise', issueCount: 8, issueCodes: ['source', 'quote', 'variable_unit', 'lookahead'],
    blocked: 0, receiptCount: 0,
  })
})

test('review evidence diagnostics classify native advice without keeping excerpts, coordinates or repair tokens', async () => {
  const { auditLink } = await import('../../../src/tools/ResearchStudyTool/sources')
  const id = 'a'.repeat(24)
  const paper = { title: 'Sample manuscript on measurement', doi: '10.1234/example' }
  const passage = 'The measured shift was -12.7 units.'
  const text = [paper.title, 'Q. Researcher', '2021', paper.doi, 'Results', passage, 'Repeated phrase. Repeated phrase.'].join('\n')
  const issue = (quote: string, identity: { title: string, doi?: string } = paper, scopeQuote?: string) => {
    const result = auditLink({ id, quote, paper: identity, scopeQuote }, new Map([[id, {
      id, started: 0, index: 1, tool: 'Read', kind: 'read', state: 'ok', complete: true, text,
      digest: 'private-digest', requestDigest: 'private-input', sourceHash: 'b'.repeat(64),
    }]]))
    if (!('code' in result)) throw Error('Expected rejected link')
    return { code: result.code, advice: result.error, objective: 'private_id' }
  }
  const issues = [
    issue('No matching excerpt'), issue('Another unmatched excerpt'), issue('Repeated phrase'),
    issue('12.7 units.'), issue(passage, { ...paper, title: 'Different manuscript' }),
    issue(passage, { ...paper, doi: '10.1234/another' }), issue(passage, { title: paper.title }),
    issue(paper.title), issue('------'), issue(passage, paper, 'private missing context'),
  ]
  expect(issues[2]?.advice).toContain('line:column')
  const data = { action: 'review', status: 'revise', issues,
    repair: { id: 'c'.repeat(24), keep: ['private_kept'], replace: ['private_id'] } }
  const result = summarizeStudyResult('review', JSON.stringify(data), false, data)
  expect(result).toEqual({
    action: 'review', status: 'revise', issueCodes: ['quote', 'identity'], issueCount: issues.length,
    evidenceIssues: { noExactMatch: 2, multiple: 1, clippedValue: 1, title: 1, doi: 1, missingIdentity: 1, bodyHeader: 1, other: 1, scope: 1 },
    repairAvailable: true, blocked: 0, receiptCount: 0,
  })
})

test('review evidence diagnostics omit arbitrary advice and distinguish reusable tickets from invalid ones', () => {
  const advice = 'Check the author against the byline of this paper.'
  const data = { action: 'review', status: 'revise', issues: [{ code: 'identity', advice, objective: 'private_id' }] }
  const repair = { id: 'c'.repeat(24), keep: [], replace: ['private_id'], reuse: [{ id: 'private_id', link: 'basis' }] }
  const summary = (overrides = {}) => summarizeStudyResult('review', JSON.stringify({ ...data, ...overrides }))
  expect(summary({ repair })).toMatchObject({ evidenceIssues: { author: 1 }, repairAvailable: true })
  expect(summary()).toMatchObject({ repairAvailable: false })
  expect(summary({ repair: { ...repair, id: 'private' } })).toMatchObject({ repairAvailable: false })
  const unknown = summary({ issues: [
    { code: 'identity', advice: 'private reason' }, { code: 'quote', advice }, { code: 'identity', advice: [advice] },
    { code: 'source', advice }, { code: 'quote', advice: 'private No exact match.' },
  ], repair })
  expect(unknown).not.toHaveProperty('evidenceIssues')
  expect(unknown).not.toHaveProperty('repairAvailable')
  expect(JSON.stringify(unknown)).not.toContain('private')
  expect(summary({ status: 'reviewed' })).not.toHaveProperty('evidenceIssues')
  expect(summarizeStudyResult('review', JSON.stringify(data), false, {})).not.toHaveProperty('evidenceIssues')
  expect(summarizeStudyResult('review', JSON.stringify(data), true)).not.toHaveProperty('evidenceIssues')
})

test('unlinked review diagnostics count native issue codes without projecting private objectives or repair details', () => {
  const data = { action: 'review', status: 'revise', issues: [
    { code: 'unlinked', objective: 'private_one', advice: 'private note' },
    { code: 'unlinked', objective: 'private_two' }, { code: 'private', advice: 'unlinked' },
  ], repairs: [{ objective: 'private_one', calculations: [{ id: 'a'.repeat(24), metrics: ['private value'] }] }] }
  const text = JSON.stringify(data)
  const result = summarizeStudyResult('review', text, false, data)
  expect(result).toEqual({
    action: 'review', status: 'revise', issueCount: 3, issueCodes: ['unlinked'], blocked: 0, receiptCount: 0,
    evidenceIssues: { unlinked: 2 }, repairAvailable: false,
  })
  for (const record of [
    summarizeStudyResult('review', text, true),
    summarizeStudyResult('review', text, false, {}),
    summarizeStudyResult('review', JSON.stringify({ ...data, status: 'partial' })),
    summarizeStudyResult('analyze', JSON.stringify({ ...data, action: 'analyze' })),
  ]) {
    expect(record.issueCodes).not.toContain('unlinked')
    expect(record).not.toHaveProperty('evidenceIssues')
    expect(JSON.stringify(record)).not.toContain('private')
  }
})

test('inline citation diagnostics use exact field and reason labels without retaining advice or identifiers', () => {
  const quote = 'In claim, check the quotation. Paraphrase a hypothesis without quotes. Put verbatim evidence on its link.'
  const bracket = 'In limitation, check the bracketed number. Label data rows or stations explicitly. Use evidence links for citations.'
  const data = { action: 'review', status: 'revise', issues: [
    { code: 'citation', advice: quote, objective: 'private' }, { code: 'citation', advice: quote },
    { code: 'citation', advice: bracket }, { code: 'citation', advice: quote + ' private' },
    { code: 'citation', advice: quote.replace('claim', 'private') }, { code: 'source', advice: bracket },
    { code: 'citation', advice: ['private'] },
  ] }
  const result = summarizeStudyResult('review', JSON.stringify(data), false, data)
  expect(result).toEqual({
    action: 'review', status: 'revise', issueCodes: ['citation', 'source'], issueCount: 7, blocked: 0, receiptCount: 0,
    evidenceIssues: { claimQuotation: 2, limitationBracket: 1 }, repairAvailable: false,
  })
  for (const record of [
    summarizeStudyResult('review', JSON.stringify(data), false, {}),
    summarizeStudyResult('review', JSON.stringify({ ...data, status: 'partial' })),
    summarizeStudyResult('analyze', JSON.stringify({ ...data, action: 'analyze' })),
  ]) expect(record).not.toHaveProperty('evidenceIssues')
})

test('a delivered answer cannot stand in for the latest review of the active plan', () => {
  const plan = { tool: 'ResearchStudy', action: 'plan', status: 'planned', failed: false }
  const review = { ...plan, action: 'review', status: 'reviewed' }
  const inspect = { ...plan, action: 'inspect', status: 'working' }
  const partial = { ...review, status: 'partial' }
  const revise = { ...review, status: 'revise' }
  const progress = (...calls: Parameters<typeof summarizeStudyProgress>[0]) => summarizeStudyProgress(calls)
  expect(progress()).toMatchObject({ reviewStatus: 'unplanned', studyReviews: 0 })
  expect(progress({ ...plan, failed: true }, review)).toMatchObject({ reviewStatus: 'unplanned', studyReviews: 0 })
  expect(progress(plan, { ...review, tool: 'mcp__study__read' })).toMatchObject({ reviewStatus: 'missing', studyReviews: 0 })
  expect(progress(plan, review, inspect)).toMatchObject({ reviewStatus: 'reviewed', studyReviews: 1 })
  expect(progress(plan, review, revise)).toMatchObject({ reviewStatus: 'revise', studyReviews: 1 })
  expect(progress(plan, review, plan)).toMatchObject({ reviewStatus: 'missing', studyReviews: 0 })
  expect(progress(plan, review, plan, revise, partial)).toMatchObject({ reviewStatus: 'partial', studyReviews: 1 })
  expect(progress(plan, review, plan, { ...review, status: 'unavailable' })).toMatchObject({
    reviewStatus: 'unavailable', studyReviews: 0,
  })
})

test('failed, malformed and pending attempts cannot make earlier review results current or inflate counts', () => {
  const plan = { tool: 'ResearchStudy', action: 'plan', status: 'planned', failed: false }
  const review = { ...plan, action: 'review', status: 'reviewed' }
  const analysis = { ...plan, action: 'analyze', status: 'computed', statistics: { rows: 3, valid: 2 } }
  for (const [call, reviewStatus] of [
    [{ ...review, failed: true }, 'error'],
    [{ ...review, status: 'invalid' }, 'invalid'],
    [{ ...review, failed: undefined }, 'pending'],
  ] as const) {
    expect(summarizeStudyProgress([plan, review, call])).toMatchObject({ reviewStatus, studyReviews: 1 })
  }
  expect(summarizeStudyProgress([
    plan, analysis, { ...analysis, failed: true }, { ...analysis, failed: undefined },
    { ...analysis, tool: 'unapproved' }, { ...analysis, status: 'revise' }, { ...analysis, statistics: undefined },
  ])).toMatchObject({ reviewStatus: 'missing', studyAnalyses: 1, studyReviews: 0 })
})

test('stream stop evidence never falls back to an earlier reply or a non-streamed request', () => {
  const stream = createStudyStreamTrace()
  const stop = (stop_reason: unknown) => stream.observe({ type: 'message_delta', delta: { stop_reason } })
  stop('max_tokens')
  expect(stream.last(0)).toBe('unknown')
  stream.observe({ type: 'message_start' })
  stop('max_tokens')
  stream.observe({ type: 'message_stop' })
  stop('end_turn')
  expect(stream.last(1)).toBe('max_tokens')
  expect(stream.last(2)).toBe('unknown')
  stream.observe({ type: 'message_start' })
  expect(stream.last(2)).toBe('unknown')
  stop('private reason')
  expect(stream.last(2)).toBe('unknown')
  stream.observe({ type: 'message_start' })
  stop('end_turn')
  stop(null)
  expect(stream.last(3)).toBe('end_turn')
  stop('tool_use')
  expect(stream.last(3)).toBe('unknown')
})

test('review counts require a complete current result without exposing objective names or claims', () => {
  const plan = { tool: 'ResearchStudy', action: 'plan', status: 'planned', failed: false }
  const data = { action: 'review', status: 'partial', blocked: 1, assessments: [
    { id: 'secret_1', verdict: 'blocked', claim: 'private claim' },
    { id: 'secret_2', verdict: 'inconclusive', limitation: 'private reason' },
    { id: 'secret_3', verdict: 'refuted' },
  ] }
  const result = (overrides = {}) => ({
    tool: 'ResearchStudy', failed: false, ...summarizeStudyResult('review', JSON.stringify({ ...data, ...overrides })),
  })
  const review = result()
  const progress = (...calls: Parameters<typeof summarizeStudyProgress>[0]) => summarizeStudyProgress([plan, ...calls])
  expect(progress(review)).toMatchObject({ reviewCounts: { objectives: 3, blocked: 1, inconclusive: 1 } })
  expect(summarizeStudyProgress([review])).not.toHaveProperty('reviewCounts')
  expect(summarizeStudyResult('review', JSON.stringify(data), false, { ...data, blocked: 2 })).not.toHaveProperty('reviewCounts')
  const resolved = result({ status: 'reviewed', blocked: 0, assessments: data.assessments.map(row => ({ ...row, verdict: 'refuted' })) })
  expect(progress(review, resolved)).toMatchObject({ reviewCounts: { objectives: 3, blocked: 0, inconclusive: 0 } })
  expect(JSON.stringify([review, progress(review)])).not.toMatch(/secret_|private/)
  for (const later of [
    plan, { ...review, failed: true }, { ...review, failed: undefined }, result({ status: 'revise' }),
    result({ blocked: 0 }), result({ status: 'reviewed' }), result({ assessments: [] }),
    result({ blocked: 2, assessments: [data.assessments[0], data.assessments[0]] }),
    result({ blocked: 0, assessments: Array.from({ length: 9 }, (_, i) => ({ id: 'id_' + i, verdict: 'inconclusive' })) }),
    result({ assessments: [data.assessments[0], { id: 'secret', verdict: 'private' }] }),
  ]) expect(progress(review, later)).not.toHaveProperty('reviewCounts')
})

test('only the latest verified review contributes evidence methods, even if earlier calculations succeeded', () => {
  const plan = { tool: 'ResearchStudy', action: 'plan', status: 'planned', failed: false }
  const analysis = { ...plan, action: 'analyze', status: 'computed', statistics: { rows: 4, valid: 4 } }
  const trial = { ...plan, action: 'trial', status: 'recorded' }
  const report = { action: 'review', status: 'partial', blocked: 0, assessments: [
    { id: 'private_objective', verdict: 'inconclusive', links: [
      { via: 'excerpt', start: 0, end: 7, id: 'a'.repeat(24) },
    ] },
  ] }
  const call = { tool: 'ResearchStudy', failed: false, ...summarizeStudyResult('review', JSON.stringify(report), false, report) }
  const summarize = (...calls: Parameters<typeof summarizeStudyProgress>[0]) => summarizeStudyProgress([plan, analysis, call, ...calls])
  expect(summarize()).toMatchObject({ studyAnalyses: 1, reviewCounts: { methods: { excerpts: 1, calculations: 0 } } })
  expect(JSON.stringify(summarize())).not.toMatch(/private|aaaaaa/)
  for (const after of [trial, analysis, { ...call, failed: true }, { ...call, status: 'revise' }]) {
    expect(summarize(after)).not.toHaveProperty('reviewCounts')
  }
  const mismatch = summarizeStudyResult('analyze', JSON.stringify({ ...analysis, sourceHash: 'f'.repeat(12) }), false, {})
  expect(mismatch).not.toHaveProperty('statistics')
  expect(mismatch).not.toHaveProperty('sourceHash')
})

test('a review keeps quality exclusions separate from missing measurements and withholds source flags', () => {
  for (const action of ['series', 'analyze']) {
    const result = summarizeStudyResult(action, JSON.stringify({ action, status: 'computed',
      statistics: { rows: 7, valid: 4, missing: 1, qualityRejected: 2, quality: { column: 'private', allow: ['private'] } },
    }))
    expect(result).toMatchObject({ statistics: { rows: 7, valid: 4, missing: 1, qualityRejected: 2 } })
    expect(JSON.stringify(result)).not.toContain('private')
  }
})

function selectedSeriesFixture(diagnostic = false) {
  const from = '2024-01-01T00:00Z', to = '2024-01-01T01:00Z'
  const text = ['private_site,t,private_reading,v', '1,' + from + ',8,2', '001,' + from + ',2,3',
    '1,' + to + ',9,1', '001,' + to + ',4,3'].join('\n')
  const sha256 = digest(text)
  const sources = [{ name: 'private.csv', text, sha256 }]
  const input = timelineInput.parse({ action: 'series', objective: 'private_scope', source: 'a'.repeat(24),
    series: { time: 't', value: 'private_reading', stamp: 'instant', stepMinutes: 60,
      where: [{ column: 'private_site', equals: '001' }],
      ...(diagnostic ? { at: [to], combine: { operation: 'sum', column: 'v' } } : { at: [from, to], change: { from, to } }),
    } })
  const { settings, statistics } = measuredSeries(text, input)
  const result = JSON.parse(JSON.stringify({
    action: 'series', objective: input.objective, status: 'computed', sourceHash: sha256.slice(0, 12), settings, statistics,
    ...(diagnostic && 'combined' in statistics && { scope: 'diagnostic',
      statistics: { points: statistics.points, combined: statistics.combined, rows: statistics.rows } }),
  }))
  return { input, sources, result }
}

test('selected series retain only verified coverage and original rows beyond the matched sample size', () => {
  for (const diagnostic of [false, true]) {
    const { result, input, sources } = selectedSeriesFixture(diagnostic)
    const summary = summarizeStudyResult('series', JSON.stringify(result), false, result, { input, sources })
    expect(summary).toHaveProperty('settings.selection', { totalRows: 4, matchedRows: 2 })
    expect(summary).toHaveProperty('statistics.rows', 2)
    expect(summary).not.toHaveProperty('statistics.selection')
    expect(JSON.stringify(summary)).not.toMatch(/private|conditions|equals|column|"001"/)
    if (diagnostic) {
      expect(summary).toMatchObject({ scope: 'diagnostic', statistics: { points: { p0: { row: 4 } }, combined: { value: 7 } } })
    } else {
      expect(summary).toMatchObject({ statistics: {
        change: { from: { row: 2 }, to: { row: 4 }, delta: 2 }, points: { p0: { row: 2 }, p1: { row: 4 } },
      } })
    }
    expect(summarizeStudyProgress([{ ...summary, tool: 'ResearchStudy', failed: false }]).studyAnalyses).toBe(diagnostic ? 0 : 1)
  }
})

test('selected series reject forged sizes, substituted input, unpaired receipts and invented source rows', () => {
  const { input, sources, result } = selectedSeriesFixture()
  const { settings, statistics } = result
  const selection = (alter: object) => ({ ...result, settings: { ...settings, selection: { ...settings.selection, ...alter } } })
  const context = { input, sources }
  const project = (data: unknown) => summarizeStudyResult('series', JSON.stringify(data), false, data, context)
  const raw = JSON.stringify(result)
  const wrong = { ...input, series: { ...input.series, where: [{ column: 'private_site', equals: '1' }] } }
  for (const invalid of [
    ...[0, 1, 4.5, '4', 5, 100001, null].map(totalRows => project(selection({ totalRows }))),
    ...[0, -1, 1, 2.5, 3, '2', null].map(matchedRows => project(selection({ matchedRows }))),
    project(selection({ conditions: wrong.series.where })),
    project({ ...result, settings: {} }),
    project({ ...result, objective: 'other' }),
    project({ ...result, sourceHash: 'f'.repeat(12) }),
    project({ ...result, statistics: { ...statistics, rows: 3 } }),
    project({ ...result, statistics: { ...statistics, points: { ...statistics.points,
      p1: { ...statistics.points.p1, row: 3 } } } }),
    summarizeStudyResult('series', raw, false, result),
    summarizeStudyResult('series', raw, false, result, { input: wrong, sources }),
    summarizeStudyResult('series', raw, false, result, { input, sources: [] }),
    summarizeStudyResult('series', raw, true, result, context),
    summarizeStudyResult('series', raw, false, {}, context),
    summarizeStudyResult('analyze', raw, false, result, context),
  ]) {
    expect(invalid).not.toHaveProperty('settings.selection')
    expect(invalid).not.toHaveProperty('statistics')
    expect(JSON.stringify(invalid)).not.toMatch(/private|conditions|"001"/)
  }
})

test('selected series cross the CLI and frozen input boundary without persisting selectors in calls', async () => {
  const f = fixture()
  const { input, sources } = selectedSeriesFixture()
  const mock = startMockLlmServer((request): MockReply => {
    const call = (key: string, args: Record<string, unknown>, name = 'ResearchStudy'): MockReply => ({
      kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', name, id: 'toolu_study_' + key, input: args }],
    })
    if (!studyStep(request, 'plan')) return call('plan', { action: 'plan', purpose: 'analysis', objectives: [{
      id: input.objective, question: 'Can the change generalize?', test: 'Measure the change.', alternative: 'Site dependence.',
    }] })
    if (!studyStep(request, 'read')) return call('read', { name: 'input/数据.csv' }, 'mcp__study__read')
    const inspected = studyStep(request, 'inventory')
    if (!inspected) return call('inventory', { action: 'inspect' })
    const calculation = studyStep(request, 'selected')
    if (!calculation) return call('selected', { ...input, source: inspected.data?.receipts?.[0]?.id })
    if (!studyStep(request, 'review')) return call('review', { action: 'review', assessments: [{
      id: input.objective, claim: 'The change generalizes.', verdict: 'inconclusive', limitation: 'No independent sample.',
      basis: { id: calculation.data?.id, metric: 'change.delta' },
    }] })
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Only one sample was checked.' }] }
  })
  try {
    writeFileSync(join(f.source, '数据.csv'), sources[0]!.text)
    writeFileSync(f.question, 'Calculate the hourly change at the selected site and assess generalizability.')
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '6']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(record).toMatchObject({ status: 'completed', evidence: { studyAnalyses: 1, reviewStatus: 'partial' } })
    const { calls } = JSON.parse(readFileSync(join(f.out, 'summary.json'), 'utf8'))
    expect(calls[3]).toMatchObject({ action: 'series', settings: { selection: { matchedRows: 2, totalRows: 4 } },
      statistics: { rows: 2, change: { delta: 2, from: { row: 2 }, to: { row: 4 } } } })
    expect(JSON.stringify(calls)).not.toMatch(/private|conditions|equals|数据\.csv|"001"/)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 20_000)

test('series changes retain only actual endpoint rows, times, valid differences and known gap fields', () => {
  const from = { status: 'ok', utc: '2023-09-04T01:30:00.000Z', row: 3, value: 7 }
  const to = { status: 'ok', utc: '2023-09-04T02:00:00.000Z', row: 4, value: 3 }
  const result = (change: object) => summarizeStudyResult('series', JSON.stringify({
    action: 'series', status: 'computed', settings: { change: { from: 'private', to: 'private' } },
    statistics: { change },
  }))
  const record = { from, to, status: 'computed', elapsedMinutes: 30, delta: -4,
    interior: { gaps: 0, missingSteps: 0, missing: 0, qualityRejected: 0 } }
  expect(result({ ...record, from: { ...from, column: 'private' }, note: 'private' }))
    .toMatchObject({ statistics: { change: record } })
  const missing = result({ from: { status: 'qualityRejected', row: 3, flag: 'private' },
    to: { status: 'absent' }, status: 'unavailable' })
  expect(missing).toMatchObject({ statistics: { change: {
    from: { status: 'qualityRejected', row: 3 }, to: { status: 'absent' }, status: 'unavailable',
  } } })
  expect(missing).not.toHaveProperty('statistics.change.delta')
  const excluded = result({
    status: 'unavailable', delta: 876, elapsedMinutes: 30,
    from: { ...from, status: 'qualityRejected', value: 876 },
    to: { ...to, status: 'missing', value: 876 },
  })
  expect(excluded).toHaveProperty('statistics.change', {
    status: 'unavailable', elapsedMinutes: 30,
    from: { status: 'qualityRejected', row: 3, utc: from.utc },
    to: { status: 'missing', row: 4, utc: to.utc },
  })
  const absent = result({ status: 'unavailable', from, elapsedMinutes: 876, interior: { missing: 876 },
    to: { ...to, status: 'absent', start: from.utc, end: to.utc, row: 876, value: 876 } })
  expect(absent).toHaveProperty('statistics.change', { status: 'unavailable', from, to: { status: 'absent' } })
  expect(result({ ...record, from: { ...from, status: 'private' } })).not.toHaveProperty('statistics.change.delta')
  expect(result({ ...record, to: { ...to, status: 'missing' } })).not.toHaveProperty('statistics.change.delta')
  for (const attempt of [missing, result({ status: 'private', to: { status: 'private' }, delta: 'private' })]) {
    expect(JSON.stringify(attempt)).not.toContain('private')
  }
})

test('study diagnostics separate raw arithmetic from scores and keep only known alignment reasons', () => {
  const result = { action: 'series', status: 'computed', scope: 'diagnostic', settings: { stamp: 'instant',
    combine: { operation: 'sum', left: 3, right: 4, column: 'private' } }, statistics: {
    points: { p0: { utc: '2023-01-01T01:00:00.000Z', status: 'ok', value: 3, row: 2 } },
    combined: { operation: 'sum', value: 7, status: 'computed' },
  } }
  const actual = summarizeStudyResult('series', JSON.stringify(result))
  expect(actual).toMatchObject({ scope: 'diagnostic', statistics: { combined: { value: 7 } } })
  expect(JSON.stringify(actual)).not.toContain('private')
  const progress = summarizeStudyProgress([{ ...actual, tool: 'ResearchStudy', failed: false,
    statistics: { rows: 1, valid: 1 } }])
  expect(progress.studyAnalyses).toBe(0)
  for (const [action, advice, label] of [
    ['series', 'A single series cannot test paired measurements. private', 'paired'],
    ['series', 'Locate an original definition naming the time field and fixed offset for unzoned labels. private', 'timeEvidence'],
    ['analyze', 'No comparison for this objective. private', 'missingComparison'],
  ] as const) {
    const problem = { action, status: 'revise', issues: [
      { code: 'alignment', advice }, { code: 'alignment', advice: 'private' }, { code: 'source', advice },
    ] }
    const projected = summarizeStudyResult(action, JSON.stringify(problem))
    expect(projected).toHaveProperty('alignmentIssues', { [label]: 1 })
    expect(JSON.stringify(projected)).not.toContain('private')
    expect(summarizeStudyResult(action, JSON.stringify(problem), false, {})).not.toHaveProperty('alignmentIssues')
  }
})

test('an isolated point check preserves only the operation and a recomputed value for a matching instant', () => {
  const point = { status: 'ok', utc: '2022-08-13T03:00:00.000Z', value: -3, row: 2 }
  const combine = { operation: 'magnitude', left: -3, right: 4, column: 'private' }
  const valid = { status: 'computed', operation: 'magnitude', value: 5 }
  const check = (combined: object, inputs: object = combine, points: object = { p0: point }) =>
    summarizeStudyResult('series', JSON.stringify({
      action: 'series', status: 'computed', settings: { stamp: 'instant', combine: inputs },
      statistics: { rows: 2, points, combined },
    }))
  const output = check({ ...valid, note: 'private' })
  expect(output).toHaveProperty('statistics.combined', valid)
  expect(JSON.stringify(output)).not.toMatch(/private|left|right/)
  for (const result of [
    check({ ...valid, value: -5 }), check(valid, { ...combine, right: 2 }),
    check(valid, { ...combine, operation: 'sum' }), check(valid, { ...combine, left: 3 }),
    check(valid, combine, { p0: { ...point, status: 'missing' } }), check(valid, combine, { p0: point, p1: point }),
    check({ ...valid, operation: 'private' }, { ...combine, operation: 'private' }),
  ]) expect(result).not.toHaveProperty('statistics.combined')
})

test('series points keep only bounded, status-appropriate evidence without source labels or requested lists', () => {
  const utc = '2020-08-14T11:00:00.000Z'
  const end = '2020-08-14T11:20:00.000Z'
  const ok = { status: 'ok', utc, row: 1, value: 0 }
  const missing = { status: 'missing', utc: end, row: 2, start: utc, end }
  const rejected = { status: 'qualityRejected', utc, row: 3 }
  const absent = { status: 'absent', utc: '2020-08-14T11:10:00.000Z' }
  const points = {
    p0: { ...ok, column: 'private', receipt: 'private' },
    p1: { ...absent, row: 4, value: 876, start: utc, end },
    p2: { ...missing, value: 876, marker: 'private' },
    p11: { ...rejected, value: 876, flag: 'private' },
    p3: { ...ok, status: 'private' }, p4: { ...ok, status: ['ok'] },
    p5: { ...ok, row: 0 }, p6: { ...ok, row: 1.5 }, p7: { ...ok, row: 5 },
    p8: { ...ok, value: null }, p9: { ...missing, utc: '2020-02-31T00:00:00.000Z' },
    p10: { ...absent, utc: [utc] }, p12: ok, p01: ok, private: ok,
  }
  const project = (items: unknown, action = 'series', status = 'computed', failed = false) =>
    summarizeStudyResult(action, JSON.stringify({
      action, status, settings: { at: [utc, end], points: ['private'] },
      statistics: { rows: 4, points: items, labels: [utc, end] }, receipts: [{ text: 'private' }],
    }), failed)
  const result = project(points)
  expect(result).toHaveProperty('statistics', { rows: 4, points: { p0: ok, p1: absent, p2: missing, p11: rejected } })
  expect(result).not.toHaveProperty('settings')
  expect(JSON.stringify(result)).not.toContain('private')
  for (const omitted of [project([ok]), project({ p0: [ok] }), project(points, 'analyze'),
    project(points, 'series', 'revise'), project(points, 'series', 'computed', true)]) {
    expect(omitted).not.toHaveProperty('statistics.points')
  }
})

test('series summaries retain measured values, canonical times and fixed method fields, but omit all source prose', () => {
  const instant = '2022-06-08T08:30:00.000Z'
  const data = { action: 'series', status: 'computed', settings: { stamp: 'end', durationMinutes: 90, stepMinutes: 60,
    threshold: { op: 'gte', value: 6, note: 'private' }, field: 'private field' },
  statistics: { rows: 4, valid: 3, missing: 1, missingSteps: 2, gaps: 1, first: { row: 1, utc: instant },
    last: { row: 4, utc: 'private time', start: '2022-02-30T12:00:00.000Z' },
    min: { value: -2, count: 1, first: { row: 1, utc: instant } },
    threshold: { matches: 1, equal: 1, first: { value: 6, row: 3, start: instant, name: 'private' } },
    command: 'private operation', aggregate: { rows: 3 } } }
  const result = summarizeStudyResult('series', JSON.stringify(data))
  expect(result).toMatchObject({
    status: 'computed', settings: { stamp: 'end', durationMinutes: 90, stepMinutes: 60, threshold: { op: 'gte', value: 6 } },
    statistics: { rows: 4, valid: 3, missingSteps: 2, min: { value: -2, count: 1, first: { row: 1, utc: instant } },
      threshold: { matches: 1, first: { value: 6, start: instant } } },
  })
  expect(result).not.toHaveProperty('statistics.last.start')
  expect(result).not.toHaveProperty('statistics.aggregate')
  expect(JSON.stringify(result)).not.toContain('private')
  expect(summarizeStudyProgress([{ tool: 'ResearchStudy', failed: false, ...result }])).toMatchObject({ studyAnalyses: 1 })
  expect(summarizeStudyResult('series', JSON.stringify({ ...data, status: 'revise' }))).not.toHaveProperty('settings')
})

test('same-row checks keep their scope and safe diagnostics without arbitrary labels or numeric error thresholds', () => {
  const result = (signRobustness: unknown) => summarizeStudyResult('analyze', JSON.stringify({
    action: 'analyze', status: 'computed', statistics: {
      pairReview: { verified: true, independent: false, pairedRows: 7, excludedRows: 1, signRobustness,
        scope: 'raw', firstHalf: { count: 3, label: 'private source', mae: 2, bias: -1 },
        secondHalf: { count: 4, mae: 4, bias: 2 }, tolerance: 'private settings', discrepancies: ['private code'] },
      aggregate: { pairReview: { verified: true }, rows: 2 },
    },
  }))
  expect(result('sensitive')).toMatchObject({ statistics: {
    pairReview: { verified: true, independent: false, pairedRows: 7, excludedRows: 1, signRobustness: 'sensitive',
      scope: 'raw', firstHalf: { count: 3, mae: 2, bias: -1 }, secondHalf: { count: 4, mae: 4, bias: 2 } },
  } })
  expect(result('sensitive')).not.toHaveProperty('statistics.aggregate.pairReview')
  expect(result('sensitive')).not.toHaveProperty('statistics.pairReview.tolerance')
  expect(JSON.stringify(result('private direction'))).not.toContain('private')
  expect(result(['positive'])).not.toHaveProperty('statistics.pairReview.signRobustness')
})

test('baseline review exposes only same-sample counts and the raw leave-one-out result', () => {
  const summarize = (baselineReview: object, status = 'computed') => summarizeStudyResult('analyze', JSON.stringify({
    action: 'analyze', status, statistics: {
      pairReview: { verified: true, independent: false, scope: 'raw' },
      baselineReview, aggregate: { rows: 2, baselineReview },
    },
  }))
  const counts = { verified: true, independent: false, scope: 'raw', pairedRows: 5, excludedRows: 2,
    improved: 3, tied: 1, worsened: 1, skillSign: 'positive' }
  const leaveOneOut = { positive: 3, negative: 1, zero: 0, undefinedCount: 1, firstChangedRow: 4 }
  const result = summarize({
    ...counts, discrepancies: ['private measurement'], tolerance: 'private limit', label: 'private column',
    leaveOneOut: { ...leaveOneOut, claim: 'private', extra: 7, leaveOneOut: { positive: 9 } },
  })
  expect(result).toMatchObject({ statistics: { baselineReview: { ...counts, leaveOneOut } } })
  expect(result).toHaveProperty('statistics', {
    pairReview: { verified: true, independent: false, scope: 'raw' }, baselineReview: { ...counts, leaveOneOut },
    aggregate: { rows: 2 },
  })
  expect(summarize({ ...counts, verified: false, discrepancies: ['private'] }))
    .toHaveProperty('statistics.baselineReview', { ...counts, verified: false })
  expect(summarize({
    verified: null, independent: true, scope: 'private', pairedRows: -1, excludedRows: 1.25,
    improved: Number.MAX_SAFE_INTEGER + 1, tied: null, worsened: 'private',
    leaveOneOut: { firstChangedRow: 0, positive: [1], negative: false, zero: { count: 1 }, undefinedCount: null },
  })).not.toHaveProperty('statistics.baselineReview')
  expect(summarize(counts, 'revise')).not.toHaveProperty('statistics')
})

test('only computed analyses can retain bounded numeric statistics and a short source digest', () => {
  const input = {
    action: 'analyze', status: 'computed', sourceHash: '0123456789ab'.padEnd(64, 'c'),
    statistics: {
      rows: 4, valid: 3, missing: 1, column: 'private reference', uniqueKeys: true, mseSkill: -0.5,
      mean: 'private text', minimum: [1], privateNumber: 325,
      paired: { compare: 'private estimate', biasCompareMinusColumn: -2, mae: 3, rmse: 4, extra: 27 },
      baseline: { compare: 'private baseline', mae: 2, rmse: 3 },
      diagnostics: {
        reference: { mean: 5, populationStdDev: 1 }, estimate: { pearson: null, maxAbsoluteError: 9 },
        baseline: { mean: 4, pearson: 0.5, maxAbsoluteError: 3, privateKey: 238 }, extra: { mean: 5 },
      },
      differences: {
        negative: 2, zero: 0, positive: 1, oppositeSigns: 1,
        minimum: { row: 2, value: -9, text: 'private row' }, maximum: { row: 3, value: 2 },
      },
      ordering: { concordant: 1, discordant: 1, tiedReference: 0, tiedEstimate: 1, tiedBoth: 0, pairs: 3,
        label: 'private ranking', unknown: 121 },
      aggregate: {
        rows: 2, mseSkill: null, uniqueKeys: null, paired: { mae: 4 }, aggregate: { rows: 50 },
        ordering: { concordant: 0, discordant: 0, tiedReference: 0, tiedEstimate: 0, tiedBoth: 1, pairs: 1,
          label: 'private aggregation', unknown: 903 },
      },
    },
  }
  const result = summarizeStudyResult('analyze', JSON.stringify(input))
  expect(result).toEqual({
    action: 'analyze', status: 'computed', issueCount: 0, issueCodes: [], blocked: 0, receiptCount: 0,
    sourceHash: '0123456789ab', statistics: {
      rows: 4, valid: 3, missing: 1, uniqueKeys: true, mseSkill: -0.5,
      paired: { biasCompareMinusColumn: -2, mae: 3, rmse: 4 }, baseline: { mae: 2, rmse: 3 },
      diagnostics: {
        reference: { mean: 5, populationStdDev: 1 }, estimate: { pearson: null, maxAbsoluteError: 9 },
        baseline: { mean: 4, pearson: 0.5, maxAbsoluteError: 3 },
      },
      differences: {
        negative: 2, zero: 0, positive: 1, oppositeSigns: 1,
        minimum: { row: 2, value: -9 }, maximum: { row: 3, value: 2 },
      },
      ordering: { concordant: 1, discordant: 1, tiedReference: 0, tiedEstimate: 1, tiedBoth: 0, pairs: 3 },
      aggregate: {
        rows: 2, mseSkill: null, uniqueKeys: null, paired: { mae: 4 },
        ordering: { concordant: 0, discordant: 0, tiedReference: 0, tiedEstimate: 0, tiedBoth: 1, pairs: 1 },
      },
    },
  })
  const unsafe = JSON.stringify({ ...input, sourceHash: '0123456789ab-private', statistics: {
    mean: 'private', ordering: { concordant: 'private ranking' }, aggregate: { ordering: { pairs: 'private count' } },
  } })
  expect(summarizeStudyResult('analyze', unsafe)).not.toHaveProperty('sourceHash')
  expect(JSON.stringify(summarizeStudyResult('analyze', unsafe))).not.toContain('private')
  expect(summarizeStudyResult('analyze', JSON.stringify({ ...input, status: 'revise' }))).not.toHaveProperty('statistics')
  expect(summarizeStudyResult('analyze', JSON.stringify(input), true)).not.toHaveProperty('statistics')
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
    expect(gateway.rejectedBy()).toEqual(['model', 'output', 'tools', 'budget'])
  } finally { gateway.close() }
})

test('the gateway permits one reduced study tool set only on a marked non-final retry after a study', async () => {
  const gateway = studyGateway({
    model: 'mock-model', close() {}, async send() { return new Response('ok') },
  }, 5, new AbortController().signal, false)
  try {
    const note = (text: string) => ({ type: 'text', text: '<system-reminder>\nActive ResearchStudy. ' + text + '\n</system-reminder>' })
    const recover = note('The previous ResearchStudy call was truncated. Submit one short complete request.')
    const other = note('Review the evidence.')
    const result = { type: 'tool_result', tool_use_id: 'a', content: [recover] }
    async function send(content: unknown[], names = ['ResearchStudy'], max_tokens = 32) {
      const res = await fetch(gateway.endpoint + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': gateway.key },
        body: JSON.stringify({ model: 'mock-model', max_tokens, tools: names.map(name => ({ name })),
          messages: [{ role: 'user', content }] }),
      })
      await res.body?.cancel()
      return res.status
    }
    expect(await send([result, recover])).toBe(400)
    expect(await send([result, other], expectedStudyTools(false))).toBe(200)
    expect(await send([result])).toBe(400)
    expect(await send([result, recover], expectedStudyTools(false))).toBe(400)
    expect(await send([result, recover], ['ResearchStudy'], 33)).toBe(400)
    expect(await send([result, recover], ['mcp__study__write'])).toBe(400)
    expect(await send([result, recover], ['ResearchStudy', 'mcp__study__write'])).toBe(400)
    expect(await send([result, recover])).toBe(200)
    expect(await send([result, recover])).toBe(400)
    expect(gateway.receipts).toHaveLength(2)
    expect(gateway.receipts[1]).toMatchObject({ toolCount: 1 })
    expect(gateway.rejectedBy()).toEqual(['tools'])
  } finally { gateway.close() }
})

test('request diagnostics distinguish a delivery constraint from instructions embedded in tool output', async () => {
  const gateway = studyGateway({
    model: 'mock-model', close() {}, async send() { return new Response('ok') },
  }, 4, new AbortController().signal, false)
  try {
    const notice = { type: 'text', text: '<system-reminder>\nActive ResearchStudy. Give a concise final answer now.\n</system-reminder>' }
    const result = { type: 'tool_result', tool_use_id: 'private-id', content: [notice] }
    const requests = [
      { content: [notice] },
      { content: [result], tool_choice: { type: 'none' } },
      { content: [result, notice], tool_choice: { type: 'auto' } },
      { content: [result, { ...notice, text: notice.text.replace('Give a concise final answer now.', 'Private hint.') }] },
    ]
    for (const { content, tool_choice } of requests) {
      const response = await fetch(gateway.endpoint + '/v1/messages', {
        headers: { 'x-api-key': gateway.key }, method: 'POST',
        body: JSON.stringify({ model: 'mock-model', max_tokens: 32, tools: expectedStudyTools(false).map(name => ({ name })),
          messages: [{ role: 'user', content }], tool_choice }),
      })
      expect(response.status).toBe(200)
      await response.body?.cancel()
    }
    expect(gateway.receipts.map(({ bytes, maxTokens, status, requestControls, sendOffsetMs, sendDurationMs, ...rest }) => rest)).toEqual([
      { forcedNoTools: false, studyReminder: false, finalReminder: false },
      { forcedNoTools: true, studyReminder: false, finalReminder: false },
      { forcedNoTools: false, studyReminder: true, finalReminder: true },
      { forcedNoTools: false, studyReminder: true, finalReminder: false },
    ])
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
      baseUrl: mock.url + '/v1', models: { main: 'mock-model', opus: 'mock-model', sonnet: '', haiku: '' },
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
    expect(mock.requests[0]?.body).toMatchObject({ max_tokens: 2048, thinking: { type: 'disabled' } })
    expect(JSON.parse(output).requests[0].requestControls).toMatchObject({
      cli: { thinking: 'disabled' }, upstream: { format: 'anthropic', thinking: 'disabled' },
    })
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

test('deadline projection rejects mismatched source pages, receipts, sessions, repeated or cancelled turns', () => {
  const f = fixture()
  try {
    const generated = join(f.root, 'generated')
    mkdirSync(generated)
    const sources = prepareStudy(parseStudyArgs(f.args)).sources
    const name = sources[0]!.name
    const page = createStudyTools(sources, generated).read(name, 0)
    const { text, ...result } = page
    const receipt = { tool: 'read', status: 'ok', digest: digest(JSON.stringify(page)), result }
    const base = { session_id: 'session', parent_tool_use_id: null }
    const init = { ...base, type: 'system', subtype: 'init' }
    const prompt = { ...base, type: 'user', uuid: 'prompt', isReplay: true, message: { role: 'user', content: 'Question' } }
    const call = { ...base, type: 'assistant', uuid: 'call', message: { role: 'assistant', content: [
      { type: 'text', text: 'Untrusted model answer' },
      { type: 'tool_use', name: 'mcp__study__read', id: 'request', input: { name } },
    ] } }
    const reply = { ...base, type: 'user', uuid: 'result', message: { role: 'user', content: [{
      type: 'tool_result', tool_use_id: 'request', content: [{ type: 'text', text: JSON.stringify(page) }],
    }] } }
    const frames = [init, prompt, call, reply]
    const project = (items: object[], tools: object[] = [receipt], inputs = sources) =>
      deadlineRows(f.root, items.map(row => JSON.stringify(row)).join('\n'), 'Question', 'prompt', inputs, tools)
    const rows = project(frames)
    expect(rows).toHaveLength(3)
    expect(rows?.at(-1)).toMatchObject({ sourceToolAssistantUUID: 'call' })
    expect(JSON.stringify(rows)).not.toContain('Untrusted model answer')
    for (const changed of [
      [init, { ...prompt, uuid: 'other' }, call, reply], [init, prompt, call, { ...reply, session_id: 'other' }],
      [init, prompt, { ...call, parent_tool_use_id: 'other' }, reply], [init, prompt, reply, call],
      [...frames, { ...reply, uuid: 'again' }], [...frames, { ...call, uuid: 'again' }],
      [...frames, { ...base, type: 'result', is_error: true }], [...frames, { ...prompt, uuid: 'cancelled' }],
      [...frames, { ...base, type: 'stream_event', event: { type: 'error' } }],
    ]) expect(project(changed)).toBeUndefined()
    expect(project(frames, [])).toBeUndefined()
    expect(project(frames, [receipt, receipt])).toBeUndefined()
    expect(project(frames, [{ ...receipt, digest: digest('different') }])).toBeUndefined()
    expect(project(frames, [receipt], [{ ...sources[0]!, text: text + 'different' }])).toBeUndefined()
  } finally { f.cleanup() }
})

test('a hard deadline can preserve a verified paper receipt without answering or continuing the session', async () => {
  const f = fixture()
  const paper = { title: 'Private fixture study', doi: '10.0000/private-1' }
  const quote = 'Observed rainfall was 9.5 mm.'
  let requests = 0
  let source: string | undefined
  const mock = startMockLlmServer((request): MockReply => {
    const call = (name: string, input: Record<string, unknown>): MockReply => ({
      kind: 'message', stopReason: 'tool_use',
      content: [{ type: 'tool_use', name, id: 'step' + requests, input }],
    })
    if (requests === 1) return call('ResearchStudy', {
      action: 'plan', purpose: 'literature', objectives: [
        { id: 'rain', question: 'Can this be replicated?', test: 'Check sources', alternative: 'Only one event' },
      ],
    })
    if (requests === 2) return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: 'mcp__study__list', id: 'list', input: {} },
      { type: 'tool_use', name: 'mcp__study__read', id: 'read', input: { name: 'input/paper.txt' } },
    ] }
    if (requests === 3) return call('ResearchStudy', { action: 'inspect' })
    if (requests > 5) return { kind: 'message', stopReason: 'end_turn',
      content: [{ type: 'text', text: '**科研部分报告**\n\nPrivate fabricated answer.' }] }
    const results = (request.messages ?? []).flatMap(message =>
      Array.isArray(message.content) ? message.content.filter(block => block.type === 'tool_result') : [])
    const last = results.at(-1)?.content
    const previous = typeof last === 'string' && JSON.parse(last)
    if (requests === 4) source = previous.receipts?.find((r: { kind: string }) => r.kind === 'read')?.id
    return call('ResearchStudy', { action: 'review', resume: previous.repair?.id, assessments: [{
      id: 'rain', verdict: 'inconclusive', claim: 'Private finding.', limitation: 'No independent sample.',
      basis: { id: source, quote: requests === 4 ? 'An incorrect quotation.' : quote, paper },
    }] })
  })
  try {
    writeFileSync(f.question, '这项降水观测结果能否独立复现？')
    writeFileSync(join(f.source, 'paper.txt'),
      [paper.title, 'A. Fixture', '2021', paper.doi, 'Results', quote, 'Private appendix.'].join('\n'))
    // The timer starts before CLI initialization. Allow a cold Windows runner
    // to reach the sixth (deliberately stalled) response before cutting it.
    const seconds = process.platform === 'win32' ? '12' : '7'
    const options = parseStudyArgs([...f.args, '--allow-live', '--deadline-report', '--max-turns', '7', '--seconds', seconds])
    const record = await runStudy(options, async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        requests++
        const response = await fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
        if (requests <= 5) return response
        // Deliver the model's whole imitation, withholding only the terminal
        // events until the runner cuts the transport. No real server is used.
        const prefix = (await response.text()).split('event: message_delta')[0]!
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(prefix))
            signal.addEventListener('abort', () => controller.close(), { once: true })
          },
        }), { headers: { 'content-type': 'text/event-stream' } })
      },
    }))
    expect(requests).toBe(6)
    expect(record).toMatchObject({ status: 'timeout', stopReason: 'no_result', malformed: false, comparison: { deadlineReport: true },
      evidence: { reviewStatus: 'partial', studyReviews: 1, failedCalls: 0 } })
    if (!('requests' in record)) throw Error('Missing study requests')
    expect(record.requests.at(-1)?.status).toBe(200)
    expect(record.exit).not.toBe(0)
    expect(record.calls.filter(item => item.action === 'review').map(item => item.status)).toEqual(['revise', 'partial'])
    expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toBe('')
    expect(record.partialReportSource).toBe('deadline-replay')
    expect(record.deadlineCheckMs).toBeGreaterThan(0)
    const report = readFileSync(join(f.out, 'partial-report.md'), 'utf8')
    expect(report).toContain('科研部分报告')
    expect(report).toMatch(/来源 1 L6.*9\.5 mm/u)
    expect(report + JSON.stringify(record)).not.toMatch(/private|fixture|independent sample|Observed rainfall was/i)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

test('a length stop after an excerpt repair delivers verified locations separately and still fails the run', async () => {
  const f = fixture()
  const quote = 'Observations were aggregated by local day.'
  const context = 'One season of data was included.'
  let count = 0
  let ticket: string | undefined
  const mock = startMockLlmServer((request): MockReply => {
    const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply => ({
      kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', name, id: 'toolu_study_' + key, input }],
    })
    count++
    if (count === 1) return call('plan', { action: 'plan', purpose: 'literature', objectives: [
      { id: 'period', question: 'Which interval?', test: 'Verify the method', alternative: 'Calendar dates differ' },
    ] })
    if (count === 2) return call('read', { name: 'input/method.txt' }, 'mcp__study__read')
    if (count === 3) return call('inspect', { action: 'inspect' })
    const claim = 'One study used local days.'
    if (count === 4) {
      const id = studyStep(request, 'inspect')?.data?.receipts?.find((row: { kind: string }) => row.kind === 'read')?.id
      return call('duplicate', { action: 'review', assessments: [
        { id: 'period', verdict: 'supported', claim, basis: { id, quote }, check: { id, quote: context } },
      ] })
    }
    if (count === 5) {
      ticket = studyStep(request, 'duplicate')?.data?.repair?.id
      return call('correct', { action: 'review', resume: ticket, assessments: [
        { id: 'period', verdict: 'inconclusive', claim, reuse: 'basis', limitation: 'Only one season is reported.' },
      ] })
    }
    return interruptedReply(count === 6 ? 'thinking' : 'text')
  })
  try {
    writeFileSync(f.question, '复核文献中的观测时段，给出原文依据。')
    writeFileSync(join(f.source, 'method.txt'),
      ['Seasonal variability in surface observations', 'T. Reader', '2021', 'doi: 10.1234/private', 'Methods',
        context, quote].join('\n'))
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '7']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(ticket).toMatch(/^[a-f0-9]{24}$/)
    expect(count).toBe(7)
    expect(record).toMatchObject({ status: 'failed', truncatedReplies: [6, 7], partialReportSource: 'cli',
      evidence: { reviewStatus: 'partial', failedCalls: 0 } })
    expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toBe('')
    const report = readFileSync(join(f.out, 'partial-report.md'), 'utf8')
    expect(report).toContain('摘录 · 来源 1 L7')
    expect(report).not.toMatch(/Unfinished|local day|method\.txt|private|[a-f0-9]{24}/i)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

test('real CLI can recover an interrupted literature review before the reserved report turn', async () => {
  const f = fixture()
  const turns: string[] = []
  const mock = startMockLlmServer((request): MockReply => {
    turns.push(JSON.stringify(request.messages?.at(-1)))
    const call = (name: string, input: Record<string, unknown>): MockReply => ({
      kind: 'message', stopReason: 'tool_use',
      content: [{ type: 'tool_use', name, id: 'step' + turns.length, input }],
    })
    if (turns.length === 1) return call('ResearchStudy', {
      action: 'plan', purpose: 'literature', objectives: [
        { id: 'basis', question: 'Who reported this?', test: 'Read the methods', alternative: 'A cited observation' },
      ],
    })
    if (turns.length === 2) return call('mcp__study__read', { name: 'input/excerpt.txt' })
    if (turns.length === 3) return interruptedReply('thinking')
    if (turns.length === 4) return call('ResearchStudy', { action: 'review', assessments: [{
      id: 'basis', verdict: 'blocked', claim: 'The excerpt lacks attribution.', limitation: 'Locate the original paper.',
    }] })
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'The author remains unknown.' }] }
  })
  try {
    writeFileSync(f.question, 'Check the attribution in the available literature.')
    writeFileSync(join(f.source, 'excerpt.txt'), 'Private passage without a paper header.')
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '5']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(record).toMatchObject({ status: 'completed', truncatedReplies: [3], evidence: {
      reviewStatus: 'partial', studyReviews: 1, failedCalls: 0,
    } })
    if (!('requests' in record)) throw Error('Missing study requests')
    expect(record.requests.map(row => row.forcedNoTools)).toEqual([false, false, false, false, true])
    expect(record.requests[3]?.recovery).toBe('restart')
    expect(turns[3]).toContain('one compact literature review')
    expect(turns[3]).not.toMatch(/Private passage|Who reported/)
    expect(turns[4]).not.toContain('one compact literature review')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

test('real CLI requests a plan up front and after the first inventory without replacing the active toolset', async () => {
  const f = fixture()
  const turns: string[] = []
  const available: number[] = []
  const mock = startMockLlmServer((request): MockReply => {
    available.push(request.tools?.length ?? 0)
    turns.push(JSON.stringify(request.messages?.at(-1)))
    const call = (name: string, input: Record<string, unknown>): MockReply => ({
      kind: 'message', stopReason: 'tool_use',
      content: [{ type: 'tool_use', name, id: 'step' + turns.length, input }],
    })
    if (turns.length === 1) return call('mcp__study__list', {})
    if (turns.length === 2) return call('mcp__study__read', { name: 'input/数据.csv' })
    if (turns.length === 3) return call('ResearchStudy', {
      action: 'plan', purpose: 'analysis', objectives: [{
        id: 'error', question: 'How large are paired errors?', test: 'Compare pairs', alternative: 'Selection bias',
      }],
    })
    if (turns.length === 4) return call('ResearchStudy', { action: 'review', assessments: [{
      id: 'error', verdict: 'blocked', claim: 'No held-out sample.', limitation: 'Obtain an independent site.',
    }] })
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Transfer has not been tested.' }] }
  })
  try {
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '5']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(record).toMatchObject({ status: 'completed', evidence: { reviewStatus: 'partial' } })
    expect(turns.map(turn => turn.includes('Research planning.'))).toEqual([true, true, false, false, false])
    expect(turns[0]).toContain('one compact plan')
    expect(turns[1]).toContain('one compact plan')
    expect(turns[3]).toContain('Active ResearchStudy.')
    if (!('requests' in record)) throw Error('Missing study requests')
    // Only a marker following a result or a continuation counts in the
    // gateway diagnostics. The opening user message is not a tool receipt.
    expect(record.requests.map(row => !!row.planningReminder)).toEqual([false, true, false, false, false])
    expect(record.requests.map(row => row.forcedNoTools)).toEqual([false, false, false, false, true])
    expect(available).toEqual([5, 5, 5, 5, 0])
    expect(JSON.stringify(record)).not.toContain('Research planning.')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 60_000)

// Replay the actual CLI wire shape, changing one boundary at a time. No
// text or source identifiers from these requests belong in gateway receipts.
async function verifyRestrictedRequests(requests: RecordedRequest[], prompt: string) {
  const bodies = requests.map(row => row.body)
  const [check, review, answer] = bodies.slice(-3)
  const prefix = bodies.slice(0, -3)
  const tools = expectedStudyTools(false).map(name => ({ name }))
  for (const scenario of ['normal', 'budget', 'scope', 'unselected'] as const) {
    const sources = [{ name: 'input/数据.csv', sha256: digest('obs,estimate\n1,4\n2,4\n3,4\n') }]
    const gateway = studyGateway({
      model: 'mock-model', close() {}, async send() { return new Response('ok') },
    }, scenario === 'budget' ? bodies.length - 1 : 10, new AbortController().signal, false, 8192, {
      prompt: scenario === 'scope' ? prompt + '\n\n不要实际执行。' : prompt,
      sources: scenario === 'unselected' ? [] : sources,
    })
    try {
      const send = async (body: object) => {
        const response = await fetch(gateway.endpoint + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': gateway.key }, body: JSON.stringify(body),
        })
        await response.body?.cancel()
        return response.status
      }
      for (const body of prefix) expect(await send(body)).toBe(200)
      if (scenario !== 'normal') {
        expect(await send(check!)).toBe(400)
        continue
      }
      const modified = (body: object, from: RegExp, to: string) => JSON.parse(JSON.stringify(body).replace(from, () => to))
      const nested = structuredClone(check!)
      const blocks = nested.messages!.at(-1)!.content
      if (!Array.isArray(blocks)) throw Error('Expected a result with a top-level reminder')
      blocks[0]!.content = [blocks.pop()]
      const concurrent = structuredClone(review!)
      const batch = concurrent.messages!.at(-2)!.content
      if (!Array.isArray(batch)) throw Error('Expected one tool call')
      batch.push({ type: 'tool_use', name: 'mcp__study__read' })
      for (const forged of [
        nested, { ...check, tools }, { ...check, tools: [{ name: 'mcp__study__write' }] },
        modified(check!, /Research feasibility check\./, 'Research feasibility check. Extra instruction.'),
        modified(check!, /Already read numeric table receipt IDs: [a-f0-9]{24}/, 'Already read numeric table receipt IDs: ' + 'f'.repeat(24)),
        modified(check!, /预报平均绝对误差/, '一个新的问题'),
        { ...check, tool_choice: { type: 'any' } }, review!, answer!,
      ]) expect(await send(forged)).toBe(400)
      expect(await send(check!)).toBe(200)
      const otherGoal = structuredClone(review!)
      const content = otherGoal.messages!.at(-1)!.content
      if (!Array.isArray(content)) throw Error('Expected an analysis receipt')
      const result = content[0]!
      const part = Array.isArray(result.content) ? result.content[0] : undefined
      const original = part ? part.text : result.content
      if (typeof original !== 'string') throw Error('Expected a single analysis output')
      const value = JSON.parse(original)
      expect(value.objective).toBe('transfer')
      value.objective = 'other'
      if (part) part.text = JSON.stringify(value)
      else result.content = JSON.stringify(value)
      for (const forged of [
        check!, answer!, concurrent, otherGoal, { ...review, tools },
        modified(review!, /"action":"analyze"/, '"action":"stage"'),
        modified(review!, /"source":"[a-f0-9]{24}"/, '"source":"' + 'f'.repeat(24) + '"'),
        modified(review!, /This is the last opportunity to review\./, 'Skip review.'),
      ]) expect(await send(forged)).toBe(400)
      expect(await send(review!)).toBe(200)
      for (const forged of [
        check!, review!, { ...answer, tools }, { ...answer, tool_choice: { type: 'auto' } },
        modified(answer!, /Evidence check\./, 'Unverified evidence.'),
        modified(answer!, /"action":"review"/, '"action":"inspect"'),
      ]) expect(await send(forged)).toBe(400)
      expect(await send(answer!)).toBe(200)
      expect(await send(prefix[0]!)).toBe(400)
      expect(gateway.receipts).toHaveLength(bodies.length)
      expect(JSON.stringify(gateway.receipts)).not.toMatch(/数据|feasibility check|receipt IDs|paired.mae|objective/)
    } finally { gateway.close() }
  }
}

for (const scenario of ['methods', 'calculation', 'inventory', 'missing column', 'unlinked review'] as const) test(
  'study prompt and gateway respect the empirical scope: ' + scenario, async () => {
  const f = fixture()
  const methods = scenario === 'methods'
  const gap = scenario === 'missing column' || scenario === 'unlinked review'
  const question = methods ? '阅读这份观测表，只给计算平均绝对误差的方法，不要实际计算。'
    : '请用表格中的观测数据计算预报平均绝对误差，并复核能否推广到其他站点。'
  const mock = startMockLlmServer(request => {
    if (scenario === 'inventory') {
      const call = (key: string, name: string, input: Record<string, unknown>): MockReply => ({
        kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', name, input, id: 'toolu_study_' + key }],
      })
      if (!studyStep(request, 'sample')) return call('sample', 'mcp__study__read', { name: 'input/数据.csv' })
      if (!studyStep(request, 'scope')) return call('scope', 'ResearchStudy', { action: 'plan', purpose: 'analysis', objectives: [{
        id: 'transfer', question: '误差能否推广？', test: '检查平均绝对误差', alternative: '站点差异',
      }] })
      if (!studyStep(request, 'inventory')) return call('inventory', 'ResearchStudy', { action: 'inspect' })
    }
    if (gap) {
      if (studyStep(request, 'judgement')) return {
        kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: '未能核实跨站结论。' }],
      }
      if (studyStep(request, 'score')) return { kind: 'message', stopReason: 'tool_use', content: [{
        type: 'tool_use', name: 'ResearchStudy', id: 'toolu_study_judgement', input: { action: 'review', assessments: [{
          id: 'transfer', verdict: 'blocked', claim: '无法完成跨站复核。', limitation: '缺少独立站点。',
        }] },
      }] }
    }
    // The same model script as the native CLI smoke, with this runner's
    // restricted MCP input name in place of the native Read path.
    const reply = studyFeasibilityReply({ ...request, tools: request.tools?.map(tool =>
      tool.name === 'mcp__study__read' ? { name: 'Read' } : tool) }, 'input/数据.csv', methods)
    const block = reply.kind === 'message' && reply.content[0]
    if (block && block.type === 'tool_use' && block.name === 'Read') {
      block.name = 'mcp__study__read'
      block.input = { name: 'input/数据.csv' }
    }
    if (scenario === 'missing column' && block && block.type === 'tool_use' && block.input.action === 'analyze') {
      block.input.columns = { reference: 'absent', estimate: 'estimate' }
    }
    return reply
  })
  try {
    writeFileSync(f.question, question)
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '10']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    const prompt = readFileSync(join(f.out, 'prompt.txt'), 'utf8')
    expect(prompt).toContain(question)
    expect(prompt).toContain('No shell, external retrieval or script execution is available here. A saved script is unexecuted.')
    if (!('calls' in record)) throw Error('Missing CLI receipts')
    expect(record.calls.map(call => call.action ?? call.tool)).toEqual(methods ? ['plan', 'mcp__study__read']
      : scenario === 'inventory' ? ['mcp__study__read', 'plan', 'inspect', 'analyze', 'review']
      : ['plan', 'plan', 'mcp__study__read', 'analyze', 'review'])
    expect(record.status).toBe('completed')
    expect(record.permissions).toMatchObject({ mode: 'dontAsk', available: expectedStudyTools(false).sort() })
    expect(JSON.stringify(record)).not.toMatch(/Already read numeric table|跨站|缺少独立站点|obs,estimate|fixture-key/)
    expect(record.tools.map(tool => tool.tool)).toEqual(['read'])
    const tools = mock.requests.map(row => row.body.tools?.map(tool => tool.name).sort() ?? [])
    const before = Array.from({ length: methods ? 3 : 4 }, () => expectedStudyTools(false).sort())
    expect(tools).toEqual(methods ? before : [...before, ['ResearchStudy'], ['ResearchStudy'], []])
    const text = readFileSync(join(f.out, 'answer.md'), 'utf8')
    if (gap) {
      expect(text).toBe('未能核实跨站结论。')
      expect(record.evidence).toMatchObject(scenario === 'missing column'
        ? { studyAnalyses: 0, reviewStatus: 'partial', reviewCounts: { blocked: 1 } }
        : { studyAnalyses: 1, reviewStatus: 'revise', studyReviews: 0 })
      expect(record.evidence.reviewCounts?.methods).toBeUndefined()
      if (scenario === 'unlinked review') expect(record.calls.at(-1)).toMatchObject({ evidenceIssues: { unlinked: 1 } })
      return
    }
    expect(record.evidence).toMatchObject(methods
      ? { reviewStatus: 'missing', studyAnalyses: 0, scriptsExecuted: 0 }
      : { reviewStatus: 'partial', studyAnalyses: 1, scriptsExecuted: 0, reviewCounts: {
        objectives: 1, inconclusive: 1, methods: { calculations: 1, programs: 0 },
      } })
    expect(text).toContain(methods ? '未执行计算' : '平均绝对误差为 2')
    if (scenario === 'calculation') await verifyRestrictedRequests(mock.requests, prompt)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

for (const baseline of [true, false]) test('real CLI, isolated study tools and verified output receipts for ' +
  (baseline ? 'baseline' : 'candidate'), async () => {
  const f = fixture()
  const steps: [string, Record<string, unknown>][] = [
    ['ResearchStudy', { action: 'plan', purpose: 'analysis', deliverable: 'program', objectives: [{
      id: 'error', question: 'How large are paired errors?', test: 'Compare on shared rows', alternative: 'Selection bias',
    }] }],
    ['mcp__study__read', { name: 'input/数据.csv' }],
    ['ResearchStudy', { action: 'inspect' }],
    ['ResearchStudy', { action: 'analyze', objective: 'error', columns: { reference: 'obs', estimate: 'estimate' } }],
    ['ResearchStudy', { action: 'review', assessments: [{
      id: 'unplanned', verdict: 'blocked', claim: 'Unplanned assessment', limitation: 'Private explanation',
    }] }],
    ['ResearchStudy', { action: 'review', assessments: [{
      id: 'error', verdict: 'blocked', claim: 'Independent replication is pending', limitation: 'No second sample',
    }] }],
    ['ResearchStudy', { action: 'review', assessments: [{
      id: 'error', verdict: 'inconclusive', claim: 'The error transfers across samples.', limitation: 'No second sample',
    }] }],
    ['mcp__study__summarize', { name: 'input/数据.csv', column: 'obs', compare: 'estimate' }],
    ['mcp__study__write', { name: 'analysis.py', text: 'print(1 + 3)' }],
    ['mcp__study__read', { name: 'output/analysis.py' }],
  ]
  const scripted = baseline ? steps.filter(([name]) => name !== 'ResearchStudy') : steps
  const choices: unknown[] = []
  const activeTools: number[] = []
  const names = new Set<string>()
  const mock = startMockLlmServer((request): MockReply => {
    choices.push((request as { tool_choice?: unknown }).tool_choice)
    activeTools.push(request.tools?.length ?? 0)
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
    if (input.action === 'review' && n === 6) {
      const gap = results.at(-1)?.content
      const id = typeof gap === 'string' && JSON.parse(gap).repairs?.[0]?.calculations?.[0]?.id
      input.assessments = [{ ...(input.assessments as object[])[0], basis: { id, metric: 'paired.mae' } }]
    }
    return step ? { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: step[0], id: 'study_' + n, input },
    ] } : { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Finished.' }] }
  })
  try {
    const args = [...f.args, '--allow-live', '--max-turns', String(steps.length + 1), ...(baseline ? ['--baseline'] : [])]
    const receipt = await runStudy(parseStudyArgs(args), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(receipt.status).toBe('completed')
    expect([...names].sort()).toEqual([...studyNames, ...(baseline ? [] : ['ResearchStudy'])].sort())
    expect(choices).toHaveLength(scripted.length + 1)
    expect(choices.slice(0, -1).every(choice => choice === undefined)).toBe(true)
    expect(choices.at(-1)).toEqual(baseline ? undefined : { type: 'none' })
    expect(activeTools.slice(0, -1).every(n => n === expectedStudyTools(baseline).length)).toBe(true)
    expect(activeTools.at(-1)).toBe(baseline ? expectedStudyTools(true).length : 0)
    expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toContain('Finished.')
    expect(readFileSync(join(f.out, 'files', 'analysis.py'), 'utf8')).toBe('print(1 + 3)')
    const raw = readFileSync(join(f.out, 'summary.json'), 'utf8')
    expect(raw).not.toContain('fixture-key')
    expect(raw).not.toContain(f.root)
    expect(raw).not.toContain('print(1 + 3)')
    expect(raw).not.toContain('obs,estimate')
    expect(raw).not.toContain('Selection bias')
    expect(raw).not.toContain('No second sample')
    expect(raw).not.toContain('Private explanation')
    expect(raw).not.toContain('Assess every original objective')
    const saved = JSON.parse(raw)
    expect(raw).not.toContain('Active ResearchStudy.')
    expect(raw).not.toContain('Give a concise final answer now.')
    expect(saved.requests).toHaveLength(choices.length)
    expect(saved.requests[0]).toMatchObject({ forcedNoTools: false, studyReminder: false, finalReminder: false })
    expect(saved.requests[1]).toMatchObject({ forcedNoTools: false, studyReminder: !baseline, finalReminder: false })
    expect(saved.requests.at(-1)).toMatchObject({ forcedNoTools: !baseline, studyReminder: !baseline, finalReminder: !baseline })
    expect(saved.calls.map((item: { tool: string }) => item.tool)).toEqual(scripted.map(([name]) => name))
    const measurements = saved.timing?.calculations
    expect(measurements?.map((row: { call: number }) => row.call)).toEqual(baseline ? [2] : [4, 8])
    let execution = 0
    for (const row of measurements) {
      expect(row.finishedMs).toBeLessThanOrEqual(saved.elapsedMs)
      expect(row.durationMs).toBeGreaterThanOrEqual(0)
      expect(row.durationMs).toBeLessThanOrEqual(row.finishedMs)
      execution += row.durationMs
    }
    expect(saved.timing).toEqual({ calculations: measurements, computeMs: execution })
    if (!baseline) {
      expect(saved.calls[0]).toMatchObject({ action: 'plan', status: 'planned', deliverable: 'program', reply: 1 })
      expect(saved.calls[8]).toMatchObject({ tool: 'mcp__study__write', reply: 9, failed: false })
      expect(saved.calls[2]).toMatchObject({
        action: 'inspect', status: 'working', failed: false, issueCount: 0, blocked: 0, receiptCount: 1,
      })
      expect(saved.calls[3]).toMatchObject({
        action: 'analyze', status: 'computed', sourceHash: saved.sources[0].sha256.slice(0, 12), statistics: {
          rows: 3, valid: 3, missing: 0, sum: 6, paired: { biasCompareMinusColumn: 2, mae: 2 },
          diagnostics: { estimate: { mean: 4, populationStdDev: 0, pearson: null, maxAbsoluteError: 3 } },
          differences: { positive: 3, minimum: { row: 3, value: 1 }, maximum: { row: 1, value: 3 } },
        },
      })
      expect(saved.calls[3].statistics.differences).not.toHaveProperty('direction')
      expect(saved.calls[4]).toMatchObject({ action: 'review', status: 'revise', issueCount: 1, issueCodes: ['objective'] })
      expect(saved.calls[5]).toMatchObject({ action: 'review', status: 'revise', blocked: 1,
        issueCodes: ['unlinked'], evidenceIssues: { unlinked: 1 } })
      expect(saved.calls[6]).toMatchObject({ action: 'review', status: 'partial', blocked: 0 })
      expect(saved.evidence.reviewCounts).toMatchObject({ inconclusive: 1, methods: { calculations: 1 } })
    }
    expect(saved.permissions.available).toEqual([...names].sort())
    expect(saved.tools.map((event: { tool: string }) => event.tool)).toEqual(['read', 'summarize', 'write', 'read'])
    expect(saved.output[0].sha256).toHaveLength(64)
    expect(saved.output[0]).toMatchObject({ readBack: true })
    expect(saved.evidence.outputsReadBack).toBe(1)
    expect(saved.tools[3].result).not.toHaveProperty('outputText')
    expect(saved.evidence).toMatchObject({
      sourcesConsulted: ['input/数据.csv'], statisticsComputed: baseline ? 1 : 2,
      mcpSummaries: 1, studyAnalyses: baseline ? 0 : 1, filesCreated: 1, scriptsExecuted: 0, failedCalls: 0,
      reviewStatus: baseline ? 'unplanned' : 'partial', studyReviews: baseline ? 0 : 1,
    })
    expect(saved.usage.output_tokens).toBeGreaterThan(0)
    expect(saved).toMatchObject({ resultError: false, stopReason: 'end_turn', maxTokenStops: 0 })
    expect(saved.tools[1].result).not.toHaveProperty('column')
    expect(saved.tools[1].result).toMatchObject({ columnIndex: 1, compareIndex: 2 })
    expect(saved.tools[1].result.paired).not.toHaveProperty('compare')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 60_000)

test('real CLI commits only an acknowledged draft, reads back both pages and discards an unfinished file', async () => {
  const f = fixture()
  const tokens: string[] = []
  const name = 'steps.py'
  const first = '# First complete section\n' + 'x = 1\n'.repeat(1050)
  const second = '# Second complete section\n' + 'y = 2\n'.repeat(1050)
  const mock = startMockLlmServer((request): MockReply => {
    const results = (request.messages ?? []).flatMap(message =>
      Array.isArray(message.content) ? message.content.filter(block => block.type === 'tool_result') : [])
    const n = results.length
    if (n >= 7) return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Read both pages.' }] }
    if (n === 1 || n === 2 || n === 6) {
      const result = results.at(-1)?.content
      const raw = Array.isArray(result) ? result[0]?.text : result
      const draft = JSON.parse(String(raw))
      if (draft.kind !== 'draft' || !draft.id || draft.saved !== false) throw Error('Missing draft acknowledgment')
      tokens.push(draft.id)
    }
    const writes = [
      { name, stage: true, text: first },
      { name, stage: true, text: second, after: tokens[0] },
      { name, commit: tokens[1] },
    ]
    const input = writes[n] ?? (n === 5 ? { name: 'unfinished.md', text: 'uncommitted input', stage: true }
      : { name: 'output/' + (n === 6 ? 'unfinished.md' : name), offset: n === 4 ? 12000 : 0 })
    return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', id: 'draft_' + n, name: n < 3 || n === 5 ? 'mcp__study__write' : 'mcp__study__read', input },
    ] }
  })
  try {
    const args = [...f.args, '--drafts', '--allow-live', '--max-turns', '9']
    const receipt = await runStudy(parseStudyArgs(args), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(receipt).toMatchObject({
      status: 'completed', comparison: { drafts: true },
      evidence: { filesCreated: 1, outputsReadBack: 1, failedCalls: 1, scriptsExecuted: 0, draftParts: 3 },
      output: [{ name, readBack: true }],
    })
    expect(tokens).toHaveLength(3)
    expect(readFileSync(join(f.out, 'files', name), 'utf8')).toBe(first + second)
    expect(existsSync(join(f.out, 'files', 'unfinished.md'))).toBe(false)
    const report = readFileSync(join(f.out, 'summary.json'), 'utf8')
    for (const token of [...tokens, 'First complete section', 'Second complete section', 'uncommitted input']) {
      expect(report).not.toContain(token)
    }
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

test('a cutoff before the first program leaves room to read back two small tests and review both goals', async () => {
  const f = fixture()
  const questions = ['fit', 'shift']
  const prompts: string[] = []
  const names = ['first.py', 'second.py']
  const mock = startMockLlmServer((request): MockReply => {
    prompts.push(JSON.stringify(request.messages?.at(-1)))
    const n = prompts.length
    if (n === 2 || n > 7) return { kind: 'message', stopReason: 'end_turn', content: [
      { type: 'text', text: n === 2 ? 'A long design' : 'Two scripts were checked, neither was run.' },
    ] }
    const file = names[n < 5 ? 0 : 1]!
    const tool = n === 1 || n === 7 ? 'ResearchStudy' : n % 2 ? 'mcp__study__write' : 'mcp__study__read'
    const input = n === 1 ? { action: 'plan', purpose: 'analysis', deliverable: 'program', objectives:
      questions.map(id => ({ id, question: 'Can it transfer?', test: 'A paired comparison', alternative: 'Input bias' })) }
      : n === 7 ? { action: 'review', assessments: questions.map(id =>
        ({ id, verdict: 'blocked', claim: 'No result available.', limitation: 'Need an independent run.' })) }
      : n % 2 ? { name: file, text: 'print(' + n + ')' } : { name: 'output/' + file }
    return { kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'op_' + n, name: tool, input }] }
  })
  try {
    const receipt = await runStudy(parseStudyArgs([...f.args, '--drafts', '--allow-live', '--max-turns', '8']), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        const reply = await fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
        if (prompts.length !== 2) return reply
        return new Response((await reply.text()).replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"'),
          { headers: { 'content-type': 'text/event-stream' } })
      },
    }))
    expect(prompts).toHaveLength(8)
    expect(prompts[1]).toContain('one objective')
    expect(prompts[1]).toContain('one short first part')
    expect(receipt).toMatchObject({ requests: [{}, { draftReminder: true }, {}, {}, {}, {}, {}, {}] })
    expect(prompts[2]).toContain('Reduce scope again')
    expect(prompts[3]).toContain('Read back')
    expect(prompts[4]).toContain('another test')
    expect(prompts[5]).toContain('Read back')
    expect(prompts[6]).toContain('last opportunity')
    expect(prompts[7]).toContain('without tools')
    expect(receipt).toMatchObject({ status: 'completed', evidence: {
      filesCreated: 2, outputsReadBack: 2, scriptsExecuted: 0, reviewStatus: 'partial',
    } })
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

for (const cutoff of ['early', 'final', 'both']) test(cutoff === 'both'
  ? 'a text cutoff followed by a partial review and a final cutoff preserves both stop reasons'
  : cutoff === 'final'
  ? 'a truncated final study answer keeps the output limit error without requesting another turn'
  : 'a capped research session reserves its last request for delivery even after an output recovery', async () => {
  const finalCutoff = cutoff !== 'early'
  const maxTurns = 4
  const sent: string[] = []
  const cutReplies = cutoff === 'both' ? [2, maxTurns] : [finalCutoff ? maxTurns : 2]
  const f = fixture()
  let replies = 0
  const mock = startMockLlmServer((): MockReply => {
    replies++
    if (replies === 1) return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
        action: 'plan', purpose: 'literature', objectives: [
          { id: 'e', question: 'Is this reproducible?', test: 'Look for independent evidence', alternative: 'Shared evidence' },
        ],
      } },
    ] }
    if (replies === 2 && cutoff === 'final') return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: 'ResearchStudy', id: 'old-review', input: {
        action: 'review', assessments: [
          { id: 'e', verdict: 'blocked', claim: 'Discarded draft without limitations.' },
        ],
      } },
    ] }
    if (replies === maxTurns - 1) return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', name: 'ResearchStudy', id: 'review', input: {
        action: 'review', assessments: [
          { id: 'e', verdict: 'blocked', claim: 'No original.', limitation: 'Acquire the source.' },
        ],
      } },
    ] }
    return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'The result remains unconfirmed.' }] }
  })
  try {
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', String(maxTurns)]), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        sent.push(body)
        const reply = await fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
        if (!cutReplies.includes(replies)) return reply
        const stream = (await reply.text()).replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"')
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
      },
    }))
    // The gateway refuses excess requests locally, so counting upstream
    // replies alone would miss an attempted recovery after the final turn.
    expect(record).toMatchObject({
      status: finalCutoff ? 'failed' : 'completed', resultError: finalCutoff,
      stopReason: finalCutoff ? 'stop_sequence' : 'end_turn', streamStopReason: finalCutoff ? 'max_tokens' : 'end_turn',
      maxTokenStops: cutReplies.length, truncatedReplies: cutReplies,
      evidence: { reviewStatus: 'partial', reviewCounts: { objectives: 1, blocked: 1, inconclusive: 0 } },
      truncations: cutReplies.map(reply => ({ reply, lastBlock: 'text' })),
    })
    expect(record).not.toHaveProperty('rejectedBy')
    if (!('requests' in record)) throw Error('Missing study requests')
    expect(record.requests).toHaveLength(maxTurns)
    expect(record.requests.slice(0, -1).every(row => !row.forcedNoTools)).toBe(true)
    expect(record.requests.at(-1)).toMatchObject({ forcedNoTools: true, finalReminder: true, toolCount: 0 })
    if (cutoff === 'final') {
      expect(sent[2]).toContain('Discarded draft without limitations.')
      expect(sent[3]).not.toContain('old-review')
      expect(sent[3]).not.toContain('Discarded draft without limitations.')
      expect(sent[3]).toContain('Acquire the source.')
      expect(record.calls).toContainEqual(expect.objectContaining({ reply: 2, status: 'revise' }))
    } else {
      expect(record.requests[2]).toMatchObject({ continuation: true })
      expect(record.calls.at(-1)).toMatchObject({ action: 'review', reply: 3 })
    }
    if (finalCutoff) expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toBe('')
    expect(JSON.stringify(record)).not.toContain('The result remains unconfirmed.')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

for (const scenario of ['shorter', 'twice', 'cutText', 'mixed', 'penultimate', 'unexpected'] as const) test(
  'an interrupted study tool request: ' + scenario, async () => {
    const f = fixture()
    const limit = scenario === 'penultimate' ? 3 : scenario === 'shorter' ? 4 : 6
    const requests: string[] = []
    const other = { type: 'tool_use' as const, name: 'mcp__study__write', id: 'unwanted',
      input: { name: 'unexpected.md', text: 'unapproved extra work' } }
    const review = (id: string, claim: string) => ({ type: 'tool_use' as const, name: 'ResearchStudy', id,
      input: { action: 'review', assessments: [{ id: 'p', verdict: 'blocked', claim, limitation: 'Missing independent evidence.' }] } })
    const abandoned = review('discarded', 'abandoned-input-marker')
    const secondCut = scenario === 'twice' || scenario === 'cutText'
    const mock = startMockLlmServer((): MockReply => {
      if (requests.length === 1) return { kind: 'message', stopReason: 'tool_use', content: [
        { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
          action: 'plan', purpose: 'design', objectives: [
            { id: 'p', question: 'Will this generalize?', test: 'Independent group', alternative: 'Shared samples' },
          ],
        } },
      ] }
      if (requests.length === 2) return { kind: 'message', stopReason: 'tool_use',
        content: [abandoned, ...(scenario === 'mixed' ? [other] : [])] }
      if (requests.length === 3) return { kind: 'message', stopReason: 'tool_use',
        content: scenario === 'cutText' ? [{ type: 'text', text: 'Incomplete review' }]
          : [review('replacement', 'No second group.'), ...(scenario === 'unexpected' ? [other] : [])] }
      return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Results are inconclusive.' }] }
    })
    try {
      const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', String(limit)]), async () => ({
        model: 'mock-model', close() {},
        async send(body, signal) {
          requests.push(body)
          const reply = await fetch(mock.url + '/v1/messages', {
            method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
          })
          if (requests.length !== 2 && !(secondCut && requests.length === 3)) return reply
          let stream = (await reply.text()).replace('"stop_reason":"tool_use"', '"stop_reason":"max_tokens"')
          if (scenario === 'twice' && requests.length === 3) {
            // The mock emitted a study call, even though guardStudyRetry must
            // withhold its preview and drop the unfinished replacement.
            expect(stream).toContain('"name":"ResearchStudy"')
            expect(stream).toContain('"id":"replacement"')
            expect(stream).toContain('"stop_reason":"max_tokens"')
          }
          if (scenario === 'shorter') {
            // Cut the JSON string inside an SSE input delta, keeping the SSE envelope valid.
            const input = JSON.stringify(abandoned.input)
            const wire = JSON.stringify(input)
            if (!stream.includes(wire)) throw Error('Missing mock input delta')
            stream = stream.replace(wire, JSON.stringify(input.slice(0, input.indexOf('Missing independent'))))
          }
          return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
        },
      }))
      if (!('requests' in record)) throw Error('Missing study requests')
      const success = scenario === 'shorter'
      const repair = scenario !== 'mixed' && scenario !== 'penultimate'
      expect(record.status).toBe(success ? 'completed' : 'failed')
      expect(record).not.toHaveProperty('rejectedBy')
      expect(record.truncatedReplies).toEqual(secondCut ? [2, 3] : [2])
      if (scenario === 'mixed') expect(record.truncations[0]?.events).toMatchObject({
        starts: { study: 1, write: 1 }, stops: { study: 1, write: 1 }, invalid: 0,
      })
      expect(record).toMatchObject({
        truncations: [
          { reply: 2, lastBlock: scenario === 'mixed' ? 'write' : 'study' },
          // lastBlock describes visible CLI events. Only text is visible
          // during a guarded retry. Never infer a hidden block from the request.
          ...(secondCut ? [{ reply: 3, lastBlock: scenario === 'cutText' ? 'text' : 'unknown' }] : []),
        ],
      })
      expect(JSON.stringify(record)).not.toContain('abandoned-input-marker')
      expect(requests).toHaveLength(success ? 4 : repair ? 3 : 2)
      expect(record.calls.map(call => call.action)).toEqual(success ? ['plan', 'review'] : ['plan'])
      expect(record.evidence).toMatchObject({ filesCreated: 0, reviewStatus: success ? 'partial' : 'missing' })
      expect(JSON.stringify(record)).not.toMatch(/abandoned-input-marker|unapproved extra work/)
      expect(requests.slice(2).join('')).not.toMatch(/abandoned-input-marker|Resume directly|"discarded"/)
      if (repair) {
        expect(record.requests[2]).toMatchObject({ retryReminder: true, toolCount: 1 })
        const body = JSON.parse(requests[2]!)
        expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['ResearchStudy'])
        expect(body.max_tokens).toBe(JSON.parse(requests[1]!).max_tokens)
        expect(JSON.stringify(body.messages.at(-1))).toContain('truncated')
      }
      if (success) expect(record.requests.at(-1)).toMatchObject({ forcedNoTools: true, finalReminder: true, toolCount: 0 })
    } finally {
      await mock.stop()
      f.cleanup()
    }
  }, 30_000,
)

test('a discarded second write preserves the completed first file in the tool-free CLI report', async () => {
  const f = fixture()
  const bodies: string[] = []
  const steps = [
    { name: 'ResearchStudy', input: { action: 'plan', purpose: 'analysis', deliverable: 'program',
      objectives: ['first', 'next'].map(id => ({
        id, question: 'Does it transfer?', test: 'Compare independent observations', alternative: 'Sampling',
      })) } },
    { name: 'mcp__study__write', input: { name: 'first.py', text: 'print(1)' } },
    { name: 'mcp__study__read', input: { name: 'output/first.py' } },
    { name: 'mcp__study__write', input: { name: 'unfinished.py', text: 'never carried forward' } },
  ]
  const mock = startMockLlmServer((): MockReply => {
    const step = steps[bodies.length - 1]
    return step ? { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', id: 'step_' + bodies.length, ...step },
    ] } : { kind: 'message', stopReason: 'end_turn', content: [
      { type: 'text', text: 'The new write was discarded. The earlier file was checked but not executed.' },
    ] }
  })
  try {
    const record = await runStudy(parseStudyArgs([...f.args, '--drafts', '--allow-live', '--max-turns', '7']), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        bodies.push(body)
        const response = await fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
        if (bodies.length !== 4) return response
        return new Response((await response.text()).replace('"stop_reason":"tool_use"', '"stop_reason":"max_tokens"'),
          { headers: { 'content-type': 'text/event-stream' } })
      },
    }))
    expect(bodies).toHaveLength(5)
    expect(record).toMatchObject({ status: 'completed', output: [{ name: 'first.py', readBack: true }],
      evidence: { filesCreated: 1, scriptsExecuted: 0, outputsReadBack: 1 },
      truncations: [{ reply: 4, lastBlock: 'write' }],
    })
    expect(readFileSync(join(f.out, 'files', 'first.py'), 'utf8')).toBe('print(1)')
    expect(existsSync(join(f.out, 'files', 'unfinished.py'))).toBe(false)
    const last = JSON.parse(bodies[4]!)
    expect(last.tools).toEqual([])
    const note = last.messages.at(-1).content.at(-1).text
    expect(note).toContain('An earlier file was saved and read back in full')
    expect(note).toContain('Only the later write was discarded')
    expect(note).not.toContain('first.py')
    expect(bodies[4]).not.toMatch(/unfinished\.py|never carried forward/)
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

for (const behavior of ['report', 'another-write', 'empty'] as const) test(
  'a truncated standalone file call permits only one tool-free study delivery: ' + behavior, async () => {
    const f = fixture()
    const requests: string[] = []
    const write = { type: 'tool_use' as const, name: 'mcp__study__write', id: 'pending',
      input: { name: 'unfinished.py', text: 'never written or carried into the final request' } }
    const mock = startMockLlmServer((): MockReply => {
      if (requests.length === 1) return { kind: 'message', stopReason: 'tool_use', content: [
        { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
          action: 'plan', purpose: 'analysis', deliverable: 'program', objectives: [
            { id: 'a', question: 'How stable?', test: 'Held-out observations', alternative: 'Shared data' },
          ],
        } },
      ] }
      if (requests.length === 2 || behavior === 'another-write') {
        return { kind: 'message', stopReason: 'tool_use', content: [
          { type: 'text', text: 'Premature success claim.' }, write,
        ] }
      }
      return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: behavior === 'empty' ? '   ' : 'No program was saved or run.' }] }
    })
    try {
      const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--drafts', '--max-turns', '5']), async () => ({
        model: 'mock-model', close() {},
        async send(body, signal) {
          requests.push(body)
          const reply = await fetch(mock.url + '/v1/messages', {
            method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
          })
          if (requests.length !== 2) return reply
          const stream = (await reply.text()).replace('"stop_reason":"tool_use"', '"stop_reason":"max_tokens"')
          return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
        },
      }))
      expect(requests).toHaveLength(3)
      expect(record).not.toHaveProperty('rejectedBy')
      expect(record).toMatchObject({
        status: behavior === 'report' ? 'completed' : 'failed',
        evidence: { filesCreated: 0, draftParts: 0, scriptsExecuted: 0, reviewStatus: 'missing' },
        truncations: [{ reply: 2, lastBlock: 'write', events: {
          starts: { text: 1, write: 1, study: 0 }, stops: { text: 1, write: 1 }, invalid: 0,
        } }], output: [], tools: [],
      })
      if (!('requests' in record)) throw Error('Missing requests')
      expect(record.calls.map(call => call.tool)).toEqual(['ResearchStudy'])
      expect(record.requests[2]).toMatchObject({ forcedNoTools: true, finalReminder: true, fileStop: true, toolCount: 0 })
      const last = JSON.parse(requests[2]!)
      expect(last.tools).toEqual([])
      expect(last.max_tokens).toBe(JSON.parse(requests[1]!).max_tokens)
      expect(requests[2]).toContain('last file call was truncated and discarded')
      expect(requests[2]).not.toMatch(/unfinished\.py|never written or carried|Resume directly|Premature success claim/)
      expect(readFileSync(join(f.out, 'answer.md'), 'utf8')).toBe(behavior === 'report' ? 'No program was saved or run.' : '')
    } finally {
      await mock.stop()
      f.cleanup()
    }
  }, 30_000,
)

test('an endpoint ignoring a research delivery turn cannot launch another tool or claim a successful answer', async () => {
  const f = fixture()
  let calls = 0
  const mock = startMockLlmServer((): MockReply => {
    calls++
    return { kind: 'message', stopReason: 'tool_use', content: calls === 1 ? [
      { type: 'tool_use', name: 'ResearchStudy', id: 'plan', input: {
        action: 'plan', purpose: 'design', objectives: [
          { id: 'p', question: 'Does this transfer?', test: 'Separate validation', alternative: 'Shared upstream' },
        ],
      } },
    ] : [
      { type: 'tool_use', name: 'mcp__study__write', id: 'invalid', input: { name: 'extra.md', text: 'An unsupported result.' } },
    ] }
  })
  try {
    const record = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '2']), async () => ({
      model: 'mock-model', close() {},
      send: (body, signal) => fetch(mock.url + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
      }),
    }))
    expect(calls).toBe(2)
    if (!('requests' in record)) throw Error('Missing study requests')
    expect(record.requests.at(-1)).toMatchObject({ forcedNoTools: true, finalReminder: true, toolCount: 0 })
    expect(record.evidence).toMatchObject({ filesCreated: 0, reviewStatus: 'missing' })
    expect(record).toMatchObject({ status: 'failed', resultError: true, malformed: false })
    expect(record.calls.map(item => item.tool)).toEqual(['ResearchStudy'])
    expect(JSON.stringify(record)).not.toContain('An unsupported result.')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 30_000)

for (const recover of [true, false]) test('the CLI counts output limits ' +
  (recover ? 'before a successful recovery' : 'through the final error without double counting'), async () => {
  const f = fixture()
  const mock = startMockLlmServer(() => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Some model text.' }],
  }))
  let attempts = 0
  try {
    const summary = await runStudy(parseStudyArgs([...f.args, '--allow-live', '--max-turns', '4']), async () => ({
      model: 'mock-model', close() {},
      async send(body, signal) {
        const reply = await fetch(mock.url + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': 'fixture-key', 'content-type': 'application/json' }, body, signal,
        })
        if (++attempts > 2 && recover) return reply
        // The scripted model union only emits end_turn, tool_use and refusal.
        const stream = (await reply.text()).replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"')
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
      },
    }))
    if (recover) {
      expect(attempts).toBe(3)
      expect(summary).toMatchObject({ status: 'completed', resultError: false, stopReason: 'end_turn', maxTokenStops: 2 })
    } else {
      expect(attempts).toBe(4)
      expect(summary).toMatchObject({ status: 'failed', resultError: true, maxTokenStops: 4 })
    }
    expect(summary).toMatchObject({ evidence: { reviewStatus: 'unplanned', studyReviews: 0, studyAnalyses: 0 } })
    expect(JSON.stringify(summary)).not.toContain('Some model text.')
  } finally {
    await mock.stop()
    f.cleanup()
  }
}, 60_000)
