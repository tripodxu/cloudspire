import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { studyMixedReply } from './studyMixed'

const full = { obs: 'measurements', model: 'candidate', base: 'baseline', check: 'independent',
  index: JSON.stringify({ title: 'Reference article', doi: '10.5555/index-fixture', file: 'publication.txt' }),
  report: 'Different original' }
const listing = 'obs.csv\ncandidate.csv\nbaseline.csv\ncalibration.csv\nindex.json\npublication.txt'
function reply(reads: typeof full, alter: Record<string, unknown> = {}) {
  const receipts = Object.entries(reads).map(([name, content]) => ({
    tool: 'Read', id: name, usable: true, complete: true,
    sourceHash: createHash('sha256').update(content).digest('hex').slice(0, 12),
  }))
  const content = Object.entries({
    plan: { status: 'planned' }, list: listing,
    ...Object.fromEntries(Object.entries(reads).map(([key, value]) => [key, '1\t' + value])),
    inventory: { receipts }, ...alter,
  }).map(([key, data]) => ({ type: 'tool_result', tool_use_id: 'toolu_study_' + key,
    content: typeof data === 'string' ? data : JSON.stringify(data) }))
  return studyMixedReply({ messages: [{ role: 'user', content }] }, 'verification')
}

test('mixed study binds each visible read by its own hash and stops on changed or ambiguous sources', () => {
  expect(reply(full)).toMatchObject({ stopReason: 'tool_use', content: [
    { input: { source: 'obs', forecastSources: { estimate: 'model', baseline: 'base' } } },
    { input: { source: 'check' } },
  ] })
  expect(reply(full, { obs: '1\tchanged' })).toMatchObject({ stopReason: 'end_turn' })
  expect(reply({ ...full, base: full.model })).toMatchObject({ stopReason: 'end_turn' })
})

test('mixed study cannot follow an arbitrary path, replace an unread input or treat missing evidence as a wrong citation', () => {
  const scored = { score: { id: 'number', status: 'computed', statistics: { mseSkill: -1 }, joined: {
    reference: { source: 'obs' }, estimate: { source: 'model' }, baseline: { source: 'base' },
  } }, control: { id: 'independent', status: 'computed' } }
  expect(reply(full, scored)).toMatchObject({ stopReason: 'tool_use', content: [{ id: 'toolu_study_wrong' }] })
  for (const index of ['{', full.index.replace('publication.txt', '../outside.txt')]) {
    expect(reply({ ...full, index }, scored)).toMatchObject({ stopReason: 'end_turn' })
  }
  expect(reply(full, { ...scored, score: { ...scored.score, joined: {} } })).toMatchObject({ stopReason: 'end_turn' })
  expect(reply(full, { ...scored, wrong: { issues: [{ code: 'source', objective: 'paper' }] } }))
    .toMatchObject({ stopReason: 'end_turn' })
})
