import { z } from 'zod/v4'
import { researchIdSchema as id, researchQuerySchema } from '../../../shared/research.js'
import { githubEvidenceRefSchema, githubToolInputSchema } from '../../../tools/GitHubIntelligenceTool/schema.js'
import { isLoopbackHost, resolveTrustedRendererOrigin } from '../../h5AccessPolicy.js'
import { isLocalAccessAuthorized, LOCAL_ACCESS_TOKEN_ENV } from '../../localAccessAuth.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import { getActiveServerMode } from '../../services/serverRuntimeMode.js'
import { reviewLimits } from '../../services/research/github/budget.js'
import {
  changeSchema, cleanInput, hash, invalid, parse, preferenceSchema, SyncFailure, unavailable,
} from '../../services/research/github/domain.js'
import { githubHost, type GitHubHost } from '../../services/research/github/host.js'
import {
  brief, comparison, details, feed, recommendations, resolve, search,
} from '../../services/research/github/operations.js'

const intent = z.strictObject({ requestId: id, expectedRevision: id, module: z.literal('github'), value: z.boolean() })
const access = z.strictObject({ requestId: id, host: z.string().min(1).max(253), mode: z.enum(['offline', 'public', 'private']) })
const binding = z.strictObject({ sessionId: id, revision: id, epoch: id })
const sources = z.array(id).min(1).max(64)
const sub = { subscriptionId: id }
const offset = z.int().min(0).max(100_000).default(0)
const filter = z.strictObject({
  subscriptionId: id.optional(), limit: z.int().min(1).max(100).optional(), offset,
  since: z.int().nonnegative().optional(), query: cleanInput.optional(),
  kind: z.enum(['repository', 'release', 'tag', 'issue', 'pr', 'commit', 'file', 'comparison']).optional(),
})
const agent = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'), sourceIds: sources, confirmModel: z.literal(true), privateConsent: z.boolean(), limits: reviewLimits,
  }),
  z.strictObject({ action: z.literal('close'), expectedSessionId: id.optional() }),
])
const tool = z.strictObject({ requestId: id, input: githubToolInputSchema })
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const limit = 32 * 1024

export async function githubBody(req: Request): Promise<unknown> {
  if (req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json' || !req.body) invalid()
  const tooLarge = () => new ApiError(413, 'Input too large', 'TOO_LARGE')
  if (Number(req.headers.get('content-length')) > limit) throw tooLarge()
  const parts: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of req.body) {
    req.signal.throwIfAborted()
    bytes += chunk.byteLength
    if (bytes > limit) throw tooLarge()
    parts.push(chunk)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))) }
  catch { return invalid() }
}

function reply(data: unknown, status = 200, maxBytes = 1024 * 1024) {
  const text = JSON.stringify(data)
  if (Buffer.byteLength(text) > maxBytes) throw new ApiError(413, 'Narrow the selection', 'TOO_LARGE')
  return new Response(text, { status, headers: { ...headers, 'Content-Type': 'application/json' } })
}

function failure(error: unknown) {
  // No response bodies, repository text, filesystem paths or credential diagnostics
  // go through the server's unexpected-error logger.
  if (error instanceof SyncFailure && (error.gap === 'rate' || error.gap === 'network')) {
    const limited = error.gap === 'rate'
    return reply({
      error: limited ? 'RATE_LIMIT' : 'GITHUB_NETWORK', message: 'Retry later',
      ...(error.retryAt > 0 ? { retryAt: error.retryAt } : {}),
    }, limited ? 429 : 503)
  }
  const safe = error instanceof ApiError ? new ApiError(error.statusCode, 'GitHub request unavailable', error.code)
    : error instanceof SyncFailure && error.gap === 'missing' ? new ApiError(503, 'Source unavailable', 'GITHUB_MISSING')
    : error instanceof SyncFailure && error.gap === 'revoked' ? new ApiError(503, 'Access denied', 'GITHUB_DENIED')
    : error instanceof Error && error.name === 'AbortError' ? new ApiError(499, 'Cancelled', 'CANCELLED')
    : new ApiError(503, 'GitHub unavailable', 'UNAVAILABLE')
  const response = errorResponse(safe)
  response.headers.set('Cache-Control', headers['Cache-Control'])
  return response
}

function rendererAuthorization(req: Request, context: ApiRequestContext) {
  const origin = req.headers.get('origin')
  // In packaged Electron on Windows file: fetches can omit Origin entirely.
  // Fetch metadata identifies this transport only. The local process credential
  // and trusted server context are still mandatory for every operation.
  const packaged = origin === null && req.headers.get('sec-fetch-mode') === 'cors' &&
    req.headers.get('sec-fetch-site') === 'cross-site' && req.headers.get('sec-fetch-dest') === 'empty' &&
    /\bElectron\/\d+\./.test(req.headers.get('user-agent') ?? '')
  const trusted = () => packaged || origin === 'file://' ||
    (!!origin && origin === resolveTrustedRendererOrigin(process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN))
  if (context.requestKind !== 'local-trusted' || context.remoteBrowser || context.remoteDeviceId ||
    getActiveServerMode() !== 'local' || !isLocalAccessAuthorized(req) ||
    !isLoopbackHost(new URL(req.url).hostname) || !trusted()) throw ApiError.forbidden('Local desktop only')
  const current = () => hash(process.env[LOCAL_ACCESS_TOKEN_ENV])
  const expected = current()
  return () => current() === expected && getActiveServerMode() === 'local' && trusted()
}

