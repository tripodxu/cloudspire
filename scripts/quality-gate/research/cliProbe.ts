/** Optional preload for the two disposable CLI children of cli.ts. */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'

export type CliProbe = {
  config: Record<string, number>
  configSyncMs: number
  transport: Record<string, number>
  blocked: number
  loaded?: string[]
  moduleCount?: number
  cpu: NodeJS.CpuUsage
  rss: number
  resources: NodeJS.ResourceUsage
}

if (process.env.CLOUDSPIRE_RESEARCH_CLI_PROBE === '1' && process.send) {
  const origin = new URL(process.env.ANTHROPIC_BASE_URL!).origin
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('A loopback fixture is required')
  // Full performance pairs begin with identical pseudo-random draws for
  // retry jitter. Keep UUIDs, the real clock and the production retry policy.
  if (process.env.CLOUDSPIRE_RESEARCH_FIXED_SEED === '1') {
    let seed = 7
    Math.random = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 4294967296
    }
  }
  const transport: Record<string, number> = {}
  const config: Record<string, number> = {}
  let configSyncMs = 0
  let blocked = 0

  // Count actual filesystem calls, including misses. Do not bypass the product
  // caches, force extra config reads or equate these with in-memory lookups.
  const observe = <F extends (...args: never[]) => unknown>(fn: F, api: string) => new Proxy(fn, {
    apply(target, self, args) {
      const path = typeof args[0] === 'string' ? args[0] : ''
      const name = /(?:^|[\\/])(\.claude\.json|\.mcp\.json|settings(?:\.local)?\.json|providers\.json|managed-settings\.json)$/i.exec(path)?.[1]
      if (!name) return Reflect.apply(target, self, args)
      const key = api + ':' + name
      config[key] = (config[key] ?? 0) + 1
      const start = performance.now()
      try {
        return Reflect.apply(target, self, args)
      } finally {
        if (api === 'readFileSync') configSyncMs += performance.now() - start
      }
    },
  })
  fs.readFileSync = observe(fs.readFileSync, 'readFileSync')
  fs.readFile = observe(fs.readFile, 'readFile')
  fsp.readFile = observe(fsp.readFile, 'promises.readFile')
  syncBuiltinESMExports()

  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply(target, self, args: Parameters<typeof fetch>) {
      const [input, init] = args
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin !== origin) {
        blocked++
        return Promise.reject(Error('Only the configured local fixture is allowed'))
      }
      const key = (init?.method ?? (input instanceof Request ? input.method : 'GET')) + ' ' + url.pathname
      transport[key] = (transport[key] ?? 0) + 1
      return Reflect.apply(target, self, args)
    },
  })
  process.on('message', command => {
    if (command !== 'sample' && command !== 'modules') return
    const sample: CliProbe = {
      config, configSyncMs, transport, blocked, cpu: process.cpuUsage(),
      rss: process.memoryUsage.rss(), resources: process.resourceUsage(),
    }
    if (command === 'modules') {
      const files = Object.keys(require.cache).map(file => file.replaceAll('\\', '/'))
      sample.moduleCount = files.length
      sample.loaded = files.flatMap(file => {
        const path = file.slice(file.lastIndexOf('/src/') + 1)
        return /^src\/(?:.*\/research\/|tools\/(?:GitHubIntelligenceTool|Research(?:Context|Library|Brainstorm|Study)Tool)\/|query\/study|skills\/bundled\/extremeWeather)/.test(path)
          ? [path] : []
      }).sort()
    }
    process.send!(sample)
  })
}
