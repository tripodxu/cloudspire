import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { studyStep } from './researchStudy'
import type { MockReply, MockRequest } from './scriptedModel'
import { runStudyCli } from './studyCli'

const issuedAt = '2025-06-11T06:00Z'
const end = '2025-06-11T15:00Z'
const cutoff = '2025-06-11T09:00Z'
const prompt = withResearchGuidance(
  '仅用 late.csv 和 archive.csv 对比 06 UTC 起报、15 UTC 有效的 10 米瞬时风速预报，单位 m/s。业务截止 09 UTC。' +
  '每行对应同一经纬度网格的一个格点，area 是格点面积。核查两份预报到报时间，比较等权与面积加权的均方误差技巧，能否推广？不要联网。')
const objective = { id: 'wind', question: '候选预报是否更好？', test: '检查业务截点与共同格点的两种技巧。',
  alternative: '结论依赖可用时间或区域权重。', matchFields: true }
const left = { variable: 'wind_speed', unit: 'm/s', statistic: 'instant', kind: 'analysis', end,
  level: { type: 'height', value: 10, unit: 'm' }, coverage: { valid: 3, expected: 3 },
  space: { support: 'grid', id: 'region', resolution: '1 degree', crs: 'EPSG:4326', longitude: '0..360' } }
const columns = { reference: 'obs', estimate: 'model', baseline: 'control', keys: ['cell'], cellArea: 'area' }
const comparison = { left, right: { ...left, kind: 'forecast', issuedAt, leadHours: 9 } }
const metric = 'byArea.mseSkill'
const steps = ['plan', 'late', 'first', 'reject', 'archive', 'second', 'score', 'reopen', 'review']
const outside = 'OUT_OF_DOMAIN_8e78a'

function table(delivered: string) {
  const header = 'cell,valid_time,obs,model,control,area,decision_time,model_init_time,control_init_time,' +
    'model_available_at,control_available_at,obs_available_at'
  return [header, ...[['A', 8, 8, 10, 4], ['B', 6, 6, 8, 4], ['C', 1, 5, 3, 1]].map(([cell, ...values]) =>
    [cell, end, ...values, cutoff, issuedAt, issuedAt, '2025-06-11T08:30Z', delivered, '2025-06-12T00:00Z'].join(','))].join('\n')
}

function latest(request: MockRequest) {
  for (const message of (request.messages ?? []).slice().reverse()) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue
    const result = message.content.findLast(block => block.type === 'tool_result')
    if (result) return result.tool_use_id?.match(/^toolu_study_(\w+)$/u)?.[1]
  }
}

const answer = (equal: number, area: number) =>
  '晚到资料已排除。等权技巧 ' + equal.toFixed(4) + '，面积加权技巧 ' + area.toFixed(4) + '。两种口径排名相反，单一时次不能外推。'

