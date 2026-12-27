// bun --no-env-file src/services/research/context/__tests__/context.bench.ts
// Synthetic offline history. No model, no renderer, no production config.
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../../scripts/pr/test-environment.js'
import type { HistoryRow } from '../history.js'

const sessionId = 'offline-session'
const scopeId = 'fixture'
const signal = new AbortController().signal
const sizes = [1, 3, 10, 100, 1000, 10000]
const windows = [32_000, 128_000, 200_000]
const stages = ['goal', 'constraint', 'done', 'failed', 'decision', 'next'] as const
const key = (i: number) => 'SENSOR_' + String(i).padStart(3, '0')
const expected = (i: number) => key(i) + ' current=' + (900013 + i * 3571) + ' λ'
function data(n: number) {
  const answers = Array.from({ length: n }, () => [] as string[])
  for (let i = 0; i < 100; i++) {
    const turn = Math.floor((i * 37 % 100) * n / 100)
    answers[Math.floor(turn / 2)]!.push(key(i) + ' obsolete=' + i)
    answers[turn]!.push(expected(i))
    for (let k = 0; k < 6; k++) answers[(turn + k * 19 + 1) % n]!.push(key(i) + '_copy_' + k + ' candidate=' + i)
  }
  const rows: HistoryRow[] = []
  function add(type: string, content: unknown, sourceToolAssistantUUID?: string) {
    const uuid = 'm' + rows.length
    rows.push({ uuid, type, message: { content }, sourceToolAssistantUUID, parentUuid: rows.at(-1)?.uuid ?? null,
      sessionId, gitBranch: 'fixture', isSidechain: false })
    return uuid
  }
  for (let i = 0; i < n; i++) {
    const task = stages[i]
    add('user', (task ? task + ' keep verbatim ' : 'inspect ') + i)
    if (i % 7 === 0) {
      const id = 'log' + i
      const source = add('assistant', [{ type: 'tool_use', name: 'Read', id, input: { file_path: 'fixture.log' } }])
      add('user', [{ type: 'tool_result', tool_use_id: id, content: 'output line '.repeat(8) }], source)
    }
    add('assistant', [...answers[i]!, 'entry ' + i + ' page '.repeat(i >= n - 24 ? 180 : 25)].map(text => ({ type: 'text', text })))
  }
  return rows
}

