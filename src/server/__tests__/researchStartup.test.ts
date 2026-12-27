import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'

// Fresh processes matter here. Most of these modules are already loaded by
// other server tests in the same shard.
async function probe(source: string) {
  const home = mkdtempSync(join(tmpdir(), 'cold-entry-'))
  try {
    const result = Bun.spawn([process.execPath, '--no-env-file', '-e', `
      import assert from 'node:assert/strict'
      const loaded = name => Object.keys(require.cache).some(file => file.replaceAll('\\\\', '/').endsWith('/src/' + name))
      ${source}
      assert.equal(loaded('server/services/research/selection.ts'), false)
      assert.equal(loaded('tools/GitHubIntelligenceTool/dispatch.ts'), false)
    `], {
      env: createSandboxedTestEnvironment(home, {
        CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_TELEMETRY: '1',
      }),
      cwd: resolve(import.meta.dir, '../../..'), stdin: 'ignore', stdout: 'ignore', stderr: 'pipe',
    })
    const [exit, stderr] = await Promise.all([result.exited, new Response(result.stderr).text()])
    expect(exit, stderr).toBe(0)
  } finally { removeTestSandbox(home, 'startup') }
}

test('standalone configuration and health skip the converter until a proxy request', () => probe(`
  await import('./src/utils/managedEnv.ts')
  const proxy = await import('./src/server/proxy/standaloneProviderProxy.ts')
  const root = 'http://127.0.0.1:' + proxy.ensureStandaloneProviderProxy()
  try {
    assert.equal((await fetch(root + '/health')).status, 200)
    assert.equal(loaded('server/proxy/handler.ts'), false)
    const calls = await Promise.all([fetch(root + '/proxy/invalid'), fetch(root + '/proxy/invalid')])
    assert.deepEqual(calls.map(r => r.status), [404, 404])
    assert.equal(loaded('server/proxy/handler.ts'), true)
  } finally { proxy.stopStandaloneProviderProxyForTests() }
`))

test('idle server and session lookups do not activate optional providers', () => probe(`
  await import('./src/server/index.ts')
  assert.equal(loaded('services/openaiAuth/client.ts'), false)
  await import('./src/server/services/sessionService.ts')
  assert.equal(loaded('server/services/antigravityAcp.ts'), false)
  const acp = await import('./src/server/services/antigravityAcp.ts')
  const auth = await import('./src/services/openaiAuth/client.ts')
  assert.equal(acp.ANTIGRAVITY_PROVIDER_ID, 'antigravity-acp')
  assert.equal(acp.ANTIGRAVITY_DEFAULT_MODEL, 'agent-default')
  assert.equal(auth.OPENAI_CODEX_REDIRECT_PATH, '/auth/callback')
`))
