import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { resolveResearchSelection, type EvidenceRef, type ResearchSelection } from '../../../../shared/research.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { findNativeExplicitProjectRoot, readProjectIdentity } from '../../projectIdentity.js'
import { observeSessionTurns } from '../../sessionTurnEvents.js'
import { isSameOrInsidePathForPlatform } from '../../windowsDrivePath.js'
import { clearPaperSession, markPaperSession } from './sdk.js'
import { fingerprint, type SourceSelection } from './model.js'
import type { ReadExternal } from './source.js'
import { PaperStore } from './storage.js'
import { type PaperAccess, grantedPaperSource, paperOverview, reviewPicks, selectedRecord } from './reading.js'

export type ScopedPaperSource = {
  scopeId: string
  sourceIds: readonly string[]
  source: ReturnType<typeof grantedPaperSource>
  overview?: (signal: AbortSignal, matches?: readonly EvidenceRef[]) => ReturnType<typeof paperOverview>
}

export type PaperWorkspace = {
  scopeId: string; cwd: string; home: string; external: ReadExternal
  projectKey?: string
  projectPath?: (path: string) => string
  canStartChat: boolean
}
type Selection = {
  sessionId: string; revision: string; selection: ResearchSelection
  workspace: PaperWorkspace; controller: AbortController
  watchTimer?: ReturnType<typeof setTimeout>
  picks: SourceSelection[]; grantId: string
  evidenceScope?: string
  evidence: AbortController
  editions: { id: string; workId: string; revision: string; title?: string }[]
  commands: Map<string, { digest: string; grantId: string; chat?: string }>
  chat?: { sessionId: string; grantId: string; paperScope: string; controller: AbortController }
}
type SelectionIntent = { module: 'papers'; value: boolean; requestId: string; expectedRevision: string }
type SessionPorts = {
  workspace: (sessionId: string) => Promise<PaperWorkspace | null>
  stop: (sessionId: string, paperScope: string) => void
  observedRemotely?: (sessionId: string) => boolean
}

function sameWorkspace(a: PaperWorkspace, b: PaperWorkspace) {
  return a.scopeId === b.scopeId && a.projectKey === b.projectKey && a.home === b.home && a.cwd === b.cwd
}

function relativePdf(path: string) {
  if (!/\.pdf$/iu.test(path) || isAbsolute(path) || /[:\0]/.test(path) ||
      path.split(/[\\/]/).some(part => part === '..' || !part || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu.test(part))) {
    throw ApiError.badRequest('Choose a project PDF')
  }
  return path
}

// Persist relative to the same canonical directory used to derive scopeId.
// Always resolve through the *current* workspace, which can be a subdirectory.
export function projectPdfPaths(root: string, cwd: string) {
  return {
    projectPath: (input: string) => relativePdf(relative(root, resolve(cwd, relativePdf(input)))).replaceAll('\\', '/'),
    workspacePath: (stored: string) => relativePdf(relative(cwd, resolve(root, relativePdf(stored)))).replaceAll('\\', '/'),
  }
}

async function desktopWorkspace(sessionId: string): Promise<PaperWorkspace | null> {
  const [{ sessionService }, { conversationService }] = await Promise.all([
    import('../../sessionService.js'), import('../../conversationService.js'),
  ])
  const info = await sessionService.getSessionLaunchInfo(sessionId)
  if (!info) return null
  const cwd = conversationService.getSessionWorkDir(sessionId) || info.worktreeSession?.worktreePath ||
    info.repository?.worktreePath || info.workDir
  if (!cwd || !isAbsolute(cwd) || /^[\\/]{2}/.test(cwd)) return null
  const home = getClaudeConfigHomeDir()
  const root = findNativeExplicitProjectRoot(cwd, readProjectIdentity(home).roots) ?? cwd
  const actual = await realpath(root)
  const dir = await realpath(cwd)
  if (!isSameOrInsidePathForPlatform(dir, actual)) return null
  const identity = await stat(actual, { bigint: true })
  if (!identity.isDirectory()) return null
  const key = process.platform === 'win32' ? actual.toLowerCase() : actual
  const projectKey = 'project-' + fingerprint(JSON.stringify([key, String(identity.dev), String(identity.ino)]))
  const scopeId = fingerprint(JSON.stringify([home, projectKey]))
  const paths = projectPdfPaths(actual, dir)
  return {
    scopeId, projectKey, home, cwd, projectPath: paths.projectPath,
    canStartChat: !conversationService.hasSession(sessionId) && !info.transcriptMessageCount &&
      info.agentProfile !== 'lean' && !info.nativeSessionId && !info.repository?.worktree &&
      info.runtimeProviderId !== 'antigravity-acp',
    async external(stored, signal) {
      const relative = paths.workspacePath(stored)
      signal.throwIfAborted()
      try {
        const { WorkspaceService } = await import('../../workspaceService.js')
        const workspace = new WorkspaceService(async () => cwd)
        const raw = await workspace.resolveRawFile(sessionId, relative)
        if (raw.format.previewType !== 'pdf' || !isSameOrInsidePathForPlatform(raw.canonicalPath, dir)) {
          throw ApiError.forbidden('Unavailable PDF')
        }
        const file = await workspace.readDownloadFile(sessionId, relative, signal)
        if (file.mimeType !== 'application/pdf') throw ApiError.badRequest('Choose a PDF')
        return file.bytes
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ApiError && error.statusCode === 413) throw new ApiError(413, 'Workspace PDF too large', 'TOO_LARGE')
        throw ApiError.notFound('Project PDF unavailable')
      }
    },
  }
}

