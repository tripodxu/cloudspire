import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../scripts/pr/test-environment.js'

// The controller unit tests have necessarily already imported engine.ts. Use
// a fresh module cache so the SDK input reader can prove actual lazy loading.
test('ordinary SDK selections never import context, including all 16 combinations of the other modules', () => {
  const home = mkdtempSync(join(tmpdir(), 'cs-context-admission-'))
  try {
    const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', String.raw`
      import assert from 'node:assert/strict'
      import { getSessionId, setIsInteractive, setMainLoopModelOverride } from './src/bootstrap/state.ts'
      import { enableConfigs } from './src/utils/config.ts'
      import { runWithCwdOverride } from './src/utils/cwd.ts'
      import { getDefaultAppState } from './src/state/AppStateStore.ts'
      import { __runHeadlessStreamingForTests } from './src/cli/print.ts'
      import { StructuredIO } from './src/cli/structuredIO.ts'
      import { Stream } from './src/utils/stream.ts'

      globalThis.fetch = () => { throw Error('Unexpected network request') }
      enableConfigs()
      setIsInteractive(false)
      setMainLoopModelOverride('mock-model')
      const sessionId = process.env.CLOUDSPIRE_SESSION_ID = getSessionId()
      const sdkUrl = 'ws://127.0.0.1:45678/sdk/' + sessionId + '?token=fixture'
      await runWithCwdOverride(process.env.HOME, async () => {
        let app = getDefaultAppState()
        const input = new Stream()
        const out = __runHeadlessStreamingForTests(new StructuredIO(input), [], [], [], [], () => undefined, {},
          () => app, update => { app = update(app) }, [], {
            outputFormat: 'stream-json', sdkUrl, verbose: false, userSpecifiedModel: 'mock-model',
          })
        const stream = out[Symbol.asyncIterator]()
        const loaded = () => ['control', 'engine'].filter(file =>
          Boolean(require.cache[require.resolve('./src/services/research/context/' + file + '.ts')]))
        const generation = crypto.randomUUID()
        async function select(payload) {
          const id = crypto.randomUUID()
          const request = { subtype: 'research_context', version: 1, generation, sessionId, operation: 'select', payload }
          input.enqueue(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n')
          while (true) {
            const next = await stream.next()
            assert.equal(next.done, false, 'No SDK response')
            if (next.value.type !== 'control_response') continue
            assert.equal(next.value.response.request_id, id)
            return next.value.response
          }
        }
        try {
          assert.deepEqual(loaded(), [])
          for (const payload of [{}, { version: 2, memory: 'billion-context' }]) {
            assert.equal((await select(payload)).subtype, 'error')
            assert.deepEqual(loaded(), [])
          }
          for (let mask = 0; mask < 16; mask++) {
            const response = await select({
              version: 1, memory: 'standard', insights: !!(mask & 1), papers: !!(mask & 2),
              github: !!(mask & 4), brainstorm: !!(mask & 8),
            })
            assert.equal(response.subtype, 'error')
            assert.deepEqual(loaded(), [], 'Unexpected context import for mask ' + mask)
          }
          const selected = await select({ version: 1, memory: 'billion-context' })
          assert.equal(selected.response?.status, 'selected')
          assert.deepEqual(loaded(), ['control', 'engine'])
          console.log('verified 16 ordinary SDK combinations and a positive control')
        } finally {
          input.done()
          await stream.return?.()
        }
      })
    `], {
      cwd: resolve(import.meta.dir, '../../../..'),
      env: createSandboxedTestEnvironment(home, {
        CLOUDSPIRE_SESSION_COLLABORATION_TOKEN: 'fixture', CLOUDSPIRE_DESKTOP_SERVER_URL: 'http://127.0.0.1:45678',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      }),
      timeout: 12_000,
    })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
    expect(child.stdout.toString()).toContain('verified 16 ordinary SDK combinations and a positive control')
  } finally {
    removeTestSandbox(home, 'context-admission')
  }
}, 15_000)
