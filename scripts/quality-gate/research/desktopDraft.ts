import assert from 'node:assert/strict'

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
const proposal = { ...design, citations, trialId: 'T1' }

// Two exact synthetic exchanges. Record only stage names; a third request or
// sample data in either request fails the entire scenario even if the UI recovers.
export function draftProvider() {
  const stages: string[] = []
  return {
    async respond(request: Request) {
      const attempt = stages.length
      stages.push('unexpected')
      try {
        const body = await request.json() as { messages: { role: string; content: string }[]; system: string; stream: boolean }
        assert.equal(new URL(request.url).pathname, '/v1/messages')
        assert.equal(request.method, 'POST')
        assert.equal(body.stream, false)
        assert.equal(body.messages.length, 1)
        assert.equal(body.messages[0]!.role, 'user')
        const packet = JSON.parse(body.messages[0]!.content)
        assert.equal(packet.question, draftQuestion)
        assert.deepEqual(packet.evidence, [{ id: 'E1', kind: 'artifact', text: draftExcerpt, origins: 1 }])
        assert.doesNotMatch(JSON.stringify(body), /end_time|amount_mm|trialDraft|issue_time/)
        if (attempt === 0) {
          assert.match(body.system, /T1=rain-24h/)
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
      assert.deepEqual(stages, ['propose', 'challenge'])
      return [...stages]
    },
  }
}