// The control plane is per authenticated desktop session and memory-only.
// Only the local UI can create a selection. Neither document data nor the CLI
// bridge can change it. The host rechecks the owning project for every request.
export class PaperHost {
  private sessions = new Map<string, Selection>()
  private disabled = new Map<string, string>()
  private intents = new Map<string, { input: string; revision: string }>()
  private unsubscribe?: () => void
  constructor(private readonly ports: SessionPorts) {}

  state(sessionId: string) {
    const entry = this.sessions.get(sessionId)
    return {
      version: 1 as const, sessionId, revision: entry?.revision ?? this.disabled.get(sessionId) ?? 'off',
      selection: entry?.selection ?? resolveResearchSelection(undefined),
      available: ['papers'] as const, picks: entry?.picks ?? [], chatId: entry?.chat?.sessionId,
      paperScope: entry?.chat?.paperScope,
    }
  }

  // Expose the renderer's last confirmed selection, never a store, document body or file path.
  // A changed pick list gets a new lifetime even if the same IDs are selected again.
  sourceGrant(sessionId: string) {
    const entry = this.sessions.get(sessionId)
    if (!entry || entry.controller.signal.aborted || entry.watchTimer !== undefined ||
      !entry.evidenceScope || !entry.picks.length || !entry.workspace.projectKey ||
      entry.workspace.home !== getClaudeConfigHomeDir()) return
    return {
      kind: 'paper' as const, sessionId, revision: entry.revision, scopeId: entry.evidenceScope,
      principal: fingerprint(JSON.stringify(['local-desktop', entry.workspace.home])),
      projectKey: entry.workspace.projectKey, grantId: entry.grantId, signal: entry.evidence.signal,
      expectedPicks: entry.picks.map(pick => ({ ...pick })), editions: entry.editions.map(row => ({ ...row })),
    }
  }

  revoke(sessionId: string) {
    const entry = this.sessions.get(sessionId)
    if (entry) this.close(entry)
  }

  closeAll() {
    for (const entry of this.sessions.values()) this.close(entry)
  }

  private rotateEvidence(entry: Selection) {
    const previous = entry.evidence
    entry.evidence = new AbortController()
    entry.grantId = randomUUID()
    entry.editions = entry.editions.filter(edition =>
      entry.picks.some(pick => pick.id === edition.id && pick.revision === edition.revision))
    previous.abort()
  }

  // One held loopback response ties an enabled renderer to its owner.
  // No polling, DB handle or work on the disabled path. A renderer crash,
  // profile switch or tab close revokes the original grant only.
  watch(sessionId: string, revision: string, signal: AbortSignal) {
    const entry = this.sessions.get(sessionId)
    if (!entry || entry.revision !== revision) throw ApiError.forbidden('Library unavailable')
    if (entry.watchTimer === undefined) throw ApiError.conflict('Library already connected')
    this.clearWatchTimer(entry)
    let cancelled = false
    const disconnect = () => {
      if (this.sessions.get(sessionId) === entry) this.close(entry)
    }
    return new ReadableStream<Uint8Array>({
      start(controller) {
        entry.controller.signal.addEventListener('abort', () => {
          signal.removeEventListener('abort', disconnect)
          if (!cancelled) controller.close()
        }, { once: true })
        controller.enqueue(new Uint8Array([1]))
        if (signal.aborted) disconnect()
        else signal.addEventListener('abort', disconnect, { once: true })
      },
      cancel() {
        cancelled = true
        disconnect()
      },
    })
  }

