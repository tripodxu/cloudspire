import { create } from 'zustand'
import type { Locale } from '@/i18n'
import type { RunView } from '@/pages/research/brainstorm/client'
import { validTreeRequest, type ResearchRequest, type TreeIndex } from './intent'
import type { Progress, ResearchSession } from './run'
import type { ResearchTarget } from './study'
import type { TableReportSource } from './trials'

type Turn = {
  request: ResearchRequest
  target?: ResearchTarget
  language: Locale
}
type Active = {
  sessionId: string
  enabled: boolean
  turn?: Turn
  worker?: ResearchSession
  index?: TreeIndex
  progress?: Progress
  busy?: boolean
}

// The visible chat owns this ephemeral channel. Never serialize paths, excerpts,
// result text or grants to session messages, prompt history or local storage.
export const useResearchChannel = create<{ active?: Active }>(() => ({}))
let releasing = Promise.resolve()

function release(worker?: ResearchSession) {
  if (!worker) return
  releasing = Promise.all([releasing, worker.close()]).then(() => undefined)
}

export function clearResearch(sessionId: string, keepMode = false) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId !== sessionId) return
  useResearchChannel.setState({ active: keepMode && active.enabled ? { sessionId, enabled: true } : undefined })
  release(active.worker)
}

export async function verifyTableReport(source: TableReportSource) {
  const { active } = useResearchChannel.getState()
  if (!active?.progress?.tables?.some(table => table.report === source) || active.progress.error ||
      active.busy || !active.worker || active.worker.closed) return false
  const valid = await source.verify()
  // Never invalidate the next question or hand an old selection to a new tab.
  const latest = useResearchChannel.getState().active
  if (latest?.progress !== active.progress || latest.worker !== active.worker || latest.busy || active.worker.closed) return false
  if (!valid) {
    useResearchChannel.setState({ active: {
      sessionId: latest.sessionId, enabled: latest.enabled,
      progress: { stage: 'ready', runs: [], error: 'research.brainstorm.changed' },
    } })
    release(active.worker)
  }
  return valid
}

export function setResearchEnabled(sessionId: string, enabled: boolean) {
  const { active } = useResearchChannel.getState()
  if (!enabled) return clearResearch(sessionId)
  if (active && active.sessionId !== sessionId) clearResearch(active.sessionId)
  useResearchChannel.setState({
    active: { ...(active?.sessionId === sessionId ? active : {}), sessionId, enabled },
  })
}

// Only opaque identifiers survive a closed tree in this live chat. A delayed
// close from an old worker must not redirect a new tab's follow-up.
export function rememberTree(worker: ResearchSession, index?: TreeIndex) {
  const { active } = useResearchChannel.getState()
  if (active?.worker !== worker || worker.closed || active.busy || !active.enabled) return
  useResearchChannel.setState({ active: { ...active, index } })
}

export function startResearch(sessionId: string, turn: Turn) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId === sessionId && active.busy) return false
  const { request } = turn
  if ((request.tree || request.atNode) && !validTreeRequest(request)) return false
  if (request.inventoryFollowUp) {
    // The current read-only snapshot is the entire scope. Never dispatch
    // this follow-up to a worker or reopen a table to read its rows.
    if (active?.sessionId !== sessionId || !active.worker || active.worker.closed ||
        active.progress?.stage !== 'ready' || active.progress.error ||
        !(active.progress.dataset || active.progress.tableHeader || active.progress.folder) || !request.localOnly ||
        request.reuse || request.sync || request.confirmFollow || request.tableFollowUp ||
        request.dataset || request.tableHeader || request.folderScope || request.samples.length || request.papers.length ||
        request.folders.length || request.repositories.length || request.materials.length) return false
    useResearchChannel.setState({ active: { ...active, turn } })
    return true
  }
  const previous = (request.reuse || request.tableFollowUp || request.atNode) && active?.sessionId === sessionId ? active.worker : undefined
  const { atNode } = request
  if (atNode && (!previous || previous.closed || !active?.enabled ||
      active.index?.id !== atNode.id || !active.index.nodeIds.includes(atNode.nodeId))) return false
  if (request.reuse && !previous?.reusable) return false
  if (request.tableFollowUp) {
    if (!previous || previous.closed || !request.localOnly || !request.samples.length || active?.progress?.stage !== 'ready' ||
        active.progress.error) return false
    if (!active.progress.tables?.length) {
      const paths = previous.folderTables
      if (!active.progress.folder || !paths || request.samples.length !== paths.length ||
          request.samples.some((path, index) => path !== paths[index])) return false
    }
  }
  if (!previous && active) clearResearch(active.sessionId)
  useResearchChannel.setState({ active: {
    sessionId, enabled: request.innovate, turn, worker: previous, busy: !request.confirmFollow,
    index: previous ? active?.index : undefined,
  } })
  if (!request.confirmFollow) void dispatch(sessionId, turn)
  return true
}

export function updateResearchReview(worker: ResearchSession, view: RunView) {
  const { active } = useResearchChannel.getState()
  if (active?.worker !== worker || active.busy || !active.progress) return
  const runs = worker.acceptReview(view)
  if (runs) useResearchChannel.setState({ active: { ...active, progress: { ...active.progress, runs } } })
}

export function confirmFollow(sessionId: string) {
  const active = useResearchChannel.getState().active
  const turn = active?.turn
  if (!turn?.request.confirmFollow || active?.sessionId !== sessionId) return
  startResearch(sessionId, { ...turn, request: { ...turn.request, confirmFollow: false } })
}

async function dispatch(sessionId: string, turn: Turn) {
  const current = () => useResearchChannel.getState().active
  const patch = (fields: Partial<Active>) => {
    const active = current()
    if (active?.turn === turn) useResearchChannel.setState({ active: { ...active, ...fields } })
  }
  let worker = current()?.worker
  try {
    const { ResearchSession, assistantError } = await import('./run')
    await releasing
    if (current()?.turn !== turn) return
    const lost = () => {
      if (current()?.worker !== worker) return
      useResearchChannel.setState({ active: {
        sessionId, enabled: false, progress: { stage: 'ready', error: 'research.brainstorm.changed', runs: [] },
      } })
    }
    worker ??= new ResearchSession(sessionId, lost)
    patch({ worker })
    try {
      await worker.run(turn.request, turn.language, turn.target, progress => patch({ progress }))
      patch({ busy: false })
    } catch (error) {
      if (current()?.turn !== turn) return
      const loaded = current()?.progress?.loaded
      const key = assistantError(error)
      const paths = key === 'research.assistant.trialNeeds' && worker?.folderTables
      const retry = paths ? { ...turn, request: {
        ...turn.request, folders: [], folderScope: undefined, samples: paths, localOnly: true,
      } } : turn
      patch({ busy: false, worker: undefined, turn: retry, progress: { stage: 'ready', runs: [], loaded, error: key } })
      release(worker)
    }
  } catch {
    patch({ worker: undefined, busy: false, progress: { stage: 'ready', runs: [], error: 'research.brainstorm.failed' } })
    release(worker)
  }
}
