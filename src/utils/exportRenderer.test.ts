import { expect, test } from 'bun:test'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../scripts/pr/test-environment.js'
import type { ToolUseContext } from '../Tool.js'

if (process.env.CLOUDSPIRE_EXPORT_FIXTURE !== '1') {
  test('repeated CLI exports finish and preserve research text and errors', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'cs-export-')))
    try {
      const child = Bun.spawn([
        process.execPath, '--no-env-file', 'test', '--max-concurrency=1', '--preload', join(import.meta.dir, '../../preload.ts'),
        import.meta.path,
      ], {
        cwd: home, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
        env: createSandboxedTestEnvironment(home, {
          CLOUDSPIRE_EXPORT_FIXTURE: '1', CLOUDSPIRE_SKIP_DOTENV: '1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
          CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(home, 'managed'), BUN_CONFIG_AUTO_INSTALL: 'disable',
        }),
      })
      const timeout = setTimeout(() => child.kill(), 12_000)
      try {
        const [code, stdout, stderr] = await Promise.all([
          child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
        ])
        expect(code, stdout + stderr).toBe(0)
      } finally {
        clearTimeout(timeout)
      }
    } finally {
      removeTestSandbox(home, 'export')
    }
  }, 15_000)
} else {
  test('export dialog and file use only the conversation body', async () => {
    const { isValidElement } = await import('react')
    const { call } = await import('../commands/export/export.js')
    const { createAssistantAPIErrorMessage, createAssistantMessage, createUserMessage } = await import('./messages.js')
    const { getCwd } = await import('./cwd.js')
    const { renderMessagesToPlainText } = await import('./exportRenderer.js')
    expect(getCwd()).toBe(process.env.CLOUDSPIRE_TEST_HOME!)
    const messages = [
      createUserMessage({ content: '复核气象站记录' }),
      createAssistantMessage({ content: '研究结论仍受观测缺口限制。' }),
      createAssistantAPIErrorMessage({ content: 'API Error: incomplete observations' }),
    ]
    const context = { messages, options: { tools: [] } } as unknown as ToolUseContext
    const dialog = await call(() => {}, context, '')
    if (!isValidElement<{ content: string }>(dialog)) throw Error('Expected the export dialog')
    // Let asynchronous startup notices settle between separate /export invocations.
    await Bun.sleep(250)
    messages.push(createAssistantMessage({ content: '补充复核已记录。' }))
    await call(() => {}, context, 'report.txt')
    const saved = await readFile(join(getCwd(), 'report.txt'), 'utf8')
    for (const content of [dialog.props.content, saved]) {
      expect(content).toContain('复核气象站记录')
      expect(content).toContain('研究结论仍受观测缺口限制。')
      expect(content).toContain('API Error: incomplete observations')
    }
    expect(dialog.props.content).not.toContain('补充复核已记录。')
    expect(saved).toContain('补充复核已记录。')
    expect((await renderMessagesToPlainText([])).trim()).toBe('')
  }, 8_000)
}
