import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { compareWork } from './analysis.js'
import type { Kind, Quote, RunInput } from './contracts.js'
import { allowedQuotes, applyResponse, packet } from './inference.js'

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
function propose(statements: string[]) {
  const report = compareWork(input, [], sources, [])
  const data = packet('propose', input, sources, [])
  const candidates = statements.map((statement, i) => ({
    statement, difference: 'Two independent stations', assumption: 'Same window', prediction: 'Smaller bias',
    counterexample: 'Unchanged errors', uncertainty: 'Small sample',
    plan: {
      baseline: 'Control', variable: 'Temperature', data: 'Station series', measurement: 'MAE',
      success: 'MAE < 1', falsification: 'MAE >= 1', resources: '1 core', stop: 'Missing coverage',
    },
    citations: [{ id: 'E' + (i + 1), relation: 'supports' }],
  }))
  expect(applyResponse(JSON.stringify({ candidates }), data, report, input)).toBe(true)
  return report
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
