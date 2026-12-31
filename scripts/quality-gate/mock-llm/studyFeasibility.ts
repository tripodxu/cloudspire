import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { studyStep } from './researchStudy'
import type { MockReply, MockRequest } from './scriptedModel'
import type { RecordedRequest } from './server'
import { runStudyCli } from './studyCli'

const csv = 'obs,estimate\n4,5\n8,5\n'
const prompt = withResearchGuidance('请用 samples.csv 中的观测数据计算预报的平均绝对误差，并复核能否推广到其他站点。')
const methods = withResearchGuidance('请先阅读 samples.csv 的观测数据，只给计算平均绝对误差的方法，不要实际计算。')
const outline = '取各组预报和观测之差的绝对值，再求平均。未执行计算。'
const early = '初步推断各地都很准确。下一步打算计算误差并另找站点。'
const metric = 'paired.mae'
const answer = (value: number) => `样本内平均绝对误差为 ${value}。缺少独立站点，暂不能判断能否推广。`
const objective = {
  id: 'transfer', question: '预报误差能否推广到其他站点？', test: '计算成对绝对误差并检查独立站点。', alternative: '误差依赖站点。',
}
export const feasibilityFixture = { csv, early, objective, final: answer(2) }

function tableReceipt(request: MockRequest) {
  const last = request.messages?.at(-1)
  if (last?.role !== 'user') return
  const text = typeof last.content === 'string' ? last.content
    : last.content?.filter(block => block.type === 'text').map(block => block.text).join('\n')
  if (text?.includes('Research feasibility check.')) {
    return /Already read numeric table receipt IDs: ([a-f0-9]{24})\./u.exec(text)?.[1]
  }
}

