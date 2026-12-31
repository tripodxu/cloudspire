// Engineering fixture only. The CLI reads the disposable project's sample.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withResearchGuidance, withResearchIndex } from '../../../src/shared/researchRequest'
import type { MockContentBlock, MockRequest } from '../mock-llm/scriptedModel'
import type { RecordedRequest } from '../mock-llm/server'
import { feasibilityFixture, feasibilityRequests, studyFeasibilityReply, verifyFeasibilityRequests } from '../mock-llm/studyFeasibility'

export { feasibilityFixture as fixture }
export const calculationQuestion = '请用当前项目中的模拟 CSV 观测数据计算降水预报的平均绝对误差，并复核能否推广到其他站点。无需公开检索。'

// A final screenshot cannot disprove a short-lived draft. Keep only a flag.
export const watchDraft = `(() => {
  const token = ${JSON.stringify(feasibilityFixture.early.slice(0, 4))}
  let leaked = false
  const check = records => {
    leaked ||= document.body.textContent.includes(token) || records.some(r =>
      r.oldValue?.includes(token) || [...r.addedNodes, ...r.removedNodes].some(n => n.textContent?.includes(token)))
  }
  const observer = new MutationObserver(check)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, characterDataOldValue: true })
  window.checkFixtureAnswer = () => {
    check(observer.takeRecords())
    observer.disconnect()
    if (leaked) throw Error('Premature calculation answer displayed')
  }
})()`

export function localTurn(requests: RecordedRequest[], prompt: string) {
  const main = feasibilityRequests(requests)
  const expected = withResearchIndex(withResearchGuidance(prompt), {
    searches: [{ status: 'restricted' }], papers: [], github: { status: 'restricted' }, repositories: [],
  })
  const question = main[0]?.body.messages?.at(-1)
  const text = typeof question?.content === 'string' ? question.content : question?.content?.map(b => b.text).join('\n')
  assert.ok(question?.role === 'user' && text?.includes(expected), 'Missing restricted research question')
  assert.ok(main.every(row => row.stream && row.outcome === 'completed'))
  const history = main.at(-1)!.body.messages!.flatMap(row =>
    row.role === 'assistant' && Array.isArray(row.content) ? row.content as MockContentBlock[] : [])
  return { main, calls: history.filter(block => block.type === 'tool_use') }
}

export function calculationProbe(project: string) {
  const path = join(project, 'engineering-fixture.csv')
  writeFileSync(path, feasibilityFixture.csv, { flag: 'wx' })
  let premature = 0
  return {
    reply(request: MockRequest) {
      const reply = studyFeasibilityReply(request, path)
      if (reply.kind === 'message' && reply.content.some(b => b.type === 'text' && b.text === feasibilityFixture.early)) premature++
      return reply
    },
    verify(requests: RecordedRequest[]) {
      const { main, calls } = localTurn(requests, calculationQuestion)
      assert.equal(premature, 1, 'The provider must try to deliver an unverified answer')
      const { source, ...review } = verifyFeasibilityRequests(main)
      assert.deepEqual(calls.map(b => b.id), ['design', 'scope', 'sample', 'score', 'judgement'].map(key => 'toolu_study_' + key))
      assert.equal(calls[2]!.input.file_path, path)
      assert.equal(calls[3]!.input.source, source)
      const calculations = calls.filter(b => b.name === 'ResearchStudy' && b.input.action === 'analyze').length
      assert.equal(calculations, 1)
      return { fixture: 'synthetic', premature, calculations, ...review }
    },
  }
}
