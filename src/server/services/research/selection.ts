import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { z } from 'zod/v4'
import { isAutoMemoryEnabled } from '../../../memdir/paths.js'
import {
  isResearchEnabled, researchIdSchema, resolveResearchSelection,
  type ResearchModule, type ResearchSelection,
} from '../../../shared/research.js'
import { getClaudeConfigHomeDir, isBareMode } from '../../../utils/envUtils.js'
import { areWorkflowsEnabled } from '../../../utils/workflows/enabled.js'
import { isLocalAccessAuthorized, LOCAL_ACCESS_TOKEN_ENV } from '../../localAccessAuth.js'
import { ApiError } from '../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../migrationMaintenance.js'
import { conversationService } from '../conversationService.js'
import { getActiveServerMode } from '../serverRuntimeMode.js'
import { sessionService } from '../sessionService.js'
import { isSessionObservedByRemoteClient } from '../../ws/handler.js'
import { checkedFile, revokeInsights, selectInsights, sessionPath, suspendInsights } from './insights/access.js'
import { researchLifecycle } from './lifecycle.js'
import { researchWorkspace } from './project.js'
import { isPaperSession } from './library/sdk.js'
import type { SelectionView } from './brainstorm/contracts.js'

const keys = { expectedRevision: researchIdSchema, requestId: researchIdSchema }
export const researchIntent = z.discriminatedUnion('module', [
  z.strictObject({ ...keys, module: z.literal('memory'), value: z.enum(['standard', 'billion-context']) }),
  z.strictObject({ ...keys, module: z.literal('insights'), value: z.boolean() }),
  z.strictObject({ ...keys, module: z.literal('papers'), value: z.boolean() }),
  z.strictObject({ ...keys, module: z.literal('github'), value: z.boolean() }),
  z.strictObject({ ...keys, module: z.literal('brainstorm'), value: z.boolean() }),
])
type Intent = z.infer<typeof researchIntent>
type Entry = {
  identity: string
  controller: AbortController
  socket: AbortController
  leases: Map<ResearchModule, { revision: string; controller: AbortController; discovery?: AbortSignal }>
  revision: string
  selection: ResearchSelection
  retryMemory?: boolean
  modules: Record<ResearchModule, string>
  receipts: Map<string, { digest: string; revision: string }>
}
const entries = new Map<string, Entry>()
type Queue = { tail: Promise<void>; closed: boolean }
const pending = new Map<string, Queue>()
let memory: typeof import('./context/desktop.js').contextHost | undefined
let papers: typeof import('./library/host.js').paperHost | undefined
let github: typeof import('./github/host.js').githubHost | undefined
let brainstorm: typeof import('./brainstorm/host.js').brainstormHost | undefined

function disconnect(id: string, reason?: 'tab-idle') {
  const entry = entries.get(id)
  if (entry) {
    entry.socket.abort()
    entry.socket = new AbortController()
    if (entry.selection.memory !== 'standard' || entry.selection.insights) {
      entry.revision = randomUUID()
      if (reason === 'tab-idle') {
        if (entry.selection.insights) suspendInsights(id)
        else revokeInsights(id)
        if (entry.selection.memory === 'billion-context') {
          // A user message can be the first operation after a tab wakes,
          // before any inspector has re-read the selection.
          memory?.suspend(id, async () => {
            const { owner, available } = await binding(id)
            return entries.get(id) === entry && entry.identity === owner && available.includes('memory')
          })
        } else memory?.revoke(id)
        return
      }
      entry.selection = { ...entry.selection, memory: 'standard', insights: false }
    }
  }
  memory?.revoke(id)
  revokeInsights(id)
}

function revoke(id: string) {
  const entry = entries.get(id)
  if (!entry) return
  entries.delete(id)
  entry.controller.abort()
  brainstorm?.revoke(id)
  disconnect(id)
  papers?.revoke(id)
  github?.revoke(id)
}

function retire(id: string) {
  const queue = pending.get(id)
  if (queue) queue.closed = true
  revoke(id)
}

researchLifecycle.revoke = retire
researchLifecycle.disconnect = disconnect
researchLifecycle.close = () => {
  for (const queue of pending.values()) queue.closed = true
  for (const id of entries.keys()) revoke(id)
  brainstorm?.closeAll()
  github?.closeAll()
  papers?.closeAll()
  memory?.revokeAll()
  revokeInsights()
}

