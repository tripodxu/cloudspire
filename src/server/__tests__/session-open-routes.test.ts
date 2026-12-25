import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

test('opening task lists and persisted workflow runs does not load the CLI graph', () => {
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-open-routes-'))
  try {
    const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', `
      import assert from 'node:assert/strict'
      import { mkdir, writeFile } from 'node:fs/promises'
      import { join } from 'node:path'
      import { handleApiRequest } from './src/server/router.ts'

      const config = process.env.CLAUDE_CONFIG_DIR
      const tasks = join(config, 'tasks', 'fixture')
      const workflows = join(config, 'projects', 'project', 'fixture', 'workflows')
      await mkdir(tasks, { recursive: true })
      await mkdir(workflows, { recursive: true })
      await writeFile(join(tasks, '1.json'), JSON.stringify({ id: '1', subject: 'first', status: 'completed' }))
      await writeFile(join(workflows, 'audit.wf_123456.js'), 'return 1')

      async function request(path, status = 200, method = 'GET') {
        const url = new URL(path, 'http://localhost')
        const response = await handleApiRequest(new Request(url, { method }), url)
        assert.equal(response.status, status, path)
        return response.json()
      }
      assert.deepEqual(await request('/api/workflows/session-runs/empty'), { runs: [], truncated: false })
      assert.equal(Boolean(require.cache[require.resolve('./src/server/services/sessionService.ts')]), false)
      const snapshot = await request('/api/workflows/session-runs/fixture')
      assert.deepEqual(snapshot.runs.map(run => run.runId), ['wf_123456'])
      assert.equal((await request('/api/tasks/lists/')).lists[0].completedCount, 1)
      assert.equal((await request('/api/tasks/lists/fixture')).tasks[0].subject, 'first')
      assert.equal((await request('/api/tasks/lists/fixture/1')).task.taskListId, 'fixture')
      await request('/api/tasks/lists/fixture/missing', 404)
      await request('/api/tasks/lists/', 405, 'POST')
      for (const file of ['commands', 'utils/messages', 'utils/sessionStorage']) {
        assert.equal(Boolean(require.cache[require.resolve('./src/' + file + '.ts')]), false, file)
      }
      assert.deepEqual(await request('/api/tasks/lists/fixture/reset', 200, 'POST'), { ok: true })
      assert.deepEqual((await request('/api/tasks/lists/fixture')).tasks, [])
    `], { env: createSandboxedTestEnvironment(home) })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
