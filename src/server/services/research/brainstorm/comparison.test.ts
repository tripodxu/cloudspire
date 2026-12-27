import { expect, test } from 'bun:test'
import { isDeepStrictEqual } from 'node:util'
import { evidenceLinkSchema, resolveResearchSelection } from '../../../../shared/research.js'
import { createArtifacts } from './artifacts.js'
import { answer, meter, publicWorkflow, questions, type Sample } from './comparison.fixture.js'
import { runInput, type RunInput } from './contracts.js'
import { executeBrainstorm } from './workflow.js'

type PublicRow = Awaited<ReturnType<typeof publicWorkflow>>
type Row = Omit<PublicRow, 'publicVotes'> & { publicVotes?: PublicRow['publicVotes'] }
type Mode = 'publicWorkflow' | RunInput['strategy']
const scopeId = 'fixture-scope'
const selection = resolveResearchSelection({ version: 1, brainstorm: true })

async function modern(sample: Sample, strategy: RunInput['strategy']): Promise<Row> {
  const { budget, materials, question, hits } = sample
  const { trace, record } = meter(sample)
  const sent: string[] = []
  const input = runInput.parse({
    requestId: sample.id, language: 'en', chosen: { online: false }, question, materials, strategy, budget,
    model: budget.calls ? { id: 'fixture', kinds: ['artifact'], allowPrivate: false } : undefined,
  })
  const signal = new AbortController().signal
  const start = performance.now()
  const result = await executeBrainstorm({
    runId: 'wf_' + strategy + '-' + sample.id, input, selection, signal, scopeId, current: () => true,
    model: {
      id: 'fixture', label: 'Offline fixture',
      async prepare(request) {
        const { system, content, maxOutputTokens } = request
        const body = JSON.stringify({ system, content, max_tokens: maxOutputTokens })
        return {
          body, outputLimit: maxOutputTokens,
          async send(abort) {
            abort.throwIfAborted()
            sent.push(request.stage)
            const text = answer(sample, request)
            return { text, usage: record(body, text) }
          },
        }
      },
    },
  })
  const duration = performance.now() - start
  expect(result.status).toBe('completed')
  if (!result.report) throw new Error('Missing report for ' + sample.id)
  const { evidence, works, conflicts, candidates } = result.report
  const followup = strategy === 'dispute' && sample.disputed
  const stages = followup ? ['propose', 'challenge', 'dispute'] : ['propose', 'challenge']
  const expected = hits.length && budget.tokens >= 24_000 ? stages.slice(0, budget.calls) : []
  expect(sent).toEqual(expected)
  expect(result.usage).toMatchObject({
    modelCalls: trace.calls, inputTokens: trace.inputTokens, outputTokens: trace.outputTokens,
    modelTokens: trace.inputTokens + trace.outputTokens, reservedTokens: 0, networkRequests: 0,
  })
  expect(result.usage.modelTokens).toBeLessThanOrEqual(budget.tokens)
  expect(result.usage.contextTokens).toBeLessThanOrEqual(budget.tokens)
  expect(trace.pastLimit).toBe(0)

  // Validate every reference against the originally selected units, independent
  // of grouping, candidate order or the model's provisional citation numbers.
  const originals = createArtifacts(scopeId, materials, selection, signal)
  const source = new Map<string, Sample['hits'][number]>()
  for (const item of evidence) {
    const original = hits.find(h => h.title === item.title && h.text === item.quote && h.upstream === item.upstream)
    if (!original) throw new Error('Unselected evidence in ' + sample.id)
    expect(await originals.resolve(item.ref)).toMatchObject({ status: 'verified', quote: original.text })
    source.set(item.ref.digest, original)
  }
  expect(evidence).toHaveLength(hits.length)
  expect(source.size).toBe(hits.length)
  const links = [...works, ...conflicts, ...candidates].flatMap(row => row.links)
  const forged = links.filter(link =>
    !evidenceLinkSchema.safeParse(link).success || !evidence.some(q => isDeepStrictEqual(q.ref, link.ref))
  ).length
  expect(forged).toBe(0)
  const cited = works.filter(work => work.links.length &&
    work.links.every(link => link.claimId === work.id && source.get(link.ref.digest)?.text === work.text))
  expect(cited).toHaveLength(works.length)
  expect(works).toHaveLength(new Set(hits.map(h => h.text)).size)
  if (sample.scenario === 'version') {
    expect(works.flatMap(work => work.versions).sort()).toEqual(['v1.0', 'v2.0'])
  }
  const titles = works.flatMap(work => work.links.map(link => source.get(link.ref.digest)!.title))
  expect([...titles].sort()).toEqual(hits.map(h => h.title).sort())
  const counter = conflicts.flatMap(group => group.links)
    .filter(link => link.relation === 'contradicts' && source.get(link.ref.digest)?.negative)
  expect(counter).toHaveLength(hits.filter(h => h.negative).length)
  expect(candidates).toHaveLength(sent.length ? 1 : 0)
  for (const candidate of candidates) {
    expect(candidate.original).toContain(sample.effect)
    expect(candidate.disputed).toBe(sample.disputed)
    expect(candidate.decision).toBe('open')
    expect(candidate.plan.falsification).not.toBe(candidate.plan.success)
    expect(candidate.plan.variable).toBe(sample.method)
    expect(candidate.plan.measurement).toContain(sample.metric)
    expect(candidate.critiques).toHaveLength(sent.length - 1)
    expect(candidate.links.map(link => source.get(link.ref.digest)!.title).sort()).toEqual([...titles].sort())
    expect(candidate.links.filter(link => link.relation === 'contradicts')).toHaveLength(counter.length)
  }
  return {
    ...trace, duration, titles, forged, facts: works.length, cited: cited.length, counter: counter.length,
    readBytes: evidence.reduce((n, item) => n + Buffer.byteLength(item.quote), 0),
    tiedAsSupport: candidates.filter(c => sample.disputed && !c.disputed).length,
    plans: candidates.length, followups: sent.filter(stage => stage === 'dispute').length,
  }
}

