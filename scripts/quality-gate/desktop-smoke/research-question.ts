import assert from 'node:assert/strict'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import type { MockLlmServer } from '../mock-llm/server'
import type { MockReply, MockRequest } from '../mock-llm/scriptedModel'
import { DESKTOP_SMOKE_COMPOSER_SELECTOR, DESKTOP_SMOKE_RUN_SELECTOR } from './execute'

// Check the transport and receipt binding only. No claim about real model quality.
const prompt = 'How can I check whether an apparent trend is stable across sites? Design only.'
const objective = {
  id: 'coverage',
  question: 'Does the trend persist at fixed observation sites?',
  alternative: 'The network changed its sampling coverage.',
  test: 'Repeat the fit on the sites present in every interval.',
}
const answer = 'Ready to review the proposed design.'
const call = 'toolu_site_plan'

function receipt(request: MockRequest) {
  const content = request.messages?.at(-1)?.content
  return Array.isArray(content) && content.find(item => item.type === 'tool_result' && item.tool_use_id === call)
}

export function questionReply(request: MockRequest): MockReply {
  const text = (value: string): MockReply => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: value }],
  })
  if (!request.tools?.length) return text('Design review')
  const result = receipt(request)
  if (result) return text(result.is_error ? 'Plan could not be recorded' : answer)
  const last = JSON.stringify(request.messages?.at(-1)?.content)
  if (!last?.includes(prompt) || !request.tools.some(tool => tool.name === 'ResearchStudy')) return text('No study requested')
  return {
    kind: 'message', stopReason: 'tool_use', content: [{
      type: 'tool_use', id: call, name: 'ResearchStudy',
      input: { action: 'plan', purpose: 'analysis', objectives: [objective] },
    }],
  }
}

export async function checkQuestion(
  step: (...args: string[]) => Promise<unknown>,
  shot: (name: string) => Promise<unknown>,
  upstream: MockLlmServer, observations: object[],
) {
  const toggle = `[...document.querySelectorAll('[role="switch"]')].find(el =>
    el.getClientRects().length && (el.getAttribute('aria-label') ||
      document.getElementById(el.getAttribute('aria-labelledby'))?.textContent) === 'Research Brainstorm')`
  const wait = (condition: string) => step('wait', '--fn', condition)
  const button = (name: string, scope = 'body') =>
    '[...document.querySelectorAll(' + JSON.stringify(scope + ' button') + ')].find(el => ' +
    'el.getClientRects().length && el.innerText.trim() === ' + JSON.stringify(name) + ')'
  const click = async (find: string) => {
    await wait('!!(' + find + ') && !(' + find + ').disabled')
    await step('eval', '(' + find + ').click()')
  }
  await wait(toggle + '?.checked===false')
  await click(toggle)
  await wait(toggle + '?.checked===true')
  await step('type', DESKTOP_SMOKE_COMPOSER_SELECTOR, prompt)
  await step('wait', 'button[aria-label="Run"]:not(:disabled)')
  await step('click', DESKTOP_SMOKE_RUN_SELECTOR)
  await step('wait', 'button[aria-label="Run"]')
  const turns = upstream.requests.filter(row => row.body.tools?.length)
  const first = turns.find(row => JSON.stringify(row.body.messages).includes(prompt))
  const result = turns.map(row => receipt(row.body)).find(Boolean)
  const guided = !!first && JSON.stringify(first.body.messages).includes(JSON.stringify(withResearchGuidance(prompt)).slice(1, -1))
  const tool = first?.body.tools?.some(item => item.name === 'ResearchStudy') ?? false
  observations.push({ guided, tool, planned: !!result && !result.is_error })
  assert.ok(guided && tool, 'The natural-language question did not reach the study tool')
  assert.ok(result && !result.is_error, 'The CLI did not return a successful study plan')
  assert.ok(!turns.some(row => row.body.tools?.some(item => item.name === 'ResearchContext')))
  await step('wait', '--text', answer)
  await click(button('Recorded automatically · 2 nodes'))
  const study = '[role="dialog"][aria-label="Brainstorm"]'
  const details = [objective.question, objective.alternative, objective.test, 'Unverified']
  await wait(JSON.stringify(details) + '.every(text => document.querySelector(' + JSON.stringify(study) + ')?.innerText.includes(text))')
  await shot('question-plan')
  await click(button('Research tree', study))
  const tree = '[role="dialog"][aria-label="Research tree"]'
  await wait('document.querySelectorAll(' + JSON.stringify(tree + ' [role="treeitem"]') + ').length===2')
  // Planning was a chat turn. The tree itself has not run a model task.
  await wait('document.querySelector(' + JSON.stringify(tree) + ')?.innerText.includes("0 model calls in tree runs")')
  await shot('question-tree')
  assert.equal(upstream.requests.filter(row => row.body.tools?.length).length, turns.length, 'Browsing started another model turn')
}
