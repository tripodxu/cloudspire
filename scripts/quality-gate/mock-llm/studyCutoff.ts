import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createQualityGateSandbox } from '../sandbox'
import { researchStudyReply, studySynthesis, studyTrigger } from './researchStudy'
import { interruptedReply, type MockReply, type MockRequest } from './scriptedModel'
import { startMockLlmServer } from './server'

const papers = [
  ['Northern sample', '10.5555/north', 'Results', 'The gain was positive.'],
  ['Southern sample', 'arXiv:2410.00001v1', 'Methods', 'A second sample.', 'Results', 'The gain was negative.'],
]

// Recovery prompts can replace the original prompt and remove all tools.
// Respond to the review actually returned by the CLI, never a turn count.
export function studyCutoffReply(request: MockRequest, script: string): MockReply {
  if (studySynthesis(request)) return interruptedReply('thinking')
  if (request.tools?.some(tool => tool.name === 'Read')) return researchStudyReply(request, script)
  return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Mock title' }] }
}

type Frame = {
  type: string
  error?: string
  is_error?: boolean
  result?: string
  message?: { id?: string, content?: Array<{ type: string, id?: string, text?: string }> }
}

function verifyOutput(stdout: string, lines: number[]) {
  const frames: Frame[] = stdout.trim().split('\n').map(line => JSON.parse(line))
  const assistant = frames.filter(row => row.type === 'assistant')
  const calls = assistant.flatMap(row => row.message?.content?.filter(block => block.type === 'tool_use') ?? [])
  assert.deepEqual(calls.map(call => call.id), ['paper_plan', 'positive', 'negative', 'screen', 'synthesis']
    .map(key => 'toolu_study_' + key), 'no extra tools are allowed while recovering a completed review')
  const errors = assistant.filter(row => row.error)
  assert.deepEqual(errors.map(row => row.error), ['max_output_tokens'])
  const terminal = frames.filter(row => row.type === 'result')
  assert.equal(terminal.length, 1)
  // The SDK's result subtype may still be "success" for an API error.
  // is_error, the original error text and the process exit must agree.
  const result = terminal[0]!, failure = errors[0]!
  assert.equal(result.is_error, true)
  assert.ok(result.result?.trim())
  assert.equal(result.result, failure.message?.content?.[0]?.text)
  const replies = assistant.filter(row => !row.error && row.message?.content?.some(block => block.type === 'text'))
  assert.equal(replies.length, 1, 'the completed review must yield exactly one independent partial report')
  const report = replies[0]!
  assert.ok(report.message?.id)
  assert.ok(assistant.every(row => row === report || row.message?.id !== report.message?.id),
    'the desktop suppresses assistant IDs already observed on the wire')
  const lastTool = assistant.findLastIndex(row => row.message?.content?.some(block => block.type === 'tool_use'))
  assert.ok(assistant.indexOf(report) > lastTool)
  assert.ok(frames.indexOf(report) < frames.indexOf(failure) && frames.indexOf(failure) < frames.indexOf(result))
  const text = report.message.content!.map(block => block.text ?? '').join('')
  assert.equal(text.match(/Partial research report/g)?.length, 1)
  assert.match(text, /inconclusive/)
  for (const [i, line] of lines.entries()) {
    const relation = i === 0 ? 'support' : 'counterevidence'
    assert.match(text, new RegExp(`Source ${i + 1} L${line}\\b.*\\b${relation}\\b`))
  }
  assert.doesNotMatch(text, /Study fixture complete|unverified-fixture|toolu_study_|Mock title/)
  assert.doesNotMatch(result.result, /Partial research report/)
}

/** One isolated CLI process, two real Read receipts and no provider credentials. */
export async function runStudyCutoffScenario(rootDir: string, artifactDir: string) {
  mkdirSync(artifactDir, { recursive: true })
  const sandbox = createQualityGateSandbox({
    label: 'study-cutoff', seedProviders: false, sourceConfigDir: join(artifactDir, 'unused-user-config'),
    source: { PATH: process.env.PATH, SHELL: process.env.SHELL, SYSTEMROOT: process.env.SYSTEMROOT },
  })
  const cwd = join(sandbox.home, 'project')
  const paths = ['north.txt', 'south.txt'].map(name => join(cwd, name))
  const script = studyTrigger + JSON.stringify([...paths, 'literature'])
  const upstream = startMockLlmServer(request => studyCutoffReply(request, script))
  let child: ReturnType<typeof Bun.spawn> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    mkdirSync(cwd)
    for (const [i, paper] of papers.entries()) writeFileSync(paths[i]!, paper.join('\n'))
    child = Bun.spawn([
      process.execPath, '--no-env-file', '--feature=TRANSCRIPT_CLASSIFIER', '--preload', join(rootDir, 'preload.ts'),
      join(rootDir, 'src/entrypoints/cli.tsx'), '--print', '--model', 'mock-model', '--max-turns', '12',
      '--tools', 'Read,ResearchStudy', '--allowedTools', 'Read,ResearchStudy',
      '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      'Compare the original findings in north.txt and south.txt. Explain any conflicting results.',
    ], {
      cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      env: {
        ...sandbox.env, CI: '1', CALLER_DIR: cwd, CLOUDSPIRE_SKIP_DOTENV: '1',
        ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'mock-study-cutoff-key',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      },
    })
    timer = setTimeout(() => child?.kill('SIGKILL'), 45_000)
    const [exit, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ])
    writeFileSync(join(artifactDir, 'cli.log'), stdout + '\n' + stderr)
    const cutoffs = upstream.requests.filter(row => row.stopReason === 'max_tokens')
    assert.ok(cutoffs.length >= 2 && cutoffs.length <= 4, `Expected bounded consecutive cutoffs, got ${cutoffs.length}. ${stderr}`)
    assert.ok(cutoffs.every(row => row.stream && row.outcome === 'completed'))
    const review = studySynthesis(cutoffs[0]!.body)
    assert.equal(review?.assessments[0].synthesis.conflict, true)
    const lines = review.assessments[0].links.map((link: { line: number }) => link.line)
    assert.deepEqual(lines, papers.map(paper => paper.length))
    assert.equal(exit, 1, 'an output limit must remain a CLI failure')
    verifyOutput(stdout, lines)
  } finally {
    clearTimeout(timer)
    if (child?.exitCode === null) { child.kill('SIGKILL'); await child.exited }
    await upstream.stop()
    const mutations = sandbox.detectUserStateMutations()
    sandbox.cleanup()
    assert.deepEqual(mutations, [], 'study cutoff scenario mutated user state')
  }
}