function summarize(rows: Row[], coldMs?: number) {
  const first = rows.slice(0, questions.length)
  const sum = (f: (row: Row) => number) => first.reduce((n, row) => n + f(row), 0)
  const times = rows.map(row => row.duration).sort((a, b) => a - b)
  const quantile = (p: number) => Number(times[Math.ceil(p * times.length) - 1]!.toFixed(3))
  const recalls = questions.flatMap(({ hits }, index) => {
    if (!hits.length) return []
    const retained = hits.filter(h => first[index]!.titles.slice(0, 4).includes(h.title))
    return [new Set(retained.map(h => h.upstream)).size / new Set(hits.map(h => h.upstream)).size]
  })
  return {
    questions: first.length, independentRecallAt4: recalls.reduce((a, b) => a + b, 0) / recalls.length,
    answerable: recalls.length, anchors: sum(r => r.titles.length),
    duplicateRefs: sum(r => r.titles.length - new Set(r.titles).size),
    emptyFalseHits: first.filter((r, i) => !questions[i]!.hits.length && (r.facts || r.plans)).length,
    cited: sum(r => r.cited), facts: sum(r => r.facts), fabricated: sum(r => r.forged),
    counter: sum(r => r.counter), tiedAsSupport: sum(r => r.tiedAsSupport),
    goldCounter: questions.flatMap(q => q.hits).filter(h => h.negative).length,
    plans: sum(r => r.plans), followups: sum(r => r.followups), readBytes: sum(r => r.readBytes),
    calls: sum(r => r.calls), pastLimit: sum(r => r.pastLimit),
    input: sum(r => r.inputTokens), output: sum(r => r.outputTokens),
    timing: { n: times.length, coldMs, p50ms: quantile(0.5), p95ms: quantile(0.95), maxMs: quantile(1) },
    sampledRssMiB: Math.max(...rows.map(r => r.maxRSS)) / 2 ** 20,
  }
}

test('swapped lead time and accumulation do not become an uncited rebuttal in the final report', async () => {
  const materials = [
    { title: 'A', text: 'ERA5 预报时效 24 小时，6 小时累计降水 RMSE 下降了 1 mm。' },
    { title: 'B', text: 'ERA5 预报时效 6 小时，24 小时累计降水 RMSE 增加了 1 mm。' },
  ]
  const input = runInput.parse({
    requestId: 'windows', language: 'zh', chosen: { online: false }, question: 'ERA5 降水 RMSE', materials,
    strategy: 'batch', budget: { calls: 1, tokens: 24_000, concurrency: 1, seconds: 10 },
    model: { id: 'fixture', kinds: ['artifact'], allowPrivate: false },
  })
  const signal = new AbortController().signal
  const result = await executeBrainstorm({
    runId: 'wf_windows', input, selection, signal, scopeId, current: () => true,
    model: {
      id: 'fixture', label: 'Offline fixture',
      async prepare(request) {
        const text = JSON.stringify({ candidates: [{
          statement: 'Check rainfall error', difference: '1 mm', assumption: 'Fixed lead', prediction: 'Lower RMSE',
          counterexample: 'Higher error', uncertainty: 'Sample size',
          plan: { baseline: 'Control', variable: 'Rainfall', data: 'ERA5', measurement: 'RMSE',
            success: 'RMSE < 1 mm', falsification: 'RMSE >= 1 mm', resources: '1 core', stop: 'Missing data' },
          citations: [{ id: 'E1', relation: 'supports' }],
        }] })
        return { body: request.content, outputLimit: request.maxOutputTokens, async send() { return { text } } }
      },
    },
  })
  expect(result.usage).toMatchObject({ modelCalls: 1, networkRequests: 0 })
  const report = result.report!
  const originals = createArtifacts(scopeId, materials, selection, signal)
  expect(report.evidence).toHaveLength(2)
  for (const item of report.evidence) {
    expect(await originals.resolve(item.ref)).toMatchObject({ status: 'verified', quote: item.quote })
  }
  expect(report.candidates[0]!.links.map(link => link.relation)).toEqual(['supports'])
  expect(report.candidates[0]!.disputed).toBe(false)
  expect(report.gaps.join(' ')).toContain('口径')
})