// Only a snapshot of host-owned choices. It is never a grant to read a source.
export function researchSelection(id: string): ResearchSelection {
  const entry = entries.get(id)
  if (!entry) return resolveResearchSelection(undefined)
  return resolveResearchSelection({
    ...entry.selection,
    papers: entry.selection.papers && !!papers?.state(id).selection.papers,
    github: entry.selection.github && !!github?.state(id).selection.github,
  })
}

function denied(): never { throw ApiError.forbidden('Research session unavailable') }
function conflict(): never { throw ApiError.conflict('Refresh the research selection') }

async function identify(id: string) {
  migrationMaintenance.assertAvailable()
  const info = await sessionService.getSessionLaunchInfo(id)
  if (!info?.filePath || sessionService.isSessionArchived(id) || !sessionService.shouldPersistSession() ||
      conversationService.isTeamWorkerSession(id) || isPaperSession(id) || isSessionObservedByRemoteClient(id)) {
    throw ApiError.notFound('Research session unavailable')
  }
  const path = sessionPath(info.projectDir, id)
  if (resolve(info.filePath) !== path) denied()
  const file = await checkedFile(path)
  const cwd = conversationService.getSessionWorkDir(id) || info.worktreeSession?.worktreePath ||
    info.repository?.worktreePath || info.workDir
  const project = researchWorkspace(cwd)
  const identity = JSON.stringify([project.scopeId, path, String(file.dev), String(file.ino)])
  const available: ResearchModule[] = []
  if (info.agentProfile !== 'lean' && info.runtimeProviderId !== 'antigravity-acp' &&
      !conversationService.isAntigravitySession(id) && !isBareMode() && isAutoMemoryEnabled()) available.push('memory')
  available.push('insights', 'papers', 'github')
  if (areWorkflowsEnabled()) available.push('brainstorm')
  return { identity, available }
}

function actorTag() {
  const token = process.env[LOCAL_ACCESS_TOKEN_ENV]
  return token && createHash('sha256').update(token).digest('hex')
}

async function binding(id: string) {
  const prior = entries.get(id)
  try {
    const actor = actorTag()
    const { identity, available } = await identify(id)
    if (!actor || actor !== actorTag() || getActiveServerMode() !== 'local') denied()
    const owner = JSON.stringify([actor, getClaudeConfigHomeDir(), identity])
    if (prior && prior !== entries.get(id)) conflict()
    if (prior && owner !== prior.identity) revoke(id)
    return { owner, available }
  } catch (error) {
    if (prior && entries.get(id) === prior) revoke(id)
    throw error instanceof ApiError ? error : ApiError.notFound('Research session unavailable')
  }
}

function open(id: string, owner: string): Entry {
  const active = entries.get(id)
  if (active) return active
  if (entries.size >= 128) {
    const idle = [...entries].find(([key, entry]) => !pending.has(key) &&
      !Object.keys(entry.modules).some(name => isResearchEnabled(entry.selection, name as ResearchModule)))
    if (!idle) throw new ApiError(429, 'Close an active research session')
    revoke(idle[0])
  }
  const entry: Entry = {
    identity: owner, controller: new AbortController(), socket: new AbortController(), revision: randomUUID(), receipts: new Map(),
    leases: new Map(), selection: resolveResearchSelection(undefined),
    modules: { memory: 'off', insights: 'off', papers: 'off', github: 'off', brainstorm: 'off' },
  }
  entries.set(id, entry)
  return entry
}

