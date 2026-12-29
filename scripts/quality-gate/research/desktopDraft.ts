import assert from 'node:assert/strict'
import { SESSION_TITLE_PROMPT } from '../../../src/utils/sessionTitleText'
import { assistantFileName, assistantQuestion, ordinaryPrompt, verifyNoInventory } from './desktopAssistant'

export const draftQuestion = 'Can the synthetic rainfall event reach the specified total?\n' +
  'Local trial: 24-hour rainfall ≥ 35 mm; end 2024-07-02T00:00Z'
export const draftExcerpt = 'A rainfall event may extend across the full day. Check every hourly interval before adding amounts.'

const citations = [{ id: 'E1', relation: 'background' }]
const design = {
  statement: 'The 24-hour rainfall total may reach 35 mm.',
  difference: 'Fix the ending instant before adding the hourly amounts.',
  assumption: 'The 24 hourly intervals are consecutive.',
  prediction: 'At least 35 mm through midnight UTC.',
  counterexample: 'The total is below 35 mm.', uncertainty: 'One day cannot establish a trend.',
  plan: {
    baseline: '35 mm', variable: 'Hourly rainfall', data: 'A complete day',
    measurement: '24-hour rainfall', success: '24-hour rainfall ≥ 35 mm; end 2024-07-02T00:00Z',
    falsification: 'Total < 35 mm',
    resources: 'One local calculation', stop: 'Stop at a missing hour.',
  },
}

// Two research exchanges. Only the return to ordinary chat can generate a
// separate title, with the exact ordinary turn as its entire conversation.
export function draftProvider(kind: 'artifact' | 'paper' = 'artifact') {
  const proposal = { ...design, citations, ...(kind === 'artifact' && { trialId: 'T1' }) }
  const stages: string[] = []
  return {
    async respond(request: Request) {
      const attempt = stages.length
      stages.push('unexpected')
      try {
        const body = await request.json() as { messages: { role: string; content: string }[]; system: string; stream: boolean }
        assert.equal(new URL(request.url).pathname, '/v1/messages')
        assert.equal(request.method, 'POST')
        assert.equal(body.messages.length, 1)
        assert.equal(body.messages[0]!.role, 'user')
        if (kind === 'paper') verifyNoInventory(JSON.stringify(body))
        assert.ok(!JSON.stringify(body).includes(assistantFileName))
        if (kind === 'paper' && attempt === 2 && body.system === SESSION_TITLE_PROMPT) {
          const text = body.messages[0]!.content
          const transcript = ordinaryPrompt + ' Echo: ' + ordinaryPrompt
          assert.equal(text.slice(text.indexOf('<conversation>')), '<conversation>\n' + transcript + '\n</conversation>')
          assert.ok(!JSON.stringify(body).includes(assistantQuestion) && !JSON.stringify(body).includes(draftExcerpt))
          stages[attempt] = 'ordinary-title'
          return Response.json({ content: [{ type: 'text', text: JSON.stringify({ title: 'Ordinary chat check' }) }] })
        }
        assert.equal(body.stream, false)
        const packet = JSON.parse(body.messages[0]!.content)
        assert.equal(packet.question, kind === 'paper' ? assistantQuestion : draftQuestion)
        assert.deepEqual(packet.evidence, [{ id: 'E1', kind, text: draftExcerpt, origins: 1 }])
        assert.doesNotMatch(JSON.stringify(body), /end_time|amount_mm|trialDraft|issue_time/)
        if (attempt === 0) {
          if (kind === 'artifact') assert.match(body.system, /T1=rain-24h/)
          else assert.doesNotMatch(body.system, /T1=rain-24h/)
          assert.deepEqual(Object.keys(packet).sort(), ['evidence', 'question'])
        } else {
          assert.equal(attempt, 1)
          assert.deepEqual(Object.keys(packet).sort(), ['candidates', 'evidence', 'question'])
          assert.doesNotMatch(JSON.stringify(body), /trialId/)
          assert.deepEqual(packet.candidates, [{ ...design, id: 'hypothesis.1', citedAs: { background: ['E1'] } }])
        }
        const reply = attempt === 0 ? { candidates: [proposal] } : {
          reviews: [{ id: 'hypothesis.1', verdict: 'uncertain', reason: 'Check sample completeness.', citations }],
        }
        stages[attempt] = attempt === 0 ? 'propose' : 'challenge'
        return Response.json({
          content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 1200, output_tokens: 300 },
        })
      } catch {
        return new Response('Unexpected synthetic input', { status: 400 })
      }
    },
    verifiedStages() {
      assert.deepEqual(stages, kind === 'paper' ? ['propose', 'challenge', 'ordinary-title'] : ['propose', 'challenge'])
      return [...stages]
    },
  }
}