test('the zero-allowance fixture still exposes the historical tie when run as a funded control', async () => {
  const sample = questions.find(q => !q.budget.tokens)!
  const control = await publicWorkflow({ ...sample, budget: { ...sample.budget, calls: 12, tokens: 24_000 } })
  expect(control.publicVotes).toEqual({ oldRuleTies: 1, reportedDisputes: 1 })
  expect(control.tiedAsSupport).toBe(0)
})

test('30 fixed questions through the bundled deep-research and both Brainstorm VM policies', async () => {
  expect(new Set(questions.map(q => q.question)).size).toBe(30)
  const profile = process.env.B06_PROFILE === '1'
  const cpu = process.cpuUsage()
  const modes: Mode[] = ['publicWorkflow', 'batch', 'dispute']
  const rows: Record<Mode, Row[]> = { publicWorkflow: [], batch: [], dispute: [] }
  const cold: Partial<Record<Mode, number>> = {}
  // Optional timing run: one cold, ten warm-up and two measured passes. Rotate
  // order per question. Coverage and cost are always for the first 30 only.
  for (let i = profile ? -11 : 0; i < questions.length * (profile ? 2 : 1); i++) {
    const sample = questions[(i < 0 ? -(i + 1) * 3 : i) % questions.length]!
    for (const mode of modes) {
      const row = mode === 'publicWorkflow' ? await publicWorkflow(sample) : await modern(sample, mode)
      if (i === -11) cold[mode] = row.duration
      if (i >= 0) rows[mode].push(row)
    }
    modes.push(modes.shift()!)
  }
  // Re-evaluate the historical decision rule on the same votes as the current public script.
  const current = rows.publicWorkflow.slice(0, questions.length)
  const mirror = questions.findIndex(q => q.scenario === 'mirror')
  expect(current[mirror]!.titles).toEqual([questions[mirror]!.hits[0]!.title])
  expect(current[questions.findIndex(q => q.scenario === 'tie')]!.publicVotes!.oldRuleTies).toBeGreaterThan(0)
  const oldRuleTies = current.reduce((n, row) => n + row.publicVotes!.oldRuleTies, 0)
  const reportedDisputes = current.reduce((n, row) => n + row.publicVotes!.reportedDisputes, 0)
  // One of the historical 18 disputes came from a zero-allowance question.
  // It now stops before survey. Exercise that same vote pair separately below.
  expect(oldRuleTies).toBe(17)
  expect(reportedDisputes).toBe(oldRuleTies)
  const zero = current[questions.findIndex(q => !q.budget.tokens)]!
  expect(zero.calls).toBe(0)
  expect(zero.pastLimit).toBe(0)
  for (const mode of modes) {
    const metrics = summarize(rows[mode], cold[mode])
    if (mode === 'publicWorkflow') {
      expect(metrics).toMatchObject({ tiedAsSupport: 0, fabricated: 0, cited: metrics.facts })
      if (profile) console.log(mode, JSON.stringify({ ...metrics, oldRuleTies, reportedDisputes }))
      continue
    }
    if (profile) console.log(mode, JSON.stringify(metrics))
    expect(metrics).toMatchObject({
      independentRecallAt4: 1, anchors: 100, duplicateRefs: 0, emptyFalseHits: 0, fabricated: 0,
      tiedAsSupport: 0, counter: metrics.goldCounter, cited: metrics.facts, pastLimit: 0,
    })
  }
  if (profile) console.log('shared process', { peakRssKiB: process.resourceUsage().maxRSS, cpuUs: process.cpuUsage(cpu) })
})