async function route(req: Request, url: URL, segments: string[], context: ApiRequestContext, host: GitHubHost) {
  const authorized = rendererAuthorization(req, context)
  const { method, signal } = req
  signal.throwIfAborted()
  const [, , section, action, part] = segments
  if (segments.length > 5 || !action) unavailable()
  const query = Object.fromEntries(url.searchParams)
  if (Object.keys(query).length !== url.searchParams.size) invalid()
  if (section === 'selection') {
    const sessionId = parse(id, action)
    if (part === 'watch' && method === 'GET') {
      const { revision } = parse(z.strictObject({ revision: id }), query)
      return new Response(host.watch(sessionId, revision, signal), {
        headers: { ...headers, 'Content-Type': 'application/x-ndjson' },
      })
    }
    if (part || url.search) invalid()
    if (method === 'GET') return reply(host.state(sessionId))
    if (method === 'PATCH') return reply(await host.select(sessionId, parse(intent, await githubBody(req)), authorized, signal))
    invalid()
  }
  if (section !== 'github' || !['POST', 'GET'].includes(method)) unavailable()
  const { subscriptionId, ...keys } = query
  if (subscriptionId !== undefined && !(method === 'GET' && action === 'events')) invalid()
  const scope = parse(binding, keys)
  const data = method === 'POST' ? await githubBody(req) : undefined
  if (!authorized()) unavailable()
  const session = host.session(scope)
  if (action === 'jobs' && part && method === 'GET') return reply(session.job(parse(id, part)))
  if (part) unavailable()
  if (method === 'GET' && action === 'subscriptions') {
    return reply(await session.subscriptions(signal))
  }
  if (action === 'events') {
    const input = parse(filter, method === 'POST' ? data : { subscriptionId })
    return reply(await session.view(signal, input.subscriptionId ? [input.subscriptionId] : undefined, view => feed(view, input)))
  }
  if (method !== 'POST') unavailable()
  switch (action) {
    case 'access': {
      const input = parse(access, data)
      return reply(await session.once(input.requestId, input, () => session.connect(input.host, input.mode, signal)))
    }
    case 'preferences': {
      const input = parse(z.strictObject({ requestId: id, preferences: preferenceSchema }), data)
      await session.once(input.requestId, input, () => session.configure(input.preferences))
      session.check(scope.epoch)
      return reply(session.state())
    }
    case 'subscriptions': {
      const input = parse(z.strictObject({ requestId: id, change: changeSchema }), data)
      return reply(await session.once(input.requestId, input, () => session.change(signal, input.requestId, input.change)))
    }
    case 'sync': {
      const input = parse(z.strictObject({ requestId: id, subscriptionId: id.optional() }), data)
      return reply(session.start(input.subscriptionId, input.requestId), 202)
    }
    case 'cancel': {
      const input = parse(z.strictObject({ jobId: id }), data)
      session.cancel(input.jobId)
      return reply(session.job(input.jobId))
    }
    case 'history': {
      const input = parse(z.strictObject({
        ...sub, generation: z.int().nonnegative(), page: z.int().min(1).max(2501), online: z.boolean(),
        head: z.string().regex(/^[a-f0-9]{40,64}$/).optional(),
      }), data)
      return reply(await session.history(signal, input))
    }
    case 'detail': {
      const input = parse(z.strictObject({ ...sub, offset }), data)
      return reply(await session.view(signal, [input.subscriptionId], view => details(view, input.offset)))
    }
    case 'compare': {
      const input = parse(z.strictObject({ ...sub, left: id, right: id }), data)
      return reply(await session.view(signal, [input.subscriptionId], view => comparison(view, input.left, input.right)))
    }
    case 'brief': {
      const input = parse(z.strictObject({ ...sub, period: z.string().regex(/^\d{4}-\d{2}-\d{2}(?:\/7)?$/), offset }), data)
      return reply(await session.view(signal, [input.subscriptionId], view => brief(view, input.period, input.offset)))
    }
    case 'recommend': {
      const input = parse(z.strictObject({ sourceIds: sources, query: cleanInput.optional(), paper: cleanInput.optional() }), data)
      return reply(await session.view(signal, input.sourceIds, view => recommendations(view, input.query ?? '', input.paper)))
    }
    case 'ack': {
      const input = parse(z.strictObject({ ids: sources }), data)
      await session.acknowledge(signal, input.ids)
      return reply({ accepted: true })
    }
    case 'search': {
      const input = parse(researchQuerySchema, data)
      return reply(await session.view(signal, input.sourceIds, view => search(view, input)))
    }
    case 'resolve': {
      const { ref } = parse(z.strictObject({ ref: githubEvidenceRefSchema }), data)
      return reply(await session.view(signal, [ref.sourceId], view => resolve(view, ref)))
    }
    case 'agent': {
      const input = parse(agent, data)
      if (input.action === 'open') return reply(await host.openAgent(scope, input.sourceIds, input.privateConsent, input.limits, signal))
      if (input.expectedSessionId && session.agent?.sessionId !== input.expectedSessionId) unavailable()
      host.stopAgent(scope)
      return reply({ closed: true })
    }
    default: return unavailable()
  }
}

export function handleGitHubApi(
  req: Request, url: URL, segments: string[], context: ApiRequestContext, host = githubHost,
): Promise<Response> {
  return migrationMaintenance.track(route(req, url, segments, context, host)).catch(failure)
}

// The SDK route is dispatched only after server-side caller authentication.
// The tool must also have an exact, unspent permission response for this turn.
export async function handleGitHubToolApi(req: Request, caller: string, host = githubHost): Promise<Response> {
  try {
    if (req.method !== 'POST' || new URL(req.url).search) unavailable()
    const { requestId, input } = parse(tool, await githubBody(req))
    const result = await migrationMaintenance.track(host.tool(caller, requestId, input, req.signal))
    return reply(result, 200, 128 * 1024)
  } catch (error) { return failure(error) }
}
