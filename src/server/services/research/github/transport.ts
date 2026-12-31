import { z } from 'zod/v4'
import {
  buildGitHubGraphQLEndpoint, isValidGitHubHostname, resolveGitHubTokenWithEnv, resolveTrustedGitHubEnterpriseHosts,
} from '../../gitPrStatusService.js'
import { hash, invalid, repoName, SyncFailure, unsafe } from './domain.js'
import type { GitHubStore, Validator } from './store.js'
import type { Counters } from './types.js'

export type GitHubRuntime = {
  now(): number
  credential(host: string): Promise<string | null>
  send(url: string, init: RequestInit): Promise<Response>
}

function ghEnvironment(): Record<string, string> {
  const env: Record<string, string> = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
  for (const key of [
    'PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'SYSTEMROOT', 'WINDIR', 'PATHEXT',
    'GH_HOST', 'CLOUDSPIRE_GITHUB_HOSTS', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
  ]) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return env
}

export const hostRuntime: GitHubRuntime = {
  now: Date.now,
  credential: host => resolveGitHubTokenWithEnv(host, ghEnvironment()),
  async send(url, init) {
    const { getNetworkProxyFetchOptions, loadNetworkSettings } = await import('../../networkSettings.js')
    const proxy = getNetworkProxyFetchOptions(await loadNetworkSettings(), url)
    init.signal?.throwIfAborted()
    const options = { ...proxy, ...init, ...(!proxy.proxy ? { proxy: false as const } : {}) }
    return fetch(url, options as RequestInit)
  },
}

export const apiVersion = '2026-03-10'
const media = 'application/vnd.github+json'
const maxPageBytes = 4 * 1024 * 1024
const maxBatchBytes = 24 * 1024 * 1024
const viewer = z.object({ node_id: z.string().min(1).max(160), login: z.string().regex(/^[\w-]{1,100}$/) })
const authQuery = `query GitHubSelection($owner:String!, $repo:String!) {
  viewer { id }
  repository(owner:$owner,name:$repo) { id isPrivate nameWithOwner }
}`
const permission = z.object({ id: z.string(), isPrivate: z.boolean(), nameWithOwner: z.string() })
const authority = z.object({
  viewer: z.object({ id: z.string() }),
  repository: permission,
})
const nodesQuery = `query GitHubSelections($ids:[ID!]!) {
  viewer { id }
  nodes(ids:$ids) { ... on Repository { id isPrivate nameWithOwner } }
}`
const nodeAuthorities = z.object({
  data: z.object({ viewer: authority.shape.viewer, nodes: z.array(permission.nullable()).max(64) }),
})

export type WireResult = { data?: unknown; unchanged: boolean; validator: Validator; linkChanged?: boolean }
type Throttle = Pick<GitHubStore, 'quota' | 'defer' | 'clearDeferral'>

async function readBounded(response: Response, stats: Counters): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new SyncFailure('malformed')
  let size = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      stats.bytes += value.byteLength
      if (size > maxPageBytes || stats.bytes > maxBatchBytes) throw new SyncFailure('limit')
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function nextPage(response: Response, request: URL) {
  const link = response.headers.get('link')
  if (!link) return false
  for (const entry of link.split(/,(?=\s*<)/)) {
    if (!/\brel\s*=\s*"?next"?\b/i.test(entry)) continue
    const match = entry.match(/<([^>]+)>/)
    if (!match) throw new SyncFailure('partial')
    const next = new URL(match[1]!, request)
    const expected = Number(request.searchParams.get('page') ?? 1) + 1
    if (next.origin !== request.origin || next.username || next.password || Number(next.searchParams.get('page')) !== expected) {
      throw new SyncFailure('partial')
    }
    // Never follow a URL supplied by a response. Regenerate this endpoint's next page locally.
    return true
  }
  if (/\brel\s*=\s*[^;,]*\bnext\b/i.test(link)) throw new SyncFailure('partial')
  return false
}

function validTime(time: number) {
  return Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 ? time : 0
}

function retryAfter(headers: Headers, now: number) {
  const retry = headers.get('retry-after')
  if (!retry) return 0
  const parsed = validTime(/^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry))
  return parsed > now ? parsed : 0
}