// Reconcile changes initiated by the owner (watch loss, expired grants, CLI
// restart) before comparing revisions. Never restore a previous epoch or body.
async function snapshot(req: Request, id: string, entry: Entry, available: ResearchModule[]) {
  const prev = entry.modules
  if (!available.includes('memory') && (entry.selection.memory !== 'standard' || entry.retryMemory)) memory?.revoke(id)
  if (!available.includes('brainstorm') && entry.selection.brainstorm) brainstorm?.revoke(id)
  const checkMemory = prev.memory !== 'off' || entry.retryMemory
  const context = memory && checkMemory ? await memory.read(id).catch(() => undefined) : undefined
  // An unavailable read is not a confirmed opt-out. Only remember to
  // recheck the host, never its prior mode, grant or revision.
  entry.retryMemory = !!checkMemory && !context
  if (entry.retryMemory) available = available.filter(m => m !== 'memory')
  const insight = prev.insights !== 'off'
    ? await selectInsights(insightRequest(req, entry), id) : undefined
  const library = papers?.state(id)
  const tracker = github?.state(id)
  const study = brainstorm?.snapshot(id)
  const selection = resolveResearchSelection({
    version: 1, memory: context?.selection.memory ?? 'standard', insights: !!insight?.selection.insights,
    papers: !!library?.selection.papers, github: !!tracker?.selection.github, brainstorm: !!study?.selection.brainstorm,
  })
  const modules = {
    memory: context?.revision ?? 'off', insights: insight?.revision ?? 'off',
    papers: library?.revision ?? 'off', github: tracker?.revision ?? 'off', brainstorm: study?.revision ?? 'off',
  }
  if (JSON.stringify(modules) !== JSON.stringify(prev) || JSON.stringify(selection) !== JSON.stringify(entry.selection)) {
    entry.revision = randomUUID()
  }
  for (const [name, lease] of entry.leases) {
    if (lease.revision !== modules[name] || !isResearchEnabled(selection, name)) {
      entry.leases.delete(name)
      lease.controller.abort()
    }
  }
  entry.modules = modules
  entry.selection = selection
  return {
    version: 1 as const, sessionId: id, selection, available, revision: entry.revision, moduleRevisions: { ...modules },
    pending: !!context?.pending, authorized: !!context?.authorized, authorizedUntil: context?.authorizedUntil ?? null,
    picks: library?.picks ?? [], chatId: library?.chatId, paperScope: library?.paperScope, access: tracker?.access,
  }
}

function insightRequest(req: Request, entry: Entry) {
  return new Request(req.url, {
    headers: req.headers,
    signal: AbortSignal.any([req.signal, entry.controller.signal, entry.socket.signal]),
  })
}

async function apply(req: Request, id: string, entry: Entry, input: Intent, current: () => boolean) {
  const signal = input.module === 'memory' || input.module === 'insights'
    ? AbortSignal.any([req.signal, entry.controller.signal, entry.socket.signal])
    : AbortSignal.any([req.signal, entry.controller.signal])
  const check = () => {
    signal.throwIfAborted()
    if (!current()) denied()
  }
  const { module, requestId } = input
  switch (module) {
    case 'memory': {
      memory ??= (await import('./context/desktop.js')).contextHost
      const before = await memory.read(id)
      check()
      if (entry.modules.memory !== 'off' && entry.modules.memory !== before.revision) conflict()
      const result = await memory.change(id, { ...input, expectedRevision: before.revision }, signal)
      entry.modules.memory = result.revision
      break
    }
    case 'insights': {
      const scoped = insightRequest(req, entry)
      const before = await selectInsights(scoped, id)
      check()
      if (entry.modules.insights !== 'off' && entry.modules.insights !== before.revision) conflict()
      const result = await selectInsights(scoped, id, { ...input, expectedRevision: before.revision })
      entry.modules.insights = result.revision
      break
    }
    case 'papers': {
      papers ??= (await import('./library/host.js')).paperHost
      check()
      await papers.select(id, { ...input, expectedRevision: entry.modules.papers }, signal)
      break
    }
    case 'github': {
      github ??= (await import('./github/host.js')).githubHost
      check()
      await github.select(id, { ...input, expectedRevision: entry.modules.github }, current, signal)
      break
    }
    case 'brainstorm': {
      brainstorm ??= (await import('./brainstorm/host.js')).brainstormHost
      check()
      return brainstorm.select(id, { requestId, module, value: input.value, expectedRevision: entry.modules.brainstorm }, current, signal)
    }
  }
}

