import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { studyStep } from './researchStudy'
import type { MockReply, MockRequest } from './scriptedModel'
import { runStudyCli } from './studyCli'

const filename = 'profiles.csv'
const privateMarker = 'OUTSIDE_SCOPE_76cf85'
const from = '2025-02-01T00:00Z', to = '2025-02-01T01:00Z'
const csv = [
  'station,level,t,temperature',
  '1,850,' + from + ',2',
  '01,850,' + from + ',13.5',
  '01,700,' + from + ',-8',
  '01,700,' + to + ',-5',
  '1,850,' + to + ',4',
  '01,850,' + to + ',10',
].join('\n')
const prompt = withResearchGuidance('只读 profiles.csv，不要联网，也不要读其他文件。先列出分析计划，再计算 01 站 850 hPa 层从 2025-02-01 00 UTC 到 01 UTC 的气温变化。数据是逐小时瞬时摄氏温度。注明原表数据行，并复核是否可以推广到独立样本。')
const objective = { id: 'profile', question: '所选站层的气温变化能否推广？',
  test: '计算指定时段的观测差值，并核查独立样本。', alternative: '变化依赖站点或层次。' }
const where = [{ column: 'station', equals: '01' }, { column: 'level', equals: '850' }]
const series = { time: 't', value: 'temperature', stepMinutes: 60, stamp: 'instant', at: [from, to], change: { from, to } }
const metric = 'change.delta'
const answer = (delta: number, start: number, end: number) =>
  '01 站 850 hPa 层样本内气温变化为 ' + delta + ' °C（原表数据行 ' + start + ' 和 ' + end + '）。缺少独立样本，不能推广。'

// A previous successful result cannot stand in for a failed or absent reply.
function latest(request: MockRequest) {
  const message = request.messages?.findLast(row => row.role === 'user' && Array.isArray(row.content) &&
    row.content.some(block => block.type === 'tool_result'))
  if (!Array.isArray(message?.content)) return
  return message.content.findLast(block => block.type === 'tool_result')?.tool_use_id?.match(/^toolu_study_(\w+)$/u)?.[1]
}