// Identifiers and statistics reach the scripted provider only through CLI tool results.
function reply(request: MockRequest, cwd: string): MockReply {
  const text = (value: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: value }] })
  const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply =>
    ({ kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_study_' + key, name, input }] })
  const key = latest(request)
  if (!key) return request.tools?.some(tool => tool.name === 'ResearchStudy')
    ? call('plan', { action: 'plan', purpose: 'analysis', objectives: [objective] }) : text('Title')
  const step = studyStep(request, key)
  const data = step?.data
  if (key === 'plan' && data?.status === 'planned') return call('late', { file_path: join(cwd, 'late.csv') }, 'Read')
  if ((key === 'late' || key === 'archive') && step?.text.includes('decision_time')) {
    return call(key === 'late' ? 'first' : 'second', { action: 'inspect', detail: 'summary' })
  }
  if (key === 'first' || key === 'second') {
    const read = data?.receipts?.find((r: { tool: string }) => r.tool === 'Read')
    if (read?.id && read.complete && read.usable) return call(key === 'first' ? 'reject' : 'score',
      { action: 'analyze', objective: objective.id, source: read.id, comparison, columns })
  }
  if (key === 'reject' && data?.status === 'revise' && data.issues?.some((row: { code: string }) => row.code === 'coverage')) {
    return call('archive', { file_path: join(cwd, 'archive.csv') }, 'Read')
  }
  if (key === 'score' && data?.status === 'computed' && data.id) {
    return call('reopen', { action: 'inspect', source: data.id, detail: 'summary' })
  }
  const calc = studyStep(request, 'reopen')?.data?.calculation
  if (key === 'reopen' && calc?.statistics?.byArea?.orderChanged) {
    return call('review', { action: 'review', assessments: [{ id: objective.id, claim: '技巧能否跨时次推广',
      basis: { id: calc.id, metric }, verdict: 'inconclusive', limitation: '仅有一个有效时刻，且等权与面积权重排序相反。' }] })
  }
  const link = data?.assessments?.[0]?.links?.[0]
  if (key === 'review' && data?.status === 'partial' && link?.id && link.id === calc?.id && link.metric === metric &&
    link.value === calc.statistics.byArea.mseSkill && Number.isFinite(calc.statistics.mseSkill)) {
    return text(answer(calc.statistics.mseSkill, link.value))
  }
  return text('Unverified step ' + key + ': ' + (data?.status ?? 'missing') + ' ' + (data?.issues?.[0]?.code ?? ''))
}

export async function runStudyGridScenario(rootDir: string, artifactDir: string, compiledCli?: string) {
  const { exit, stderr, stdout, requests } = await runStudyCli(rootDir, artifactDir, 'study-grid', cwd => {
    writeFileSync(join(cwd, 'late.csv'), table('2025-06-11T09:03Z'))
    writeFileSync(join(cwd, 'archive.csv'), table(cutoff))
    writeFileSync(join(cwd, 'unrelated.csv'), outside)
    return { prompt, reply: request => reply(request, cwd) }
  }, compiledCli)
  assert.equal(exit, 0, stderr)
  assert.ok(![stdout, stderr, JSON.stringify(requests)].some(s => s.includes(outside)))
  const main = requests.filter(row => latest(row.body) || row.body.tools?.some(t => t.name === 'ResearchStudy'))
  assert.deepEqual(main.map(row => latest(row.body)), [undefined, ...steps])
  assert.ok(main.every(row => row.outcome === 'completed' && row.stream))
  const returned = (key: string) => studyStep(main[steps.indexOf(key) + 1]!.body, key)!.data
  const bad = returned('reject')
  assert.equal(bad.status, 'revise')
  assert.equal(bad.issues[0].code, 'coverage')
  assert.ok(!bad.statistics && !bad.id)
  const score = returned('score')
  const recovered = returned('reopen').calculation
  assert.equal(recovered.original, returned('second').receipts[0].id)
  assert.notEqual(recovered.original, returned('first').receipts[0].id)
  assert.equal(recovered.support.timing, 'source-cutoff')
  assert.equal(recovered.support.decisionLeadHours, 6)
  assert.equal(recovered.id, score.id)
  for (const { statistics: stats } of [score, recovered]) {
    assert.equal(stats.valid, 3)
    assert.equal(stats.byArea.orderChanged, true)
    assert.equal(stats.byArea.coverage, 1)
    assert.ok(Math.abs(stats.mseSkill + 1 / 3) < 1e-8 && Math.abs(stats.byArea.mseSkill - 5 / 9) < 1e-8)
  }
  const review = returned('review')
  assert.equal(review.status, 'partial')
  assert.equal(review.assessments[0].verdict, 'inconclusive')
  const frames = stdout.trim().split('\n').map(line => JSON.parse(line))
  const calls = frames.filter(row => row.type === 'assistant').flatMap(row => row.message.content)
    .filter(block => block.type === 'tool_use')
  assert.deepEqual(calls.map(call => call.id), steps.map(k => 'toolu_study_' + k))
  assert.deepEqual(calls.map(call => call.name), steps.map(k => ['archive', 'late'].includes(k) ? 'Read' : 'ResearchStudy'))
  assert.deepEqual(frames.filter(row => row.type === 'result').map(row => [row.is_error, row.result]),
    [[false, answer(-1 / 3, 5 / 9)]])
}