function retryTime(headers: Headers, now: number, failures: number) {
  const reset = headers.get('x-ratelimit-remaining') === '0' ? validTime(Number(headers.get('x-ratelimit-reset')) * 1000) : 0
  const time = Math.max(retryAfter(headers, now), reset)
  return time > now ? time : now + 60_000 * 2 ** Math.min(6, failures)
}

export function counters(): Counters { return { requests: 0, bytes: 0, unchanged: 0, received: 0, inserted: 0 } }

// Only retry deadlines cross project boundaries. No database handles, evidence
// or credentials are shared. A reconnect must honor an in-flight embargo even
// before /user can identify the account again.
const embargoes = new WeakMap<GitHubRuntime, Map<string, number>>()

export class GitHubConnection {
  private credentialHash?: string
  private principalId = 'anonymous'
  private accountName?: string
  private readonly delays: Map<string, number>
  private failures = 0
  private readonly usage = { requests: 0, bytes: 0, unchanged: 0 }
  readonly root: string
  readonly version: string

  constructor(readonly host: string, readonly runtime: GitHubRuntime = hostRuntime) {
    if (!isValidGitHubHostname(host) || host !== host.trim().toLowerCase() ||
      (host !== 'github.com' && !resolveTrustedGitHubEnterpriseHosts(ghEnvironment()).trustedHosts.has(host))) invalid()
    this.delays = embargoes.get(runtime) ?? new Map()
    embargoes.set(runtime, this.delays)
    this.root = host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`
    this.version = host === 'github.com' ? apiVersion : '2022-11-28'
  }

  private get delayKeys() {
    if (!this.credentialHash) return [this.host]
    const key = hash(this.host, 'credential', this.credentialHash)
    return this.principalId === 'anonymous' ? [key] : [key, hash(this.host, 'account', this.principalId)]
  }

  get retryAt() {
    const until = Math.max(...this.delayKeys.map(key => this.delays.get(key) ?? 0))
    return until > this.runtime.now() ? until : 0
  }

  snapshot() { return { ...this.usage } }

  get principal() { return this.principalId }
  get login() { return this.accountName }
  get private() { return !!this.credentialHash }

  async checkCredential(signal: AbortSignal): Promise<string | undefined> {
    signal.throwIfAborted()
    if (!this.credentialHash) return
    const token = await this.runtime.credential(this.host).catch(() => null)
    signal.throwIfAborted()
    if (!token || hash(token) !== this.credentialHash) throw new SyncFailure('revoked')
    return token
  }

  /** Only explicit local selection may bind this instance. Never cache the token. */
  async bindPrivate(signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.private) invalid()
    const token = await this.runtime.credential(this.host).catch(() => null)
    if (!token || /[\r\n]/.test(token)) throw new SyncFailure('revoked')
    this.credentialHash = hash(token)
    const response = await this.reader(signal, counters(), 1).get('/user')
    const account = viewer.safeParse(response.data)
    if (!account.success || unsafe(account.data.login, token)) throw new SyncFailure('revoked')
    this.principalId = account.data.node_id
    this.accountName = account.data.login
  }

  // A successful identity check or overlapping page is not proof that the
  // previously throttled endpoint has recovered.
  finishSweep(throttle: Throttle) {
    const now = this.runtime.now()
    if (this.retryAt > now) return
    this.failures = 0
    if (throttle.quota().failures) throttle.clearDeferral(now)
  }

  reader(signal: AbortSignal, stats: Counters, limit: number, throttle?: Throttle) {
    const check = async () => {
      signal.throwIfAborted()
      const now = this.runtime.now()
      const until = Math.max(this.retryAt, throttle?.quota().untilMs ?? 0)
      if (until > now) throw new SyncFailure('rate', until)
      if (stats.requests >= limit || stats.bytes >= maxBatchBytes) throw new SyncFailure('budget')
      return this.checkCredential(signal)
    }

    const transfer = async (initial: URL, cached?: Validator, body?: string): Promise<WireResult> => {
      if (cached?.notBefore && cached.notBefore > this.runtime.now()) throw new SyncFailure('poll', cached.notBefore)
      let url = initial
      for (let step = 0; step < 3; step++) {
        const token = await check()
        const headers = new Headers({ Accept: media, 'User-Agent': 'Cloudspire-GitHub-Intelligence' })
        if (!body) headers.set('X-GitHub-Api-Version', this.version)
        if (body) headers.set('Content-Type', 'application/json')
        if (token) headers.set('Authorization', `Bearer ${token}`)
        if (cached?.etag) headers.set('If-None-Match', cached.etag)
        else if (cached?.modified) headers.set('If-Modified-Since', cached.modified)
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        signal.throwIfAborted()
        stats.requests++
        const response = await this.runtime.send(url.href, {
          headers, method: body ? 'POST' : 'GET', body, redirect: 'manual', credentials: 'omit', signal: requestSignal,
        })
        requestSignal.throwIfAborted()
        const now = this.runtime.now()
        const status = response.status
        const remaining = response.headers.get('x-ratelimit-remaining')
        // Retry-After also appears on maintenance and redirect responses. Only
        // a limit signal on 403/429 establishes an account-wide rate error.
        const retry = retryAfter(response.headers, now)
        let limited = status === 429 || status === 403 && (remaining === '0' || retry > 0)
        if (!limited && status === 403 && response.body) {
          // A secondary-limit response may carry only the official error message.
          const raw = await readBounded(response, stats).catch(() => '')
          try {
            const message = JSON.parse(raw)?.message
            limited = typeof message === 'string' && /secondary rate limit|api rate limit exceeded|abuse detection mechanism/i.test(message)
          } catch { /* An unrecognized 403 revokes access. */ }
        }
        const defer = () => {
          const until = Math.max(this.retryAt, retryTime(response.headers, now, Math.max(this.failures, throttle?.quota().failures ?? 0)))
          for (const [key, expiry] of this.delays) if (expiry <= now) this.delays.delete(key)
          for (const key of this.delayKeys) this.delays.set(key, until)
          this.failures++
          throttle?.defer(until)
        }
        // GitHub permits the final response before the reset. Keep its data
        // while deferring the *next* request from the same principal.
        const exhausted = limited || remaining === '0'
        if (exhausted) defer()
        else if (response.ok || status === 304) {
          for (const key of this.delayKeys) if ((this.delays.get(key) ?? Infinity) <= now) this.delays.delete(key)
        }
        if (status !== 200) await response.body?.cancel().catch(() => {})
        if ([301, 302, 307, 308].includes(status) && !body) {
          const location = response.headers.get('location')
          if (!location) throw new SyncFailure('missing')
          const next = new URL(location, url)
          const prefix = this.host === 'github.com' ? '' : '/api/v3'
          const old = url.pathname.slice(prefix.length).match(/^\/(?:repos\/[\w.-]+\/[\w.-]+|repositories\/\d+)(\/.*)?$/)
          const moved = next.pathname.slice(prefix.length).match(/^\/(?:repos\/[\w.-]+\/[\w.-]+|repositories\/\d+)(\/.*)?$/)
          if (!old || !moved || old[1] !== moved[1] || next.origin !== url.origin || next.username || next.password ||
            next.hash || !next.pathname.startsWith(prefix + '/') || unsafe(next.href, token)) throw new SyncFailure('revoked')
          next.search = url.search
          url = next
          continue
        }
        if (status === 401 || status === 403 && !limited) {
          throw new SyncFailure('revoked')
        }
        if (status === 404 || status === 410) throw new SyncFailure('missing')
        if (limited) throw new SyncFailure('rate', this.retryAt)
        if (status !== 200 && status !== 304) throw new SyncFailure('network', retry)

        const poll = Number(response.headers.get('x-poll-interval'))
        const notBefore = poll > 0 ? validTime(now + Math.ceil(poll * 1000)) || undefined : undefined
        if (status === 304) {
          if (!cached || !(cached.etag || cached.modified)) throw new SyncFailure('partial')
          stats.unchanged++
          await this.checkCredential(signal)
          const next = response.headers.has('link') ? nextPage(response, url) : cached.next
          return { unchanged: true, validator: { ...cached, next, notBefore }, linkChanged: next !== cached.next }
        }
        const raw = await readBounded(response, stats)
        requestSignal.throwIfAborted()
        await this.checkCredential(signal)
        if (token && raw.includes(token)) throw new SyncFailure('redacted')
        let data: unknown
        try { data = JSON.parse(raw) } catch { throw new SyncFailure('malformed') }
        if (data && typeof data === 'object' && 'errors' in data && data.errors && (!Array.isArray(data.errors) || data.errors.length)) {
          if (Array.isArray(data.errors) && data.errors.some(e => e?.type === 'RATE_LIMITED')) {
            if (!exhausted) defer()
            throw new SyncFailure('rate', this.retryAt)
          }
          if (body && Array.isArray(data.errors) && data.errors.some(e => ['FORBIDDEN', 'NOT_FOUND'].includes(e?.type))) throw new SyncFailure('revoked')
          throw new SyncFailure('partial')
        }
        const etag = response.headers.get('etag')
        const modified = response.headers.get('last-modified')
        const validator: Validator = {
          signature: hash(raw), next: nextPage(response, url), notBefore,
          ...(etag && etag.length <= 256 && !unsafe(etag, token) ? { etag } : {}),
          ...(modified && modified.length <= 64 && Number.isFinite(Date.parse(modified)) && !unsafe(modified, token) ? { modified } : {}),
        }
        return { data, unchanged: false, validator }
      }
      throw new SyncFailure('missing')
    }

    const send = async (url: URL, cached?: Validator, body?: string) => {
      const { requests, bytes, unchanged } = stats
      try {
        return await transfer(url, cached, body)
      } finally {
        this.usage.requests += stats.requests - requests
        this.usage.bytes += stats.bytes - bytes
        this.usage.unchanged += stats.unchanged - unchanged
      }
    }

    return {
      get: async (path: string, cached?: Validator) => {
        if (!/^\/(?:user$|orgs\/|users\/|repos\/|search\/repositories\?)/.test(path)) invalid()
        return send(new URL(this.root + path), cached)
      },
      // Batch membership checks for known stable repository IDs. A single
      // read of the watchlist must not make one round trip per subscription.
      visible: async (ids: string[]) => {
        const endpoint = buildGitHubGraphQLEndpoint(this.host)
        if (!endpoint || !this.private || !ids.length || ids.length > 64) throw new SyncFailure('revoked')
        const response = await send(new URL(endpoint), undefined, JSON.stringify({ query: nodesQuery, variables: { ids } }))
        const parsed = nodeAuthorities.safeParse(response.data)
        if (!parsed.success) throw new SyncFailure('partial')
        const { viewer, nodes } = parsed.data.data
        if (viewer.id !== this.principal) throw new SyncFailure('revoked')
        if (nodes.length !== ids.length) throw new SyncFailure('partial')
        const visible = new Set<string>()
        for (const [i, item] of nodes.entries()) {
          if (!item) continue
          if (item.id !== ids[i]) throw new SyncFailure('partial')
          if (item.isPrivate && repoName(item.nameWithOwner)) visible.add(item.id)
        }
        return visible
      },
      verify: async (repo: string, repoId?: string | null) => {
        if (!this.private || !repoName(repo)) throw new SyncFailure('revoked')
        const endpoint = buildGitHubGraphQLEndpoint(this.host)
        if (!endpoint) throw new SyncFailure('revoked')
        const [owner, name] = repo.split('/')
        const result = await send(new URL(endpoint), undefined, JSON.stringify({ query: authQuery, variables: { owner, repo: name } }))
        const verified = z.object({ data: authority }).safeParse(result.data)
        if (!verified.success) throw new SyncFailure('revoked')
        const { viewer, repository } = verified.data.data
        if (!repository.isPrivate || viewer.id !== this.principal || (repoId && repoId !== repository.id) ||
          !repoName(repository.nameWithOwner)) throw new SyncFailure('revoked')
        return repository
      },
    }
  }
}