function stats(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const percentile = (p: number) => Number(sorted[Math.ceil(p * sorted.length) - 1]!.toFixed(3))
  return { n: values.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
}

function prefix(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  let i = 0
  while (i < Math.min(left.length, right.length) && left[i] === right[i]) i++
  return i
}

// An isolated copy of the product's existing desktop search path. This is
// an index-only comparison on the same JSONL, not a claim that a model has
// access to the index or that an FTS hit constitutes a verified citation.
async function ordinaryIndex(home: string, path: string) {
  const { openSearchContentDatabase } = await import('../../../../server/services/localIndex/searchContentDatabase.js')
  const { createSearchContentIndex } = await import('../../../../server/services/localIndex/searchContentIndex.js')
  const { createSearchContentProjector } = await import('../../../../server/services/localIndex/searchContentProjector.js')
  const started = performance.now()
  const database = openSearchContentDatabase({ path: join(home, 'search.sqlite') })
  try {
    const index = createSearchContentIndex(database, { scope: home })
    const projection = await createSearchContentProjector({ database, index }).projectSource({
      path, projectPath: scopeId, ownerSessionId: sessionId, ownerTranscriptPath: path,
      modifiedAtMs: (await stat(path)).mtimeMs,
    })
    assert(projection.kind === 'indexed' && projection.state === 'ready')
    index.setReadiness({ state: 'ready', discovered: 1, indexed: 1 })
    return {
      indexMs: performance.now() - started,
      storage: database.getStorageStats(),
      query: (value: string) => {
        const result = index.query(value, { limit: 1, matchesPerSession: 5 })
        assert(result)
        const matches = result.sessions[0]?.matches ?? []
        assert(matches.length <= 5 && matches.every(hit => hit.ownerSessionId === sessionId))
        return matches
      },
      [Symbol.dispose]() { database.close() },
    }
  } catch (error) {
    database.close()
    throw error
  }
}

async function measure(n: number) {
  const home = await realpath(process.env.CLOUDSPIRE_TEST_HOME!)
  assert(basename(home).startsWith('context-bench-'))
  assert.equal(process.env.CLAUDE_CONFIG_DIR, join(home, '.claude'))
  const { ContextEngine } = await import('../engine.js')
  const { ContextLedger } = await import('../ledger.js')
  const { VisibleTranscript } = await import('../transcript.js')
  const { excerpt } = await import('../history.js')
  const { projectHistory } = await import('../projection.js')
  const { roughTokenCountEstimationForMessages: count } = await import('../../../tokenEstimation.js')
  const path = join(home, 'session.jsonl')
  const start = performance.now()
  const cpu = process.cpuUsage()
  const rows = data(n)
  const jsonl = rows.map(row => JSON.stringify(row)).join('\n') + '\n'
  await writeFile(path, jsonl)
  const firstBytes = (await stat(path)).size
  const memoryBefore = process.memoryUsage.rss()
  let peak = memoryBefore
  const sample = () => { peak = Math.max(peak, process.memoryUsage.rss()) }
  const reader = () => new VisibleTranscript(path, scopeId, sessionId, 'fixture')
  let source = reader()
  const cold = performance.now()
  const initial = await source.refresh(rows, signal)
  const indexMs = performance.now() - cold
  assert.equal(initial.groups.length, n)
  sample()
  const indexRssDelta = peak - memoryBefore
  const extra: HistoryRow = { type: 'user', uuid: 'append', parentUuid: rows.at(-1)!.uuid, sessionId,
    isSidechain: false, gitBranch: 'fixture', message: { content: 'new prompt' } }
  const suffix = JSON.stringify(extra) + '\n'
  await appendFile(path, suffix)
  const modified = performance.now()
  const warm = await source.refresh([extra], signal)
  const appendMs = performance.now() - modified
  assert.strictEqual(initial, warm)
  assert.equal(warm.groups.length, n + 1)
  using ordinary = await ordinaryIndex(home, path)
  const outcomes = []
  for (const window of windows) {
    const root = join(home, String(window))
    const ledger = new ContextLedger(root, scopeId, sessionId)
    const budget = { model: 'offline-' + window, window, output: 4096 }
    const options = {
      scopeId, sessionId, signal, history: () => source.history, valid: () => source.current(),
      verifySource: source.verify.bind(source), budget: () => budget, ledger,
      toolDirectory: join(root, 'tool-results'), taskDirectory: join(root, 'tasks'),
    }
    let engine = await ContextEngine.open(options)
    const physical: HistoryRow[] = [extra]
    let input = count(physical)
    for (const group of engine.history.groups.slice(0, -1).reverse()) {
      const tokens = count(group.rows)
      if (input + tokens > window - budget.output - 2048) break
      physical.unshift(...group.rows)
      input += tokens
    }
    let compactions = 0
    let verifiedStages = 0
    let restartMs = 0
    let beforeRestart = 0
    const applyMs: number[] = []
    if (n >= 100) {
      for (const [i, stage] of stages.entries()) {
        const ref = excerpt(engine.history.groups[i]!.units[0]!)
        const pin = { sessionId, expectedRevision: engine.revision, requestId: 'stage-' + i, action: 'pin', refs: [ref] }
        assert.equal((await engine.command(pin, signal, stage)).status, 'applied')
      }
      for (let i = 0; i < 10; i++) {
        const group = engine.history.groups[n - 3 - i]!
        const ref = excerpt(group.units[0]!)
        const expectedRevision = engine.revision
        const started = performance.now()
        const input = { sessionId, expectedRevision, requestId: 'preview-' + i, action: 'preview-compact', refs: [ref] }
        const draft = await engine.command(input, signal)
        assert(draft.status === 'preview')
        assert((await engine.preview(draft.previewId, signal))?.groups.length)
        const apply = { sessionId, expectedRevision, requestId: 'apply-' + i, action: 'apply-compact', previewId: draft.previewId }
        if (i === 4) assert.equal((await engine.command(apply, AbortSignal.abort())).status, 'cancelled')
        const done = await engine.command(apply, signal)
        assert.equal(done.status, 'applied')
        assert.deepEqual(await engine.command(apply, signal), done)
        compactions++
        applyMs.push(performance.now() - started)
        if (i === 4) {
          beforeRestart = engine.data.events.length
          const at = performance.now()
          source = reader()
          await source.refresh([extra], signal)
          options.verifySource = source.verify.bind(source)
          engine = await ContextEngine.open(options)
          assert.equal(engine.data.events.length, beforeRestart)
          restartMs = performance.now() - at
        }
        for (const stage of stages) {
          const mark = engine.state(0, 1).plan.find(item => item.kind === stage)
          const match = await engine.run(signal).resolve('memory', mark?.memory)
          assert(match.status === 'verified' && match.quote.startsWith(stage + ' keep verbatim '))
          verifiedStages++
        }
      }
    }
    const view = projectHistory(physical, engine.history, engine.data, 0)
    assert.equal(view.folded.length, compactions)
    const text = JSON.stringify(view.messages)
    const repeated = projectHistory(physical, engine.history, engine.data, 0)
    assert.equal(text, JSON.stringify(repeated.messages))
    assert.deepEqual(view.messages.filter(m => typeof m.message?.content === 'string' && m.type === 'user'),
      physical.filter(m => typeof m.message?.content === 'string' && m.type === 'user'))
    const calls = new Set<string>()
    const results = new Set<string>()
    for (const m of view.messages) {
      if (!Array.isArray(m.message?.content)) continue
      for (const b of m.message.content) {
        if (b.type === 'tool_use') calls.add(b.id)
        if (b.type === 'tool_result') results.add(b.tool_use_id)
      }
    }
    assert.deepEqual(results, calls)
    const run = engine.run(signal)
    const lookup = (query: string) => run.search('memory', 'session', { sourceIds: [sessionId], query, limit: 5 })
    const searchMs: number[] = []
    const verifiedMs: number[] = []
    let hits = 0
    let firstHits = 0
    let ordinaryHits = 0
    let ordinaryFirst = 0
    let ordinaryAbsentHits = 0
    const ordinaryMs: number[] = []
    const ordinaryMissMs: number[] = []
    const missMs: number[] = []
    let absentHits = 0
    let incomplete = 0
    let questionTop = 0
    let questionAbsentHits = 0
    const questionMs: number[] = []
    const questionVerified: number[] = []
    const question = (i: number, subject: string) => i % 2
      ? '请核对 ' + subject + ' 最终更正的读数，保留原文'
      : 'What is the final corrected reading for ' + subject + '?'
    const coldStart = performance.now()
    ordinary.query(key(0))
    const coldBase = performance.now()
    const one = await lookup(key(0))
    const coldHot = performance.now()
    assert(one.status === 'ok' && one.page.refs.length)
    assert.equal((await run.resolve('memory', one.page.refs[0]!)).status, 'verified')
    const first = { index: coldBase - coldStart, search: coldHot - coldBase, verified: performance.now() - coldBase }
    for (let j = -10; j < 100; j++) {
      const i = (j + 100) % 100
      const miss = 'MISSING_SENSOR_' + i
      const originalSearch = () => {
        const time = performance.now()
        const matches = ordinary.query(key(i))
        const after = performance.now()
        const missing = ordinary.query(miss)
        const end = performance.now()
        if (j < 0) return
        ordinaryMs.push(after - time)
        ordinaryMissMs.push(end - after)
        if (matches[0]?.body.includes(expected(i))) ordinaryFirst++
        if (matches.some(match => match.body.includes(expected(i)))) ordinaryHits++
        if (missing.length) ordinaryAbsentHits++
      }
      if (i % 2 === 0) originalSearch()
      const started = performance.now()
      const result = await lookup(key(i))
      const searched = performance.now()
      assert(result.status === 'ok')
      let found = false
      for (const ref of result.page.refs) {
        const answer = await run.resolve('memory', ref)
        assert(answer.status === 'verified')
        if (answer.quote.includes(expected(i))) {
          if (j >= 0 && ref === result.page.refs[0]) firstHits++
          found = true
          break
        }
      }
      const verified = performance.now()
      const absent = await lookup(miss)
      const end = performance.now()
      assert(absent.status === 'ok')
      if (i % 2 !== 0) originalSearch()
      const qStart = performance.now()
      const positive = await lookup(question(i, key(i)))
      const qFound = performance.now()
      assert(positive.status === 'ok')
      const citation = positive.page.refs[0]
      const best = citation && await run.resolve('memory', citation)
      const qEnd = performance.now()
      const missing = await lookup(question(i, miss))
      assert(missing.status === 'ok')
      if (j < 0) continue
      questionMs.push(qFound - qStart)
      questionVerified.push(qEnd - qStart)
      if (best?.status === 'verified' && best.quote.includes(expected(i))) questionTop++
      if (missing.page.refs.length) questionAbsentHits++
      missMs.push(end - verified)
      searchMs.push(searched - started)
      verifiedMs.push(verified - started)
      if (found) hits++
      if (result.page.incomplete) incomplete++
      if (absent.page.refs.length) absentHits++
      if (j % 10 === 0) sample()
    }
    const savedBytes = (await stat(ledger.path).catch(() => null))?.size ?? 0
    const oldRef = excerpt(engine.history.groups.at(-2)!.units[0]!)
    const rewound = await source.refresh(rows.slice(0, 1), signal)
    assert.equal(rewound.owner(oldRef), undefined)
    await source.refresh([extra], signal)
    const originalText = JSON.stringify(physical)
    const literals = (content: string) => Array.from({ length: 100 }, (_, i) => expected(i))
      .filter(value => content.includes(value)).length
    outcomes.push({
      window, reserved: budget.output, hits, firstHits, absentHits, incomplete, compactions, verifiedStages,
      ordinaryHits, ordinaryFirst, ordinaryAbsentHits, ordinaryMs: stats(ordinaryMs),
      missMs: stats(missMs), ordinaryMissMs: stats(ordinaryMissMs),
      first, questionTop, questionAbsentHits, questionMs: stats(questionMs), questionVerified: stats(questionVerified),
      physicalFacts: literals(originalText), projectedFacts: literals(text),
      searchMs: stats(searchMs), verifiedMs: stats(verifiedMs), applyMs: applyMs.length ? stats(applyMs) : null,
      physicalRows: physical.length, inputEstimate: input, projectedEstimate: count(view.messages),
      summaryEstimate: view.summaryTokens, pairedCalls: calls.size, restartMs, savedBytes,
      originalPrefixBytes: prefix(originalText, text), repeatedPrefixBytes: Buffer.byteLength(text),
      extraModelCalls: run.usage().modelCalls,
    })
    sample()
  }
  assert.equal((await stat(path)).size, firstBytes + Buffer.byteLength(suffix))
  return { n, firstBytes, indexMs, appendMs, appendBytes: Buffer.byteLength(suffix), indexRssDelta,
    ordinaryIndexMs: ordinary.indexMs, ordinaryStorage: ordinary.storage,
    peak, cpuUs: process.cpuUsage(cpu), elapsedMs: performance.now() - start, version: Bun.version, outcomes }
}

if (import.meta.main) {
  if (process.argv[2] === '--child') {
    const n = Number(process.argv[3])
    assert(sizes.includes(n))
    console.log(JSON.stringify(await measure(n)))
  } else {
    for (const n of sizes) {
      const home = await realpath(await mkdtemp(join(tmpdir(), 'context-bench-')))
      try {
        const child = Bun.spawn([process.execPath, '--no-env-file', import.meta.path, '--child', String(n)], {
          env: createSandboxedTestEnvironment(home), stdout: 'inherit', stderr: 'inherit',
        })
        assert.equal(await child.exited, 0)
      } finally {
        removeTestSandbox(home, 'context-bench')
      }
    }
  }
}
