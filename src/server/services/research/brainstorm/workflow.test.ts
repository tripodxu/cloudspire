import { expect, spyOn, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { resolveResearchSelection, type ResearchUnit } from '../../../../shared/research.js'
import * as timers from '../../../../utils/sleep.js'
import { brainstormDefinition } from '../../../../utils/workflows/bundled/brainstorm.js'
import { SavedProviderSchema } from '../../../types/provider.js'
import { compareWork } from './analysis.js'
import { createBudget, emptyUsage } from './budget.js'
import { answer, questions } from './comparison.fixture.js'
import type { Quote, RunInput } from './contracts.js'
import { packet, type BoundModel, type ModelRequest } from './inference.js'
import { bindModel, RetryableModelError } from './provider.js'
import { executeBrainstorm, type WorkflowOptions } from './workflow.js'

const sample = questions[0]!
const selection = resolveResearchSelection({ version: 1, brainstorm: true, papers: true, github: true })
const input: RunInput = {
  requestId: 'request', language: 'en', strategy: 'batch', question: sample.question,
  materials: sample.materials, budget: sample.budget, chosen: { online: false },
  model: { id: 'm', kinds: ['artifact'], allowPrivate: false },
}
const options: WorkflowOptions = {
  input, selection, runId: 'wf_test-001', scopeId: 'session', current: () => true, signal: new AbortController().signal,
}

async function simulatedProvider(
  reply: () => Response, calls = 3, scope: Partial<Pick<WorkflowOptions, 'signal' | 'current'>> = {},
) {
  const model = bindModel(SavedProviderSchema.parse({
    id: 'demo', presetId: 'custom', name: 'Synthetic transport', apiKey: 'fictional',
    baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic',
    models: { main: 'demo', opus: '', sonnet: '', haiku: '' },
  }), 'demo', () => true)!
  const network = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async () => reply(), { preconnect() {} }))
  try {
    const view = await executeBrainstorm({
      ...options, ...scope, model, input: {
        ...input, budget: { ...input.budget, calls }, model: { ...input.model!, id: model.id },
      },
    })
    expect(view.usage.reservedTokens).toBe(0)
    expect(view.usage.modelCalls).toBe(network.mock.calls.length)
    expect(JSON.stringify(view)).not.toContain('private-response')
    return view
  } finally { network.mockRestore() }
}

test('research transport never retries permanent HTTP errors, invalid envelopes or unsolicited aborts', async () => {
  for (const reply of [
    ...[400, 401, 403, 404, 501].map(status => () => new Response('private-response', { status })),
    () => new Response('{'),
    () => Response.json({ content: [{ type: 'text', text: [] }] }),
    () => new Response(null, { status: 204 }),
    () => { throw new DOMException('private-response', 'AbortError') },
  ]) {
    const view = await simulatedProvider(reply)
    expect(view.usage.modelCalls).toBe(1)
    expect(view.reasons).toContain('model-failed')
    expect(view.report?.candidates).toEqual([])
  }
})

test('research transport refuses absent, invalid and out-of-budget rate-limit retries', async () => {
  for (const value of [null, 'invalid', '-1', '0', '30', '999999999999999999999999']) {
    const view = await simulatedProvider(() => new Response(null, {
      status: 429, headers: value === null ? undefined : { 'Retry-After': value },
    }))
    expect(view.usage.modelCalls).toBe(1)
  }
})

test('research transport retries only a temporary failure once within the existing budget', async () => {
  for (const reply of [
    ...[500, 502, 503, 504, 529].map(status => () => new Response('private-response', { status })),
    () => { throw Object.assign(Error('private-response'), { code: 'ECONNRESET' }) },
    () => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }) },
  ]) {
    const view = await simulatedProvider(reply)
    expect(view.usage).toMatchObject({ modelCalls: 2, unreported: 2 })
    expect(view.reasons).toEqual(['model-failed'])
  }
  expect((await simulatedProvider(() => new Response(null, { status: 503 }), 1)).usage.modelCalls).toBe(1)
})

