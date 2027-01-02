import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { version as installed } from '../../../desktop/package.json'
import { version as cli } from '../../../package.json'
import { handleStatusApi } from '../api/status.js'

test('the status endpoint, CLI package, and desktop/Tauri manifests report the exact same build version', async () => {
  const root = resolve(import.meta.dir, '../../..')
  const url = new URL('http://localhost/api/status')
  const result = await handleStatusApi(new Request(url), url, ['api', 'status'])
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ version: process.env.APP_VERSION?.trim() || installed })
  expect(cli).toBe(installed)

  const lockJson = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    version: string
    packages?: Record<string, { version?: string }>
  }
  expect(lockJson.version).toBe(installed)
  expect(lockJson.packages?.['']?.version).toBe(installed)

  const tauriConf = JSON.parse(readFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8')) as {
    version: string
  }
  expect(tauriConf.version).toBe(installed)

  const cargoToml = Bun.TOML.parse(readFileSync(join(root, 'desktop/src-tauri/Cargo.toml'), 'utf8')) as {
    package: { name: string; version: string }
  }
  expect(cargoToml.package.version).toBe(installed)

  const cargoLock = Bun.TOML.parse(readFileSync(join(root, 'desktop/src-tauri/Cargo.lock'), 'utf8')) as {
    package: Array<{ name: string; version: string }>
  }
  const desktopCrate = cargoLock.package.find(pkg => pkg.name === 'claude-code-desktop')
  expect(desktopCrate?.version).toBe(installed)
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
