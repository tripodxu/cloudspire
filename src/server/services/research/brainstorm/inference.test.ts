import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { compareWork } from './analysis.js'
import type { Kind, Quote, RunInput } from './contracts.js'
import { allowedQuotes, applyResponse, finishReport, packet } from './inference.js'

const input: RunInput = {
  requestId: 'study', language: 'zh', strategy: 'dispute', question: '比较多个独立来源的降水与气温偏差',
  materials: [], chosen: { online: false }, budget: { calls: 3, tokens: 24_000, seconds: 30, concurrency: 1 },
  model: { id: 'fixture', kinds: ['paper', 'artifact', 'github'], allowPrivate: false },
}

function quote(text: string, sourceId: string, kind: Kind = 'artifact', upstream = sourceId): Quote {
  const unit = { scopeId: 'session', kind, sourceId, unitId: 'text', revision: 'r1', text }
  return { ref: createEvidenceRef(unit, 0, text.length), quote: text, title: 'private title', upstream }
}

const sources = [quote('First observation', 'a'), quote('Independent observation', 'b')]
function draft(statement: string, i: number) {
  return {
    statement, difference: 'Two independent stations', assumption: 'Same window', prediction: 'Smaller bias',
    counterexample: 'Unchanged errors', uncertainty: 'Small sample',
    plan: {
      baseline: 'Control', variable: 'Temperature', data: 'Station series', measurement: 'MAE',
      success: 'MAE < 1', falsification: 'MAE >= 1', resources: '1 core', stop: 'Missing coverage',
    },
    citations: [{ id: 'E' + (i + 1), relation: 'supports' }],
  }
}

function proposals(candidates: ReturnType<typeof draft>[], rows = sources) {
  const report = compareWork(input, [], rows, [])
  const data = packet('propose', input, rows, [])
  expect(applyResponse(JSON.stringify({ candidates }), data, report, input)).toBe(true)
  return report
}

function propose(statements: string[]) {
  return proposals(statements.map(draft))
}

for (const [left, right] of [
  ['日气温距平为 +2 °C', '日气温距平为 -2 °C'],
  ['日气温距平为 +2 °C', '日气温距平为 −2 °C'],
  ['雨量 ≥ 25 mm', '雨量 ≤ 25 mm'],
  ['Rainfall exceeds 10 mm/h', 'Rainfall exceeds 10 mm h'],
  ['Rainfall exceeds 2.5 mm', 'Rainfall exceeds 2,500 mm'],
  ['Radiation is 1 mW', 'Radiation is 1 MW'],
  ['The mean forecast error increases', 'The mean forecast error improves'],
  ['The model reduces hourly rainfall error from 10 to 12', 'The model reduces hourly rainfall error from 10 to 12 to 12'],
] as const) {
  test('keeps distinct measurements and their own citations: ' + left + ' vs ' + right, () => {
    const { candidates } = propose([left, right])
    expect(candidates.map(c => [c.statement, c.links.map(l => l.ref.sourceId)])).toEqual([
      [left, ['a']], [right, ['b']],
    ])
  })
}

test('formatting and conservative synonyms can still pool independent sources', () => {
  const { candidates } = propose(['A reduces latency by 5%.', 'A   lowers response time by 5%'])
  expect(candidates).toHaveLength(1)
  expect(candidates[0]!.links.map(l => l.ref.sourceId)).toEqual(['a', 'b'])
})

test('dataset and accelerator identifiers are not measured benefits, decision thresholds or cost estimates', () => {
  const vague = draft('Try a new correction', 0)
  vague.difference = 'Replaces ERA5'
  vague.prediction = 'Improves on IMERG V07'
  Object.assign(vague.plan, { success: 'Works on ERA5', falsification: 'Fails on CMIP6', resources: 'A100' })
  const measured = draft('Compare against the same withheld period', 1)
  measured.difference = 'Error lower by 2 mm'
  measured.prediction = 'At least 5% lower MAE'
  measured.plan.resources = '1 GPU hour'
  const report = proposals([vague, measured])
  expect(report.candidates.map(c => c.original)).toEqual([measured.statement, vague.statement])
  expect(report.candidates[0]!.reasons.testability).toContain(measured.plan.success)
  expect(report.candidates[1]!.reasons.testability).toContain('阈值')
})

test('a proposal cannot use an identical threshold for success and rejection in different notation', () => {
  const circular = draft('Circular trial', 0)
  circular.plan.success = 'FSS ≥ 0.5'
  circular.plan.falsification = 'FSS >=0.5。'
  const competing = draft('Useful trial', 1)
  competing.plan.success = 'FSS ≥ 0.5'
  competing.plan.falsification = 'FSS < 0.5'
  expect(proposals([circular, competing]).candidates.map(c => c.original)).toEqual([competing.statement])
})

