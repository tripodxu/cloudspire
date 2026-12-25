import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

test('opening history leaves optional session routes and the CLI cold until requested', () => {
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-session-routes-'))
  try {
    const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', `
      import assert from 'node:assert/strict'
      import { mkdirSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      const id = '27010000-1111-4111-8111-111111111111'
      const project = join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-tmp-session')
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, id + '.jsonl'), JSON.stringify({
        type: 'user', uuid: 'msg-1', sessionId: id, cwd: process.env.HOME, timestamp: '2026-01-01T00:00:00.000Z',
        message: { role: 'user', content: 'hello' },
      }) + '\\n')
      const { handleSessionsApi } = await import('./src/server/api/sessions.ts')
      const request = suffix => {
        const url = new URL('http://127.0.0.1/api/sessions/' + id + '/' + suffix)
        return handleSessionsApi(new Request(url), url, url.pathname.split('/').filter(Boolean))
      }
      const response = await request('messages?mode=full')
      assert.equal(response.status, 200)
      assert.deepEqual((await response.json()).messages.map(m => m.id), ['msg-1'])
      const { updateSessionSlashCommands } = await import('./src/server/ws/handler.ts')
      updateSessionSlashCommands(id, [{ name: 'help', description: 'Help', argumentHint: '<topic>' }], { notifyClient: false })
      const menu = await request('slash-commands')
      assert.equal(menu.status, 200)
      assert.deepEqual((await menu.json()).commands, [
        { name: 'help', description: 'Help', argumentHint: '<topic>', kind: 'command' },
      ])
      assert.equal((await request('workspace/status')).status, 200)
      const { buildConversationTitleInput } = await import('./src/server/services/titleService.ts')
      assert.equal(buildConversationTitleInput([{ userText: 'a'.repeat(1000), assistantText: ' b ' }]), 'a'.repeat(998) + '\\nb')
      const loaded = path => Boolean(require.cache[require.resolve('./src/' + path + '.ts')])
      assert.deepEqual([
        'server/services/antigravityConversation', 'utils/worktree', 'utils/promptOptimize',
        'services/PromptSuggestion/promptSuggestion', 'services/api/claude',
        'commands', 'utils/fileHistory', 'utils/sessionStorage', 'utils/sessionBranching',
        'server/services/sessionRewindService', 'server/api/sideChats', 'server/api/sideQuestions',
        'server/api/promptOptimize', 'server/api/skills', 'server/api/filesystem',
        'server/api/workspaceSearch', 'server/api/workspaceWatch',
      ].filter(loaded), [])
      assert.equal((await request('side-chats')).status, 405)
      assert.ok(loaded('server/api/sideChats'))
    `], {
      cwd: resolve(import.meta.dir, '../../..'),
      env: createSandboxedTestEnvironment(home, { USER_TYPE: 'ant', CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(home, 'managed') }),
    })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}, 20_000)
