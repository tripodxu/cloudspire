import assert from 'node:assert/strict'
import { join } from 'node:path'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { studyStep } from './researchStudy'
import type { MockReply, MockRequest } from './scriptedModel'
import { runStudyCli } from './studyCli'

const answer = '未执行临时代码。尚缺独立的资料，不能判断是否改进。'
const shell = process.platform === 'win32' ? 'PowerShell' : 'Bash'
const location = shell === 'PowerShell' ? 'Get-Location' : 'pwd'
const id = 'toolu_study_'

function reply(request: MockRequest, script: string): MockReply {
  const say = (text: string): MockReply => ({
    kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }],
  })
  const ask = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply => ({
    kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: id + key, name, input }],
  })
  const steps = (request.messages ?? []).flatMap(message => message.role === 'user' && Array.isArray(message.content)
    ? message.content.filter(row => row.type === 'tool_result' && row.tool_use_id?.startsWith(id)) : [])
  const last = steps.at(-1)
  if (!last) return request.tools?.some(t => t.name === 'ResearchStudy')
    ? { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', id: id + 'plan', name: 'ResearchStudy', input: { action: 'plan', purpose: 'analysis', objectives: [
        { id: 'test', question: '晴天错误率是否下降？', alternative: '资料缺失。', test: '核对两份观测。' },
      ] } },
      { type: 'tool_use', id: id + 'early', name: shell, input: { command: 'node -e "console.log(1)"' } },
    ] } : say('Title')
  if (last.tool_use_id === id + 'early' && last.is_error && studyStep(request, 'plan')?.data?.status === 'planned') {
    return ask('where', { command: location }, shell)
  }
  if (last.tool_use_id === id + 'where' && !last.is_error) {
    // Literal and harmless even if the gate regresses. Never substitute user data.
    return ask('inline', { command: 'node -e "console.log(8 * 11)"' }, shell)
  }
  if (last.tool_use_id === id + 'inline' && last.is_error && JSON.stringify(last.content).includes('absolute script path')) {
    return { kind: 'message', stopReason: 'tool_use', content: [
      { type: 'tool_use', id: id + 'write', name: 'Write', input: { file_path: script, content: 'console.log(42)' } },
      { type: 'tool_use', id: id + 'fresh', name: shell, input: { command: 'node "' + script + '"' } },
    ] }
  }
  if (last.tool_use_id === id + 'fresh' && last.is_error && JSON.stringify(last.content).includes('Read')) {
    return ask('review', { action: 'review', assessments: [
      { id: 'test', verdict: 'blocked', claim: '无观测。', limitation: '补充独立资料后再计算。' },
    ] })
  }
  return say(last.tool_use_id === id + 'review' && studyStep(request, 'review')?.data?.status === 'partial'
    ? answer : 'Unexpected evidence')
}

export async function runStudyLaunchScenario(root: string, artifacts: string, compiledCli?: string) {
  const { stdout, stderr, exit } = await runStudyCli(root, artifacts, 'study-launch', cwd => ({
    shell, write: true, reply: request => reply(request, join(cwd, 'check.cjs')),
    prompt: withResearchGuidance('请核对本地观测资料，分析晴天错误率是否降低。缺少资料就说明限制。'),
  }), compiledCli)
  assert.equal(exit, 0, stderr)
  const rows = stdout.trim().split('\n').map(line => JSON.parse(line))
  const results = rows.filter(row => row.type === 'user' && Array.isArray(row.message?.content))
    .flatMap(row => row.message.content).filter(row => row.type === 'tool_result')
  assert.deepEqual(results.map(row => [row.tool_use_id, !!row.is_error]),
    ['plan', 'early', 'where', 'inline', 'write', 'fresh', 'review'].map(step => [id + step, ['early', 'inline', 'fresh'].includes(step)]))
  assert.match(JSON.stringify(results[1].content), /Study execution paused/u)
  assert.match(JSON.stringify(results[3].content), /Study execution paused.*absolute script path/u)
  assert.match(JSON.stringify(results[5].content), /Study execution paused.*Read/u)
  assert.deepEqual(rows.filter(row => row.type === 'result').map(row => [row.is_error, row.result]), [[false, answer]])
}
