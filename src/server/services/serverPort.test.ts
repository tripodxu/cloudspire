import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

test('server startup and H5 use the bound port before providers load and follow later port changes', () => {
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-server-port-'))
  try {
    // Use a fresh module cache even if an earlier test exercised provider APIs.
    const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', `
      import assert from 'node:assert/strict'
      await import('./src/server/index.ts')
      const { H5AccessService } = await import('./src/server/services/h5AccessService.ts')
      const h5 = new H5AccessService()
      const providerPath = require.resolve('./src/server/services/providerService.ts')
      assert.equal((await h5.getDiagnostics()).activePort, 3456)
      assert.equal(Boolean(require.cache[providerPath]), false, 'startup eagerly loaded ProviderService')

      const { setServerPort } = await import('./src/server/services/serverPort.ts')
      setServerPort(45123)
      assert.equal((await h5.getDiagnostics()).activePort, 45123)
      const { ProviderService } = await import('./src/server/services/providerService.ts')
      assert.ok(require.cache[providerPath])
      assert.equal(ProviderService.getServerPort(), 45123)
      ProviderService.setServerPort(45124)
      assert.equal((await h5.getDiagnostics()).activePort, 45124)
    `], { cwd: resolve(import.meta.dir, '../../..'), env: createSandboxedTestEnvironment(home) })
    expect(child.exitCode, child.stderr.toString()).toBe(0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
