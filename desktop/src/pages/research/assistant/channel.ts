import { create } from 'zustand'
import { getAuthToken } from '@/api/client'
import type { Selection } from '@/components/research/library/libraryApi'
import type { Locale, TranslationKey } from '@/i18n'
import type { UIMessage } from '@/types/chat'
import type { RunView } from '@/pages/research/brainstorm/client'
import { folderListingScope, folderReadingScope, refersToFolderResources, validTreeRequest, type ResearchRequest, type TreeIndex } from './intent'
import type { Progress, ResearchSession } from './run'
import { currentResearchRequest, stripResearchGuidance } from '../../../../../src/shared/researchRequest'
import { researchTopics } from '../../../../../src/shared/researchTopics'
import type { LocalDiscovery } from './localDiscovery'
import type { ResearchTarget } from './study'
import { observeStudySubmissions } from './studySubmission'
import type { TableReportSource } from './trials'
import { ResearchWorkspace, type ResearchModules } from './workspace'

type Turn = {
  request: ResearchRequest
  target?: ResearchTarget
  language: Locale
}
type AgentProgress = { recording?: boolean; error?: TranslationKey; local?: LocalDiscovery; searching?: boolean }
type Active = {
  sessionId: string
  enabled: boolean
  turn?: Turn
  worker?: ResearchSession
  index?: TreeIndex
  progress?: Progress
  busy?: boolean
  workspace?: ResearchWorkspace
  modules?: ResearchModules
  picks?: Selection['picks']
  repository?: ResearchRequest['selectedRepository']
  agent?: AgentProgress & { id: string; lifetime: AbortController }
}

// The retained chat owns this ephemeral channel. Never serialize paths, excerpts,
// result text or grants to session messages, prompt history or local storage.
export const useResearchChannel = create<{ active?: Active; draft?: symbol; openPanel?: string }>(() => ({}))
let releasing = Promise.resolve()

function release(worker?: ResearchSession | ResearchWorkspace) {
  if (!worker) return
  releasing = Promise.allSettled([releasing, worker.close()]).then(() => undefined)
}

export function clearResearch(sessionId: string, keepMode = false) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId !== sessionId) return
  const { workspace, modules } = active
  const keep = keepMode && active.enabled
  useResearchChannel.setState({ active: keep ? { sessionId, enabled: true, workspace, modules } : undefined })
  active.agent?.lifetime.abort()
  if (!keep) release(workspace)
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
      sessionId: latest.sessionId, enabled: latest.enabled, workspace: latest.workspace, modules: latest.modules,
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
  const next: Active = { ...(active?.sessionId === sessionId ? active : {}), sessionId, enabled }
  if (!next.workspace && getAuthToken()) {
    const current = () => useResearchChannel.getState().active
    const workspace: ResearchWorkspace = new ResearchWorkspace(sessionId, releasing, modules => {
      const latest = current()
      if (latest?.workspace === workspace) useResearchChannel.setState({ active: {
        ...latest, modules,
        ...(modules.papers !== 'ready' && { picks: undefined }),
        ...(modules.github !== 'ready' && { repository: undefined }),
        ...(latest.agent?.local && (modules.github !== 'ready' || modules.papers !== 'ready') &&
          { agent: { ...latest.agent, local: undefined } }),
      } })
    }, () => {
      if (current()?.workspace === workspace) clearResearch(sessionId)
    })
    next.workspace = workspace
    next.modules = workspace.status
    next.worker?.joinWorkspace(workspace)
    observeStudySubmissions(sessionId, workspace.signal, message => submittedStudy(sessionId, message))
  }
  useResearchChannel.setState({ active: next })
}

