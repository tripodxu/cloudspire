import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { resolveResearchSelection } from '../../../../shared/research.js'
import type { WorkflowJournalSnapshot } from '../../../../utils/workflows/journal.js'
import type { RunInput, RunView } from './contracts.js'
import { emptyUsage } from './budget.js'
import { Branch } from './explorationEvidence.js'
import { refutes } from './explorationObservations.js'
import type { BoundModel, ModelRequest } from './inference.js'
import { RetryableModelError } from './provider.js'
import { executeBrainstorm, type WorkflowOptions } from './workflow.js'

const claim = 'Water classification accuracy fell by 5% in the held-out district.'
const input: RunInput = {
  requestId: 'run', language: 'en', strategy: 'batch', question: 'Does water classification change by district?',
  materials: [
    { title: 'Private title', text: claim, upstream: 'survey-A' },
    { title: 'Private title 2', text: 'A second survey found a 5% drop in water classification accuracy in the held-out district.', upstream: 'survey-B' },
  ],
  budget: { calls: 12, tokens: 160_000, concurrency: 2, seconds: 60 },
  model: { id: 'm', kinds: ['artifact'], allowPrivate: false },
  chosen: { online: false }, exploration: { directions: ['Site labels', 'Independent test'] },
}
const options: WorkflowOptions = {
  runId: 'wf_tree', input, selection: resolveResearchSelection({ version: 1, brainstorm: true }),
  scopeId: 'project', current: () => true, signal: new AbortController().signal,
}
type Request = {
  role: 'decompose' | 'investigate' | 'review' | 'correct' | 'recheck'
  evidence: { id: string; text: string }[]
  direction?: string
  target?: string
  finding?: { hypothesis: string }
  correction?: string
}
const supports = (id: string) => ({ id, relation: 'supports' })
const pass = { citation: 'pass', derivation: 'pass', calculation: 'na' }
function answer(data: Request) {
  if (data.role === 'decompose') return { directions: input.exploration!.directions }
  const match = data.evidence.find(e => e.text === claim)
  if (data.role === 'investigate' || data.role === 'correct') return {
    hypothesis: claim, reasoning: 'Compare the two fixed samples.', plan: 'Match the ground truth before comparison.',
    counterexample: 'The method may fail on a new class.', citations: match ? [supports(match.id)] : [],
  }
  return {
    target: data.target, verdict: 'supported', reason: 'The separate observation agrees for this district.',
    checks: pass, citations: data.evidence.filter(e => e !== match).map(e => supports(e.id)),
  }
}

function mock(reply: (data: Request, signal: AbortSignal) => unknown = answer) {
  const requests: ModelRequest[] = []
  const calls: Request[] = []
  const model: BoundModel = {
    id: 'm', label: 'fixture', async prepare(request) {
      const body = JSON.stringify(request)
      return { body, outputLimit: request.maxOutputTokens, async send(signal) {
        const data = JSON.parse(request.content) as Request
        requests.push(request)
        calls.push(data)
        return { text: JSON.stringify(await reply(data, signal)), usage: { inputTokens: 40, outputTokens: 70 } }
      } }
    },
  }
  return { model, calls, requests }
}

test('a Chinese question controls tree decomposition, investigation and review even with English sources', async () => {
  const agent = mock()
  const result = await executeBrainstorm({ ...options, model: agent.model,
    input: { ...input, question: '请复核不同地区的分类效果 (water classification by district)', exploration: { directions: [] } },
  })
  expect(agent.calls.map(row => row.role)).toEqual(expect.arrayContaining(['decompose', 'investigate', 'review']))
  for (const request of agent.requests) expect(request.system).toContain('简体中文')
  expect(result.exploration?.find(row => row.kind === 'review')?.text).toContain('引文')
})

test('the VM decomposes, actually overlaps research, independently checks and binds citations to a stable tree', async () => {
  let active = 0
  let peak = 0
  const checkpoints: RunView[] = []
  const agent = mock(async data => {
    if (data.role === 'investigate') {
      peak = Math.max(peak, ++active)
      await new Promise<void>(resolve => setImmediate(resolve))
      active--
    }
    return answer(data)
  })
  const view = await executeBrainstorm({
    ...options, input: { ...input, exploration: { directions: [] } },
    model: agent.model, checkpoint: state => checkpoints.push(structuredClone(state)),
  })
  expect(view.status).toBe('completed')
  expect(peak).toBe(2)
  expect(agent.calls.map(c => c.role)).toEqual(['decompose', 'investigate', 'investigate', 'review', 'review'])
  expect(view.usage).toMatchObject({ modelCalls: 5, modelTokens: 550, reservedTokens: 0 })
  expect(view.report?.subquestions).toEqual([input.question, ...input.exploration!.directions])
  expect(JSON.stringify(agent.requests)).not.toContain('Private title')
  expect(JSON.stringify(agent.requests)).not.toContain('survey-A')
  expect(checkpoints.some(c => c.exploration?.filter(d => d.status === 'running').length === 2)).toBeTrue()
  for (const step of checkpoints.flatMap(c => c.exploration ?? [])) {
    expect(step.text).toBe('')
    expect(step.evidence).toEqual([])
  }
  const digests = view.report!.evidence.map(row => row.ref.digest)
  const seen = new Set<string>()
  for (const step of view.exploration!) {
    expect(seen.has(step.id)).toBeFalse()
    if (step.parentId) expect(seen.has(step.parentId)).toBeTrue()
    seen.add(step.id)
    expect(step.text.length).toBeGreaterThan(0)
    expect(step.text.length).toBeLessThanOrEqual(2000)
    expect(step.evidence.every(key => digests.includes(key))).toBeTrue()
    if (step.kind === 'conclusion') {
      expect(step.status).toBe('supported')
      expect(step.evidence.toSorted()).toEqual(digests.toSorted())
    }
  }
  expect(view.exploration?.filter(s => s.kind === 'conclusion')).toHaveLength(2)
  expect(new Set(view.exploration!.map(s => s.agentId)).size).toBe(5)
})

