import { z } from 'zod/v4'
import { groupOffset } from '../../../services/research/context/protocol.js'
import { researchContextCommandSchema, researchIdSchema } from '../../../shared/research.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import { contextHost } from '../../services/research/context/desktop.js'
import { authorization, selectionIntent } from '../../services/research/context/host.js'

const pagination = z.strictObject({
  groupOffset: z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(groupOffset).optional(),
  after: z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.int().nonnegative()).default(0),
  limit: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.int().max(100)).default(50),
})

async function body(req: Request) {
  if (!req.body || !req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw ApiError.badRequest('JSON required')
  }
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.byteLength
    if (bytes > 65_536) {
      await reader.cancel()
      throw new ApiError(413, 'Request too large', 'CONTEXT_TOO_LARGE')
    }
    chunks.push(chunk.value)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }
  catch { throw ApiError.badRequest('Invalid JSON') }
}

export async function handleContextApi(req: Request, url: URL, segments: string[], service = contextHost) {
  try {
    const [, , resource, sessionId, operation, previewId] = segments
    if (!sessionId || !z.string().uuid().safeParse(sessionId)) throw ApiError.badRequest('Invalid session')
    const signal = req.signal
    const json = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'no-store' } })
    if (resource === 'selection' && segments.length === 4) {
      if (req.method === 'GET') return json(await service.read(sessionId))
      if (req.method === 'PATCH') return json(await service.change(sessionId, selectionIntent.parse(await body(req)), signal))
    }
    if (resource === 'context' && segments.length === 5) {
      if (operation === 'authorize' && req.method === 'POST') {
        return json(await service.change(sessionId, authorization.parse(await body(req)), signal))
      }
      if (operation === 'state' && req.method === 'GET') {
        const page = pagination.parse(Object.fromEntries(url.searchParams))
        if (url.searchParams.size !== Object.keys(Object.fromEntries(url.searchParams)).length) {
          throw ApiError.badRequest('Duplicate pagination field')
        }
        return json(await service.request(sessionId, 'state', page, signal))
      }
      if (operation === 'commands' && req.method === 'POST') {
        const command = researchContextCommandSchema.parse(await body(req))
        if (command.sessionId !== sessionId) throw ApiError.badRequest('Session mismatch')
        return json(await service.request(sessionId, 'command', command, signal))
      }
    }
    if (resource === 'context' && operation === 'previews' && segments.length === 6 && req.method === 'GET') {
      return json(await service.request(sessionId, 'preview', researchIdSchema.parse(previewId), signal))
    }
    throw ApiError.notFound('Unknown context operation')
  } catch (error) {
    if (req.signal.aborted) return new Response(null, { status: 499 })
    if (error instanceof z.ZodError) return errorResponse(ApiError.badRequest('Invalid context request'))
    return errorResponse(error instanceof ApiError ? error : new ApiError(503, 'Context unavailable', 'CONTEXT_UNAVAILABLE'))
  }
}