// Only an optimistic message from this submission can initiate a project.
// Opening the switch on an old conversation must never rewrite its history.
export function submittedStudy(sessionId: string, message: UIMessage | undefined, priorId?: string) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId !== sessionId || !active.enabled || !active.workspace || active.busy ||
      message?.type !== 'user_text' || message.id === priorId || message.pending || message.optimisticQueued) return
  if (active.agent?.id === message.id || message.teammateFrom || message.scheduledTask || message.collaboration ||
      !currentResearchRequest(message.modelContent ?? '')) return
  const { workspace } = active
  if (active.turn || active.worker || active.progress) clearResearch(sessionId, true)
  active.agent?.lifetime.abort()
  const lifetime = new AbortController()
  const agent = { id: message.id, lifetime, searching: true }
  useResearchChannel.setState({ active: { sessionId, enabled: true, modules: active.modules, workspace, agent } })

  function patch(fields: AgentProgress, index?: TreeIndex) {
    const latest = useResearchChannel.getState().active
    if (lifetime.signal.aborted || latest?.agent?.lifetime !== lifetime || latest.workspace !== workspace) return
    useResearchChannel.setState({ active: {
      ...latest, agent: { ...latest.agent, ...fields }, ...(index && { index }),
    } })
  }
  // Only metadata is read here. Local hits never enter the public index,
  // model prompt, replay transcript or the retained project tree.
  const question = stripResearchGuidance(message.content).content
  const topics = researchTopics(question)
  const phrase = topics.status === 'ready' ? topics.paper ?? topics.repository : undefined
  void workspace.discoverLocal(question, lifetime.signal, phrase)
    .then(local => patch({ local, searching: false }))
    .catch(() => patch({ searching: false }))
  void import('./watchStudy').then(({ watchStudy }) =>
    watchStudy(sessionId, message.id, lifetime.signal, workspace, patch),
  ).catch(() => patch({ recording: false, error: 'research.tree.unsaved' }))
}

export function stagePapers(sessionId: string, selection: Selection, use: boolean) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId !== sessionId || !active.enabled || selection.sessionId !== sessionId ||
      !selection.selection.papers || !selection.revision || !active.workspace || active.workspace.closed ||
      active.modules?.papers !== 'ready' || selection.revision !== active.workspace.paperRevision) return false
  if (!use && (!active.picks || active.picks.length === selection.picks.length && active.picks.every((pick, i) => {
    const next = selection.picks[i]!
    return pick.id === next.id && pick.revision === next.revision &&
      pick.sourceId === next.sourceId && pick.sourceRevision === next.sourceRevision
  }))) return false
  if (use && (active.busy || !selection.picks.length)) return false
  useResearchChannel.setState({ active: { ...active, picks: use ? selection.picks : undefined } })
  return true
}

export function stageRepository(sessionId: string, repository?: ResearchRequest['selectedRepository']) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId !== sessionId || !active.enabled || active.busy || !active.workspace ||
      active.workspace.closed || active.modules?.github !== 'ready') return false
  useResearchChannel.setState({ active: { ...active, repository } })
  return true
}

export function unstagePapers(sessionId: string) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId === sessionId && active.picks) useResearchChannel.setState({ active: { ...active, picks: undefined } })
}

// Only opaque identifiers survive a closed tree in this live chat. A delayed
// close from an old worker must not redirect a new tab's follow-up.
export function rememberTree(owner: ResearchSession | ResearchWorkspace, index?: TreeIndex) {
  const { active } = useResearchChannel.getState()
  if (!active?.enabled || (active.worker !== owner && active.workspace !== owner) || owner.closed ||
      active.busy || active.agent?.recording) return
  useResearchChannel.setState({ active: { ...active, index } })
}