for (const repeated of ['Test 1 mW', ' Test   1 mW ']) {
  test('planner repetition preserves the distinct counter-test and review for ' + JSON.stringify(repeated), async () => {
    const first = 'Test 1 mW'
    const second = 'Test 1 MW'
    const agent = mock(data => data.role === 'decompose' ? { directions: [first, repeated, second] } : answer(data))
    const result = await executeBrainstorm({
      ...options, model: agent.model,
      input: { ...input, exploration: { directions: [] }, budget: { ...input.budget, calls: 5 } },
    })
    expect(result.report?.subquestions).toEqual([input.question, first, second])
    for (const role of ['investigate', 'review']) {
      expect(agent.calls.filter(c => c.role === role).map(c => c.direction).sort()).toEqual([first, second].sort())
    }
    expect(result.usage).toMatchObject({ modelCalls: 5, reservedTokens: 0 })
    expect(result.reasons).not.toContain('invalid-result')
    expect(result.reasons).not.toContain('budget')
  })
}

test('a question alone can produce an exploration, never a supported claim or fabricated evidence', async () => {
  const agent = mock()
  const result = await executeBrainstorm({
    ...options, model: agent.model, input: { ...input, materials: [], model: { ...input.model!, kinds: [] } },
  })
  expect(agent.calls).toHaveLength(4)
  expect(result.report?.evidence).toEqual([])
  expect(result.exploration?.filter(row => row.kind === 'hypothesis')).toHaveLength(2)
  expect(result.exploration?.every(row => !row.evidence.length && row.status === 'unverified')).toBeTrue()
  expect(result.reasons).toContain('no-evidence')
})

test('a ready direction can be reviewed before a slow sibling finishes', async () => {
  const slow = Promise.withResolvers<void>()
  let slowDone = false
  let reviewedEarly = false
  const fallback = setTimeout(() => slow.resolve(), 500)
  const agent = mock(async data => {
    if (data.direction === 'Independent test' && data.role === 'investigate') {
      await slow.promise
      slowDone = true
    }
    if (data.direction === 'Site labels' && data.role === 'review') {
      reviewedEarly = !slowDone
      slow.resolve()
    }
    return answer(data)
  })
  try {
    const result = await executeBrainstorm({ ...options, model: agent.model })
    expect(result.status).toBe('completed')
    expect(reviewedEarly).toBeTrue()
  } finally { clearTimeout(fallback) }
})

test('a resolver or preprint version cannot independently support or refute the same study', async () => {
  for (const [first, second] of [
    ['doi:10.0000/Fixture', 'https://doi.org/10.0000/fixture'],
    ['arXiv:2407.01234v1', 'https://arxiv.org/pdf/2407.01234v3.pdf'],
    ['10.48550/arXiv.2407.01234', 'arXiv:2407.01234v1'],
  ] as const) {
    const upstreams = [first, second]
    const agent = mock(data => {
      const value = answer(data)
      if (data.direction !== 'Independent test') return value
      const citations = value.citations?.map(({ id }) => ({ id, relation: 'contradicts' }))
      return data.role === 'investigate'
        ? { ...value, hypothesis: claim.replace('fell', 'rose'), counterexample: claim, citations }
        : { ...value, verdict: 'refuted', citations }
    })
    const result = await executeBrainstorm({
      ...options, model: agent.model,
      input: { ...input, materials: input.materials.map((m, i) => ({ ...m, upstream: upstreams[i] })) },
    })
    const conclusions = result.exploration!.filter(row => row.kind === 'conclusion')
    expect(conclusions.map(row => row.status)).toEqual(['unverified', 'unverified'])
    expect(conclusions.every(row => row.evidence.length === 2)).toBeTrue()
    expect(result.report!.evidence.map(row => row.upstream).sort()).toEqual([...upstreams].sort())
    for (const upstream of upstreams) expect(JSON.stringify(agent.requests)).not.toContain(upstream)
  }
})

test('independent papers on a declared common sample do not corroborate or refute by themselves', async () => {
  const repeated = input.materials.map(item => ({ ...item, text: item.text + ' Sample ID: rain-17.' }))
  const pair = repeated[0]!.text
  for (const verdict of ['supported', 'refuted']) {
    const agent = mock(data => {
      const cited = data.evidence.find(row => row.text === pair)!
      const relation = verdict === 'supported' ? 'supports' : 'contradicts'
      if (data.role === 'investigate') return { ...answer(data), hypothesis: verdict === 'supported' ? pair : pair.replace('fell', 'rose'),
        counterexample: pair, citations: [{ id: cited.id, relation }] }
      return { ...answer(data), verdict, citations: data.evidence.filter(row => row !== cited).map(row => ({ id: row.id, relation })) }
    })
    const result = await executeBrainstorm({ ...options, model: agent.model, input: { ...input,
      materials: repeated, exploration: { directions: ['Matched held-out data'] } } })
    const conclusions = result.exploration!.filter(row => row.kind === 'conclusion')
    expect(conclusions.map(row => row.status)).toEqual(['unverified'])
    expect(conclusions[0]!.evidence).toHaveLength(2)
  }
})

test('opposing readings in two versions stay disputed with both original anchors', async () => {
  const agent = mock()
  const materials = [
    { ...input.materials[0]!, upstream: 'arXiv:2407.01234v1' },
    { ...input.materials[1]!, text: claim.replace('fell', 'rose'), upstream: 'https://arxiv.org/abs/2407.01234v2' },
  ]
  const result = await executeBrainstorm({ ...options, model: agent.model, input: { ...input, materials } })
  const anchors = result.report!.evidence.map(item => item.ref.digest).sort()
  expect(anchors).toHaveLength(2)
  const decisions = result.exploration!.filter(row => row.kind === 'conclusion')
  expect(decisions.map(row => row.status)).toEqual(['disputed', 'disputed'])
  for (const row of decisions) expect([...row.evidence].sort()).toEqual(anchors)
})

