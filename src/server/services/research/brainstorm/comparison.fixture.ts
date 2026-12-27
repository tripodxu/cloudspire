import { roughTokenCountEstimation } from '../../../../services/tokenEstimation.js'
import type { ToolUseContext } from '../../../../Tool.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../../../../tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { DEEP_RESEARCH_SCRIPT } from '../../../../utils/workflows/bundled/deepResearch.js'
import {
  WORKFLOW_SUBAGENT_PROMPT, workflowStructuredOutputNote, workflowStructuredSubagentPrompt,
} from '../../../../utils/workflows/constants.js'
import { createWorkflowSharedCounters } from '../../../../utils/workflows/harness.js'
import { createLimiter } from '../../../../utils/workflows/limiter.js'
import { executeWorkflowScript, prepareWorkflowScript } from '../../../../utils/workflows/runtime.js'
import type { RunInput } from './contracts.js'
import type { ModelRequest } from './inference.js'

// Synthetic workloads only. No effect, citation or result here is an empirical claim.
type Scenario = 'known' | 'mirror' | 'tie' | 'version' | 'empty' | 'capped'
type Study = [Scenario, string, 'reduce' | 'improve', string, string, number?, number?]
const studies: Study[] = [
  ['known', 'delta encoding', 'reduce', 'transfer time', 'archive chunks'],
  ['known', 'column pruning', 'reduce', 'bytes read', 'wide tables'],
  ['known', 'tree balancing', 'reduce', 'lookup depth', 'sorted inserts'],
  ['known', 'bilingual indexing', 'improve', 'recall', 'mixed language titles'],
  ['known', 'adaptive sampling', 'improve', 'coverage', 'sparse traces'],
  ['mirror', 'prefix caching', 'reduce', 'startup latency', 'repeated prompts'],
  ['mirror', 'font subsetting', 'reduce', 'bundle size', 'news pages'],
  ['mirror', 'page prefetching', 'improve', 'throughput', 'sequential reads'],
  ['mirror', 'batch insertion', 'reduce', 'write overhead', 'small records'],
  ['mirror', 'query expansion', 'improve', 'precision', 'short titles'],
  ['tie', 'lazy loading', 'reduce', 'peak memory', 'image galleries'],
  ['tie', 'graph partitioning', 'reduce', 'cross-node traffic', 'skewed graphs'],
  ['tie', 'incremental parsing', 'reduce', 'update latency', 'large documents'],
  ['tie', 'temporal smoothing', 'improve', 'accuracy', 'noisy sensors'],
  ['tie', 'speculative execution', 'improve', 'throughput', 'uneven batches'],
  ['version', 'raster caching', 'improve', 'frame rate', 'static scenes'],
  ['version', 'vectorization', 'reduce', 'CPU time', 'short arrays'],
  ['version', 'inline compression', 'reduce', 'disk writes', 'event logs'],
  ['version', 'work stealing', 'reduce', 'idle time', 'mixed workloads'],
  ['version', 'query fusion', 'improve', 'ranking', 'ambiguous queries'],
  ['empty', 'windowing', 'reduce', 'signal distortion', 'short clips'],
  ['empty', 'stratified sampling', 'improve', 'precision', 'class imbalance'],
  ['empty', 'garbage collection', 'reduce', 'jitter', 'interactive graphs'],
  ['empty', 'thread pooling', 'improve', 'capacity', 'bursty jobs'],
  ['empty', 'spline fitting', 'reduce', 'error', 'missing coordinates'],
  ['capped', 'buffer pooling', 'reduce', 'allocations', 'file uploads', 0, 0],
  ['capped', 'request batching', 'reduce', 'latency', 'slow links', 3, 1],
  ['capped', 'early stopping', 'improve', 'generalization', 'tiny datasets', 1],
  ['capped', 'log rotation', 'reduce', 'storage use', 'audit streams', 2],
  ['capped', 'result caching', 'improve', 'hit rate', 'nested queries', 3, 64],
]

function makeSample([scenario, method, verb, metric, data, calls = 3, tokens = 24_000]: Study, index: number) {
  const id = 'study-' + (index + 1)
  const question = `Does ${method} ${verb} ${metric} on ${data}?`
  const titleCase = method.charAt(0).toUpperCase() + method.slice(1)
  const effect = `${titleCase} ${verb}s ${metric} on ${data}`
  const disputed = scenario === 'tie' || scenario === 'version' || scenario === 'capped'
  const records = Array.from({ length: 4 }, (_, pos) => {
    const negative = disputed && pos >= (scenario === 'version' ? 2 : 3)
    const clause = negative ? `${titleCase} does not ${verb} ${metric} on ${data}` : effect
    const version = scenario === 'version' ? (negative ? ' in v2.0' : ' in v1.0') : ''
    const text = scenario === 'known' && pos % 2
      ? `On ${data}, ${method} ${verb}s ${metric}.`
      : clause + version + '.'
    const title = id + '-' + pos
    const mirror = scenario === 'mirror' && pos < 3 || scenario === 'tie' && pos === 2
    return { title, text, upstream: mirror ? id + '-0' : title, negative, url: 'https://fixture.invalid/' + title }
  })
  const hits = scenario === 'empty' ? [] : records
  const materials = hits.length
    ? hits.map(({ title, text, upstream }) => ({ title, text, upstream }))
    : [{ title: id, text: 'Orchards contain apple trees.', upstream: id }]
  const budget = { calls, tokens, concurrency: 2, seconds: 30 } satisfies RunInput['budget']
  return { id, question, scenario, hits, materials, budget, method, metric, data, effect, disputed }
}