// No direct access to study state or receipt generation. The staged model
// must pick the source from the new instruction and the metric from the wire.
export function studyFeasibilityReply(request: MockRequest, path: string, designOnly = false): MockReply {
  const finish = (text: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })
  const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply =>
    ({ kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_study_' + key, name, input }] })
  const review = studyStep(request, 'judgement')?.data
  if (review) {
    const value = review.assessments?.[0]?.links?.[0]?.value
    return finish(review.status === 'partial' && typeof value === 'number' ? answer(value) : 'Review failed')
  }
  const score = studyStep(request, 'score')?.data
  if (score) {
    if (score.status !== 'computed' || !score.id) return finish('Calculation failed')
    return call('judgement', { action: 'review', assessments: [{
      id: 'transfer', claim: '误差可推广到其他站点。', verdict: 'inconclusive',
      limitation: '缺少独立站点。', basis: { id: score.id, metric },
    }] })
  }
  if (studyStep(request, 'sample')) {
    const source = tableReceipt(request)
    return source ? call('score', { action: 'analyze', source, objective: 'transfer',
      columns: { reference: 'obs', estimate: 'estimate' },
    }) : finish(designOnly ? outline : early)
  }
  if (studyStep(request, 'scope')?.data?.status === 'planned') return call('sample', { file_path: path }, 'Read')
  if (!request.tools?.some(tool => tool.name === 'Read')) return finish('Mock title')
  const design = studyStep(request, 'design')?.data
  // A model can also choose analysis when the human requested only advice.
  // That choice does not give permission to reconsider a methods-only answer.
  const analysis = designOnly || design?.status === 'revise'
  if (design && !analysis) return finish('The design was accepted')
  return call(analysis ? 'scope' : 'design', { action: 'plan', purpose: analysis ? 'analysis' : 'design', objectives: [objective] })
}

export function feasibilityRequests(requests: RecordedRequest[]) {
  return requests.filter(row => row.body.tools?.some(tool => tool.name === 'Read') || studyStep(row.body, 'sample'))
}

async function runCase(rootDir: string, artifactDir: string, designOnly: boolean) {
  const { exit, stdout, stderr, requests } = await runStudyCli(rootDir, artifactDir, 'study-feasibility', cwd => {
    const path = join(cwd, 'samples.csv')
    writeFileSync(path, csv)
    return {
      prompt: designOnly ? methods : prompt, partialMessages: true,
      reply: request => studyFeasibilityReply(request, path, designOnly),
    }
  })
  assert.equal(exit, 0, stderr)
  const main = feasibilityRequests(requests)
  const frames = stdout.trim().split('\n').map(line => JSON.parse(line))
  const blocks = frames.filter(row => row.type === 'assistant').flatMap(row => row.message.content)
  const calls = blocks.filter(block => block.type === 'tool_use')
  const results = frames.filter(row => row.type === 'result')
  assert.equal(results.length, 1)
  assert.equal(results[0].is_error, false)
  const streamed = frames.filter(row => row.type === 'stream_event' && row.event?.delta?.type === 'text_delta')
    .map(row => row.event.delta.text).join('')
  assert.equal(streamed, designOnly ? outline : answer(2), 'partial CLI events must contain only committed text')
  assert.ok(main.every(row => row.stream && row.outcome === 'completed'))
  if (designOnly) {
    assert.deepEqual(main.map(row => row.stopReason), ['tool_use', 'tool_use', 'end_turn'])
    assert.ok(studyStep(main[2]!.body, 'sample')?.text.includes('8,5'))
    assert.deepEqual(calls.map(block => block.id), ['toolu_study_scope', 'toolu_study_sample'])
    assert.equal(results[0].result, outline)
    return
  }
  const { source } = verifyFeasibilityRequests(main)
  assert.deepEqual(calls.map(block => block.id),
    ['design', 'scope', 'sample', 'score', 'judgement'].map(key => 'toolu_study_' + key))
  assert.equal(calls.find(block => block.input?.action === 'analyze')?.input.source, source)
  assert.ok(!stdout.includes(early), 'the premature end_turn leaked to the user')
  assert.deepEqual(blocks.filter(block => block.type === 'text').map(block => block.text), [answer(2)])
  assert.equal(results[0].result, answer(2))
}

export function verifyFeasibilityRequests(main: RecordedRequest[]) {
  assert.equal(studyStep(main[1]!.body, 'design')?.data?.status, 'revise', 'explicit computation requires analysis')
  const [, , , draft, retry, review, delivery] = main.map(row => row.body)
  assert.ok(studyStep(draft!, 'sample')?.text.includes('4,5'))
  assert.equal(tableReceipt(draft!), undefined)
  const source = retry && tableReceipt(retry)
  assert.ok(source, 'the replacement must identify a complete table already read')
  assert.deepEqual(main.map(row => row.stopReason), ['tool_use', 'tool_use', 'tool_use', 'end_turn', 'tool_use', 'tool_use', 'end_turn'])
  assert.deepEqual([retry!, review!, delivery!].map(body => body.tools?.map(tool => tool.name) ?? []),
    [['ResearchStudy'], ['ResearchStudy'], []], 'do not reopen unrelated tools after a feasibility check')
  assert.ok(retry!.tools?.[0]?.input_schema?.properties?.action?.enum?.includes('analyze'))
  assert.ok(review!.tools?.[0]?.input_schema?.properties?.action?.enum?.includes('review'))
  assert.ok(main.slice(4).every(row => !JSON.stringify(row.body.messages).includes(early)))
  const score = studyStep(review!, 'score')?.data
  assert.equal(score?.status, 'computed')
  assert.equal(score.statistics.paired.mae, 2)
  assert.equal(score.statistics.valid, 2)
  const reviewed = studyStep(delivery!, 'judgement')?.data
  assert.equal(reviewed?.status, 'partial')
  assert.equal(reviewed.assessments.length, 1)
  const [assessment] = reviewed.assessments
  assert.equal(assessment.verdict, 'inconclusive')
  assert.equal(assessment.links.length, 1)
  const [link] = assessment.links
  assert.equal(link.id, score.id)
  assert.equal(link.metric, metric)
  assert.equal(link.value, 2)
  return { source, metric, value: link.value, review: reviewed.status, verdict: assessment.verdict }
}

export async function runStudyFeasibilityScenario(rootDir: string, artifactDir: string) {
  await runCase(rootDir, join(artifactDir, 'methods'), true)
  await runCase(rootDir, artifactDir, false)
}