test('different agent IDs alone do not promote a single origin, verbatim mirror or numeric substitution', async () => {
  for (const second of [
    { upstream: 'survey-A' }, { upstream: undefined }, { text: claim }, { text: 'District water classification has improved by 5%.' },
    { text: input.materials[1]!.text.replace('5%', '15%') },
    { text: 'Water treatment costs rose by 5%.' },
  ]) {
    const agent = mock(req => {
      const value = answer(req)
      if (second.text?.includes('improved') && req.role === 'investigate') return { ...value, hypothesis: claim.replace('5%', '15%') }
      return value
    })
    const result = await executeBrainstorm({
      ...options, model: agent.model, input: { ...input, materials: [input.materials[0]!, { ...input.materials[1]!, ...second }] },
    })
    expect(result.status).toBe('completed')
    expect(result.exploration?.some(row => row.status === 'supported')).toBeFalse()
  }
})

for (const [first, other, status] of [
  [claim, claim.replace('fell', 'rose'), 'disputed'],
  [claim, claim.replace('fell', 'did not fall'), 'disputed'],
  [claim, claim.replace('fell by', 'fell to'), 'unverified'],
  [claim, claim.replace('fell', 'may have fallen'), 'unverified'],
  [claim, claim.replace('held-out district', 'training district'), 'unverified'],
  [claim, 'A second survey found a 5% drop in district water classification accuracy.', 'unverified'],
  [claim, claim.replace('accuracy', 'recall'), 'unverified'],
  [claim.replace('fell', 'decreased'), 'Water classification accuracy increased by 5% in the training district.', 'unverified'],
  ['留出地区的水体分类准确率下跌了5%。', '留出地区的水体分类准确率上涨了5%。', 'disputed'],
  ['留出地区的水体分类准确率下跌了5%。', '留出地区的水体分类准确率没有下跌5%。', 'disputed'],
  ['留出地区的水体分类准确率下降5%。', '留出地区的水体分类准确率并未下降5%。', 'disputed'],
  ['留出地区的水体分类准确率下跌了5%。', '训练地区的水体分类准确率下跌了5%。', 'unverified'],
  ['留出地区的水体分类准确率下降5%。', '训练地区的水体分类准确率上升5%。', 'unverified'],
  ['留出地区的水体分类准确率下跌了5%。', '另一项调查发现留出地区的水体分类准确率下降5%。', 'supported'],
] as const) {
  test('review checks direction, negation and measurement scope in ' + other, async () => {
    const agent = mock(req => {
      const row = answer(req)
      const a = req.evidence.find(e => e.text === first)!
      const b = req.evidence.find(e => e.text === other)!
      return req.role === 'investigate' ? { ...row, hypothesis: first, citations: [supports(a.id)] } :
        { ...row, citations: [supports(b.id)] }
    })
    const result = await executeBrainstorm({
      ...options, model: agent.model, input: {
        ...input, question: first, materials: input.materials.map((m, i) => ({ ...m, text: i ? other : first })),
      },
    })
    expect(result.status).toBe('completed')
    const conclusions = result.exploration!.filter(row => row.kind === 'conclusion')
    expect(conclusions.map(row => row.status)).toEqual([status, status])
    if (status === 'disputed') {
      expect(result.report!.conflicts.length).toBeGreaterThan(0)
      expect(result.report!.gaps).not.toContain('Counterexamples may exist outside this selection')
      expect(conclusions[0]!.evidence).toHaveLength(2)
    }
  })
}

test('the verifier can refute with a literal counterexample, but missing calculation checks cannot establish a result', async () => {
  const agent = mock(req => {
    const value = answer(req)
    const citations = value.citations?.map(({ id }) => ({ id, relation: 'contradicts' }))
    return req.role === 'investigate' ? {
      ...value, hypothesis: claim.replace('fell', 'rose'), counterexample: claim, citations,
    } : {
      ...value, verdict: 'refuted', reason: 'Two surveys observed a decrease.', citations,
      checks: req.direction === 'Site labels' ? pass : { ...pass, calculation: 'missing' },
    }
  })
  const result = await executeBrainstorm({ ...options, model: agent.model })
  expect(result.exploration!.filter(s => s.kind === 'conclusion').map(s => s.status)).toEqual(['refuted', 'unverified'])
  expect(result.exploration!.filter(s => s.kind === 'review')[1]!.text).toContain('missing')
})

test('even two matching observations cannot refute a different proposition', async () => {
  for (const hypothesis of ['Classification accuracy never decreases.', claim.replace('accuracy', 'recall'), claim]) {
    const agent = mock(data => {
      const value = answer(data)
      const citations = value.citations?.map(({ id }) => ({ id, relation: 'contradicts' }))
      return data.role === 'investigate' ? { ...value, hypothesis, counterexample: claim, citations } :
        { ...value, verdict: 'refuted', citations }
    })
    const result = await executeBrainstorm({ ...options, model: agent.model })
    expect(result.exploration?.filter(s => s.kind === 'conclusion').map(s => s.status)).toEqual(['unverified', 'unverified'])
  }
})

test('a counterexample must match the variable, units, location, period and direction of the comparison', () => {
  const hypothesis = 'Winter precipitation rose by 15 mm in basin A in 2018.'
  const opposite = hypothesis.replace('rose', 'fell')
  expect(refutes(hypothesis, opposite)).toBeTrue()
  for (const other of [
    opposite.replace('precipitation', 'evaporation'), opposite.replace('mm', 'cm'), opposite.replace('mm', 'MM'),
    opposite.replace('basin A', 'basin B'), opposite.replace('2018', '2019'), opposite.replace('Winter', 'Summer'),
    opposite.replace('by', 'to'), opposite.replace('fell', 'may have fallen'), hypothesis,
  ]) expect(refutes(hypothesis, other)).toBeFalse()
  expect(refutes('沿海站点夏季气温上升2℃。', '沿海站点夏季气温下降2℃。')).toBeTrue()
  expect(refutes('沿海站点夏季气温上升2℃。', '内陆站点夏季气温下降2℃。')).toBeFalse()
})