async function update(req: Request, id: string, queue: Queue, input?: Intent) {
  if (queue.closed || !isLocalAccessAuthorized(req)) denied()
  const actor = actorTag()
  const { owner, available } = await binding(id)
  req.signal.throwIfAborted()
  if (queue.closed || actor !== actorTag()) denied()
  const entry = open(id, owner)
  const previousRevision = entry.revision
  const current = () => entries.get(id) === entry && actor === actorTag() &&
    getActiveServerMode() === 'local' && !migrationMaintenance.isActive
  let view = await snapshot(req, id, entry, available)
  if (!current()) denied()
  if (!input) return view
  const { module, requestId, value } = input
  const digest = JSON.stringify([module, value, input.expectedRevision])
  const receipt = entry.receipts.get(requestId)
  if (module === 'memory' && entry.retryMemory) {
    // The degraded snapshot reports Standard for safety. Do not acknowledge
    // a no-op while the CLI may still hold a grant. Only the current owner
    // can cancel it; a stale or replayed disable must not affect a new choice.
    if (value === 'standard' && !receipt && input.expectedRevision === previousRevision) memory?.revoke(id)
    throw new ApiError(503, 'Session context unavailable', 'CONTEXT_UNAVAILABLE')
  }
  let extra: SelectionView | undefined
  if (receipt) {
    if (receipt.digest !== digest || receipt.revision !== entry.modules[module]) conflict()
    if (module === 'brainstorm' && value) extra = await brainstorm!.details(id, receipt.revision, req.signal)
  } else {
    if (input.expectedRevision !== entry.revision) conflict()
    if (value !== 'standard' && value !== false && !view.available.includes(module)) denied()
    // A second renderer must not take over the first one's stream.
    if ((module === 'papers' || module === 'github' || module === 'brainstorm') && value && view.selection[module]) conflict()
    const before = entry.revision
    if (view.selection[module] !== value) {
      extra = await apply(req, id, entry, input, current)
    }
    if (!current()) denied()
    const confirmed = await binding(id)
    if (confirmed.owner !== owner || !current()) denied()
    view = await snapshot(req, id, entry, confirmed.available)
    if (view.selection[module] !== value) conflict()
    if (before === entry.revision) view.revision = entry.revision = randomUUID()
    if (entry.receipts.size >= 128) entry.receipts.delete(entry.receipts.keys().next().value!)
    entry.receipts.set(requestId, { digest, revision: entry.modules[module] })
  }
  if (!current()) denied()
  req.signal.throwIfAborted()
  return { ...extra, ...view }
}

// Serialize only this session's control-plane changes. Search, streaming,
// models and long-running jobs never hold this queue.
export async function selectResearch(req: Request, id: string, input?: Intent) {
  const prior = pending.get(id)
  const queue = prior && !prior.closed ? prior : { tail: prior?.tail ?? Promise.resolve(), closed: false }
  const result = queue.tail.then(() => update(req, id, queue, input))
  const done = result.then(() => {}, () => {})
  queue.tail = done
  pending.set(id, queue)
  try {
    return await result
  } finally {
    if (pending.get(id)?.tail === done) pending.delete(id)
  }
}

export async function requireResearchModule(id: string, module: ResearchModule) {
  const entry = entries.get(id)
  if (!entry || !isResearchEnabled(entry.selection, module)) denied()
  const revision = entry.modules[module]
  const { owner, available } = await binding(id)
  if (entry !== entries.get(id) || entry.identity !== owner || !available.includes(module) ||
      revision !== entry.modules[module] || !isResearchEnabled(researchSelection(id), module)) denied()
  let lease = entry.leases.get(module)
  if (!lease || lease.revision !== revision) {
    lease?.controller.abort()
    lease = { revision, controller: new AbortController() }
    entry.leases.set(module, lease)
  }
  const signals = [entry.controller.signal, lease.controller.signal]
  // Public lookups can share a signal only after the owner and live module
  // have been rechecked above. A replacement lease always starts fresh.
  if (module === 'papers' || module === 'github') return lease.discovery ??= AbortSignal.any(signals)
  if (module === 'insights' || module === 'memory') signals.push(entry.socket.signal)
  return AbortSignal.any(signals)
}

export async function watchResearch(id: string, module: 'papers' | 'github' | 'brainstorm', revision: string, signal: AbortSignal) {
  const lifetime = await requireResearchModule(id, module)
  if (entries.get(id)?.modules[module] !== revision) conflict()
  const abort = AbortSignal.any([lifetime, signal])
  if (module === 'papers') return papers!.watch(id, revision, abort)
  if (module === 'github') return github!.watch(id, revision, abort)
  return brainstorm!.watch({ sessionId: id, revision }, abort)
}
