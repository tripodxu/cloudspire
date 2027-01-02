// Vitest runs under Node. Run the existing Bun loopback model with the
// relocated sidecar so missing lazy chunks fail the native package gate.
import assert from 'node:assert/strict'
import { realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockLlmServer } from '../../scripts/quality-gate/mock-llm/server'

const [executable, appRoot] = process.argv.slice(2)
assert(executable && appRoot && process.env.HOME)
assert.equal(realpathSync(process.env.HOME), realpathSync(process.cwd()))
assert.equal(process.env.CLAUDE_CONFIG_DIR, join(process.env.HOME, '.claude'))
const command = [executable, 'cli', '--app-root', appRoot]
const reply = '本地 CLI smoke ✓'
const fixture = join(process.cwd(), 'local-read.txt')
writeFileSync(fixture, 'compiled READ payload', { flag: 'wx' })
let requestedRead = false
const upstream = startMockLlmServer(request => {
  if (!requestedRead && request.tools?.some(tool => tool.name === 'Read')) {
    requestedRead = true
    return {
      kind: 'message',
      content: [{ type: 'tool_use', id: 'smoke_read', name: 'Read', input: { file_path: fixture } }],
      stopReason: 'tool_use',
    }
  }
  return { kind: 'message', content: [{ type: 'text', text: reply }], stopReason: 'end_turn' }
})

async function run(...args: string[]) {
  const child = Bun.spawn([...command, ...args], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      CALLER_DIR: process.cwd(),
      CLOUDSPIRE_SKIP_DOTENV: '1',
      ANTHROPIC_BASE_URL: upstream.url,
      ANTHROPIC_API_KEY: 'local-fixture',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      CI: '1',
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  assert.equal(code, 0, stderr.trim() || stdout.trim().slice(0, 2048))
  return stdout.trim()
}

try {
  assert.match(await run('--help'), /--agent-profile/)
  assert.equal(upstream.requests.length, 0)
  assert.equal(await run('--print', '--model', 'mock-model', 'compiled-cli-fixture'), reply)
  const calls = upstream.requests.filter(r => r.body.tools?.some(tool => tool.name === 'Read'))
  assert.equal(calls.length, 2)
  assert(calls.every(call => call.body.stream))
  assert.match(JSON.stringify(calls[0]!.body.messages), /compiled-cli-fixture/)
  const results = calls[1]!.body.messages?.flatMap(message =>
    Array.isArray(message.content)
      ? message.content.filter(block => block.type === 'tool_result' && block.tool_use_id === 'smoke_read')
      : [],
  )
  assert.equal(results?.length, 1)
  assert(!results[0]!.is_error)
  assert.match(JSON.stringify(results[0]!.content), /compiled READ payload/)
} finally {
  await upstream.stop()
}