test('an invented reference from any role cannot reach a node or the next model call', async () => {
  for (const [role, invented] of [
    ['decompose', '(Unbound, 2022)'], ['investigate', '10.9876/invented'], ['review', '《不存在的观测报告》'],
    ['correct', 'Unknown et al. (2024)'], ['recheck', 'https://invalid.example/not-a-source'],
  ] as const) {
    const agent = mock(data => {
      const value = answer(data)
      if (data.role === role) {
        if (role === 'decompose') return { directions: [invented] }
        if (role === 'investigate' || role === 'correct') return { ...value, plan: invented }
        if (role === 'review') return { ...value, verdict: 'disputed', correction: invented }
        return { ...value, reason: invented }
      }
      if (data.role === 'review') return { ...value, verdict: 'disputed', correction: 'Recheck the season.' }
      if (data.role === 'correct') return { ...value, reasoning: 'Use separate seasonal samples.' }
      return value
    })
    const result = await executeBrainstorm({ ...options, model: agent.model,
      input: { ...input, exploration: { directions: role === 'decompose' ? [] : ['Holdout'] } } })
    expect(agent.calls.some(c => c.role === role)).toBeTrue()
    expect(result.reasons).toContain('invalid-result')
    expect(JSON.stringify(result)).not.toContain(invented)
    expect(JSON.stringify(agent.requests)).not.toContain(invented)
  }
})

test('a citation is checked against the aliases cited by this role, not the entire selection', () => {
  const reference = '(Example, 2021)'
  const lookup = new Map([claim, claim + ' ' + reference].map((text, index) => {
    const sourceId = 'edition-' + index
    const ref = createEvidenceRef({
      scopeId: 'project', unitId: 'p1', sourceId, kind: 'paper', revision: 'v1', text,
    }, 0, text.length)
    const rows = [{ ref, quote: text, upstream: sourceId, title: 'Fixture' }]
    return ['E' + (index + 1), { text, rows }] as const
  }))
  const branch = new Branch('d1', 'Validate the citation', 'en')
  const finding = { ...answer({ role: 'investigate', evidence: [] }), reasoning: 'See ' + reference }
  expect(branch.investigate({ ...finding, citations: [supports('E1')] }, lookup, 'author')).toBeFalse()
  expect(branch.investigate({ ...finding, citations: [supports('E2')] }, lookup, 'author')).toBeTrue()
  const audit = { target: branch.work!.id, verdict: 'unverified', checks: pass, reason: 'See ' + reference }
  expect(branch.verify({ ...audit, citations: [supports('E1')] }, lookup, 'reviewer', [], [])).toBeFalse()
  expect(branch.verify({ ...audit, citations: [supports('E2')] }, lookup, 'reviewer', [], [])).toBeTrue()
})

test('the tree masks uncertain PDF notation for each role while preserving the original evidence locator', async () => {
  const quote = 'Winter precipitation fell by 12 mm in the lowlands.'
  const start = quote.indexOf('12 mm')
  const ref = createEvidenceRef({
    scopeId: 'project', unitId: 'p1', sourceId: 'paper', kind: 'paper', revision: 'v1', text: quote,
  }, 0, quote.length)
  const agent = mock(data => {
    const citations = [supports(data.evidence[0]!.id)]
    if (data.role === 'investigate' || data.role === 'correct') return {
      ...answer(data), hypothesis: data.evidence[0]!.text, reasoning: data.role === 'correct' ? 'Check the PDF page.' : 'Check the units.', citations,
    }
    return { ...answer(data), citations, ...(data.role === 'review' && {
      verdict: 'disputed', checks: { ...pass, derivation: 'fail' }, correction: 'Verify the units.',
    }) }
  })
  const result = await executeBrainstorm({
    ...options, model: agent.model, input: {
      ...input, materials: [], question: 'How did precipitation change?', exploration: { directions: ['Winter'] },
      chosen: { online: false, papers: { revision: 'v1', expectedPicks: [
        { id: 'pick', revision: 'v1', sourceId: ref.sourceId, sourceRevision: ref.revision },
      ] } }, model: { ...input.model!, kinds: ['paper'] },
    },
    readers: {
      signal: options.signal, privateIds: [], networkRequests: () => 0,
      uncertainNotation: new Map([[ref.digest, [{ start, end: start + 5 }]]]),
      async search(kind) { return { hits: [{ ref, quote }], coverage: { kind, pages: 1, verified: 1, gaps: [] } } },
      describe: () => ({ title: 'Paper', upstream: 'paper-1' }),
      async resolve() { return { status: 'verified', ref, quote } },
      async original() { return quote },
    },
  })
  expect(agent.calls.map(c => c.role)).toEqual(['investigate', 'review', 'correct', 'recheck'])
  for (const request of agent.requests) {
    expect(request.system).toContain('uncertainNotation')
    expect(request.content).not.toContain('12 mm')
    expect(JSON.parse(request.content).evidence[0]).toMatchObject({ text: quote.replace('12 mm', '□'), uncertainNotation: true })
  }
  expect(result.report?.evidence[0]).toMatchObject({ ref, quote })
  expect(result.exploration?.some(s => s.status === 'supported')).toBeFalse()
})

