import http from 'node:http'
import https from 'node:https'
import { Agent, type AgentConnectOpts } from 'agent-base'
import { HttpProxyAgent } from 'http-proxy-agent'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { getProxyForUrl } from 'proxy-from-env'
import { SocksProxyAgent } from 'socks-proxy-agent'

type RequestOptions = {
  timeout?: number
  timeoutErrorMessage?: string
  transitional?: { clarifyTimeoutError?: boolean }
}

const SUPPORTED_PROXY_PROTOCOLS = new Set([
  'http',
  'https',
  'socks',
  'socks4',
  'socks4a',
  'socks5',
  'socks5h',
])

/**
 * Direct HTTP/HTTPS/SOCKS proxy agent for Feishu SDK requests.
 *
 * Replaces `proxy-agent` to avoid bundling `pac-proxy-agent` + QuickJS WASM +
 * Esprima + ast-types (~863 KiB) into `claude-sidecar` (Electron's desktop
 * `SystemProxyBridge` already resolves OS PAC scripts to explicit proxy URLs).
 * Also bounds pending CONNECT handshakes and binds a request-local AbortSignal.
 */
export class FeishuProxyAgent extends Agent {
  timeoutError?: Error & { code: string }
  private readonly connectOpts: { signal: AbortSignal }
  private readonly httpAgent: http.Agent
  private readonly httpsAgent: https.Agent
  private readonly proxyAgents = new Map<string, http.Agent>()

  constructor(private requestOptions: RequestOptions, private controller: AbortController) {
    const opts = { signal: controller.signal }
    super(opts)
    this.connectOpts = opts
    this.httpAgent = new http.Agent(opts)
    this.httpsAgent = new https.Agent(opts)
  }

  private resolveUpstreamAgent(request: http.ClientRequest, options: AgentConnectOpts): http.Agent {
    const { secureEndpoint } = options
    const isWebSocket = request.getHeader('upgrade') === 'websocket'
    const protocol = secureEndpoint
      ? (isWebSocket ? 'wss:' : 'https:')
      : (isWebSocket ? 'ws:' : 'http:')
    const host = request.getHeader('host')
    const url = new URL(request.path, `${protocol}//${host}`).href
    const proxy = getProxyForUrl(url)
    if (!proxy) {
      return secureEndpoint ? this.httpsAgent : this.httpAgent
    }

    const cacheKey = `${protocol}+${proxy}`
    let agent = this.proxyAgents.get(cacheKey)
    if (!agent) {
      const proxyUrl = new URL(proxy)
      const proxyProto = proxyUrl.protocol.replace(':', '').toLowerCase()
      if (!SUPPORTED_PROXY_PROTOCOLS.has(proxyProto)) {
        throw new Error(`Unsupported protocol for proxy URL: ${proxy}`)
      }
      if (proxyProto.startsWith('socks')) {
        agent = new SocksProxyAgent(proxy, this.connectOpts)
      } else if (secureEndpoint || isWebSocket) {
        agent = new HttpsProxyAgent(proxy, this.connectOpts)
      } else {
        agent = new HttpProxyAgent(proxy, this.connectOpts)
      }
      this.proxyAgents.set(cacheKey, agent)
    }
    return agent
  }

  async connect(request: http.ClientRequest, options: AgentConnectOpts): Promise<http.Agent> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      request.removeListener('socket', cleanup)
      request.removeListener('error', cleanup)
      request.removeListener('close', cancel)
    }
    const cancel = () => {
      cleanup()
      this.controller.abort()
    }
    request.once('socket', cleanup)
    request.once('error', cleanup)
    request.once('close', cancel)
    const timeout = Number(this.requestOptions.timeout)
    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => {
        this.timeoutError = Object.assign(new Error(
          this.requestOptions.timeoutErrorMessage ?? `timeout of ${timeout}ms exceeded`,
        ), {
          code: this.requestOptions.transitional?.clarifyTimeoutError ? 'ETIMEDOUT' : 'ECONNABORTED',
        })
        request.destroy(this.timeoutError)
        this.controller.abort(this.timeoutError)
        cleanup()
      }, timeout)
    }
    try {
      return this.resolveUpstreamAgent(request, options)
    } catch (error) {
      cleanup()
      throw error
    }
  }

  override destroy(): void {
    for (const agent of this.proxyAgents.values()) {
      agent.destroy()
    }
    this.proxyAgents.clear()
    this.httpAgent.destroy()
    this.httpsAgent.destroy()
    super.destroy()
  }
}
