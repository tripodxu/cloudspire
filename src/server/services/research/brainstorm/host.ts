import type { z } from 'zod/v4'
import type { ResearchSelection } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { migrationMaintenance } from '../../../migrationMaintenance.js'
import { Access, off } from './access.js'
import { fingerprint } from './artifacts.js'
import type { binding, ResumeInput, ReviewInput, RunInput, RunView, selectInput } from './contracts.js'
import { denied, projectForSession, type Project } from './project.js'
import { Receipts, receiptView } from './receipts.js'
import type { SourcePorts } from './sources.js'
import { BrainstormTask, identify } from './task.js'
import { ResearchTrees } from './tree.js'
import { openTrees } from './treeHost.js'

type Options = {
  project?: (sessionId: string) => Promise<Project>
  sources?: SourcePorts | ((project: Project) => Promise<SourcePorts>)
  home?: string
}
type Bound = z.infer<typeof binding>
type Session = { access: Access; tasks: Map<string, BrainstormTask> }

function busy(session: Session) {
  return [...session.tasks.values()].some(task => task.view.status === 'running')
}

function remember(session: Session, task: BrainstormTask) {
  const { tasks } = session
  tasks.delete(task.view.runId)
  tasks.set(task.view.runId, task)
  // Match the renderer's recent list. Older jobs retain only a durable receipt.
  if (tasks.size > 32) {
    const oldest = tasks.values().next().value!
    tasks.delete(oldest.view.runId)
    oldest.dispose()
  }
  task.start()
  return structuredClone(task.view)
}

function changed(): never {
  throw ApiError.conflict('Selection changed')
}