export function startResearch(sessionId: string, turn: Turn) {
  const { active } = useResearchChannel.getState()
  if (active?.sessionId === sessionId && active.busy) return false
  const { request } = turn
  if ((request.tree || request.atNode) && !validTreeRequest(request)) return false
  if (request.selectedPapers || request.selectedRepository) {
    if (!active?.enabled || active.sessionId !== sessionId || !request.innovate || request.confirmFollow || request.sync ||
        request.selectedPapers !== active.picks || request.selectedRepository !== active.repository || request.reuse ||
        request.resourceFollowUp || request.inventoryFollowUp || request.tableFollowUp || request.samples.length || request.folders.length ||
        request.papers.length || request.dataset || request.tableHeader || request.folderScope || request.materials.length ||
        (active.repository ? request.repositories.length !== 1 || request.repositories[0] !== active.repository.name
          : request.repositories.length)) return false
  }
  if (request.resourceFollowUp) {
    if (!active || active.sessionId !== sessionId || active.enabled !== request.innovate ||
        !active.worker || active.worker.closed || active.progress?.stage !== 'ready' || active.progress.error ||
        !active.progress.folder?.resources || !active.worker.hasFolderSelection || !request.localOnly ||
        !refersToFolderResources(request.question) || !folderReadingScope(request.question) ||
        request.sync || request.confirmFollow || request.reuse || request.inventoryFollowUp || request.tableFollowUp ||
        request.tree || request.atNode || request.catalogOnly || request.dataset || request.tableHeader || request.folderScope ||
        request.samples.length || request.papers.length || request.folders.length || request.repositories.length || request.materials.length) return false
  }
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
  const recheck = request.localOnly && request.innovate && request.folderCheck && active?.enabled &&
    active.turn?.request.folderCheck && active.turn.request.folders[0] === request.folders[0] &&
    active.progress?.folderReview && !active.progress.error && !active.worker?.closed
  const previous = (request.reuse || request.tableFollowUp || request.resourceFollowUp || request.atNode || recheck) &&
    active?.sessionId === sessionId ? active.worker : undefined
  const { atNode } = request
  if (atNode && (!active?.enabled || active.sessionId !== sessionId || active.agent?.recording ||
      (previous ? previous.closed : !active.workspace?.study || active.workspace.closed) ||
      active.index?.id !== atNode.id || !active.index.nodeIds.includes(atNode.nodeId))) return false
  if (request.reuse && !previous?.reusable) return false
  const prior = previous && active?.turn?.request
  const listing = prior?.inventoryFollowUp && active?.progress?.folder?.resources && folderListingScope(prior.question)
    ? prior.question : undefined
  if (request.tableFollowUp) {
    if (listing) return false
    if (!previous || previous.closed || !request.localOnly || !request.samples.length || active?.progress?.stage !== 'ready' ||
        active.progress.error) return false
    if (!active.progress.tables?.length) {
      const paths = previous.folderTables
      if (!active.progress.folder || !paths || request.samples.length !== paths.length ||
          request.samples.some((path, index) => path !== paths[index])) return false
    }
  }
  const retain = active?.sessionId === sessionId && active.enabled && request.innovate
  const reopen = retain && request.tree && !request.question
  if (reopen && active.agent?.recording) return false
  if (!previous && active) clearResearch(active.sessionId, retain)
  useResearchChannel.setState({ active: {
    sessionId, enabled: request.innovate, turn, worker: previous, busy: !request.confirmFollow,
    ...(retain && { workspace: active.workspace, modules: active.modules }),
    index: previous || atNode || reopen ? active?.index : undefined,
  } })
  if (!request.confirmFollow) void dispatch(sessionId, turn, request.resourceFollowUp ? listing : undefined)
  return true
}

export function updateResearchReview(worker: ResearchSession, view: RunView) {
  const { active } = useResearchChannel.getState()
  if (active?.worker !== worker || active.busy || !active.progress) return
  const runs = worker.acceptReview(view)
  if (!runs) return
  useResearchChannel.setState({ active: { ...active, progress: { ...active.progress, runs } } })
  if (!worker.treeIndex) return
  void worker.recordResults(runs).then(recordError => {
    const latest = useResearchChannel.getState().active
    if (latest?.worker !== worker || latest.busy || latest.progress?.runs !== runs) return
    useResearchChannel.setState({ active: {
      ...latest, index: worker.treeIndex, progress: { ...latest.progress, recordError },
    } })
  }).catch(() => { /* The source selection was closed while updating the record. */ })
}

export function confirmFollow(sessionId: string) {
  const active = useResearchChannel.getState().active
  const turn = active?.turn
  if (!turn?.request.confirmFollow || active?.sessionId !== sessionId) return
  startResearch(sessionId, { ...turn, request: { ...turn.request, confirmFollow: false } })
}

async function dispatch(sessionId: string, turn: Turn, listing?: string) {
  const current = () => useResearchChannel.getState().active
  const patch = (fields: Partial<Active>) => {
    const active = current()
    if (active?.turn === turn) useResearchChannel.setState({ active: { ...active, ...fields } })
  }
  let worker = current()?.worker
  try {
    const { ResearchSession, assistantError } = await import('./run')
    const workspace = current()?.workspace
    await Promise.all([releasing, workspace?.ready])
    if (current()?.turn !== turn) return
    const lost = () => {
      const latest = current()
      if (!latest || latest.worker !== worker) return
      useResearchChannel.setState({ active: {
        sessionId, enabled: !!latest.workspace, workspace: latest.workspace, modules: latest.modules,
        progress: { stage: 'ready', error: 'research.brainstorm.changed', runs: [] },
      } })
    }
    worker ??= new ResearchSession(sessionId, lost, workspace)
    patch({ worker })
    try {
      await worker.run(turn.request, turn.language, turn.target, progress => patch({ progress }), listing)
      // A manually opened project can differ from the source worker's automatic record.
      const preserve = turn.request.tree && current()?.index && (!turn.request.question || turn.request.atNode)
      patch({ busy: false, ...(!preserve && worker.treeIndex && { index: worker.treeIndex }) })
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