// The model has no direct access to the CSV, internal receipt IDs or scores.
export function studyScopeReply(request: MockRequest, path: string): MockReply {
  const finish = (text: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })
  const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply =>
    ({ kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_study_' + key, name, input }] })
  const key = latest(request)
  if (!key) return request.tools?.some(tool => tool.name === 'ResearchStudy')
    ? call('plan', { action: 'plan', purpose: 'analysis', objectives: [objective] }) : finish('Mock title')
  const step = studyStep(request, key)
  const data = step?.data
  const stop = finish('No verified result')
  if (key === 'plan' && data?.status === 'planned') return call('read', { file_path: path }, 'Read')
  if (key === 'read' && step?.text.includes('station,level,t,temperature')) return call('inventory', { action: 'inspect' })
  if (key === 'inventory' || key === 'mixed') {
    const reads = studyStep(request, 'inventory')?.data?.receipts
    const read = reads?.length === 1 && reads[0]
    if (read?.tool !== 'Read' || !read.usable || !read.complete || !read.id) return stop
    const input = { action: 'series', objective: objective.id, source: read.id, series }
    if (key === 'inventory') return call('mixed', input)
    if (data?.status !== 'revise' || !data.issues?.some((issue: { advice: string }) => issue.advice.includes('series.where'))) return stop
    return call('selected', { ...input, series: { ...series, where } })
  }
  const result = studyStep(request, 'selected')?.data
  const change = result?.statistics?.change
  if (result?.status !== 'computed' || !result.id || change?.status !== 'computed' ||
      !Number.isInteger(change.from?.row) || !Number.isInteger(change.to?.row) || !Number.isFinite(change.delta)) return stop
  const row = { id: objective.id, claim: '这一变化可推广到独立样本。' }
  if (key === 'selected') {
    const { utc, value } = change.to
    const basis = { id: result.id, metric }
    const check = { id: result.id, observation: { column: series.value, utc, value } }
    return call('reuse', { action: 'review', assessments: [{ ...row, verdict: 'supported', basis, check }] })
  }
  if (key === 'reuse' && data?.status === 'revise' && data.repair?.id &&
      data.issues?.some((issue: { code: string }) => issue.code === 'dependent') &&
      data.repair.reuse?.some((item: { id: string, link: string }) => item.id === row.id && item.link === 'basis')) {
    return call('qualified', { action: 'review', resume: data.repair.id, assessments: [{
      ...row, reuse: 'basis', verdict: 'inconclusive', limitation: '同一观测端点不独立，需在另一份独立样本上复核。',
    }] })
  }
  const assessment = data?.assessments?.[0]
  const link = assessment?.links?.[0]
  return key === 'qualified' && data?.status === 'partial' && assessment?.verdict === 'inconclusive' &&
    link?.id === result.id && link.metric === metric && Number.isFinite(link.value) && link.value === change.delta
    ? finish(answer(link.value, change.from.row, change.to.row)) : stop
}

export async function runStudyScopeScenario(rootDir: string, artifactDir: string, compiledCli?: string) {
  let path = ''
  const { exit, stderr, stdout, requests } = await runStudyCli(rootDir, artifactDir, 'study-scope', cwd => {
    path = join(cwd, filename)
    writeFileSync(path, csv)
    writeFileSync(join(cwd, 'unrelated.csv'), privateMarker)
    return { prompt, reply: request => studyScopeReply(request, path) }
  }, compiledCli)
  assert.equal(exit, 0, stderr)
  assert.ok(!stdout.includes(privateMarker) && !stderr.includes(privateMarker))
  for (const { body } of requests) {
    assert.ok(!JSON.stringify(body).includes(privateMarker))
    for (const tool of body.tools ?? []) assert.ok(['Read', 'ResearchStudy'].includes(tool.name!), tool.name)
  }
  const main = requests.filter(row => latest(row.body) || row.body.tools?.some(tool => tool.name === 'ResearchStudy'))
  const steps = ['plan', 'read', 'inventory', 'mixed', 'selected', 'reuse', 'qualified']
  assert.deepEqual(main.map(row => latest(row.body)), [undefined, ...steps])
  assert.ok(main.every(row => row.outcome === 'completed' && row.stream))
  assert.deepEqual(main.map(row => row.stopReason), [...steps.map(() => 'tool_use'), 'end_turn'])
  const returned = (key: string) => studyStep(main[steps.indexOf(key) + 1]!.body, key)!.data
  assert.equal(returned('plan').status, 'planned')
  const [read] = returned('inventory').receipts
  assert.equal(read.complete && read.usable, true)
  const mixed = returned('mixed')
  assert.equal(mixed.status, 'revise')
  assert.equal(mixed.issues[0].code, 'table')
  assert.match(mixed.issues[0].advice, /series\.where/)
  assert.ok(!mixed.id && !mixed.statistics)
  const schema = main[4]!.body.tools?.find(t => t.name === 'ResearchStudy')?.input_schema?.properties
  assert.ok(schema?.action?.enum?.includes('series'))
  assert.ok(schema.series && 'properties' in schema.series && Object.hasOwn(schema.series.properties as object, 'where'))
  const result = returned('selected')
  assert.equal(result.status, 'computed')
  assert.deepEqual(result.settings.selection, { conditions: where, totalRows: 6, matchedRows: 2 })
  assert.equal(result.statistics.selection, undefined)
  const { change, points } = result.statistics
  assert.equal(change.status, 'computed')
  assert.deepEqual([change.from.row, change.to.row, change.delta], [2, 6, -3.5])
  assert.deepEqual([points.p0, points.p1], [change.from, change.to])
  assert.equal(returned('reuse').status, 'revise')
  assert.equal(returned('reuse').issues[0].code, 'dependent')
  const review = returned('qualified')
  assert.equal(review.status, 'partial')
  const [assessment] = review.assessments
  assert.equal(assessment.verdict, 'inconclusive')
  assert.equal(assessment.links.length, 1)
  const [link] = assessment.links
  assert.deepEqual([link.id, link.metric, link.value], [result.id, metric, -3.5])

  const frames = stdout.trim().split('\n').map(line => JSON.parse(line))
  const blocks = frames.filter(row => row.type === 'assistant').flatMap(row => row.message.content)
  const calls = blocks.filter(block => block.type === 'tool_use')
  assert.deepEqual(calls.map(call => call.id), steps.map(key => 'toolu_study_' + key))
  assert.deepEqual(calls.map(call => call.name), steps.map(key => key === 'read' ? 'Read' : 'ResearchStudy'))
  assert.equal(calls[0].input.purpose, 'analysis')
  assert.deepEqual(calls[1].input, { file_path: path })
  assert.equal(calls[3].input.source, read.id)
  assert.equal(calls[3].input.series.where, undefined)
  assert.deepEqual(calls[4].input, { ...calls[3].input, source: read.id, series: { ...series, where } })
  assert.equal(calls[6].input.resume, returned('reuse').repair.id)
  assert.equal(calls[6].input.assessments[0].reuse, 'basis')
  assert.deepEqual(blocks.filter(block => block.type === 'text').map(block => block.text), [answer(-3.5, 2, 6)])
  assert.deepEqual(frames.filter(row => row.type === 'result').map(row => [row.is_error, row.result]), [[false, answer(-3.5, 2, 6)]])
}
