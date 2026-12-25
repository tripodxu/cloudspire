import { expect, test } from 'bun:test'

test('disabled GrowthBook does not load the experiment client or event exporter', () => {
  const child = Bun.spawnSync([process.execPath, '-e', `
    const { initializeGrowthBook } = await import('./src/services/analytics/growthbook.ts')
    const client = await initializeGrowthBook()
    console.log(JSON.stringify({ client, loaded: Object.keys(require.cache).filter(file =>
      file.includes('@growthbook') || file.includes('firstPartyEventLoggingExporter')
    ) }))
  `])
  expect(child.exitCode).toBe(0)
  expect(JSON.parse(child.stdout.toString())).toEqual({ client: null, loaded: [] })
})