test('research transport observes Retry-After before another attempt and cancels a pending wait', async () => {
  const limited = () => new Response(null, { status: 429, headers: { 'Retry-After': '2' } })
  const wait = spyOn(timers, 'sleep').mockResolvedValue(undefined)
  try {
    expect((await simulatedProvider(limited, 1)).usage.modelCalls).toBe(1)
    expect(wait).not.toHaveBeenCalled()
    const result = await simulatedProvider(limited)
    expect(result.usage.modelCalls).toBe(2)
    expect(wait).toHaveBeenCalledTimes(1)
    expect(wait.mock.calls[0]![0]).toBe(2000)
    let current = true
    wait.mockImplementation(async () => { current = false })
    const revoked = await simulatedProvider(limited, 3, { current: () => current })
    expect(revoked.report).toBeUndefined()
    expect(revoked.usage.modelCalls).toBe(1)
    const controller = new AbortController()
    wait.mockImplementation(async () => { controller.abort() })
    const cancelled = await simulatedProvider(limited, 3, { signal: controller.signal })
    expect(cancelled.status).toBe('stopped')
    expect(cancelled.reasons).toContain('cancelled')
    expect(cancelled.usage.modelCalls).toBe(1)
  } finally { wait.mockRestore() }
})

test('final ranking retains the language selected by the question after the last model response', async () => {
  const view = await executeBrainstorm({
    ...options, input: { ...input, question: '请用中文回答。' + input.question },
    model: { id: 'm', label: 'test', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        return { text: answer(sample, request), usage: { inputTokens: 100, outputTokens: 100 } }
      } }
    } },
  })
  expect(view.report?.candidates[0]?.reasons.quality).toContain('支持来源组')
})

test('a small review budget preserves a discriminating counter-test, omits other verdicts and replays the exact shortlist', async () => {
  const sent: ModelRequest[] = []
  const prepared: number[] = []
  const model: BoundModel = { id: 'm', label: 'fixture', async prepare(request) {
    const { candidates, evidence } = JSON.parse(request.content)
    const body = JSON.stringify(request)
    if (candidates) prepared.push(candidates.length)
    return { body, outputLimit: request.maxOutputTokens, async send() {
      sent.push(request)
      const draft = JSON.parse(answer(sample, { ...request, stage: 'propose' })).candidates[0]
      const make = (statement: string, resources: string, opposing: boolean, measured = true) => ({
        ...draft, statement, plan: { ...draft.plan, resources,
          success: measured ? 'Gain >= 5%' : 'Improvement', falsification: measured ? 'Gain < 5%' : 'No improvement' },
        citations: [{ id: evidence[0].id, relation: 'supports' },
          ...(opposing ? [{ id: evidence[1].id, relation: 'contradicts' }] : [])],
      })
      const text = !candidates ? JSON.stringify({ candidates: [
        make('Check a quick preliminary estimate.', '5 seconds', false),
        make('Replicate at a longer time scale.', '2 hours', true),
        make('A qualitative impression.', '1 minute', true, false),
        make('Compare both controls on the same sample.', '1 CPU, 8 minutes', true),
      ] }) : JSON.stringify({ reviews: ['hypothesis.4', 'hypothesis.1'].map(id => ({
        id, verdict: 'challenge', reason: 'Check opposing observations.', citations: [{ id: 'E1', relation: 'contradicts' }],
      })) })
      return { text, usage: { inputTokens: 180, outputTokens: Math.ceil(text.length / 4) } }
    } }
  } }
  const journal = { results: new Map(), started: new Map() }
  const scope = { ...options, model, journal, input: { ...input, budget: { ...input.budget, tokens: 6400, calls: 2 } } }
  const view = await executeBrainstorm(scope)
  expect(prepared[0]).toBe(4)
  expect(sent.map(x => x.stage)).toEqual(['propose', 'challenge'])
  const review = JSON.parse(sent[1]!.content)
  expect(review.candidates.map((item: { id: string }) => item.id)).toEqual(['hypothesis.4'])
  expect(review.candidates[0].citedAs).toEqual({ supports: ['E1'], contradicts: ['E2'] })
  expect(view.report?.candidates).toHaveLength(4)
  expect(view.report?.candidates.filter(c => c.critiques.length).map(c => c.id)).toEqual(['hypothesis.4'])
  expect(view.reasons).toContain('budget')
  expect(view.usage).toMatchObject({ modelCalls: 2, reservedTokens: 0 })
  const replay = await executeBrainstorm({ ...scope, prior: view.usage })
  expect(sent).toHaveLength(2)
  expect(replay.usage).toMatchObject({ modelCalls: 2, replayed: 2 })
  expect(replay.report).toEqual(view.report)
  expect(replay.reasons).toEqual(view.reasons)
})

