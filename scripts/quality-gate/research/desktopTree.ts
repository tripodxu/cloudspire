import assert from 'node:assert/strict'

export const treeQuestion = '为什么水体分类模型换到另一个地区后准确率下降？'
export const directions = ['比较两地光谱分布', '检查岸线标注差异'] as const
export const correction = '按季节配对，再比较两地水体光谱。'
export const recheck = '已按季节配对，仍缺两地实测光谱。'
export const findings = [
  {
    hypothesis: '两地水体光谱不同，可能导致分类偏差。',
    reasoning: '跨区迁移时，水体反射率的差异可能影响分类阈值。',
    plan: '固定分类器，比较两地反射率分布。差异不显著时停止。',
    counterexample: '同一地区不同季节也可能存在相同的光谱变化。', citations: [],
  },
  {
    hypothesis: '岸线标注规则不同，可能降低跨区得分。',
    reasoning: '两地可能对岸边混合像元采用不同的标注规则。',
    plan: '对同一批岸线像元按两套规则重标，结果一致时停止。',
    counterexample: '误分类只发生在远离岸线的水域。', citations: [],
  },
  {
    hypothesis: '同季节的水体反射率差异可能影响跨区分类。',
    reasoning: '配对观测月份可以减少季节变化对地区比较的干扰。',
    plan: '以同区同月为对照，比较异区同月样本，无额外偏差时停止。',
    counterexample: '两地同月的光谱分布相近，但分类偏差依旧存在。', citations: [],
  },
] as const

const review = (target: string, reason: string, revise = false) => ({
  target, verdict: 'unverified', reason, citations: [],
  checks: { citation: 'missing', derivation: revise ? 'fail' : 'pass', calculation: 'na' },
  ...(revise && { correction }),
})

// Identify concurrent requests by their own direction, never by arrival order.
// Each review must carry its exact preceding finding, with no outside evidence.
const [first, second] = directions
const exchanges = [
  { role: 'decompose', reply: { directions } },
  { role: 'investigate', direction: first, reply: findings[0] },
  { role: 'investigate', direction: second, reply: findings[1] },
  { role: 'review', direction: first, target: 'd1.h1', finding: findings[0],
    reply: review('d1.h1', '两地观测月份不同，无法排除季节影响。', true) },
  { role: 'review', direction: second, target: 'd2.h1', finding: findings[1],
    reply: review('d2.h1', '缺少同一批像元的两份标注。') },
  { role: 'correct', direction: first, previous: findings[0], correction, reply: findings[2] },
  { role: 'recheck', direction: first, target: 'd1.h2', finding: findings[2], reply: review('d1.h2', recheck) },
] as const

export function treeProvider(ready: (phase: 'model-opt-in' | 'running') => boolean = () => true) {
  const stages: string[] = []
  return {
    async respond(request: Request) {
      const at = stages.length
      stages.push('unexpected')
      try {
        assert.ok(ready('model-opt-in'), 'A model request preceded the explicit switch')
        const url = new URL(request.url)
        assert.equal(url.hostname, '127.0.0.1')
        assert.equal(url.pathname, '/v1/messages')
        assert.equal(request.method, 'POST')
        const body = await request.json() as { model: string; stream: boolean; messages: { role: string; content: string }[] }
        assert.equal(body.model, 'mock-opus')
        assert.equal(body.stream, false)
        assert.equal(body.messages.length, 1)
        assert.equal(body.messages[0]!.role, 'user')
        const input = JSON.parse(body.messages[0]!.content)
        assert.equal(input.role, exchanges[at]?.role)
        const index = exchanges.findIndex(row => row.role === input.role &&
          ('direction' in row ? row.direction : undefined) === input.direction)
        assert.ok(index >= 0)
        const { reply, ...expected } = exchanges[index]!
        assert.deepEqual(input, { ...expected, question: treeQuestion, evidence: [] })
        const stage = input.role + ('direction' in input ? input.direction === first ? '.d1' : '.d2' : '')
        assert.ok(!stages.includes(stage))
        stages[at] = stage
        if (input.role === 'investigate') {
          // Neither response can complete until both investigators are in flight
          // and the driver has captured the live progress. No fixture edits state.
          const deadline = Date.now() + 12_000
          while (!stages.includes('investigate.d1') || !stages.includes('investigate.d2') || !ready('running')) {
            assert.ok(Date.now() < deadline, 'Both investigators must start in parallel')
            await Bun.sleep(50)
          }
        }
        return Response.json({
          content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 800, output_tokens: 200 },
        })
      } catch {
        stages[at] = 'unexpected'
        return new Response('Unexpected tree request', { status: 400 })
      }
    },
    verifiedStages() {
      assert.equal(stages.length, exchanges.length)
      assert.ok(!stages.includes('unexpected'))
      return [...stages]
    },
  }
}
