import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../scripts/pr/test-environment.js'

test('a fresh CLI can discover and validate a study without loading its execution engine', async () => {
  const root = resolve(import.meta.dir, '../../..')
  const home = mkdtempSync(join(tmpdir(), 'study-discovery-'))
  try {
    // Check a fresh module cache. Other tests in this process can already
    // have run a study, and clearing their modules would alter their state.
    const child = Bun.spawn([process.execPath, '--no-env-file', '--preload', './preload.ts', '-e', `
      const { ResearchStudyTool, openingStudyTool } = require('./src/tools/ResearchStudyTool/ResearchStudyTool.ts')
      const loaded = () => !!require.cache[require.resolve('./src/tools/ResearchStudyTool/study.ts')]
      const tool = openingStudyTool()
      const input = tool.inputSchema.parse({ action: 'plan', purpose: 'design',
        objectives: [{ id: 'one', question: 'Does it transfer?', test: 'Hold out one month', alternative: 'Site effect' }] })
      const actions = tool.inputJSONSchema.properties.action.enum
      const full = ResearchStudyTool.inputJSONSchema.properties.action.enum
      const before = loaded()
      const result = await tool.call(input, { messages: [
        { type: 'user', uuid: 'u1', message: { content: 'Prepare a study design.' } },
      ] })
      console.log(JSON.stringify({ actions, full, before, after: loaded(), result: result.data.status }))
    `], {
      cwd: root, env: createSandboxedTestEnvironment(home, { CLOUDSPIRE_SKIP_DOTENV: '1', BUN_CONFIG_AUTO_INSTALL: 'disable' }),
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    })
    const [code, output, errors] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ])
    expect(code, errors).toBe(0)
    expect(JSON.parse(output)).toMatchObject({
      actions: ['plan', 'inspect'], full: expect.arrayContaining(['plan', 'analyze', 'review']),
      before: false, after: true, result: 'planned',
    })
  } finally {
    removeTestSandbox(home, 'study-discovery')
  }
}, 20_000)