for (const quote of [
  'A second survey found an increase in district water classification accuracy.',
  claim.replace('fell', 'rose'),
  claim.replace('fell by 5%', 'rose by 3%'),
]) test('local counterevidence cannot influence the provider packet or scheduling: ' + quote, async () => {
  const ref = createEvidenceRef({
    scopeId: 'project', unitId: 'event', sourceId: 'local', kind: 'github', revision: 'v1', text: quote,
  }, 0, quote.length)
  const agent = mock(data => ({ ...answer(data), ...(data.role === 'review' && { correction: 'Re-examine by district.' }) }))
  const result = await executeBrainstorm({
    ...options, model: agent.model,
    input: { ...input, chosen: { online: false, github: { revision: 'v1', epoch: 'e', sourceIds: ['local'] } } },
    readers: {
      signal: options.signal, privateIds: [], networkRequests: () => 0,
      async search(kind) { return { hits: [{ ref, quote }], coverage: { kind, pages: 1, verified: 1, gaps: [] } } },
      describe: () => ({ title: 'Local only', upstream: 'survey-C' }),
      async resolve() { return { status: 'verified', ref, quote } },
      async original() { return quote },
    },
  })
  expect(result.status).toBe('completed')
  expect(result.report?.conflicts.length).toBeGreaterThan(0)
  expect(JSON.stringify(agent.requests)).not.toContain(quote)
  expect(agent.calls).toHaveLength(4)
  for (const row of result.exploration!.filter(s => s.kind === 'conclusion')) {
    expect(row.status).toBe('disputed')
    expect(row.evidence).toContain(ref.digest)
  }
})

test('one rejected argument gets one new attempt with an independent review, without rewriting the initial failure', async () => {
  const correction = 'Use matched seasons before drawing the comparison.'
  const agent = mock(data => data.role === 'review' && data.direction === 'Site labels' ? {
    ...answer(data), verdict: 'disputed', checks: { ...pass, derivation: 'fail' }, reason: 'Unmatched seasons.', correction,
  } : data.role === 'correct' ? { ...answer(data), reasoning: 'Restrict comparison to matched seasons.' } : answer(data))
  const result = await executeBrainstorm({ ...options, model: agent.model })
  expect(agent.calls.map(c => c.role)).toEqual(['investigate', 'investigate', 'review', 'review', 'correct', 'recheck'])
  expect(agent.calls[4]!.correction).toBe(correction)
  expect(agent.calls[5]!.correction).toBeUndefined()
  const original = result.exploration!.find(row => row.kind === 'conclusion' && row.status === 'disputed')!
  const fix = result.exploration!.find(row => row.kind === 'correction')!
  expect(fix).toMatchObject({ parentId: original.id, text: correction })
  expect(result.exploration!.filter(row => row.kind === 'conclusion' && row.status === 'supported')).toHaveLength(2)
  expect(new Set(result.exploration!.filter(row => row.kind === 'review').map(row => row.agentId)).size).toBe(3)
})

test('a duplicate correction is blocked without erasing the failed review or dispatching another check', async () => {
  const agent = mock(data => data.role === 'review' ? {
    ...answer(data), verdict: 'disputed', correction: 'Use authenticated labels.', checks: { ...pass, derivation: 'fail' },
  } : answer(data))
  const result = await executeBrainstorm({
    ...options, model: agent.model, input: { ...input, exploration: { directions: ['Site labels'] } },
  })
  expect(agent.calls.map(c => c.role)).toEqual(['investigate', 'review', 'correct'])
  expect(result.exploration!.find(s => s.kind === 'direction')?.status).toBe('disputed')
  expect(result.exploration!.find(s => s.kind === 'correction')?.status).toBe('blocked')
  expect(result.reasons).toContain('invalid-result')
})

test('a failed branch or a forged review cannot suppress or change another branch', async () => {
  for (const fault of ['offline', 'unknown evidence', 'wrong target']) {
    const agent = mock(data => {
      if (data.direction === 'Site labels') {
        if (fault === 'offline') throw Error('never reveal provider details')
        if (fault === 'unknown evidence') return { ...answer(data), citations: [supports('E404')] }
        if (data.role === 'review') return { ...answer(data), target: 'not-the-requested-node' }
      }
      return answer(data)
    })
    const result = await executeBrainstorm({ ...options, model: agent.model })
    expect(result.status).toBe('completed')
    expect(JSON.stringify(result)).not.toContain('never reveal')
    expect(result.reasons).toContain(fault === 'offline' ? 'model-failed' : 'invalid-result')
    expect(result.exploration!.filter(row => row.kind === 'conclusion' && row.status === 'supported')).toHaveLength(1)
    expect(result.exploration!.filter(row => row.kind === 'direction')).toHaveLength(2)
  }
})

test('one remaining call cannot start an unreviewable investigation, including after a prior charge', async () => {
  for (const calls of [1, 4]) {
    const agent = mock()
    const v = await executeBrainstorm({ ...options, model: agent.model,
      prior: { ...emptyUsage(), modelCalls: calls - 1 },
      input: { ...input, budget: { ...input.budget, calls } } })
    expect(agent.calls).toEqual([])
    expect(v.status).toBe('completed')
    expect(v.reasons).toContain('budget')
    expect(v.exploration!.every(r => r.status === 'blocked')).toBeTrue()
  }
})

test('a resumed planner cannot spend the last call without a subsequent review pair', async () => {
  const agent = mock()
  const result = await executeBrainstorm({ ...options, model: agent.model,
    prior: { ...emptyUsage(), modelCalls: 3 },
    input: { ...input, budget: { ...input.budget, calls: 4 }, exploration: { directions: [] } } })
  expect(agent.calls).toEqual([])
  expect(result.reasons).toContain('budget')
  expect(result.exploration!.every(row => row.status === 'blocked')).toBeTrue()
})