  private closeChat(entry: Selection, stopping = false) {
    const chat = entry.chat
    if (!chat) return
    entry.chat = undefined
    chat.controller.abort()
    clearPaperSession(chat.sessionId)
    // The initiating WS Stop already owns cancellation and process cleanup.
    if (!stopping) this.ports.stop(chat.sessionId, chat.paperScope)
  }

  private clearWatchTimer(entry: Selection) {
    if (entry.watchTimer === undefined) return
    clearTimeout(entry.watchTimer)
    entry.watchTimer = undefined
  }

  private close(entry: Selection) {
    this.clearWatchTimer(entry)
    entry.controller.abort()
    entry.evidence.abort()
    this.closeChat(entry)
    this.sessions.delete(entry.sessionId)
    this.disabled.set(entry.sessionId, randomUUID())
    if (this.disabled.size > 512) this.disabled.delete(this.disabled.keys().next().value!)
    if (!this.sessions.size) {
      this.unsubscribe?.()
      this.unsubscribe = undefined
    }
  }

  async select(sessionId: string, input: SelectionIntent, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const key = sessionId + ':' + input.requestId
    const previous = this.intents.get(key)
    const state = this.state(sessionId)
    const digest = JSON.stringify(input)
    if (previous?.input === digest && previous.revision === state.revision) return state
    if (previous || state.revision !== input.expectedRevision) throw ApiError.conflict('Selection changed')
    const workspace = input.value ? await this.ports.workspace(sessionId) : null
    signal?.throwIfAborted()
    if (this.state(sessionId).revision !== state.revision) throw ApiError.conflict('Selection changed')
    if (input.value && !workspace) throw ApiError.notFound('Workspace unavailable')
    const old = this.sessions.get(sessionId)
    if (old) this.close(old)
    if (workspace && input.value) {
      if (this.sessions.size >= 64) throw new ApiError(429, 'Too many open libraries', 'LIMIT')
      const entry: Selection = {
        sessionId, workspace, controller: new AbortController(), picks: [], grantId: randomUUID(), commands: new Map(),
        revision: randomUUID(), selection: resolveResearchSelection({ version: 1, papers: true }),
        evidence: new AbortController(), editions: [],
      }
      // A lost activation receipt or renderer exit can prevent the first watch.
      // Business operations are admitted only after the matching watch takes over.
      entry.watchTimer = setTimeout(() => {
        if (entry.watchTimer !== undefined && this.sessions.get(sessionId) === entry) this.close(entry)
      }, 30_000)
      entry.watchTimer.unref?.()
      this.sessions.set(sessionId, entry)
      this.unsubscribe ??= observeSessionTurns(event => {
        if (event.type !== 'deleted' && event.type !== 'stopped') return
        for (const entry of this.sessions.values()) {
          if (entry.sessionId === event.sessionId && event.type === 'deleted') this.close(entry)
          else if (entry.chat?.sessionId === event.sessionId) this.closeChat(entry, event.type === 'stopped')
        }
      })
    }
    const result = this.state(sessionId)
    this.intents.set(key, { input: digest, revision: result.revision })
    if (this.intents.size > 512) this.intents.delete(this.intents.keys().next().value!)
    return result
  }

  private async current(sessionId: string, revision: string) {
    const entry = this.sessions.get(sessionId)
    if (!entry || !entry.selection.papers || entry.revision !== revision ||
        entry.watchTimer !== undefined || entry.controller.signal.aborted) {
      throw ApiError.forbidden('Library disabled or selection changed')
    }
    const workspace = await this.ports.workspace(sessionId).catch(() => null)
    if (entry.controller.signal.aborted) throw ApiError.forbidden('Library closed')
    if (!workspace || !sameWorkspace(workspace, entry.workspace)) {
      this.close(entry)
      throw ApiError.forbidden('Workspace changed')
    }
    return entry
  }

  async assertCurrent(sessionId: string, revision: string) {
    await this.current(sessionId, revision)
    migrationMaintenance.assertAvailable()
  }

