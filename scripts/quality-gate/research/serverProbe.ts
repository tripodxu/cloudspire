// Loaded only by the explicit offline benchmark, never by application code.
import fs from 'node:fs'
import { basename, isAbsolute } from 'node:path'

const output = process.env.CLOUDSPIRE_RESEARCH_SERVER_STATS
if (!output || !isAbsolute(output) || basename(output) !== 'server-stats.json') {
  throw new Error('Run through the research benchmark')
}
const reads: Record<string, number> = {}
const start = performance.now()
const note = (path: unknown) => {
  if (typeof path !== 'string') return
  const name = basename(path)
  if (/^(?:settings(?:\.local)?|\.claude|providers?|config)\.json$/i.test(name)) reads[name] = (reads[name] ?? 0) + 1
}
function observed<T extends object>(reader: T) {
  return new Proxy(reader, {
    apply(target, receiver, args) {
      note(args[0])
      return Reflect.apply(target as (...args: unknown[]) => unknown, receiver, args)
    },
  })
}
// Count file API calls, not kernel IO. Module-level imports and Bun's native
// internals can bypass these hooks. The same probe runs on both sides.
fs.readFileSync = observed(fs.readFileSync)
fs.readFile = observed(fs.readFile)
fs.promises.readFile = observed(fs.promises.readFile)
Bun.file = observed(Bun.file)
let rejected = 0
globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(target, receiver, args: Parameters<typeof fetch>) {
    const input = args[0]
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
      rejected++
      return Promise.reject(new Error('Offline test rejected non-loopback transport'))
    }
    return Reflect.apply(target, receiver, args)
  },
})
process.once('exit', () => {
  const resource = process.resourceUsage()
  const loaded = Object.keys(require.cache).map(path => path.replaceAll('\\', '/'))
  const enhanced = loaded.filter(path => /\/(?:services\/research\/context\/(?:control|engine)|tools\/GitHubIntelligenceTool\/dispatch|server\/services\/research\/(?:selection|[^/]+\/host))\.[jt]s$/.test(path))
  fs.writeFileSync(output, JSON.stringify({
    reads, rejected, moduleCount: loaded.length, enhanced: enhanced.map(path => path.split('/src/').at(-1)),
    processMs: performance.now() - start, maxRssKiB: resource.maxRSS,
    cpuUs: resource.userCPUTime + resource.systemCPUTime,
  }))
})