test('two calls without user directions buy one investigation and review, not an orphaned plan', async () => {
  const agent = mock()
  const result = await executeBrainstorm({ ...options, model: agent.model,
    input: { ...input, budget: { ...input.budget, calls: 2 }, exploration: { directions: [] } } })
  expect(agent.calls.map(row => row.role)).toEqual(['investigate', 'review'])
  expect(result.usage).toMatchObject({ modelCalls: 2, reservedTokens: 0 })
  expect(result.exploration!.filter(row => row.kind === 'conclusion')).toHaveLength(1)
})

test('the last complete pair goes to a direction that can check a visible contradiction', async () => {
  const directions = ['Survey locations', 'Water classification', 'Missing labels']
  const materials = [
    ...input.materials, { title: 'Other reading', text: claim.replace('fell', 'rose'), upstream: 'C' },
  ]
  const agent = mock()
  const result = await executeBrainstorm({ ...options, model: agent.model,
    input: { ...input, materials, budget: { ...input.budget, calls: 2 }, exploration: { directions } } })
  expect(result.report!.conflicts.length).toBeGreaterThan(0)
  expect(agent.calls.map(row => [row.role, row.direction])).toEqual([['investigate', directions[1]], ['review', directions[1]]])
  expect(result.exploration!.filter(row => row.kind === 'direction').map(d => [d.id, d.text, d.status])).toEqual([
    ['d1', directions[0], 'blocked'], ['d2', directions[1], 'disputed'], ['d3', directions[2], 'blocked'],
  ])
})

test('a second investigation favors a fresh declared sample over another article on the same sample', async () => {
  const directions = ['Station exposure', 'Coastal exposure', 'Plateau spacing']
  const materials = directions.map((title, i) => ({
    title, upstream: 'paper-' + i, text: title + '. Dataset ID: ' + (i < 2 ? 'grid-1' : 'grid-2') + '.',
  }))
  const agent = mock()
  const result = await executeBrainstorm({ ...options, model: agent.model,
    input: { ...input, materials, budget: { ...input.budget, calls: 4 }, exploration: { directions } } })
  expect(agent.calls.filter(row => row.role === 'investigate').map(row => row.direction)).toEqual([directions[0], directions[2]])
  expect(result.exploration!.find(row => row.id === 'd2')?.status).toBe('blocked')
})

test('only one identical correction on the same anchors is dispatched and rechecked', async () => {
  const agent = mock(data => data.role === 'review' ? {
    ...answer(data), verdict: 'disputed', correction: 'Use the same season in both districts.',
    checks: { ...pass, derivation: 'fail' },
  } : data.role === 'correct' ? { ...answer(data), reasoning: 'Restrict comparisons to the same season.' } : answer(data))
  const result = await executeBrainstorm({ ...options, model: agent.model })
  expect(agent.calls.map(row => row.role)).toEqual(['investigate', 'investigate', 'review', 'review', 'correct', 'recheck'])
  expect(result.exploration!.filter(row => row.kind === 'conclusion' && row.status === 'disputed')).toHaveLength(2)
  expect(result.exploration!.filter(row => row.kind === 'correction' && row.status === 'blocked')).toHaveLength(1)
  expect(result.reasons).not.toContain('budget')
})

test('opposing readings of the same anchors are distinct correction requests', async () => {
  const agent = mock(data => {
    if (data.role === 'correct') return { ...answer(data), reasoning: 'Restrict comparisons to the same season.' }
    if (data.role !== 'review') return answer(data)
    const record = data.evidence.find(row => row.text !== claim)!
    const relation = data.direction === 'Site labels' ? 'supports' : 'contradicts'
    return { ...answer(data), verdict: 'disputed', correction: 'Use the same season in both districts.',
      checks: { ...pass, derivation: 'fail' }, citations: [{ id: record.id, relation }] }
  })
  const result = await executeBrainstorm({ ...options, model: agent.model })
  expect(agent.calls.filter(row => row.role === 'correct')).toHaveLength(2)
  expect(agent.calls.filter(row => row.role === 'recheck')).toHaveLength(2)
  expect(result.exploration!.filter(row => row.kind === 'conclusion' && row.status === 'disputed')).toHaveLength(2)
})

test('one remaining correction pair prioritizes a visible counterexample over a wording failure', async () => {
  const agent = mock(data => {
    if (data.role === 'correct') return { ...answer(data), reasoning: 'Match the measured labels with the held-out data.' }
    if (data.role !== 'review') return answer(data)
    const record = data.evidence.find(row => row.text !== claim)!
    return data.direction === 'Site labels'
      ? { ...answer(data), checks: { ...pass, derivation: 'fail' }, correction: 'Clarify label selection.' }
      : { ...answer(data), verdict: 'disputed', correction: 'Check the observation against the common split.',
        citations: [{ id: record.id, relation: 'contradicts' }] }
  })
  const result = await executeBrainstorm({ ...options, model: agent.model,
    input: { ...input, budget: { ...input.budget, calls: 6 } } })
  expect(agent.calls.filter(x => x.role === 'correct').map(x => x.direction)).toEqual(['Independent test'])
  expect(result.exploration!.find(x => x.kind === 'correction' && x.id.startsWith('d1.'))!.status).toBe('blocked')
  expect(result.usage).toMatchObject({ modelCalls: 6, reservedTokens: 0 })
})

test('limited calls leave room for the first review, and never spend a disabled model budget', async () => {
  for (const calls of [0, 1, 2, 3]) {
    const agent = mock()
    const result = await executeBrainstorm({
      ...options, model: agent.model, input: { ...input, budget: { ...input.budget, calls, concurrency: 1 },
        model: calls ? input.model : undefined },
    })
    expect(result.usage.modelCalls).toBe(agent.calls.length)
    expect(agent.calls.length).toBeLessThanOrEqual(calls)
    expect(agent.calls.filter(c => c.role === 'review')).toHaveLength(calls >= 2 ? 1 : 0)
    expect(result.exploration!.filter(row => row.kind === 'direction')).toHaveLength(2)
    if (calls < 2) expect(result.exploration!.some(row => row.status === 'supported')).toBeFalse()
  }
})

