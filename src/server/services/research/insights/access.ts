import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod/v4'
import { isResearchEnabled, researchIdSchema, resolveResearchSelection } from '../../../../shared/research.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { readSessionArchives } from '../../../../utils/sessionArchiveStore.js'
import { isLocalAccessAuthorized } from '../../../localAccessAuth.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { readProjectIdentity } from '../../projectIdentity.js'
import { sessionService } from '../../sessionService.js'
import { stableKey } from './accounting.js'
import type { SessionRead } from './timeline.js'

export const intentSchema = z.strictObject({
  module: z.literal('insights'), value: z.boolean(),
  expectedRevision: researchIdSchema, requestId: researchIdSchema,
})
type Intent = z.infer<typeof intentSchema>
type Continuations = Map<string, { view: string; cursor: string; sourceRevision?: string }>
type Control = {
  pages: Continuations
  revision: string
  scope: string
  enabled: boolean
  controller: AbortController
  lastIntent?: Intent
}

// Keep page cursors and cancellation tied to this module's grant. Changing
// another module must not revoke active readers or authorize old cursors.
const controls = new Map<string, Control>()
const MAX_SELECTIONS = 128
const unavailable = () => ApiError.notFound('Session unavailable')

export async function checkedFile(expected: string, projects = join(resolve(getClaudeConfigHomeDir()), 'projects')) {
  const root = await realpath(projects)
  const suffix = expected.slice(projects.length + 1)
  if (!expected.startsWith(projects + sep) || resolve(projects, suffix) !== expected ||
      await realpath(expected) !== join(root, suffix)) throw unavailable()
  const info = await stat(expected, { bigint: true })
  if (!info.isFile()) throw unavailable()
  return info
}

// Include change time as well as the fields of a history cursor. An
// equal-length replacement can preserve a user-supplied modification time.
export function sourceStamp(info: BigIntStats) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

export function sessionPath(projectDir: string, sessionId: string) {
  if (basename(projectDir) !== projectDir || !projectDir || projectDir === '.' || projectDir === '..' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(sessionId)) throw unavailable()
  return join(resolve(getClaudeConfigHomeDir()), 'projects', projectDir, sessionId + '.jsonl')
}

export async function agentPath(read: SessionRead, id: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw unavailable()
  const file = join(dirname(read.path), read.sessionId, 'subagents', 'agent-' + id + '.jsonl')
  await checkedFile(file)
  return file
}

function authorized(req: Request) {
  req.signal.throwIfAborted()
  if (!isLocalAccessAuthorized(req)) throw ApiError.forbidden('Local access required')
}

async function resolveSession(req: Request, sessionId: string) {
  authorized(req)
  const config = resolve(getClaudeConfigHomeDir())
  const found = await sessionService.findSessionFile(sessionId)
  if (!found || readSessionArchives(config).ids.has(sessionId)) throw unavailable()
  const path = sessionPath(found.projectDir, sessionId)
  if (path !== resolve(found.filePath)) throw unavailable()
  const info = await checkedFile(path)
  authorized(req)
  return { path, scope: stableKey(
    path, String(info.dev), String(info.ino), readProjectIdentity(config).revision, req.headers.get('authorization'),
  ) }
}

export function revokeInsights(sessionId?: string) {
  if (sessionId === undefined) {
    for (const id of controls.keys()) revokeInsights(id)
    return
  }
  const saved = controls.get(sessionId)
  if (!saved) return
  controls.delete(sessionId)
  saved.controller.abort()
  saved.pages.clear()
}

function save(id: string, control: Control) {
  revokeInsights(id)
  if (controls.size >= MAX_SELECTIONS) revokeInsights(controls.keys().next().value!)
  controls.set(id, control)
}

// A parked desktop tab keeps its choice but none of its readers, continuation
// cursors or replay receipts. The next read still has to match the saved scope.
export function suspendInsights(id: string) {
  const saved = controls.get(id)
  if (!saved?.enabled) return revokeInsights(id)
  save(id, { scope: saved.scope, pages: new Map(), revision: randomUUID(), enabled: true, controller: new AbortController() })
}

export async function selectInsights(req: Request, sessionId: string, intent?: Intent) {
  const { scope } = await resolveSession(req, sessionId)
  authorized(req)
  let saved = controls.get(sessionId)
  if (!saved || saved.scope !== scope) {
    saved = { scope, pages: new Map(), revision: randomUUID(), enabled: false, controller: new AbortController() }
    save(sessionId, saved)
  }
  if (intent) {
    if (intent.requestId === saved.lastIntent?.requestId) {
      if (intent.expectedRevision !== saved.lastIntent.expectedRevision || intent.value !== saved.lastIntent.value) {
        throw ApiError.conflict('Intent changed')
      }
    } else {
      if (intent.expectedRevision !== saved.revision) throw ApiError.conflict('Selection changed')
      saved = { scope, pages: new Map(), revision: randomUUID(), enabled: intent.value, lastIntent: intent, controller: new AbortController() }
      save(sessionId, saved)
    }
  }
  return {
    version: 1, sessionId, revision: saved.revision,
    selection: resolveResearchSelection({ version: 1, insights: saved.enabled }), available: ['insights'],
  }
}

export async function withInsights<T>(
  req: Request, sessionId: string, revision: string, load: (read: SessionRead & { grant: AbortSignal }, pages: Continuations) => Promise<T>,
) {
  authorized(req)
  const saved = controls.get(sessionId)
  if (!saved || !isResearchEnabled(resolveResearchSelection({ version: 1, insights: saved.enabled }), 'insights')) {
    throw ApiError.forbidden('Insights disabled')
  }
  if (saved.revision !== revision) throw ApiError.conflict('Selection changed')
  const signal = AbortSignal.any([req.signal, saved.controller.signal])
  const check = async () => {
    signal.throwIfAborted()
    const source = await resolveSession(req, sessionId)
    signal.throwIfAborted()
    if (source.scope !== saved.scope || controls.get(sessionId) !== saved) throw unavailable()
    return source.path
  }
  const path = await check()
  const result = await load({ sessionId, revision, path, signal, grant: saved.controller.signal }, saved.pages)
  await check()
  return result
}
