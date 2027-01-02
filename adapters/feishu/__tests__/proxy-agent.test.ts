import { afterEach, describe, expect, it } from 'bun:test'
import http from 'node:http'
import https from 'node:https'
import { HttpProxyAgent } from 'http-proxy-agent'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { SocksProxyAgent } from 'socks-proxy-agent'
import { FeishuProxyAgent } from '../proxy-agent.js'

const savedEnv = {
  HTTP_PROXY: process.env.HTTP_PROXY,
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  NO_PROXY: process.env.NO_PROXY,
  http_proxy: process.env.http_proxy,
  https_proxy: process.env.https_proxy,
  no_proxy: process.env.no_proxy,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function fakeRequest(host: string, path = '/open-apis/test'): http.ClientRequest {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    path,
    getHeader: (name: string) => (name.toLowerCase() === 'host' ? host : undefined),
    once(event: string, fn: (...args: unknown[]) => void) {
      const set = listeners.get(event) ?? new Set()
      set.add(fn)
      listeners.set(event, set)
      return this
    },
    removeListener(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn)
      return this
    },
    destroy() {},
  } as unknown as http.ClientRequest
}

describe('FeishuProxyAgent (direct HTTP/HTTPS/SOCKS without PAC/QuickJS)', () => {
  afterEach(() => {
    restoreEnv()
  })

  it('routes direct, HTTP, HTTPS, and SOCKS5 proxies according to env vars and NO_PROXY', async () => {
    delete process.env.HTTP_PROXY
    delete process.env.HTTPS_PROXY
    delete process.env.http_proxy
    delete process.env.https_proxy
    delete process.env.NO_PROXY
    delete process.env.no_proxy

    const directAgent = new FeishuProxyAgent({}, new AbortController())
    const directHttps = await directAgent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: true } as any)
    expect(directHttps).toBeInstanceOf(https.Agent)
    const directHttp = await directAgent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: false } as any)
    expect(directHttp).toBeInstanceOf(http.Agent)
    directAgent.destroy()

    process.env.HTTPS_PROXY = 'http://127.0.0.1:7890'
    process.env.HTTP_PROXY = 'http://127.0.0.1:7890'
    process.env.NO_PROXY = 'bypass.local'
    const proxyAgent = new FeishuProxyAgent({}, new AbortController())
    expect(await proxyAgent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: true } as any)).toBeInstanceOf(HttpsProxyAgent)
    expect(await proxyAgent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: false } as any)).toBeInstanceOf(HttpProxyAgent)
    expect(await proxyAgent.connect(fakeRequest('bypass.local'), { secureEndpoint: true } as any)).toBeInstanceOf(https.Agent)
    proxyAgent.destroy()

    process.env.HTTPS_PROXY = 'socks5://127.0.0.1:1080'
    const socksAgent = new FeishuProxyAgent({}, new AbortController())
    expect(await socksAgent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: true } as any)).toBeInstanceOf(SocksProxyAgent)
    socksAgent.destroy()
  })

  it('rejects unsupported proxy protocols cleanly without pulling in PAC/QuickJS', async () => {
    process.env.HTTPS_PROXY = 'pac+http://127.0.0.1:8080/proxy.pac'
    const agent = new FeishuProxyAgent({}, new AbortController())
    await expect(
      agent.connect(fakeRequest('open.feishu.cn'), { secureEndpoint: true } as any),
    ).rejects.toThrow('Unsupported protocol for proxy URL')
    agent.destroy()
  })
})