/** The composition point for the desktop server. Only the trusted host can supply source grants. */
export function createBrainstormHost(options: Options = {}) {
  const sessions = new Map<string, Session>()
  const selecting = new Map<string, symbol>()
  let receipts: Receipts | undefined
  function db() { return receipts ??= new Receipts(options.home) }
  let projects: ResearchTrees | undefined

  function bound({ sessionId, revision }: Bound, watch = false) {
    migrationMaintenance.assertAvailable()
    const session = sessions.get(sessionId)
    if (!session || revision !== session.access.revision || (!watch && !session.access.connected)) denied()
    session.access.guard()
    return session
  }

  async function select(sessionId: string, input: z.infer<typeof selectInput>, authorized: () => boolean, signal: AbortSignal) {
    migrationMaintenance.assertAvailable()
    signal.throwIfAborted()
    if (!authorized()) denied()
    const prior = sessions.get(sessionId)
    if (!input.value) {
      if (prior && prior.access.revision !== input.expectedRevision) changed()
      selecting.delete(sessionId)
      prior?.access.close()
      return off(sessionId)
    }
    if (input.expectedRevision !== 'off' || selecting.has(sessionId) ||
      (prior && prior.access.requestId !== input.requestId)) changed()
    if (!off(sessionId).available.length) denied()
    const attempt = Symbol()
    selecting.set(sessionId, attempt)
    try {
      let access = prior?.access
      if (!access) {
        const project = await (options.project ?? projectForSession)(sessionId)
        const ports = typeof options.sources === 'function' ? await options.sources(project) : options.sources
        signal.throwIfAborted()
        if (selecting.get(sessionId) !== attempt) changed()
        if (!authorized() || !project.current()) denied()
        const tasks = new Map<string, BrainstormTask>()
        access = new Access(sessionId, input.requestId, project, ports ?? {}, authorized, () => {
          sessions.delete(sessionId)
          for (const task of tasks.values()) {
            try { task.dispose() } catch { /* an unsaved precharge is still billed by receipt recovery */ }
          }
          tasks.clear()
        }, (kind, sourceId) => {
          const affected: string[] = []
          for (const [id, task] of tasks) {
            const chosen = task.input.chosen
            const matches = kind === 'run' ? id === sourceId : kind === 'paper' ? !!chosen.papers :
              chosen.github?.sourceIds.some(s => !sourceId || s === sourceId)
            if (!matches) continue
            tasks.delete(id)
            affected.push(id)
            task.revoke()
          }
          return affected
        })
        sessions.set(sessionId, { access, tasks })
      }
      const view = await details(sessionId, access.revision, signal)
      signal.throwIfAborted()
      if (selecting.get(sessionId) !== attempt) changed()
      return view
    } catch (error) {
      if (!prior && selecting.get(sessionId) === attempt) sessions.get(sessionId)?.access.close()
      throw error
    } finally {
      if (selecting.get(sessionId) === attempt) selecting.delete(sessionId)
    }
  }

  async function details(sessionId: string, revision: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const { access } = bound({ sessionId, revision }, true)
    await access.renew()
    signal.throwIfAborted()
    const recent = db().recent(access.owner).map(({ runId, stage, status, restoreRequired }) =>
      ({ runId, stage, status, restoreRequired }))
    const view = await access.view(recent)
    signal.throwIfAborted()
    return view
  }

  async function inspect(session: Session, runId: string, signal: AbortSignal, review?: ReviewInput): Promise<RunView> {
    const { access, tasks } = session
    signal.throwIfAborted()
    access.guard()
    const row = db().get(access.owner, runId)
    if (row.status === 'revoked') changed()
    const task = tasks.get(runId)
    if (!task) {
      if (review) changed()
      return receiptView(row)
    }
    await task.read(signal)
    signal.throwIfAborted()
    access.guard()
    if (tasks.get(runId) !== task) changed()
    if (review) task.review(review)
    const view = structuredClone(task.view)
    // The reference is enough to request an explicit recheck. Polls and
    // repeated create requests should not carry the source data back.
    if (view.report?.localTrial) {
      view.report.evidence = view.report.evidence.map(({ ref }) => ({ ref, title: '', upstream: '', quote: '' }))
    }
    return view
  }

  function prepare(session: Session, input: RunInput, signal: AbortSignal, onSettled?: (view: RunView) => void) {
    const { access } = session
    signal.throwIfAborted()
    access.guard()
    input = structuredClone(input)
    const { authorization, binding } = identify(access, input)
    const { row, fresh } = db().create(access.owner, access.project.principal, input, binding, !busy(session))
    if (!fresh) return row.runId
    return new BrainstormTask(access, db(), row, input, authorization, undefined, onSettled)
  }

  async function submit(session: Session, input: RunInput, signal: AbortSignal) {
    const task = prepare(session, input, signal)
    if (typeof task === 'string') return inspect(session, task, signal)
    return remember(session, task)
  }

  function prepareResume(session: Session, runId: string, input: ResumeInput, signal: AbortSignal) {
    const { access, tasks } = session
    signal.throwIfAborted()
    access.guard()
    input = structuredClone(input)
    const intent = fingerprint('resume', runId, input)
    if (db().replay(access.owner, input.requestId, intent)) return
    if (busy(session)) throw new ApiError(429, 'Another run is active', 'BUSY')
    const old = tasks.get(runId)
    const restored = input.restore ?? old?.input
    if (!restored || !input.confirm || input.online !== restored.chosen.online ||
      fingerprint(input.model) !== fingerprint(restored.model)) changed()
    const { authorization, binding } = identify(access, restored)
    if (old && old.authorization !== authorization) changed()
    const row = db().resume(access.owner, runId, binding, input.requestId, intent)
    if (!row) return
    return new BrainstormTask(access, db(), row, restored, authorization, old?.journal, old?.onTreeUpdate)
  }

  async function resume(session: Session, runId: string, input: ResumeInput, signal: AbortSignal) {
    const next = prepareResume(session, runId, input, signal)
    return next ? remember(session, next) : inspect(session, runId, signal)
  }

  function revoke(sessionId: string) {
    selecting.delete(sessionId)
    sessions.get(sessionId)?.access.close()
  }

  function closeAll() {
    selecting.clear()
    for (const { access } of sessions.values()) access.close()
    receipts?.close()
    receipts = undefined
    projects?.close()
    projects = undefined
  }

  return {
    revoke, closeAll, close: closeAll, details,
    snapshot(sessionId: string) {
      const state = off(sessionId)
      const access = sessions.get(sessionId)?.access
      if (!access) return { ...state, signal: undefined }
      if (!access.current() || !state.available.length) {
        access.close()
        return { ...state, signal: undefined }
      }
      return {
        ...state, selection: access.selection, revision: access.revision, signal: access.controller.signal,
      }
    },
    state(sessionId: string) {
      const active = sessions.get(sessionId)?.access
      if (active && !active.current()) active.close()
      if (sessions.has(sessionId)) changed()
      return off(sessionId)
    },
    select,
    watch(key: Bound, signal: AbortSignal) { return bound(key, true).access.watch(signal) },
    async open(key: Bound, signal: AbortSignal) {
      const session = bound(key)
      const { access, tasks } = session
      await access.renew()
      signal.throwIfAborted()
      return {
        trees() {
          signal.throwIfAborted()
          access.guard()
          return openTrees(projects ??= new ResearchTrees(options.home), session, signal, {
            inspect: runId => inspect(session, runId, signal),
            recover(owner, runId) {
              // A different live tab may own the run. Only recover from its durable
              // charge ledger after a restart, never read from that tab's source grants.
              for (const other of sessions.values()) if (other.tasks.has(runId)) return
              const view = receiptView(db().get(owner, runId))
              if (view.status === 'completed') {
                // Crash between writing the billing receipt and saving results. A charge
                // alone cannot establish a finding.
                view.status = 'stopped'
                view.reasons = ['interrupted']
              }
              return view
            },
            prepare(input, settled) {
              const task = prepare(session, input, signal, settled)
              if (typeof task === 'string') changed()
              return task
            },
            resume(task, requestId) {
              const next = prepareResume(session, task.view.runId, {
                requestId, confirm: true, online: false, model: task.input.model,
              }, signal)
              if (!next) changed()
              return next
            },
            start(task) { remember(session, task) },
          })
        },
        create: (input: RunInput) => submit(session, input, signal),
        get: (runId: string) => inspect(session, runId, signal),
        resume: (runId: string, input: ResumeInput) => resume(session, runId, input, signal),
        review: (runId: string, input: ReviewInput) => inspect(session, runId, signal, input),
        async stop(runId: string, requestId: string) {
          signal.throwIfAborted()
          access.guard()
          db().get(access.owner, runId)
          const task = tasks.get(runId)
          if (task) task.stop('cancelled', requestId)
          else db().command(access.owner, requestId, fingerprint('stop', runId))
          return inspect(session, runId, signal)
        },
        async verify(runId: string, digest: string) {
          signal.throwIfAborted()
          access.guard()
          const task = tasks.get(runId)
          if (!task) {
            if (db().get(access.owner, runId).status === 'revoked') changed()
            throw ApiError.notFound('Unknown run')
          }
          const original = await task.read(signal, digest)
          signal.throwIfAborted()
          access.guard()
          if (tasks.get(runId) !== task) changed()
          return original
        },
      }
    },
  }
}

export type BrainstormHost = ReturnType<typeof createBrainstormHost>
// Load only owners explicitly selected for this session. No private listing or store
// lookup is needed to display the choices already confirmed in the desktop.
export async function desktopSources(selection: ResearchSelection | undefined): Promise<SourcePorts> {
  const paperHost = selection?.papers ? (await import('../library/host.js')).paperHost : undefined
  const githubHost = selection?.github ? (await import('../github/host.js')).githubHost : undefined
  return {
    paperHost, githubHost,
    grant: (kind, sessionId) => kind === 'paper'
      ? paperHost?.sourceGrant(sessionId)
      : githubHost?.sourceGrant(sessionId),
  }
}

export const brainstormHost = createBrainstormHost({
  async project(sessionId) {
    const project = await projectForSession(sessionId)
    const { researchSelection } = await import('../selection.js')
    return { ...project, selection: researchSelection(sessionId) }
  },
  sources: project => desktopSources(project.selection),
})
