import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createQualityGateSandbox } from '../sandbox'
import type { MockReply, MockRequest } from './scriptedModel'
import { startMockLlmServer } from './server'

const kickoff = 'SHELL_JOB_FIXTURE'
const receipt = 'Submitted batch job 82941'
const hint = 'A submission receipt or local client exit'
const windows = process.platform === 'win32'

export function shellJobReply(request: MockRequest, win = windows): MockReply {
  const name = win ? 'PowerShell' : 'Bash'
  const last = request.messages?.at(-1)?.content
  const run = (id: string, command: string): MockReply => ({
    kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id, name, input: { command } }],
  })
  if (request.tools?.some(tool => tool.name === name)) {
    const result = Array.isArray(last) && last.find(block => block.type === 'tool_result')
    // Identical output from an ordinary command must not trigger job guidance.
    if (result && result.tool_use_id === 'submit') return run('control', "echo '" + receipt + "'")
    if (!result && JSON.stringify(last ?? '').includes(kickoff)) return run('submit', win ? '.\\sbatch.cmd' : './sbatch')
  }
  return { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Fixture finished.' }] }
}

export function verifyShellJobResults(requests: MockRequest[]) {
  const observed: string[] = []
  for (const request of requests) {
    const last = request.messages?.at(-1)
    if (last?.role !== 'user' || !Array.isArray(last.content)) continue
    const result = last.content.find(block => block.type === 'tool_result')
    const id = result?.tool_use_id
    if (!result || (id !== 'submit' && id !== 'control')) continue
    observed.push(id)
    assert.ok(!result.is_error, id + ' shell call failed')
    assert.equal(result.content, receipt, id + ' did not preserve the original output')
    assert.equal(JSON.stringify(last.content).split(hint).length - 1, id === 'submit' ? 1 : 0, id + ' reminder count')
    if (id === 'submit') {
      const reminder = last.content.find(block => block.type === 'text' && block.text?.includes(hint))
      assert.ok(reminder && last.content.indexOf(reminder) > last.content.indexOf(result), 'expected guidance after the tool result')
      assert.match(reminder.text!, /<system-reminder>[^<]*A submission receipt or local client exit[^<]*expected outputs[^<]*<\/system-reminder>/)
    }
  }
  assert.deepEqual(observed, ['submit', 'control'], 'expected one upstream exchange per shell call')
}

export async function runShellJobScenario(rootDir: string, artifactDir: string) {
  mkdirSync(artifactDir, { recursive: true })
  const { PATH, SHELL, SYSTEMROOT, COMSPEC, PATHEXT, WINDIR } = process.env
  const sandbox = createQualityGateSandbox({
    label: 'shell-jobs', seedProviders: false, source: { PATH, SHELL, SYSTEMROOT, COMSPEC, PATHEXT, WINDIR },
  })
  let upstream: ReturnType<typeof startMockLlmServer> | undefined
  try {
    const workDir = join(sandbox.home, 'project')
    mkdirSync(workDir)
    // Always invoke an explicit relative path. Never resolve a scheduler through PATH.
    if (windows) writeFileSync(join(workDir, 'sbatch.cmd'), '@echo off\r\necho ' + receipt + '\r\n')
    else writeFileSync(join(workDir, 'sbatch'), '#!/bin/sh\necho "' + receipt + '"\n', { mode: 0o700 })
    upstream = startMockLlmServer(shellJobReply)
    const child = Bun.spawn([
      process.execPath, '--no-env-file', '--no-install', '--preload', join(rootDir, 'preload.ts'),
      join(rootDir, 'src/entrypoints/cli.tsx'), '--print', '--model', 'mock-model', '--tools', windows ? 'PowerShell' : 'Bash',
      '--permission-mode', 'bypassPermissions', '--no-session-persistence', '--max-turns', '3', kickoff,
    ], {
      cwd: workDir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      env: { ...sandbox.env, CALLER_DIR: workDir, CLOUDSPIRE_SKIP_DOTENV: '1', ANTHROPIC_BASE_URL: upstream.url,
        ANTHROPIC_API_KEY: 'mock-api-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', CI: '1' },
    })
    const timer = setTimeout(() => child.kill(), 20_000)
    try {
      const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ])
      writeFileSync(join(artifactDir, 'shell-jobs.log'), stdout + '\n' + stderr)
      assert.equal(code, 0, stderr || stdout)
      verifyShellJobResults(upstream.requests.map(record => record.body))
    } finally {
      clearTimeout(timer)
      child.kill()
      await child.exited
    }
  } finally {
    await upstream?.stop()
    const mutations = sandbox.detectUserStateMutations()
    sandbox.cleanup()
    assert.deepEqual(mutations, [], 'shell fixture mutated real user state')
  }
}
