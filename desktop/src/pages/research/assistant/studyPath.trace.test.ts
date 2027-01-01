import { expect, it } from 'vitest'
import { withResearchGuidance } from '@/lib/researchRequest'
import type { UIMessage } from '@/types/chat'
import { studyPath } from './studyPath'

const user: UIMessage = { type: 'user_text', id: 'turn', content: 'Compare forecasts', timestamp: 1,
  modelContent: withResearchGuidance('Compare forecasts') }
const ids = ['rain', 'wind']
const receipt = (digit: string) => digit.repeat(24)
const pair = (id: string, input: object, data: object): UIMessage[] => [
  { type: 'tool_use', id, toolName: 'ResearchStudy', toolUseId: id, input, timestamp: 2 },
  { type: 'tool_result', id: id + '-result', toolUseId: id, isError: false, timestamp: 3,
    content: [{ type: 'text', text: JSON.stringify(data) }] },
]
const start = [user, ...pair('plan', { action: 'plan', purpose: 'analysis', objectives: ids.map(id => ({
  id, question: id, alternative: 'Different stations', test: 'Check fixed stations',
})) }, { action: 'plan', status: 'planned', objectives: ids })]
const score = { id: receipt('a'), metric: 'paired.mae' }
const scoreProof = { ...score, via: 'calculation', value: 1 }
const run = { id: receipt('b'), quote: 'private output' }
const runProof = { id: run.id, via: 'program', programRead: receipt('c'), outputLine: 7 }
const wind = { id: receipt('d'), metric: 'mean' }
const text = { id: receipt('e'), quote: 'private text' }
const check = (name = 'review', basis: object = score, proof: object = scoreProof,
  cross?: { input: object, proof: object }, verdict = 'supported') => pair(name, {
  action: 'review', assessments: [
    { id: 'rain', verdict, claim: 'private claim', limitation: 'private gap', basis,
      check: cross?.input ?? (verdict === 'supported' ? run : undefined) },
    { id: 'wind', verdict: 'refuted', claim: 'private claim', basis: wind, check: text },
  ],
}, { action: 'review', status: verdict === 'supported' ? 'reviewed' : 'partial', blocked: 0, readBack: 1, assessments: [
  { id: 'rain', verdict, links: cross ? [proof, cross.proof] : verdict === 'supported' ? [proof, runProof] : [proof] },
  { id: 'wind', verdict: 'refuted', links: [{ ...wind, via: 'calculation', value: 9 },
    { id: text.id, via: 'excerpt', start: 2, end: 14, quote: text.quote }] },
] })
const inspect = (id: string, source?: string) => pair(id, { action: 'inspect', source },
  { action: 'inspect', status: 'unavailable' })
const recheck = (id: string, objectives: string[], reports: string[]) => pair(id, { action: 'inspect' },
  { action: 'inspect', status: 'working', objectives: ids, recheck: { objectives, reports } })
function checked(...messages: UIMessage[]) {
  const path = studyPath([...start, ...messages])
  if (path?.review?.status !== 'checked') throw Error('Expected a complete paired review')
  return { ...path, ...path.review }
}

it('projects only typed locators, numbers and program evidence after matching the paired review', () => {
  const sourceHash = 'f'.repeat(12)
  const computed = pair('calc', { action: 'analyze', objective: 'rain', source: receipt('0') },
    { action: 'analyze', status: 'computed', objective: 'rain', id: score.id, sourceHash })
  const locations = [{ role: 'reference', anchor: receipt('1'), row: 8, hash: 'e'.repeat(64) },
    { role: 'estimate', anchor: receipt('2'), row: 3 }, { role: 'baseline', anchor: receipt('3'), row: 5 }]
  const program = [{ role: 'program', anchor: receipt('4') }, { role: 'output', anchor: receipt('5'), row: 7 }]
  const definition = { status: 'located', line: 21, endLine: 23 }
  const { verdicts } = checked(...computed, ...check('review', score,
    { ...scoreProof, locations, text: 'private command', sameInputRun: receipt('6') },
    { input: { ...run, definition: { code: 'private code', label: 'private variable' } },
      proof: { ...runProof, locations: program, definition: { ...definition, code: 'private code' }, command: 'private script' } }))
  expect(verdicts.get('rain')?.links).toEqual([
    { ...scoreProof, locations, sourceHash, sameInputRun: receipt('6') }, { ...runProof, locations: program, definition },
  ])
  expect(verdicts.get('wind')?.links?.[1]).toEqual({ id: text.id, via: 'excerpt', start: 2, end: 14 })
  expect(JSON.stringify([...verdicts])).not.toContain('private')
  const wrong = check('other', score, { ...scoreProof, locations, id: wind.id })
  expect(studyPath([...start, ...wrong])?.review?.status).toBe('unverified')
})

it('ignores unusable optional locations without losing an otherwise valid legacy review', () => {
  const at = { role: 'reference', anchor: receipt('1'), row: 1, hash: 'e'.repeat(64) }
  for (const item of [{ ...at, anchor: 'private' }, { ...at, hash: 'private' }, { ...at, row: 0 },
    { ...at, row: 1.5 }, { ...at, role: 'output' }, { ...at, file: 'private' }]) {
    const result = checked(...check('review', score, { ...scoreProof, locations: [item] }))
    expect(result.verdicts.get('rain')?.links?.[0]).toEqual(scoreProof)
  }
  for (const definition of [{ status: 'located', line: 3, endLine: 2 }, { status: 'located', line: 0, endLine: 2 },
    { status: 'private', line: 2, endLine: 2 }]) {
    const result = checked(...check('review', score, scoreProof, { input: run, proof: { ...runProof, definition } }))
    expect(result.verdicts.get('rain')?.links?.[1]).toEqual(runProof)
  }
})