  async access(sessionId: string, revision: string, signal: AbortSignal, create = false, chatId?: string): Promise<PaperAccess> {
    const entry = await this.current(sessionId, revision)
    const chat = entry.chat
    const grantId = entry.grantId
    const { workspace } = entry
    const abort = AbortSignal.any([signal, entry.controller.signal, ...(chatId && chat ? [chat.controller.signal] : [])])
    const check = () => {
      abort.throwIfAborted()
      migrationMaintenance.assertAvailable()
      if (entry.grantId !== grantId || chatId && entry.chat?.sessionId !== chatId) throw ApiError.conflict('Selection changed')
    }
    check()
    const store = new PaperStore({
      scopeId: workspace.scopeId, projectKey: workspace.projectKey, home: workspace.home, create,
    })
    if (entry.evidenceScope && entry.evidenceScope !== store.scopeId) {
      store.close()
      this.close(entry)
      throw ApiError.forbidden('Library replaced')
    }
    return {
      actor: chatId ? 'agent.' + chatId : 'desktop.' + sessionId, grantId, signal: abort,
      selection: entry.selection, picks: entry.picks, check, external: workspace.external, projectPath: workspace.projectPath,
      store,
    }
  }

  // Trusted host integration only. The consumer authorizes its own feature,
  // purpose and budget, then borrows exactly the user-approved paper picks
  // for the duration of one run. Never pass a PaperStore to another module.
  async withSource<T>(request: {
    sessionId: string; revision: string; expectedPicks: readonly SourceSelection[]; signal: AbortSignal
  }, use: (bound: ScopedPaperSource) => Promise<T>): Promise<T> {
    const { sessionId, revision, signal } = request
    signal.throwIfAborted()
    // Snapshot before the first await, including each revision value.
    const expectedPicks = request.expectedPicks.map(pick => ({ ...pick }))
    if (!expectedPicks.length) throw ApiError.forbidden('No selected papers')
    const lease = new AbortController()
    const op = await this.access(sessionId, revision, AbortSignal.any([signal, lease.signal]))
    // A consumer can spend time between lookups. Release the file before
    // calling it and keep only a revocable grant, never an idle connection.
    try {
      reviewPicks(op, expectedPicks)
    } finally {
      op.store.close()
    }
    const scopeId = op.store.scopeId
    const sourceIds = op.picks.filter(pick => pick.sourceRevision).map(pick => pick.sourceId)
    const check = async () => {
      op.check()
      await this.assertCurrent(sessionId, revision)
      op.check()
    }
    const read = async <R>(cancel: AbortSignal, execute: (access: PaperAccess) => Promise<R>) => {
      op.check()
      cancel.throwIfAborted()
      const access = await this.access(sessionId, revision, AbortSignal.any([cancel, op.signal]))
      try {
        op.check()
        if (access.store.scopeId !== scopeId) throw ApiError.forbidden('Library replaced')
        const result = await execute(access)
        await check()
        access.check()
        return result
      } finally {
        access.store.close()
      }
    }
    try {
      const output = await use({
        scopeId, sourceIds: Object.freeze(sourceIds),
        overview: (cancel, matches) => migrationMaintenance.track(read(cancel, access => {
          reviewPicks(access, expectedPicks)
          return paperOverview(access, matches)
        })),
        source: {
          kind: 'paper',
          search: (query, cancel) => migrationMaintenance.track(read(cancel, a => grantedPaperSource(a).search(query, a.signal))),
          readUnit: (key, cancel, notation) => migrationMaintenance.track(read(cancel, a => grantedPaperSource(a).readUnit(key, a.signal, notation))),
        },
      })
      await check()
      return output
    } finally {
      lease.abort()
    }
  }

  async toolAccess(sessionId: string, grant: string, signal: AbortSignal, create = false) {
    const owner = [...this.sessions.values()].find(s => s.chat?.sessionId === sessionId && s.chat.grantId === grant)
    if (!owner || !grant) throw ApiError.forbidden('No paper grant')
    const target = await this.ports.workspace(sessionId).catch(() => null)
    if (owner.chat?.grantId !== grant) throw ApiError.forbidden('Grant changed')
    if (!target || !sameWorkspace(target, owner.workspace)) {
      this.closeChat(owner)
      throw ApiError.forbidden('Project changed')
    }
    return this.access(owner.sessionId, owner.revision, signal, create, sessionId)
  }