test('background citations earn no support credit and counterevidence does not erase uncertainty', () => {
  const background = draft('Scope only', 0)
  background.citations = [{ id: 'E1', relation: 'background' }, { id: 'E2', relation: 'background' }]
  const supported = draft('Supported once', 1)
  const contested = draft('Contested', 0)
  contested.citations[0]!.relation = 'contradicts'
  const { candidates } = proposals([background, supported, contested])
  expect(candidates.map(c => c.original)).toEqual([supported.statement, background.statement, contested.statement])
  expect(candidates[1]!.reasons.quality.startsWith('0 ')).toBe(true)
  expect(candidates[2]!.reasons.risk).toContain(contested.uncertainty)
  expect(candidates[2]!.reasons.risk).toContain('反证')
})

test('the same headline can describe opposing predictions and different control designs', () => {
  for (const change of [
    { prediction: 'Larger bias' }, { assumption: 'Unequal windows' },
    { plan: { baseline: 'A different control' } }, { plan: { data: 'Next season' } },
    { plan: { success: 'MAE < 0.1' } }, { plan: { measurement: 'Daily average MAE' } },
  ]) {
    const first = draft('Test the station correction', 0)
    const next = draft(first.statement, 1)
    const second = { ...next, ...change, plan: { ...next.plan, ...change.plan } }
    const report = proposals([first, second])
    expect(report.candidates.map(c => c.links.map(l => l.ref.sourceId))).toEqual([['a'], ['b']])
    expect(report.candidates[1]!.prediction).toBe(second.prediction)
    expect(report.candidates[1]!.plan).toEqual(second.plan)
  }
})

test('a candidate can support either side of a dispute without contradicting its own source', () => {
  const rows = [
    quote('ERA5 24 小时降水 RMSE 下降了 1 mm。', 'down'),
    quote('ERA5 24 小时降水 RMSE 提高了 2 mm。', 'up'),
  ]
  const report = proposals([draft('Bias lowers RMSE', 0), draft('Bias raises RMSE', 1)], rows)
  expect(report.conflicts).toHaveLength(1)
  finishReport(report, input.language)
  for (const candidate of report.candidates) {
    const linked = candidate.links.map(link => [link.ref.sourceId, link.relation])
    const lower = candidate.original.includes('lowers')
    expect(linked).toEqual([[lower ? 'down' : 'up', 'supports'], [lower ? 'up' : 'down', 'contradicts']])
    expect(candidate.disputed).toBe(true)
    expect(candidate.links.every(link => link.claimId === candidate.id)).toBe(true)
  }
})

test('background alone cannot imply opposition to the proposed explanation', () => {
  const rows = [quote('A reduces latency', 'fast'), quote('A does not reduce latency', 'unknown')]
  const idea = draft('Consider an alternative explanation', 0)
  idea.citations[0]!.relation = 'background'
  const report = proposals([idea], rows)
  expect(report.conflicts).toHaveLength(1)
  finishReport(report, input.language)
  expect(report.candidates[0]!.links.map(link => link.relation)).toEqual(['background'])
})

test('a dispute is bound to the subset actually sent, even if the report changes later', () => {
  const report = propose(['Low bias', 'High bias'])
  const [target, other] = report.candidates
  target!.disputed = true
  const data = packet('dispute', input, sources, report.candidates)
  expect(JSON.parse(data.request.content).candidates.map((c: { id: string }) => c.id)).toEqual([target!.id])
  other!.disputed = true
  const review = (id: string, citation = 'E1') => ({
    id, verdict: 'challenge', reason: 'Check the baseline', citations: [{ id: citation, relation: 'contradicts' }],
  })
  const apply = (...reviews: ReturnType<typeof review>[]) =>
    applyResponse(JSON.stringify({ reviews }), data, report, input)
  expect(apply(review(other!.id))).toBe(false)
  expect(apply(review(target!.id, 'E99'))).toBe(false)
  expect(apply(review(other!.id), review(target!.id))).toBe(true)
  expect(other!.critiques).toEqual([])
  expect(other!.links).toHaveLength(1)
  expect(target!.critiques).toEqual(['Check the baseline'])
})

test('large deliveries preserve counterevidence, source types and independent origins within the same cap', () => {
  const long = Array.from({ length: 44 }, (_, i) => quote('Result ' + i, 'mirror.' + i, 'artifact', 'one'))
  const tail = [
    quote('A different origin', 'independent'), quote('A study', 'library', 'paper'),
    quote('A code change', 'repository', 'github'), quote('Contrary finding', 'adverse'),
  ]
  const pack = (rows: Quote[]) => packet('propose', input, allowedQuotes(input, ['hidden'], rows), [],
    [{ ref: tail.at(-1)!.ref, relation: 'contradicts', claimId: 'c' }])
  const clean = pack([...long, ...tail])
  const noisy = pack([quote('Secret result', 'hidden', 'github'), ...long, ...tail, quote('A code change', 'hidden', 'github')])
  expect(noisy.request.content).toBe(clean.request.content)
  expect(noisy.lookup.size).toBe(32)
  const sent = [...noisy.lookup.values()].flat()
  expect(sent.filter(row => tail.includes(row))).toHaveLength(4)
  expect(sent.some(row => row.ref.sourceId === 'hidden')).toBe(false)
  expect(noisy.request.content).not.toContain('private title')
  expect(noisy.lookup.get('E1')![0]!.quote).toBe('Contrary finding')
})