test('review aliases stay on the original passage when the VM reprioritizes evidence for a dispute', async () => {
  const calls: ModelRequest[] = []
  const view = await executeBrainstorm({
    ...options, input: { ...input, materials: sample.materials.slice(0, 2), strategy: 'dispute' },
    model: { id: 'm', label: 'review', async prepare(request) {
      const body = JSON.stringify(request)
      return { body, outputLimit: request.maxOutputTokens, async send() {
        calls.push(request)
        const reply = request.stage === 'propose'
          ? { candidates: [JSON.parse(answer(sample, request)).candidates[1]] }
          : { reviews: [{
            id: 'hypothesis.1', verdict: 'challenge', reason: 'E2 raises a concern.',
            citations: [{ id: 'E2', relation: 'contradicts' }],
          }] }
        return { text: JSON.stringify(reply), usage: { inputTokens: 100, outputTokens: 100 } }
      } }
    } },
  })
  expect(calls.map(request => request.stage)).toEqual(['propose', 'challenge', 'dispute'])
  const check = JSON.parse(calls[1]!.content)
  const reconsider = JSON.parse(calls[2]!.content)
  expect(reconsider.evidence[0].text).toBe(check.evidence[1].text)
  expect(reconsider.candidates[0].critiques).toEqual(['E1 raises a concern.'])
  expect(view.report!.candidates[0]!.critiques).toEqual(['[1] raises a concern.', '[2] raises a concern.'])
  expect(view.usage).toMatchObject({ modelCalls: 3, networkRequests: 0, reservedTokens: 0 })
})

test('unverified bibliography is dropped before review without another model call or lookup', async () => {
  const calls: ModelRequest[] = []
  const view = await executeBrainstorm({
    ...options,
    model: { id: 'm', label: 'review', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        calls.push(request)
        const clean = JSON.parse(answer(sample, request))
        if (request.stage === 'propose') {
          const unsafe = { ...clean.candidates[0], statement: 'See (Fixture, 2024).' }
          clean.candidates = [unsafe, clean.candidates[0]]
        }
        return { text: JSON.stringify(clean), usage: { inputTokens: 100, outputTokens: 100 } }
      } }
    } },
  })
  expect(calls.map(r => r.stage)).toEqual(['propose', 'challenge'])
  expect(JSON.parse(calls[1]!.content).candidates).toHaveLength(1)
  expect(calls[1]!.content).not.toContain('Fixture, 2024')
  expect(view.status).toBe('completed')
  expect(view.usage).toMatchObject({ modelCalls: 2, networkRequests: 0, reservedTokens: 0 })
  expect(view.report!.candidates).toHaveLength(1)
  expect(view.report!.gaps.at(-1)).toContain('selected sources')
  expect(JSON.stringify(view.report)).not.toContain('Fixture, 2024')
})

test('a name cannot activate a user script and the normal workflow switch gates the VM', async () => {
  await expect(executeBrainstorm({ ...options, definition: { ...brainstormDefinition, source: 'inline' } })).rejects.toThrow()
  const before = process.env.CLAUDE_CODE_DISABLE_WORKFLOWS
  try {
    process.env.CLAUDE_CODE_DISABLE_WORKFLOWS = '1'
    await expect(executeBrainstorm(options)).rejects.toThrow()
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_DISABLE_WORKFLOWS
    else process.env.CLAUDE_CODE_DISABLE_WORKFLOWS = before
  }
})

test('the complete envelope including UTF-8 bytes and output ceiling is reserved before the one allowed concurrent send', async () => {
  const request: ModelRequest = { system: 'guide', content: '研究📚', maxOutputTokens: 256, stage: 'propose' }
  const body = JSON.stringify({ ...request, context: '测'.repeat(500), tools: [{ name: 'fixture' }] })
  const context = Buffer.byteLength(body) + 1024
  const limit = context + 256
  let sends = 0
  const model: BoundModel = { id: 'm', label: 'test', async prepare() {
    return { body, outputLimit: 256, async send() { sends++; return { text: 'No usage' } } }
  } }
  for (const tokens of [0, limit - 1, limit]) {
    const checkpoints: number[] = []
    const ledger = createBudget({
      ...options, input: { ...input, budget: { ...input.budget, tokens } }, prior: emptyUsage(),
      checkpoint: usage => { checkpoints.push(usage.reservedTokens) },
    })
    const send = () => ledger.send(model, request, async () => {}, new AbortController().signal)
    await Promise.all([send(), send()])
    if (tokens < limit) {
      expect(sends).toBe(0)
      expect(ledger.usage()).toEqual(emptyUsage())
    } else {
      expect(sends).toBe(1)
      expect(checkpoints).toEqual([limit, 0])
      expect(ledger.usage()).toMatchObject({
        modelTokens: limit, modelCalls: 1, contextTokens: context, unreported: 1, reservedTokens: 0,
      })
    }
  }
})