export const questions = studies.map(makeSample)
export type Sample = (typeof questions)[number]

// Same local estimate on both mock request/response envelopes. The baseline has
// no shared request cap, so we count would-be violations without changing it.
export function meter({ budget }: Sample) {
  const trace = { calls: 0, pastLimit: 0, inputTokens: 0, outputTokens: 0, maxRSS: process.memoryUsage().rss }
  const record = (body: string, text: string) => {
    const inputTokens = Math.max(1, roughTokenCountEstimation(body))
    const outputTokens = Math.max(1, roughTokenCountEstimation(text))
    if (trace.calls >= budget.calls || trace.inputTokens + trace.outputTokens >= budget.tokens) trace.pastLimit++
    trace.calls++
    trace.inputTokens += inputTokens
    trace.outputTokens += outputTokens
    trace.maxRSS = Math.max(trace.maxRSS, process.memoryUsage().rss)
    return { inputTokens, outputTokens }
  }
  return { trace, record }
}

type PublicClaim = { url: string; quote: string; claim: string }

// This is the currently bundled public script, not the frozen 06 handoff results.
export async function publicWorkflow(sample: Sample) {
  const { hits, budget, question } = sample
  const { trace, record } = meter(sample)
  const start = performance.now()
  const script = prepareWorkflowScript(DEEP_RESEARCH_SCRIPT)
  if ('error' in script) throw new Error(script.error)
  const votes = new Map<string, Set<string>>()
  const reads = new Set<string>()
  const angles = ['primary', 'replication']
  const outcome = await executeWorkflowScript({
    vmScript: script.vmScript,
    workflowName: script.meta.name,
    toolUseContext: {
      abortController: new AbortController(),
      options: { mainLoopModel: 'fixture' },
    } as unknown as ToolUseContext,
    canUseTool: async () => { throw new Error('Offline fixture must not invoke tools') },
    onAgentController() {},
    runId: 'wf_public-' + sample.id,
    args: { question },
    shared: { ...createWorkflowSharedCounters(), limiter: createLimiter(budget.concurrency) },
    tokenBudget: { total: budget.tokens, getTurnSpent: () => trace.outputTokens },
    runAgentImpl: async ({ prompt, opts }) => {
      let value: unknown
      let excerpt: string | undefined
      if (opts?.label === 'plan angles') {
        value = { angles: angles.map(angle => ({ angle, query: question })) }
      } else if (opts?.phase === 'Survey') {
        const index = angles.indexOf(opts.label!)
        if (index < 0) throw new Error('Unknown survey angle')
        value = {
          sources: hits.filter((_, i) => i % 2 === index)
            .map(({ title, url }) => ({ title, url, why: opts.label })),
        }
      } else if (opts?.phase === 'Read') {
        const row = hits.find(h => h.title === opts.label && prompt.includes(h.url))
        if (!row) throw new Error('Unknown offline URL')
        reads.add(row.title)
        excerpt = row.text
        value = { claims: [{ claim: row.text, quote: row.text, url: row.url }] }
      } else if (opts?.phase === 'Verify') {
        const row = hits.find(h => prompt.includes(h.url))
        if (!row) throw new Error('Verification without source')
        const other = hits.filter(h => h.upstream !== row.upstream)
        const pro = other.find(h => h.negative === row.negative)
        const con = other.find(h => h.negative !== row.negative)
        const witness = opts.label?.endsWith('.1') ? pro ?? con : con ?? pro
        const verdict = !witness ? 'unverifiable' : witness.negative === row.negative ? 'supported' : 'refuted'
        votes.set(row.url, (votes.get(row.url) ?? new Set()).add(verdict))
        excerpt = witness?.text
        // The scripted reader copies the entire claim from this exact passage.
        value = { aligned: true, verdict, reason: witness?.text ?? 'No independent source', url: witness?.url ?? '' }
      } else if (opts?.phase === 'Report') {
        // Organize only the IDs in the actual request. No access to the gold set.
        const claims = JSON.parse(prompt.split('\n').at(-1)!) as { id: string }[]
        value = { answer: claims.map(c => c.id), context: [], limits: [] }
      } else {
        throw new Error('Unknown public workflow stage')
      }
      const schema = opts?.schema
      const body = JSON.stringify({
        system: schema ? workflowStructuredSubagentPrompt(SYNTHETIC_OUTPUT_TOOL_NAME) : WORKFLOW_SUBAGENT_PROMPT,
        prompt: schema ? prompt + workflowStructuredOutputNote(SYNTHETIC_OUTPUT_TOOL_NAME) : prompt,
        schema, excerpt,
      })
      const usage = record(body, typeof value === 'string' ? value : JSON.stringify(value))
      return {
        agentId: 'mock-' + trace.calls, value, tokens: usage.inputTokens + usage.outputTokens,
        toolCalls: excerpt ? 1 : 0,
      }
    },
  })
  const duration = performance.now() - start
  if (outcome.error && !outcome.error.includes('Workflow token budget exceeded')) throw new Error(outcome.error)
  if (outcome.failures.some(f => !f.includes('token budget exceeded'))) throw new Error(outcome.failures.join(', '))
  const result = outcome.result as {
    supported?: PublicClaim[]
    unverified?: (PublicClaim & { status: string; reason: string })[]
    report?: string
  } | null
  const claims = result?.supported ?? []
  const lines = result?.report?.split('\n') ?? []
  const visible = claims.flatMap(c => hits.filter(h => h.url === c.url && h.text === c.quote && h.text === c.claim &&
    lines.some(line => line.startsWith('    ' + c.claim + ' — ' + c.url + ' — '))))
  // The 06 rule accepted a one-to-one tie. Count those same votes separately from today's output.
  const ties = [...votes].filter(([, pair]) => pair.has('supported') && pair.has('refuted')).map(([url]) => url)
  const retained = (result?.unverified ?? []).filter(c => result?.report?.includes(c.reason) &&
    result.report.includes(c.url) && hits.some(h => h.url === c.url && h.text === c.claim && h.text === c.quote))
  const displayed = [...visible, ...retained.flatMap(c => hits.filter(h => h.url === c.url))]
  return {
    ...trace, duration,
    readBytes: hits.filter(h => reads.has(h.title)).reduce((n, h) => n + Buffer.byteLength(h.text), 0),
    facts: claims.length, cited: visible.length, forged: claims.length - visible.length,
    publicVotes: {
      oldRuleTies: ties.length,
      reportedDisputes: ties.filter(url => retained.some(c => c.url === url && c.status === 'disputed')).length,
    },
    tiedAsSupport: claims.filter(c => ties.includes(c.url)).length,
    titles: displayed.map(h => h.title), counter: displayed.filter(h => h.negative).length,
    plans: 0, followups: 0,
  }
}

