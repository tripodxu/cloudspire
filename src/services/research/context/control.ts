import * as fs from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import * as paths from 'node:path'
import { z } from 'zod/v4'
import { getSessionId, isSessionPersistenceDisabled } from '../../../bootstrap/state.js'
import { SDKControlResearchContextRequestSchema } from '../../../entrypoints/sdk/controlSchemas.js'
import { isAutoMemoryEnabled } from '../../../memdir/paths.js'
import { isLoopbackHost } from '../../../server/h5AccessPolicy.js'
import { isSessionFileRetained } from '../../../utils/cleanup.js'
import { isResearchEnabled, researchIdSchema, resolveResearchSelection } from '../../../shared/research.js'
import { getAgentProfile } from '../../../utils/agentProfile.js'
import { getCwd } from '../../../utils/cwd.js'
import { getCloudspireDir, isBareMode } from '../../../utils/envUtils.js'
import { readGitHead, resolveGitDir } from '../../../utils/git/gitFilesystem.js'
import { findNativeGitRoot } from '../../../utils/git/projectRoot.js'
import { flushSessionStorage, getTranscriptPath } from '../../../utils/sessionStorage.js'
import { getTaskOutputDir } from '../../../utils/task/diskOutput.js'
import { isTeammate } from '../../../utils/teammate.js'
import { getToolResultsDir } from '../../../utils/toolResultStorage.js'
import { ContextEngine } from './engine.js'
import { fingerprint, type HistoryRow, isOutputNotice, parts } from './history.js'
import { ContextLedger } from './ledger.js'
import { groupOffset } from './protocol.js'
import { VisibleTranscript } from './transcript.js'
import { ContextTurn, modelBudget, supportedWindow } from './turn.js'

type Host = { sdkUrl?: string; messages: HistoryRow[]; model: () => string; allowed: () => boolean }
const turnSchema = z.strictObject({ uuid: z.string().uuid(), authorized: z.boolean() })
const pageSchema = z.strictObject({ after: z.int().nonnegative(), limit: z.int().min(1).max(100), groupOffset: groupOffset.optional() })

export function isDesktopSession(sdkUrl: string | undefined, sessionId: string) {
  if (!sdkUrl || sessionId !== getSessionId() || process.env.CLOUDSPIRE_SESSION_ID !== sessionId) return false
  if (!URL.canParse(sdkUrl)) return false
  const url = new URL(sdkUrl)
  if (url.username || url.password || url.hash || url.searchParams.getAll('token').length !== 1) return false
  return url.protocol === 'ws:' && isLoopbackHost(url.hostname) && url.pathname === '/sdk/' + sessionId &&
    'http://' + url.host === process.env.CLOUDSPIRE_DESKTOP_SERVER_URL &&
    Boolean(process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN) &&
    url.searchParams.get('token') === process.env.CLOUDSPIRE_SESSION_COLLABORATION_TOKEN
}

async function scope() {
  const cwd = await realpath(getCwd())
  // The Git watcher caches both missing roots and worktree pointers. Verify
  // the current binding without invalidating the rest of the CLI's caches.
  const { root } = findNativeGitRoot(cwd, fs, paths)
  const directory = root && await resolveGitDir(root)
  if (root) {
    if (!directory) throw Error('unavailable')
    const path = paths.join(root, '.git')
    const entry = await lstat(path)
    if (entry.isFile() && entry.size <= 4096) {
      const pointer = (await readFile(path, 'utf8')).trim()
      if (!pointer.startsWith('gitdir:') || paths.resolve(root, pointer.slice(7).trim()) !== directory) {
        throw Error('unavailable')
      }
    } else if (!entry.isDirectory() || directory !== path) throw Error('unavailable')
  }
  const head = directory ? await readGitHead(directory) : undefined
  if ((directory && !head) || (head?.type === 'detached' && !head.sha)) throw Error('unavailable')
  return { id: fingerprint([getCloudspireDir(), cwd, directory, head, getTranscriptPath()]),
    branch: head?.type === 'branch' ? head.name : 'HEAD', detached: head?.type === 'detached', cwd }
}

export class ContextControl {
  private active?: {
    engine: ContextEngine
    transcript: VisibleTranscript
    generation: string
    controller: AbortController
    turn?: z.infer<typeof turnSchema> & { model: string }
  }
  private starting?: { controller: AbortController; generation: string }
  private pending = Promise.resolve<unknown>(undefined)

  constructor(private host: Host) {}

  disable(generation?: string) {
    if (generation && this.starting?.generation !== generation && this.active?.generation !== generation) return
    this.starting?.controller.abort()
    this.active?.controller.abort()
    this.active = this.starting = undefined
  }

  get inactive() { return !this.starting && !this.active }

