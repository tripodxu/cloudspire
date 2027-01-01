import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { version as installed } from '../../../desktop/package.json'
import { version as cli } from '../../../package.json'
import { handleStatusApi } from '../api/status.js'

test('the status endpoint and CLI package report the same released desktop build', async () => {
  const url = new URL('http://localhost/api/status')
  const result = await handleStatusApi(new Request(url), url, ['api', 'status'])
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ version: process.env.APP_VERSION?.trim() || installed })
  expect(cli).toBe(installed)
})

for (const recovery of [false, true]) {
  test(`the ${recovery ? 'recovery' : 'regular'} CLI prints the actual package version outside the checkout`, () => {
    const home = mkdtempSync(join(tmpdir(), 'cloudspire-version-'))
    try {
      const root = resolve(import.meta.dir, '../../..')
      const child = Bun.spawnSync([process.execPath, '--no-env-file', join(root, 'bin/cloudspire'), '--version'], {
        cwd: home,
        env: {
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: home, TMPDIR: home,
          HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, 'blank'),
          CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_FORCE_RECOVERY_CLI: recovery ? '1' : '0',
        },
        timeout: 10000,
      })
      expect(child.exitCode).toBe(0)
      expect(child.stdout.toString().trim().split(/\s+/)[0]).toBe(installed)
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 15000)
}
