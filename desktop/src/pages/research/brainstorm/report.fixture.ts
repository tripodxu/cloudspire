import { createEvidenceRef } from '../../../../../src/services/research/evidence'
import type { Candidate, Report, RunView } from '@/pages/research/brainstorm/client'

const original = '🔎 A2 reduced delay.\n<img src="invalid">\n'
const unit = { kind: 'artifact' as const, scopeId: 's', sourceId: 'a', revision: 'r', unitId: 'p1', text: original }
const evidence = ['p1', 'p2'].map(unitId => ({
  title: 'Observation A', upstream: 'u1', quote: original.slice(3),
  ref: createEvidenceRef({ ...unit, unitId }, 3, original.length),
}))
const links: Report['works'][number]['links'] = evidence.map(({ ref }, i) => ({
  claimId: 'c1', relation: i === 0 ? 'supports' : 'contradicts', ref,
}))
const candidate: Candidate = {
  id: 'c1', statement: 'Delay decreases', original: 'Delay decreases', edited: false, disputed: true,
  decision: 'open', difference: 'Delay under load', assumption: 'Fixed queues', prediction: 'Lower delay',
  counterexample: 'Cost increases', uncertainty: 'Small sample', critiques: ['Measure spikes'], links,
  plan: {
    baseline: 'A1', variable: 'Load', data: '100 samples', measurement: 'Median delay',
    success: 'Reduce by 5%', falsification: 'No reduction', resources: '2 hours', stop: '100 pairs',
  },
  reasons: { quality: 'One origin', testability: 'Compare A1', value: 'Lower delay', cost: '2 hours', risk: 'Under load' },
}

export const source = { ...evidence[0]!, original }
export const report: Report = {
  question: 'What changed?', subquestions: ['How much?'], queries: ['delay'], evidence,
  works: [{ id: 'w', text: 'Measured delay', methods: ['A2'], conditions: [], metrics: ['ms'],
    datasets: ['Queue'], versions: ['1.0'], limits: [], links }],
  conflicts: [{ claim: 'Higher or lower delay?', links }], gaps: ['No variance specified'], combinations: [],
  candidates: [candidate],
}

export const view: RunView = {
  version: 1, revision: 2, runId: 'job', workflowRunId: 'job', stage: 'report', status: 'completed',
  budget: { calls: 2, tokens: 24000, concurrency: 1, seconds: 120 },
  usage: { modelCalls: 2, modelTokens: 1100, reservedTokens: 0, contextTokens: 900,
    inputTokens: 900, outputTokens: 200, unreported: 0, networkRequests: 0, replayed: 0 },
  coverage: [{ kind: 'artifact', pages: 1, verified: 2, gaps: ['incomplete'] }],
  reasons: [], restoreRequired: false, report,
}
