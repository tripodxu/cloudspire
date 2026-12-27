import { z } from 'zod/v4'
import { researchIdSchema, type ResearchModule } from '../../../shared/research.js'
import { isLoopbackHost, resolveTrustedRendererOrigin } from '../../h5AccessPolicy.js'
import { isLocalAccessAuthorized } from '../../localAccessAuth.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import { researchIntent, requireResearchModule, selectResearch, watchResearch } from '../../services/research/selection.js'
import { getActiveServerMode } from '../../services/serverRuntimeMode.js'

const session = z.string().uuid()
const watch = z.strictObject({ module: z.enum(['papers', 'github', 'brainstorm']), revision: researchIdSchema })
const headers = { 'Cache-Control': 'no-store' }

function checkRenderer(req: Request, url: URL, context: ApiRequestContext) {
  const origin = req.headers.get('origin')
  // Some packaged file: requests omit Origin. In both forms the authenticated
  // desktop transport, loopback peer and fetch metadata are still required.
  const packaged = origin === null && req.headers.get('sec-fetch-site') === 'cross-site' &&
    req.headers.get('sec-fetch-dest') === 'empty' && /\bElectron\/\d+\./.test(req.headers.get('user-agent') ?? '')
  if (context.requestKind !== 'local-trusted' || !context.localRenderer || context.remoteBrowser || context.remoteDeviceId ||
      getActiveServerMode() !== 'local' || !isLoopbackHost(url.hostname) || !isLocalAccessAuthorized(req) ||
      req.headers.get('sec-fetch-mode') !== 'cors' || !(packaged || origin === 'file://' ||
        (origin && origin === resolveTrustedRendererOrigin(process.env.CLOUDSPIRE_TRUSTED_RENDERER_ORIGIN)))) {
    throw ApiError.forbidden('Local desktop only')
  }
}

async function readIntent(req: Request) {
  const tooLarge = new ApiError(413, 'Selection too large')
  if (Number(req.headers.get('content-length')) > 2048) throw tooLarge
  if (req.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !req.body) {
    throw ApiError.badRequest('Expected JSON')
  }
  const reader = req.body.getReader()
  const bytes = new Uint8Array(2048)
  let size = 0
  try {
    for (;;) {
      req.signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      if (size + chunk.value.length > bytes.length) {
        await reader.cancel()
        throw tooLarge
      }
      bytes.set(chunk.value, size)
      size += chunk.value.length
    }
  } finally { reader.releaseLock() }
  try {
    return researchIntent.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
  } catch { throw ApiError.badRequest('Invalid selection intent') }
}

async function selection(req: Request, url: URL, parts: string[], legacy: boolean) {
  const id = session.parse(parts[3])
  if (parts.length === 5 && parts[4] === 'watch' && req.method === 'GET') {
    const params = Object.fromEntries(url.searchParams)
    if (Object.keys(params).length !== url.searchParams.size) throw ApiError.badRequest('Duplicate field')
    const scope = watch.parse(legacy && !('module' in params) ? { ...params, module: 'papers' } : params)
    if (legacy && scope.module !== 'papers') throw ApiError.badRequest('Incorrect watch')
    const stream = await watchResearch(id, scope.module, scope.revision, req.signal)
    const type = scope.module === 'papers' ? 'application/octet-stream' : 'application/x-ndjson'
    return new Response(stream, { headers: { ...headers, 'Content-Type': type } })
  }
  if (parts.length !== 4 || url.search || !['GET', 'PATCH'].includes(req.method)) throw ApiError.badRequest('Invalid selection route')
  const input = req.method === 'PATCH' ? await readIntent(req) : undefined
  if (legacy && input && input.module !== 'papers') throw ApiError.badRequest('Expected papers intent')
  if (!isLocalAccessAuthorized(req)) throw ApiError.forbidden('Access ended')
  const view = await selectResearch(req, id, input)
  if (!isLocalAccessAuthorized(req)) throw ApiError.forbidden('Access ended')
  return Response.json(view, { headers })
}

async function route(req: Request, url: URL, parts: string[], context: ApiRequestContext) {
  checkRenderer(req, url, context)
  migrationMaintenance.assertAvailable()
  if (url.pathname !== '/' + parts.join('/')) throw ApiError.notFound('Unknown research route')
  const resource = parts[2]
  if (resource === 'selection') return selection(req, url, parts, false)
  if (resource === 'papers' && parts[3] === 'selection') {
    return selection(req, url, ['api', 'research', ...parts.slice(3)], true)
  }

  const module: ResearchModule | undefined = resource === 'context' ? 'memory' :
    resource === 'papers' || resource === 'github' || resource === 'insights' || resource === 'brainstorm' ? resource : undefined
  if (!module) throw ApiError.notFound('Unknown research route')
  const id = session.parse(resource === 'context' || (resource === 'insights' && parts[3] !== 'stats')
    ? parts[3] : url.searchParams.get('sessionId'))
  const grant = await requireResearchModule(id, module)
  const signal = AbortSignal.any([req.signal, grant])
  signal.throwIfAborted()
  const scoped = new Request(req, { signal })
  let response: Response
  switch (resource) {
    case 'context':
      response = await (await import('./context.js')).handleContextApi(scoped, url, parts)
      break
    case 'insights':
      response = await (await import('./insights.js')).handleInsights(scoped, url, parts, context)
      break
    case 'papers':
      response = await (await import('./papers.js')).handlePapersApi(scoped, url, parts, context)
      break
    case 'github':
      response = await (await import('./github.js')).handleGitHubApi(scoped, url, parts, context)
      break
    case 'brainstorm':
      response = await (await import('./brainstorm.js')).handleBrainstormApi(scoped, url, parts, context)
      break
    default: throw ApiError.notFound('Unknown research route')
  }
  if (grant.aborted || !isLocalAccessAuthorized(req)) {
    await response.body?.cancel().catch(() => {})
    throw ApiError.forbidden('Access ended')
  }
  return response
}

export async function handleResearchApi(req: Request, url: URL, parts: string[], context: ApiRequestContext) {
  try {
    return await migrationMaintenance.track(route(req, url, parts, context))
  } catch (error) {
    if (req.signal.aborted) return new Response(null, { status: 499, headers })
    const failure = error instanceof ApiError ? error : error instanceof z.ZodError
      ? ApiError.badRequest('Invalid research request') : new ApiError(503, 'Research unavailable', 'RESEARCH_UNAVAILABLE')
    const response = errorResponse(failure)
    response.headers.set('Cache-Control', 'no-store')
    return response
  }
}
