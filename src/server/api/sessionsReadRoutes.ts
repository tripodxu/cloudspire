import { existsSync } from 'node:fs'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { isPetAccessAuthorized } from '../localAccessAuth.js'
import { migrationMaintenance } from '../migrationMaintenance.js'
import { PET_SESSION_LIMIT } from '../petAccessPolicy.js'
import { isCronSchedulerImported, isSessionRuntimeLoaded } from '../runtimeLoadState.js'
import { localIndexCoordinator } from '../services/localIndex/coordinator.js'
import { powerActivityClock } from '../services/powerActivityClock.js'
import { hasPowerActivityLeases } from '../services/powerActivityLease.js'
import { sessionService } from '../services/sessionService.js'
import { getTeamsDir } from '../../utils/envUtils.js'

function parseArchivedFilter(url: URL): boolean {
  const value = url.searchParams.get('archived')
  if (value !== null && value !== 'true' && value !== 'false') {
    throw ApiError.badRequest('Invalid archived parameter')
  }
  return value === 'true'
}

/**
 * Lightweight boot-path read handlers for `/api/sessions` collection routes.
 * Returns `null` for any route that needs the full `api/sessions.ts` module.
 */
export async function tryHandleSessionsReadFastPath(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response | null> {
  const sessionId = segments[2]

  try {
    if (!sessionId && req.method === 'GET') {
      const archived = parseArchivedFilter(url)
      const project = url.searchParams.get('project') || undefined
      const view = url.searchParams.get('view')
      const requestedLimit = parseInt(url.searchParams.get('limit') || '20', 10)
      const offset = parseInt(url.searchParams.get('offset') || '0', 10)

      if (isNaN(requestedLimit) || requestedLimit < 0) {
        throw ApiError.badRequest('Invalid limit parameter')
      }
      if (isNaN(offset) || offset < 0) {
        throw ApiError.badRequest('Invalid offset parameter')
      }

      const petAccess = isPetAccessAuthorized(req)
      if (!petAccess && view !== null) {
        if (view !== 'sidebar') throw ApiError.badRequest('Invalid session list view')
        const rawPerProjectLimit = url.searchParams.get('perProjectLimit') ?? '6'
        if (!/^\d+$/.test(rawPerProjectLimit)) {
          throw ApiError.badRequest('Invalid perProjectLimit parameter')
        }
        const perProjectLimit = Number(rawPerProjectLimit)
        if (!Number.isSafeInteger(perProjectLimit) || perProjectLimit <= 0) {
          throw ApiError.badRequest('Invalid perProjectLimit parameter')
        }
        const liveSessionIds = isSessionRuntimeLoaded()
          ? new Set((await import('../ws/handler.js')).listLiveSessionActivity().map((entry) => entry.id))
          : new Set<string>()
        return Response.json({
          ...await sessionService.listProjectPreviews(perProjectLimit, {
            ...(liveSessionIds.size > 0 ? { alwaysIncludeIds: liveSessionIds } : {}),
          }),
          ...(liveSessionIds.size > 0 ? { liveSessionIds: [...liveSessionIds] } : {}),
          archivedSessionIds: sessionService.listArchivedSessionIds(),
          pinnedSessionIds: sessionService.listPinnedSessionIds(),
          index: localIndexCoordinator.getPublicStatus(),
        })
      }

      const limit = petAccess ? Math.min(requestedLimit, PET_SESSION_LIMIT) : requestedLimit
      const result = await sessionService.listSessions({
        ...(petAccess ? {} : { project }),
        limit,
        offset: petAccess ? 0 : offset,
        archived: petAccess ? false : archived,
      })
      if (petAccess) {
        return Response.json({
          sessions: result.sessions.map((session) => ({
            id: session.id,
            title: session.title,
            createdAt: session.createdAt,
            modifiedAt: session.modifiedAt,
            messageCount: session.messageCount,
            projectPath: '',
            workDir: null,
            workDirExists: false,
          })),
          total: result.sessions.length,
        })
      }
      return Response.json({
        ...result,
        index: localIndexCoordinator.getPublicStatus(),
      })
    }

    if (sessionId === 'live-status' && req.method === 'GET' && !isSessionRuntimeLoaded()) {
      return Response.json({ sessions: [] })
    }

    if (
      sessionId === 'power-activity' &&
      req.method === 'GET' &&
      !isSessionRuntimeLoaded() &&
      !isCronSchedulerImported() &&
      !existsSync(getTeamsDir())
    ) {
      const before = powerActivityClock.read(false).revision
      const busy = migrationMaintenance.isActive || hasPowerActivityLeases()
      const snapshot = powerActivityClock.read(busy)
      if (snapshot.revision !== before) snapshot.busy = true
      return Response.json(snapshot, { headers: { 'Cache-Control': 'no-store' } })
    }

    if (sessionId === 'project-history' && req.method === 'GET') {
      const limit = url.searchParams.get('limit')
      if (limit !== null && !/^\d+$/.test(limit)) throw ApiError.badRequest('Invalid limit parameter')
      return Response.json(await sessionService.listProjectHistory({
        projectRoot: url.searchParams.get('projectRoot') ?? '',
        archived: parseArchivedFilter(url),
        ...(limit !== null ? { limit: Number(limit) } : {}),
        ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor')! } : {}),
        ...(url.searchParams.has('beforeModifiedAt') ? { beforeModifiedAt: url.searchParams.get('beforeModifiedAt')! } : {}),
        ...(url.searchParams.has('beforeId') ? { beforeId: url.searchParams.get('beforeId')! } : {}),
      }))
    }

    if (sessionId === 'recent-history' && req.method === 'GET') {
      const limit = url.searchParams.get('limit')
      if (limit !== null && !/^\d+$/.test(limit)) throw ApiError.badRequest('Invalid limit parameter')
      return Response.json(await sessionService.listRecentHistory({
        archived: parseArchivedFilter(url),
        ...(limit !== null ? { limit: Number(limit) } : {}),
        ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor')! } : {}),
        ...(url.searchParams.has('beforeModifiedAt') ? { beforeModifiedAt: url.searchParams.get('beforeModifiedAt')! } : {}),
        ...(url.searchParams.has('beforeId') ? { beforeId: url.searchParams.get('beforeId')! } : {}),
      }))
    }

    if (sessionId === 'prompt-history' && segments.length === 3) {
      if (req.method === 'GET') {
        const limit = url.searchParams.get('limit')
        if (limit !== null && !/^\d+$/.test(limit)) throw ApiError.badRequest('Invalid limit parameter')
        const sessionOnlyParam = url.searchParams.get('sessionOnly')
        const { listPromptHistory } = await import('../services/promptHistoryService.js')
        const entries = await listPromptHistory({
          project: url.searchParams.get('project') ?? undefined,
          projectRoot: url.searchParams.get('projectRoot') ?? undefined,
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          ...(limit !== null ? { limit: Number(limit) } : {}),
          sessionOnly: sessionOnlyParam === '1' || sessionOnlyParam === 'true',
        })
        return Response.json({ entries }, { headers: { 'Cache-Control': 'no-store' } })
      }
      if (req.method === 'POST') {
        let body: unknown
        try { body = await req.json() } catch { throw ApiError.badRequest('Invalid JSON body') }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw ApiError.badRequest('Object body is required')
        }
        const { display, project, sessionId: entrySessionId } = body as Record<string, unknown>
        if (typeof display !== 'string' || display.trim().length === 0) {
          throw ApiError.badRequest('Non-empty display string is required')
        }
        if (project !== undefined && typeof project !== 'string') {
          throw ApiError.badRequest('project must be a string when provided')
        }
        if (entrySessionId !== undefined && typeof entrySessionId !== 'string') {
          throw ApiError.badRequest('sessionId must be a string when provided')
        }
        const { appendPromptHistory } = await import('../services/promptHistoryService.js')
        await appendPromptHistory({ display, project, sessionId: entrySessionId })
        return Response.json({ ok: true })
      }
    }

    return null
  } catch (error) {
    return errorResponse(error)
  }
}
