import { expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import { runStudyAction, studyInput } from './study.js'

test('a rejected review identifies the first unsupported field without repeating its wording', () => {
  const rows = [{ uuid: 'request', type: 'user', message: { content: 'Check “午后降水始终增强” with observations.' } }] as Message[]
  const input = studyInput.parse({ action: 'plan', purpose: 'analysis', objectives: [
    { id: 'a', question: 'Is rainfall increasing?', test: 'Compare rates', alternative: 'Sampling bias' },
  ] })
  const plan = runStudyAction(input, rows)
  rows.push(...[
    { uuid: 'call', type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ResearchStudy', id: 'p', input }] } },
    { uuid: 'receipt', type: 'user', sourceToolAssistantUUID: 'call', toolUseResult: plan, message: { content: [
      { type: 'tool_result', tool_use_id: 'p', content: JSON.stringify(plan) },
    ] } },
  ] as Message[])
  const review = (extra: object) => runStudyAction(studyInput.parse({ action: 'review', assessments: [{
    id: 'a', verdict: 'blocked', claim: 'Untested increase.', limitation: 'Hourly observations unavailable.', ...extra,
  }] }), rows)
  for (const [extra, expected] of [
    [{ claim: '题设“午后降水始终增强”尚未验证。', limitation: 'Station [30057].' }, /^In claim, .*quotation/u],
    [{ limitation: 'Station [30057] was unavailable.' }, /^In limitation, .*bracket/u],
    [{ change: 'See https:\/\/private.invalid/secret' }, /^In change, .*link/u],
    [{ claim: 'See (Private, 2023).' }, /^In claim, .*author.year/u],
  ] as const) {
    const result = review(extra)
    expect(result).toMatchObject({ status: 'revise', issues: [{ code: 'citation', advice: expect.stringMatching(expected) }] })
    expect(JSON.stringify(result)).not.toMatch(/午后降水|30057|private|secret|2023/iu)
  }
  expect(review({ claim: '第 57 行，2025-06-08 03:00 UTC，雨强 2 mm/h。' })).toMatchObject({ status: 'partial' })
})