type Packet = { evidence: { text: string; id: string }[]; candidates?: { id: string }[] }

// An incomplete generator omits contrary evidence and proposes a synonym and
// a forged citation. The independent reviewers disagree when a negative exists.
export function answer(sample: Sample, { stage, content }: ModelRequest) {
  const packet = JSON.parse(content) as Packet
  const citations = packet.evidence.map(({ id, text }) => ({
    id, relation: text.includes('does not') ? 'contradicts' : 'supports',
  }))
  const pro = citations.filter(c => c.relation === 'supports')
  if (stage !== 'propose') {
    const challenge = stage === 'dispute'
    return JSON.stringify({
      reviews: packet.candidates?.map(({ id }) => ({
        id, verdict: challenge ? 'challenge' : 'plausible',
        reason: challenge ? 'Reproduce the negative result before adopting.' : 'The primary observation warrants testing.',
        citations: challenge ? citations : pro,
      })),
    })
  }
  const draft = {
    statement: sample.effect + ' by at least 5%.',
    difference: 'Test a paired 5% threshold on held-out records.',
    assumption: 'The paired runs have comparable load.',
    prediction: 'A benefit of at least 5%.',
    counterexample: 'No change under equal load.',
    uncertainty: 'Transfer to other samples is unknown.',
    plan: {
      baseline: 'Disable ' + sample.method, variable: sample.method,
      data: '20 matched runs on ' + sample.data,
      measurement: 'Median paired change in ' + sample.metric,
      success: 'Gain >= 5%', falsification: 'Gain < 5%',
      resources: '1 CPU, 1 hour', stop: 'Stop at 20 pairs or the time limit.',
    },
  }
  return JSON.stringify({ candidates: [
    { ...draft, citations: pro.slice(0, 1) },
    { ...draft, statement: draft.statement.replace('reduces', 'lowers').replace('improves', 'boosts'), citations: pro.slice(-1) },
    { ...draft, statement: 'Unsupported variant.', citations: [{ id: 'E999', relation: 'supports' }] },
  ] })
}
