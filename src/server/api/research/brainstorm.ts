import { z } from 'zod/v4'
import { researchIdSchema as id } from '../../../shared/research.js'
import { newTree, treeCommand } from '../../../shared/researchTree.js'
import { treeTranslation } from '../../../shared/researchTreeLanguage.js'
import { isLoopbackHost, resolveTrustedRendererOrigin } from '../../h5AccessPolicy.js'
import { isLocalAccessAuthorized } from '../../localAccessAuth.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import {
  binding, resumeInput, reviewInput, runInput, selectInput, stopInput, verifyInput,
} from '../../services/research/brainstorm/contracts.js'
import { brainstormHost, type BrainstormHost } from '../../services/research/brainstorm/host.js'
import { getActiveServerMode } from '../../services/serverRuntimeMode.js'

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const maxBody = 1024 * 1024

function invalid(): never {
  throw ApiError.badRequest('Invalid research request')
}

function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input)
  if (!result.success) invalid()
  return result.data
}

async function body(req: Request) {
  if (!req.body || req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') invalid()
  const large = new ApiError(413, 'Narrow the selection', 'TOO_LARGE')
  if (Number(req.headers.get('content-length')) > maxBody) throw large
  let bytes = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of req.body) {
    req.signal.throwIfAborted()
    if ((bytes += chunk.byteLength) > maxBody) throw large
    chunks.push(chunk)
  }
  try { return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown }
  catch { return invalid() }
}

function renderer(req: Request, context: ApiRequestContext) {
  const origin = req.headers.get('origin')
  const packaged = origin === null && req.headers.get('sec-fetch-mode') === 'cors' &&
    req.headers.get('sec-fetch-site') === 'cross-site' && req.headers.get('sec-fetch-dest') === 'empty' &&
    /\bElectron\/\d+\./.test(req.headers.get('user-agent') ?? '')
  const current = () => isLocalAccessAuthorized(req) && getActiveServerMode() === 'local' &&
    (packaged || origin === 'file://' ||
      (!!origin && origin === resolveTrustedRendererOrigin(process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN)))
  if (context.requestKind !== 'local-trusted' || context.remoteBrowser || context.remoteDeviceId ||
    !isLoopbackHost(new URL(req.url).hostname) || !current()) throw ApiError.forbidden('Local desktop only')
  return current
}

async function route(req: Request, url: URL, segments: string[], context: ApiRequestContext, host: BrainstormHost) {
  const authorized = renderer(req, context)
  migrationMaintenance.assertAvailable()
  const { method, signal } = req
  signal.throwIfAborted()
  const [, , section, action, run, command] = segments
  const query = Object.fromEntries(url.searchParams)
  if (Object.keys(query).length !== url.searchParams.size) invalid()
  function reply(value: unknown, status = 200) {
    signal.throwIfAborted()
    if (!authorized()) throw ApiError.forbidden('Access ended')
    return Response.json(value, { headers, status })
  }
  if (section === 'selection') {
    const sessionId = parse(id, action)
    if (segments.length === 5 && run === 'watch' && method === 'GET') {
      const key = parse(binding, { ...query, sessionId })
      if (url.searchParams.size !== 1) invalid()
      return new Response(host.watch(key, signal), { headers: { ...headers, 'Content-Type': 'application/x-ndjson' } })
    }
    if (segments.length !== 4 || url.search) invalid()
    if (method === 'GET') return reply(host.state(sessionId))
    if (method === 'PATCH') return reply(await host.select(sessionId, parse(selectInput, await body(req)), authorized, signal))
    invalid()
  }
  if (section !== 'brainstorm' || action !== 'runs' && action !== 'trees' || segments.length > 6) throw ApiError.notFound('Unknown route')
  const key = parse(binding, query)
  const input = method === 'POST' ? await body(req) : undefined
  const api = await host.open(key, signal)
  if (action === 'trees') {
    if (method === 'POST' && command === 'translate') {
      return reply(await api.trees().translate(parse(id, run), parse(treeTranslation, input)))
    }
    if (segments.length > 5) invalid()
    const trees = api.trees()
    if (method === 'GET') return reply(run ? await trees.get(parse(id, run)) : trees.list())
    if (method !== 'POST') invalid()
    if (!run) return reply(await trees.create(parse(newTree, input)), 201)
    return reply(await trees.update(parse(id, run), parse(treeCommand, input)))
  }
  if (method === 'POST' && !run) return reply(await api.create(parse(runInput, input)), 202)
  const runId = parse(id, run)
  if (method === 'GET' && !command) return reply(await api.get(runId))
  if (method !== 'POST') invalid()
  switch (command) {
    case 'stop': return reply(await api.stop(runId, parse(stopInput, input).requestId))
    case 'resume': return reply(await api.resume(runId, parse(resumeInput, input)), 202)
    case 'review': return reply(await api.review(runId, parse(reviewInput, input)))
    case 'verify': return reply(await api.verify(runId, parse(verifyInput, input).digest))
    default: invalid()
  }
}

export async function handleBrainstormApi(
  req: Request, url: URL, segments: string[], context: ApiRequestContext, host: BrainstormHost = brainstormHost,
) {
  try {
    return await migrationMaintenance.track(route(req, url, segments, context, host))
  } catch (error) {
    // Never send source text, model payloads, provider diagnostics or paths to the general error logger.
    const status = req.signal.aborted ? 499 : error instanceof ApiError ? error.statusCode : 503
    const response = errorResponse(new ApiError(status, 'Research request unavailable', 'RESEARCH_UNAVAILABLE'))
    response.headers.set('Cache-Control', headers['Cache-Control'])
    return response
  }
}
