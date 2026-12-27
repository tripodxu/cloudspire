import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { researchIdSchema } from '../../../shared/research.js'
import { isLocalAccessAuthorized } from '../../localAccessAuth.js'
import { ApiError, errorResponse } from '../../middleware/errorHandler.js'
import type { ApiRequestContext } from '../../remoteBrowserPolicy.js'
import { withInsights } from '../../services/research/insights/access.js'
import { agentSource, readAgents } from '../../services/research/insights/agents.js'
import { readStats } from '../../services/research/insights/stats.js'
import { readEvents, readSnapshot } from '../../services/research/insights/timeline.js'
import { agentPageSchema, eventPageSchema, snapshotSchema, statsSchema } from '../../services/research/insights/wire.js'

const events = z.strictObject({
  revision: researchIdSchema,
  view: z.enum(['timeline', 'trace', 'agents', 'snapshot']).default('timeline'),
  cursor: z.string().max(2048).regex(/^[\w-]+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  agentId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
})
const stats = z.strictObject({
  sessionId: researchIdSchema, revision: researchIdSchema,
  scope: z.literal('recent'), timeZone: z.string().min(1).max(80),
})

function reply(data: unknown) {
  return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
}

export async function handleInsights(req: Request, url: URL, parts: string[], context: ApiRequestContext) {
  try {
    // Keep the renderer boundary in sync with the context host. Fetch
    // metadata narrows the caller class and never replaces the credential.
    if (context.requestKind !== 'local-trusted' || context.remoteBrowser || !context.localRenderer ||
        req.headers.get('sec-fetch-mode') !== 'cors' || !isLocalAccessAuthorized(req)) {
      throw ApiError.forbidden('Desktop only')
    }
    const params = Object.fromEntries(url.searchParams)
    if (Object.keys(params).length !== url.searchParams.size) throw ApiError.badRequest('Duplicate parameter')
    const id = parts[3]
    if (!id || !researchIdSchema.safeParse(id).success) throw ApiError.badRequest('Invalid identifier')
    if (parts[2] === 'insights' && req.method === 'GET') {
      if (parts.length === 4 && id === 'stats') {
        const parsed = stats.safeParse(params)
        if (!parsed.success) throw ApiError.badRequest('Invalid statistics scope')
        const { sessionId, revision, timeZone } = parsed.data
        return reply(await withInsights(req, sessionId, revision, async read => statsSchema.parse(await readStats(read, timeZone))))
      }
      if (parts.length === 5 && parts[4] === 'events') {
        const parsed = events.safeParse(params)
        if (!parsed.success) throw ApiError.badRequest('Invalid page')
        const { revision, view, agentId, cursor, limit } = parsed.data
        if ((agentId && view !== 'timeline' && view !== 'snapshot') || (cursor && (view === 'agents' || view === 'snapshot'))) {
          throw ApiError.badRequest('Invalid page')
        }
        return reply(await withInsights(req, id, revision, async (read, pages) => {
          if (view === 'agents') return agentPageSchema.parse(await readAgents(read))
          const scope = JSON.stringify([view, agentId, limit])
          const next = cursor && pages.get(cursor)
          if (cursor && (!next || next.view !== scope)) throw ApiError.conflict('Reload page')
          const source = agentId ? await agentSource(read, agentId, view === 'snapshot') : read
          if (view === 'snapshot') return snapshotSchema.parse(await readSnapshot(source, agentId))
          const page = await readEvents(source, {
            cursor: next ? next.cursor : undefined, sourceRevision: next ? next.sourceRevision : undefined,
            limit, agentId, trace: view === 'trace',
          })
          // The underlying file cursor contains a snapshot and byte offsets.
          // Never expose it or accept one from a different grant or view.
          if (page.cursor) {
            const token = randomUUID()
            if (pages.size >= 64) pages.delete(pages.keys().next().value!)
            pages.set(token, { view: scope, cursor: page.cursor, sourceRevision: page.sourceRevision })
            page.cursor = token
          }
          return eventPageSchema.parse(page)
        }))
      }
    }
    throw ApiError.notFound('Unknown insights route')
  } catch (error) {
    if (error instanceof ApiError || (error instanceof Error && error.name === 'AbortError')) return errorResponse(error)
    // File names, private fragments and schema inputs must not enter diagnostics.
    return errorResponse(new ApiError(503, 'Insights unavailable', 'INSIGHTS_UNAVAILABLE'))
  }
}