test('unknown wire limits, permission loss on precharge and inconsistent provider counts all stop further stages', async () => {
  for (const kind of ['unmetered', 'revoked', 'overrun']) {
    let active = true
    let sends = 0
    const result = await executeBrainstorm({
      ...options,
      checkpoint: next => { if (kind === 'revoked' && next.usage.reservedTokens) active = false },
      model: { id: 'm', label: 'meter', async prepare(request) {
        if (kind === 'unmetered') return null
        return {
          body: JSON.stringify(request), outputLimit: 256, current: () => active,
          async send() {
            sends++
            return { text: answer(sample, request), usage: { inputTokens: 300, outputTokens: 512 } }
          },
        }
      } },
    })
    expect(result.reasons).toContain(kind === 'revoked' ? 'not-authorized' : 'unmetered')
    expect(result.report?.candidates).toEqual([])
    expect(result.usage.reservedTokens).toBe(0)
    expect(sends).toBe(kind === 'overrun' ? 1 : 0)
  }
})

test('a failed send consumes the upper bound, only one retry is scheduled and it uses the same ledger', async () => {
  const trace: string[] = []
  const result = await executeBrainstorm({
    ...options, input: { ...input, budget: { ...input.budget, calls: 2 } },
    model: { id: 'm', label: 'test', async prepare(request) {
      return { body: JSON.stringify(request), outputLimit: request.maxOutputTokens, async send() {
        trace.push(request.stage)
        if (trace.length === 1) throw new RetryableModelError()
        return { text: answer(sample, request), usage: { inputTokens: 90, outputTokens: 120 } }
      } }
    } },
  })
  expect(trace).toEqual(['propose', 'propose'])
  expect(result.usage).toMatchObject({ modelCalls: 2, unreported: 1, reservedTokens: 0 })
  expect(result.usage.modelTokens).toBeGreaterThan(210)
  expect(result.report?.candidates).toHaveLength(1)
  expect(result.reasons).toEqual(['model-failed', 'budget'])
})

test('separate repository versions stay addressable and a late counterexample survives the packet limit', () => {
  function quote(text: string, revision: string, unitId: string): Quote {
    const unit: ResearchUnit = { scopeId: 'scope', sourceId: 'secret-source', unitId, kind: 'github', revision, text }
    return { ref: createEvidenceRef(unit, 0, text.length), quote: text, title: 'Local title', upstream: 'repository' }
  }
  const rows = Array.from({ length: 35 }, (_, i) => quote('Delta encoding reduces transfer time on archive chunks.', 'revision.' + i, 'event.' + i))
  rows.push(quote('Delta encoding does not reduce transfer time on archive chunks.', 'last', 'event.last'))
  const report = compareWork(input, ['delta'], rows, [])
  expect(report.works).toHaveLength(36)
  expect(report.works.at(-1)?.versions).toEqual(['last'])
  const data = packet('propose', input, rows, [], report.conflicts.flatMap(c => c.links))
  expect(data.lookup.size).toBe(32)
  expect(data.request.content).toContain('does not reduce transfer')
  expect(data.request.content).not.toContain('secret-source')
  expect(data.request.content).not.toContain('Local title')
})

for (const concurrency of [1, 2]) {
  test('VM bounds independent owner searches to concurrency ' + concurrency, async () => {
    let inflight = 0
    let high = 0
    const result = await executeBrainstorm({
      ...options, input: { ...input, budget: { ...input.budget, concurrency }, materials: [],
        chosen: { online: false,
          papers: { revision: 'paper', expectedPicks: [{ id: 'paper', revision: 'edition', sourceId: 'item', sourceRevision: 'r' }] },
          github: { revision: 'github', epoch: 'e', sourceIds: ['sub'] },
        },
      },
      readers: {
        signal: options.signal, networkRequests: () => 0, privateIds: [],
        async search(kind) {
          high = Math.max(high, ++inflight)
          await new Promise<void>(resolve => setImmediate(resolve))
          inflight--
          return { hits: [], coverage: { kind, pages: 1, verified: 0, gaps: ['no-match'] } }
        },
        describe: () => { throw Error('No evidence') },
        async resolve() { throw Error('No evidence') },
        async original() { throw Error('No evidence') },
      },
    })
    expect(result.status).toBe('completed')
    expect(result.reasons).toContain('no-evidence')
    expect(high).toBe(concurrency)
  })
}