  take(uuid: string | undefined, signal: AbortSignal) {
    const active = this.active
    const turn = active?.turn
    if (!active || !turn || turn.uuid !== uuid) return
    active.turn = undefined
    if (signal.aborted || !this.host.allowed() || turn.model !== this.host.model()) return
    const current = AbortSignal.any([signal, active.controller.signal])
    let scanned = this.host.messages.length
    const refresh = (messages: readonly HistoryRow[], boundary = false) => {
      const start = scanned
      scanned = messages.length
      // Only an externalized result needs to be addressable in this same
      // tool loop. Avoid invalidating preview handles on ordinary receipts.
      if (!boundary && !messages.slice(start).some(row =>
        row.type === 'user' && row.sourceToolAssistantUUID && (
          (row.toolUseResult && typeof row.toolUseResult === 'object' && 'persistedOutputPath' in row.toolUseResult) ||
          parts(row).some(b => b.type === 'tool_result' && isOutputNotice(b.content))
        ))) return
      return this.serialize(async () => {
        if (active !== this.active || !await active.engine.valid(current)) throw Error('unavailable')
        await flushSessionStorage()
        await active.transcript.refresh(messages, current)
        if (active !== this.active || !await active.engine.valid(current)) throw Error('unavailable')
      })
    }
    return new ContextTurn(active.engine, turn.authorized, current, {
      scope: async () => {
        if (active !== this.active || current.aborted || !this.permitted(getSessionId())) return
        const live = await scope().catch(() => undefined)
        if (active !== this.active || current.aborted) return
        return live?.id === active.engine.options.scopeId ? 'v1.' + live.id : 'unavailable'
      },
      refresh: () => refresh(this.host.messages),
      boundary: async (message, messages) => {
        await refresh(messages, true)
        return active.transcript.boundary(message, messages)
      },
    })
  }

  private permitted(sessionId: string) {
    return isDesktopSession(this.host.sdkUrl, sessionId) && !isBareMode() && !isSessionPersistenceDisabled() &&
      isAutoMemoryEnabled() && !isTeammate() && getAgentProfile() === 'standard' && this.host.allowed() &&
      supportedWindow(modelBudget(this.host.model()))
  }

  async handle(raw: unknown): Promise<Record<string, unknown>> {
    const result = SDKControlResearchContextRequestSchema().safeParse(raw)
    if (!result.success) {
      this.disable()
      return { status: 'unavailable' }
    }
    const request = result.data
    const { generation } = request
    if (request.operation === 'disable') {
      this.disable(generation)
      return { version: 1, generation, status: 'disabled' }
    }
    // A refresh mutates the visible-chain cursor. Keep one writer even when the
    // inspector opens during a send. Revocation above always preempts the queue.
    if (request.operation === 'select') {
      this.disable()
      this.starting = { generation, controller: new AbortController() }
    }
    return this.serialize(() => this.execute(request))
  }

  private serialize<T>(work: () => Promise<T>) {
    const next = this.pending.then(work)
    this.pending = next.catch(() => {})
    return next
  }

  private async execute(request: z.infer<ReturnType<typeof SDKControlResearchContextRequestSchema>>): Promise<Record<string, unknown>> {
    const { sessionId, generation, operation, payload } = request
    try {
      if (!this.permitted(sessionId)) throw Error('unavailable')
      if (operation === 'select') {
        if (this.starting?.generation !== generation ||
            !isResearchEnabled(resolveResearchSelection(payload), 'memory')) throw Error('unavailable')
        const { controller } = this.starting
        const { id, branch, cwd, detached } = await scope()
        const retained = (modified: Date) => isSessionFileRetained(sessionId, modified)
        const transcript = new VisibleTranscript(getTranscriptPath(), id, sessionId, branch, retained, { cwd, detached })
        const engine = await ContextEngine.open({
          scopeId: id, sessionId, history: () => transcript.history,
          signal: controller.signal, budget: () => modelBudget(this.host.model()),
          valid: async () => this.permitted(sessionId) && id === (await scope()).id && await transcript.current(),
          verifySource: (group, signal) => transcript.verify(group, signal),
          ledger: new ContextLedger(getCloudspireDir(), id, sessionId),
          toolDirectory: getToolResultsDir(), taskDirectory: getTaskOutputDir(), retained,
        })
        await flushSessionStorage()
        await transcript.refresh(this.host.messages, controller.signal)
        if (!await engine.valid(controller.signal)) throw Error('unavailable')
        this.starting = undefined
        this.active = { engine, transcript, generation, controller }
        return { version: 1, generation, status: 'selected' }
      }
      const active = this.active
      if (!active || active.generation !== generation) return { status: 'unavailable' }
      const { engine, transcript, controller: { signal } } = active
      await flushSessionStorage()
      await transcript.refresh(this.host.messages, signal)
      if (!await engine.valid(signal)) throw Error('unavailable')
      if (operation === 'turn') {
        active.turn = { ...turnSchema.parse(payload), model: this.host.model() }
        return { version: 1, generation, status: 'ready', uuid: active.turn.uuid }
      }
      if (operation === 'state') {
        const { after, limit, groupOffset } = pageSchema.parse(payload)
        return engine.state(after, limit, groupOffset)
      }
      if (operation === 'preview') {
        const preview = await engine.preview(researchIdSchema.parse(payload), signal)
        return preview ?? { status: 'conflict' }
      }
      return await engine.command(payload, signal)
    } catch {
      this.disable(generation)
      return { status: 'unavailable' }
    }
  }
}
