import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createQualityGateSandbox } from '../sandbox'
import type { MockReply, MockRequest } from './scriptedModel'
import { startMockLlmServer, type MockLlmServer } from './server'

type StudyFixture = {
  prompt: string
  partialMessages?: boolean
  inventory?: boolean
  write?: boolean
  shell?: 'Bash' | 'PowerShell'
  reply(request: MockRequest): MockReply
}

/** One disposable session. Only the provider is scripted. */
export async function runStudyCli(rootDir: string, artifactDir: string, label: string,
  setup: (cwd: string) => StudyFixture, compiledCli?: string) {
  mkdirSync(artifactDir, { recursive: true })
  const sandbox = createQualityGateSandbox({
    label, seedProviders: false, sourceConfigDir: join(artifactDir, 'unused-user-config'),
    source: { PATH: process.env.PATH, SHELL: process.env.SHELL, SYSTEMROOT: process.env.SYSTEMROOT },
  })
  const cwd = join(sandbox.home, 'project')
  let upstream: MockLlmServer | undefined
  let child: ReturnType<typeof Bun.spawn> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    mkdirSync(cwd)
    const fixture = setup(cwd)
    upstream = startMockLlmServer(fixture.reply)
    // A release check can exercise the extracted executable through the
    // same isolated provider, inputs, assertions and user-state guard.
    const cli = compiledCli ? [
      compiledCli, 'cli', '--app-root', resolve(dirname(compiledCli), '..', '..'),
    ] : [
      process.execPath, '--no-env-file', '--feature=TRANSCRIPT_CLASSIFIER', '--preload', join(rootDir, 'preload.ts'),
      join(rootDir, 'src/entrypoints/cli.tsx'),
    ]
    const base = fixture.inventory ? 'Glob,Read,ResearchStudy' : 'Read,ResearchStudy'
    const tools = [base, fixture.shell, fixture.write ? 'Write' : undefined].filter(Boolean).join(',')
    const running = Bun.spawn([
      ...cli, '--print', '--model', 'mock-model', '--max-turns', '12',
      '--tools', tools, '--allowedTools', tools,
      '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      ...(fixture.partialMessages ? ['--include-partial-messages'] : []), fixture.prompt,
    ], {
      cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      env: {
        ...sandbox.env, CI: '1', CALLER_DIR: cwd, CLOUDSPIRE_SKIP_DOTENV: '1',
        ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'mock-study-key',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
        DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      },
    })
    child = running
    timer = setTimeout(() => running.kill('SIGKILL'), 45_000)
    const [exit, stdout, stderr] = await Promise.all([
      running.exited, new Response(running.stdout).text(), new Response(running.stderr).text(),
    ])
    writeFileSync(join(artifactDir, 'cli.log'), stdout + '\n' + stderr)
    return { exit, stdout, stderr, requests: upstream.requests }
  } finally {
    clearTimeout(timer)
    if (child?.exitCode === null) { child.kill('SIGKILL'); await child.exited }
    await upstream?.stop()
    const mutations = sandbox.detectUserStateMutations()
    sandbox.cleanup()
    assert.deepEqual(mutations, [], label + ' scenario mutated user state')
  }
}