for (const concurrency of [1, 2]) {
  test('limited context preserves a complete review at concurrency ' + concurrency, async () => {
    const agent = mock()
    const budget = { ...input.budget, tokens: 6200, concurrency }
    const result = await executeBrainstorm({
      ...options, model: agent.model,
      input: { ...input, budget, exploration: { directions: ['A', 'B', 'C', 'D'] } },
    })
    expect(result.status).toBe('completed')
    expect(agent.calls.map(c => [c.role, c.direction])).toEqual([['investigate', 'A'], ['review', 'A']])
    expect(result.usage.contextTokens).toBeLessThanOrEqual(budget.tokens)
    expect(result.usage.modelTokens).toBeLessThanOrEqual(budget.tokens)
    expect(result.usage.reservedTokens).toBe(0)
    expect(result.reasons).toContain('budget')
    expect(result.exploration!.filter(row => row.kind === 'conclusion' && row.status === 'supported')).toHaveLength(1)
  })
}

test('review headroom covers the real provider envelope and releases unused room for later directions', async () => {
  for (const padding of [0, 14_000]) {
    const agent = mock()
    const model: BoundModel = { ...agent.model, async prepare(req) {
      const prepared = (await agent.model.prepare(req))!
      return { ...prepared, body: prepared.body + ' '.repeat(padding) }
    } }
    const directions = ['A', 'B']
    const result = await executeBrainstorm({
      ...options, model, input: {
        ...input, budget: { ...input.budget, tokens: padding ? 36_000 : 13_000, concurrency: 1 },
        exploration: { directions },
      },
    })
    expect(result.status).toBe('completed')
    expect(agent.calls.map(c => c.role)).toEqual(padding ? ['investigate', 'review'] :
      ['investigate', 'review', 'investigate', 'review'])
    expect(result.exploration?.filter(s => s.kind === 'conclusion' && s.status === 'supported')).toHaveLength(padding ? 1 : 2)
  }
})

test('a retry is charged separately and cannot consume the review reserved for another branch', async () => {
  for (const calls of [4, 5]) {
    let first = true
    const agent = mock(data => {
      if (first) {
        first = false
        throw new RetryableModelError()
      }
      return answer(data)
    })
    const result = await executeBrainstorm({
      ...options, model: agent.model, input: { ...input, budget: { ...input.budget, calls, concurrency: 1 } },
    })
    expect(result.status).toBe('completed')
    expect(result.usage.modelCalls).toBe(agent.calls.length)
    expect(result.usage.unreported).toBe(1)
    expect(agent.calls.filter(c => c.direction === 'Independent test' && c.role === 'review')).toHaveLength(1)
    expect(agent.calls.filter(c => c.direction === 'Site labels' && c.role === 'review')).toHaveLength(calls - 4)
  }
})

test('a single failed renewal or durable precharge stops queued work without exposing any private result', async () => {
  for (const fault of ['renew', 'save']) {
    const agent = mock()
    let failed = false
    const once = () => {
      if (failed) return
      failed = true
      throw Error('lost lease')
    }
    const result = await executeBrainstorm({
      ...options, model: agent.model, input: { ...input, budget: { ...input.budget, concurrency: 1 } },
      renew: async () => { if (fault === 'renew') once() },
      checkpoint: state => { if (fault === 'save' && state.usage.reservedTokens) once() },
    })
    expect(failed).toBeTrue()
    expect(agent.calls).toHaveLength(0)
    expect(result.status).toBe('failed')
    expect(result.report).toBeUndefined()
    expect(JSON.stringify(result.exploration)).not.toContain(claim)
  }
})

for (const fault of ['renew', 'save']) {
  test('an in-flight sibling is aborted synchronously when another branch loses its lease at ' + fault, async () => {
    const events: string[] = []
    const started = Promise.withResolvers<void>()
    const agent = mock(async (data, signal) => {
      events.push('send')
      started.resolve()
      events.push(await new Promise<string>(resolve => {
        signal.addEventListener('abort', () => resolve('aborted'), { once: true })
        setImmediate(() => resolve('still active'))
      }))
      return answer(data)
    })
    let renewals = 0
    function revoke(): never {
      events.push('fault')
      throw Error('Lease lost')
    }
    const result = await executeBrainstorm({
      ...options, model: agent.model,
      renew: async () => {
        if (fault === 'renew' && ++renewals === 2) {
          await started.promise
          revoke()
        }
      },
      checkpoint: view => {
        if (fault === 'save' && view.usage.modelCalls === 2 && view.usage.reservedTokens && !events.includes('fault')) revoke()
      },
    })
    expect(events).toEqual(['send', 'fault', 'aborted'])
    expect(result.status).toBe('failed')
    expect(result.reasons).not.toContain('cancelled')
    expect(result.usage.reservedTokens).toBe(0)
    expect(result.report).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain(claim)
  })
}

test('within the same volatile journal, completed roles replay only after revalidation', async () => {
  const journal: WorkflowJournalSnapshot = { results: new Map(), started: new Map() }
  const agent = mock()
  const first = await executeBrainstorm({ ...options, journal, model: agent.model })
  expect(agent.calls).toHaveLength(4)
  let checked = 0
  const replay = await executeBrainstorm({
    ...options, journal, model: agent.model, prior: first.usage, renew: async () => { checked++ },
  })
  expect(checked).toBeGreaterThanOrEqual(5)
  expect(agent.calls).toHaveLength(4)
  expect(replay.usage).toMatchObject({ modelCalls: 4, replayed: 4 })
  expect(replay.exploration).toEqual(first.exploration)
  const revoked = await executeBrainstorm({
    ...options, journal, model: agent.model, renew: async () => { throw Error('revoked') },
  })
  expect(revoked.report).toBeUndefined()
  expect(JSON.stringify(revoked.exploration ?? [])).not.toContain(claim)
})