it('keeps a qualified area diagnostic and the independent conclusion in the same review', () => {
  const basis = { ...score, metric: 'byArea.coverage' }
  const proof = { ...basis, via: 'calculation', value: 0.75, scope: 'diagnostic' }
  const result = checked(...check('review', basis, proof, undefined, 'inconclusive'))
  expect(result.open).toBe(1)
  expect(result.verdicts.get('rain')?.links).toEqual([{ ...basis, via: 'calculation', value: 0.75 }])
  expect(result.verdicts.get('wind')?.verdict).toBe('refuted')
})

it('keeps observation data rows and paper receipt lines distinct from page numbers', () => {
  const reading = { column: 'private column', utc: '2026-02-01T12:00:00.000Z', value: 2 }
  const point = { id: score.id, via: 'observation', utc: reading.utc, value: 2, row: 13, metric: 'points.p0.value' }
  const excerpt = { id: receipt('7'), via: 'paper', line: 4, endLine: 6 }
  const review = check('review', { id: point.id, observation: reading }, point, {
    input: { id: excerpt.id, quote: 'private quote', paper: { title: 'private title' } },
    proof: { ...excerpt, section: 'body', paper: 'located', page: 999, quote: 'private text' },
  }, 'inconclusive')
  const before = checked(...review)
  expect(before.verdicts.get('rain')?.links).toEqual([point, excerpt])
  const result = checked(...review, ...inspect('missing', point.id))
  expect(result.open).toBe(1)
  expect(result.verdicts.has('rain')).toBe(false)
})

it('withdraws only the linked calculation on a focused unavailable inspection, once per objective', () => {
  const result = checked(...check(), ...inspect('lost', score.id), ...inspect('again', score.id))
  expect(result.open).toBe(1)
  expect([...result.verdicts.keys()]).toEqual(['wind'])
  const [call, stale] = inspect('old', score.id)
  const current = checked(...check(), call!, ...check('updated'), stale!, ...inspect('unknown', receipt('f')),
    ...inspect('program', run.id), ...inspect('generic'))
  expect(current.open).toBe(0)
  expect(current.verdicts.size).toBe(2)
})

it('records stale report notices independently of verdicts and fences a late inspection', () => {
  const report = recheck('report', [], [receipt('9')])
  const result = checked(...check(), ...report)
  expect(result.reportsExpired).toBe(true)
  expect(result.open).toBe(0)
  expect(result.verdicts.size).toBe(2)
  expect(checked(...check(), ...report, ...recheck('clean', [], [])).reportsExpired).toBeFalsy()
  expect(checked(...check(), report[0]!, ...check('fresh'), report[1]!).reportsExpired).toBeFalsy()
  expect(checked(...check(), ...recheck('malformed', [], ['private'])).reportsExpired).toBeFalsy()
})

it('uses the newest pending inspection per calculation or full review, including out-of-order replies', () => {
  const [old, stale] = recheck('old', ['rain'], [receipt('9')])
  const clear = pair('fresh', { action: 'inspect' }, { action: 'inspect', status: 'working', objectives: ids, truncated: false })
  const current = checked(...check(), old!, ...clear, stale!)
  expect(current.reportsExpired).toBeFalsy()
  expect(current.verdicts.size).toBe(2)
  const [first, failed] = inspect('first', score.id)
  const recovered = pair('retry', { action: 'inspect', source: score.id },
    { action: 'inspect', status: 'working', calculation: { id: score.id } })
  const [other, independent] = inspect('other', wind.id)
  const focus = checked(...check(), first!, other!, ...recovered, failed!, independent!)
  expect([...focus.verdicts.keys()]).toEqual(['rain'])
})

it('retains earlier failed and mismatched attempts through a successful repair only within this turn', () => {
  function trial(name: string, source: string, state: string, repairs: number, parent?: string) {
    const input = { objective: 'rain', source, step: parent ? 'repair' : 'control', parent }
    return pair(name, { ...input, action: 'trial', change: 'private change' },
      { action: 'trial', status: 'recorded', remaining: 7 - repairs,
        trial: { ...input, state, repairs, reason: state === 'mismatch' ? 'sample' : undefined, stderr: 'private' } })
  }
  const failed = trial('first', receipt('1'), 'failed', 0)
  const mismatched = trial('next', receipt('2'), 'mismatch', 1, receipt('1'))
  const final = trial('last', receipt('3'), 'observed', 2, receipt('2'))
  const history = [...start, ...failed, ...mismatched, ...final, ...check()]
  const path = studyPath(history)
  expect(path?.trials?.get('rain')?.key).toBe('study.trialObserved')
  expect(path?.failures?.get('rain')).toEqual([
    { state: 'failed', step: 'control', source: receipt('1'), repairs: 0 },
    { state: 'mismatch', step: 'repair', source: receipt('2'), repairs: 1, reason: 'sample' },
  ])
  expect(studyPath([...history, { ...user, id: 'next' }])?.failures).toBeUndefined()
  expect(studyPath([...start, failed[0]!, mismatched[1]!])?.failures).toBeUndefined()
  expect(studyPath([...start, ...failed.map(row => ({ ...row, parentToolUseId: 'child' }))])?.failures).toBeUndefined()
})