  private command(entry: Selection, requestId: string, payload: unknown) {
    const digest = fingerprint(JSON.stringify(payload))
    const prior = entry.commands.get(requestId)
    if (prior && (prior.digest !== digest || prior.grantId !== entry.grantId || prior.chat !== entry.chat?.sessionId)) {
      throw ApiError.conflict('Library command changed')
    }
    return {
      replay: !!prior,
      complete: () => {
        entry.commands.set(requestId, { digest, grantId: entry.grantId, chat: entry.chat?.sessionId })
        if (entry.commands.size > 256) entry.commands.delete(entry.commands.keys().next().value!)
        return this.state(entry.sessionId)
      },
    }
  }

  choose(sessionId: string, op: PaperAccess, picks: SourceSelection[], requestId: string) {
    op.check()
    const entry = this.sessions.get(sessionId)!
    const command = this.command(entry, requestId, ['choose', picks])
    if (command.replay) return this.state(sessionId)
    const editions = picks.map(pick => {
      const { paper } = selectedRecord(op, pick)
      return { id: paper.id, workId: paper.workId, revision: paper.revision, title: paper.citation.title?.slice(0, 256) }
    })
    if (new Set(picks.map(p => p.sourceId)).size !== picks.length) throw ApiError.badRequest('Duplicate selection')
    this.closeChat(entry)
    entry.picks = picks.map(p => ({ ...p }))
    entry.evidenceScope = picks.length ? op.store.scopeId : undefined
    entry.editions = editions
    this.rotateEvidence(entry)
    return command.complete()
  }

  async allowChat(sessionId: string, op: PaperAccess, targetId: string, requestId: string, expectedPicks: SourceSelection[]) {
    op.check()
    const entry = this.sessions.get(sessionId)!
    reviewPicks(op, expectedPicks)
    const command = this.command(entry, requestId, ['chat', targetId, expectedPicks])
    if (command.replay) return this.state(sessionId)
    if (!entry.picks.length || targetId === sessionId) throw ApiError.badRequest('Select sources and a new chat')
    const target = await this.ports.workspace(targetId)
    op.check()
    if (!target?.canStartChat || !sameWorkspace(target, entry.workspace) ||
        this.ports.observedRemotely?.(targetId) || this.sessions.has(targetId) || [...this.sessions.values()].some(s => s.chat?.sessionId === targetId)) {
      throw ApiError.conflict('Choose a new standard chat in the same project')
    }
    for (const pick of entry.picks) selectedRecord(op, pick)
    this.closeChat(entry)
    const grantId = randomUUID()
    const paperScope = markPaperSession(targetId, grantId, target.cwd)
    entry.chat = { sessionId: targetId, grantId, paperScope, controller: new AbortController() }
    return command.complete()
  }

  imported(scopeId: string, items: { id: string; revision: string; revised?: { id: string; revision: string }[] }[]) {
    const revisions = new Map(items.flatMap(item => [item, ...(item.revised ?? [])]).map(item => [item.id, item.revision]))
    for (const entry of this.sessions.values()) {
      if (entry.workspace.scopeId !== scopeId) continue
      const kept = entry.picks.filter(p => !revisions.has(p.id) || revisions.get(p.id) === p.revision)
      if (kept.length === entry.picks.length) continue
      this.closeChat(entry)
      entry.picks = kept
      this.rotateEvidence(entry)
    }
  }

  invalidate(scopeId: string, changed?: string, agentNote?: { actor: string; revision: string }) {
    for (const entry of this.sessions.values()) {
      if (entry.workspace.scopeId !== scopeId || changed && !entry.picks.some(p => p.id === changed)) continue
      if (agentNote && 'agent.' + entry.chat?.sessionId === agentNote.actor) {
        entry.picks = entry.picks.map(p => p.id === changed ? { ...p, revision: agentNote.revision } : p)
      } else {
        this.closeChat(entry)
        entry.picks = changed ? entry.picks.filter(p => p.id !== changed) : []
      }
      this.rotateEvidence(entry)
    }
  }
}

export const paperHost = new PaperHost({
  workspace: desktopWorkspace,
  observedRemotely: sessionId => require('../../../ws/handler.js').isSessionObservedByRemoteClient(sessionId),
  stop(sessionId, paperScope) {
    // Revoke queued turns synchronously, even if the CLI has not spawned yet.
    require('../../../ws/handler.js').stopSessionTurn(sessionId, { paperRevoked: true, paperScope })
  },
})
