import { expect, test } from 'bun:test'

test('local capability reads and ineligible refreshes leave the API client unloaded', () => {
  const child = Bun.spawnSync([process.execPath, '-e', `
    delete process.env.USER_TYPE
    const { getModelCapability, refreshModelCapabilities } = await import('./src/utils/model/modelCapabilities.ts')
    await refreshModelCapabilities()
    console.log(JSON.stringify({
      missing: getModelCapability('fixture') === undefined,
      client: !!require.cache[require.resolve('./src/services/api/client.ts')],
      sdk: !!require.cache[require('node:url').fileURLToPath(import.meta.resolve('@anthropic-ai/sdk'))],
    }))
  `])
  expect(child.exitCode).toBe(0)
  expect(JSON.parse(child.stdout.toString())).toEqual({ missing: true, client: false, sdk: false })
})
