// Test-only server preload. A public GitHub GET is routed to this run's
// loopback fixture. No credentials, shell commands or public HTTP fallbacks.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostRuntime } from '../../../src/server/services/research/github/transport'
import { now } from '../../../src/server/services/research/github/github.fixture'

const endpoint = new URL(process.env.CLOUDSPIRE_SMOKE_GITHUB ?? '')
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port ||
    endpoint.href !== endpoint.origin + '/' || !process.env.CLOUDSPIRE_TEST_HOME) {
  throw Error('Expected an isolated GitHub fixture')
}

hostRuntime.now = () => now
hostRuntime.credential = async () => null
hostRuntime.send = async (url, options) => {
  const target = new URL(url)
  if (target.origin !== 'https://api.github.com' || options.method !== 'GET' || options.redirect !== 'manual' ||
      new Headers(options.headers).has('Authorization')) throw Error('Unexpected public fixture request')
  return fetch(endpoint.origin + target.pathname + target.search, options)
}

const local = new Set(['localhost', '127.0.0.1', '[::1]'])
if (process.env.CLOUDSPIRE_SMOKE_QUESTION === '1') {
  const { installQuestionNetwork } = await import('./desktopQuestion')
  installQuestionNetwork(true)
} else globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(request, caller, args: Parameters<typeof fetch>) {
    const input = args[0]
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!local.has(url.hostname)) {
      if (process.env.CLOUDSPIRE_SMOKE_FOLDER === '1') {
        appendFileSync(join(process.env.CLOUDSPIRE_TEST_HOME!, 'folder-network.log'), 'blocked\n')
      }
      throw Error('Network is disabled in this fixture')
    }
    return Reflect.apply(request, caller, args)
  },
})