test('a resumed reviewer never borrows a previous reviewer identity when scheduling changes', async () => {
  const journal: WorkflowJournalSnapshot = { results: new Map(), started: new Map() }
  const first = await executeBrainstorm({
    ...options, journal, model: mock(data => {
      if (data.direction === 'Site labels') throw Error('temporary failure')
      return answer(data)
    }).model,
  })
  const priorReviewer = first.exploration!.find(row => row.kind === 'review')!.agentId
  const resumed = await executeBrainstorm({ ...options, journal, prior: first.usage, model: mock().model })
  const reviewers = resumed.exploration!.filter(row => row.kind === 'review').map(row => row.agentId)
  expect(resumed.usage.replayed).toBe(2)
  expect(reviewers[1]).toBe(priorReviewer)
  expect(new Set(reviewers).size).toBe(2)
})

test('a cancellation stops queued work and hides all model text and evidence', async () => {
  const stop = new AbortController()
  const agent = mock(data => {
    stop.abort()
    return answer(data)
  })
  const view = await executeBrainstorm({
    ...options, input: { ...input, budget: { ...input.budget, concurrency: 1 } }, signal: stop.signal, model: agent.model,
  })
  expect(agent.calls).toHaveLength(1)
  expect(view.status).toBe('stopped')
  expect(view.usage).toMatchObject({ modelCalls: 1, reservedTokens: 0 })
  expect(view.report).toBeUndefined()
  expect(JSON.stringify(view)).not.toContain(claim)
})

test('a cancelled sibling can resume without exposing or re-paying a completed investigation and review', async () => {
  const stop = new AbortController()
  const journal: WorkflowJournalSnapshot = { results: new Map(), started: new Map() }
  const pending = mock(async (data, signal) => {
    if (data.direction === 'Independent test') {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    }
    return answer(data)
  })
  const interrupted = await executeBrainstorm({
    ...options, journal, signal: stop.signal, model: pending.model,
    checkpoint: view => { if (view.exploration?.[0]?.status === 'supported') stop.abort() },
  })
  expect(interrupted.status).toBe('stopped')
  expect(interrupted.usage).toMatchObject({ modelCalls: 3, reservedTokens: 0, unreported: 1 })
  expect(JSON.stringify(interrupted)).not.toContain(claim)
  expect(journal.results.size).toBe(2)
  const next = mock()
  const resumed = await executeBrainstorm({ ...options, journal, model: next.model, prior: interrupted.usage })
  expect(next.calls.map(row => [row.direction, row.role])).toEqual([
    ['Independent test', 'investigate'], ['Independent test', 'review'],
  ])
  expect(resumed.usage).toMatchObject({ modelCalls: 5, replayed: 2, unreported: 1, reservedTokens: 0 })
  expect(resumed.exploration?.filter(row => row.kind === 'conclusion' && row.status === 'supported')).toHaveLength(2)
})

test('the real workflow accounts for 2,008 local agent calls in bounded batches without missing or duplicate reviews', async () => {
  // Each run uses the production VM and its own normal budget. Reusing just
  // two small local observations keeps this a scheduling test, not a benchmark
  // of a remote provider or of the scientific accuracy of a model.
  const batches = 251
  const budget = { ...input.budget, calls: 8, concurrency: 2 }
  let active = 0
  let peak = 0
  let charged = 0
  let tokens = 0
  const investigators = new Set<string>()
  const reviewers = new Set<string>()
  const authors = new Set<string>()
  for (let batch = 0; batch < batches; batch++) {
    const directions = Array.from({ length: 4 }, (_, i) => 'District ' + (batch * 4 + i))
    const agent = mock(async data => {
      if (data.role === 'investigate') investigators.add(data.direction!)
      if (data.role === 'review') reviewers.add(data.direction!)
      peak = Math.max(peak, ++active)
      await new Promise<void>(resolve => setImmediate(resolve))
      active--
      return answer(data)
    })
    const result = await executeBrainstorm({
      ...options, runId: 'batch-' + batch, model: agent.model,
      input: { ...input, requestId: 'request-' + batch, exploration: { directions }, budget },
    })
    expect(result.status).toBe('completed')
    expect(result.usage).toMatchObject({ modelCalls: budget.calls, reservedTokens: 0, unreported: 0, replayed: 0 })
    expect(result.usage.modelCalls).toBe(agent.calls.length)
    expect(result.usage.contextTokens).toBeLessThanOrEqual(budget.tokens)
    charged += result.usage.modelCalls
    tokens += result.usage.modelTokens
    const rows = result.exploration!
    const byId = new Map(rows.map(row => [row.id, row]))
    expect(byId.size).toBe(rows.length)
    const conclusions = rows.filter(row => row.kind === 'conclusion' && row.status === 'supported')
    expect(conclusions).toHaveLength(4)
    const complete = conclusions.map(row => {
      const review = byId.get(row.parentId!)!
      const hypothesis = byId.get(review.parentId!)!
      if (review.kind !== 'review' || hypothesis.kind !== 'hypothesis' || row.agentId !== review.agentId ||
          !review.agentId || !hypothesis.agentId || review.agentId === hypothesis.agentId || row.evidence.length !== 2) {
        throw Error('Invalid independent review in batch ' + batch)
      }
      authors.add(review.agentId)
      authors.add(hypothesis.agentId)
      return byId.get(hypothesis.parentId!)!.text
    })
    expect(complete).toEqual(directions)
  }
  expect(active).toBe(0)
  expect(peak).toBe(budget.concurrency)
  expect(investigators.size).toBe(1004)
  expect(reviewers).toEqual(investigators)
  expect(authors.size).toBe(2008)
  expect(charged).toBe(2008)
  expect(tokens).toBe(220880)
}, 30_000)
