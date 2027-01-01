import { ensureLocaleLoaded, translate, type TranslationKey } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { researchLanguage } from '../../../../../src/shared/researchLanguage'
import { groundedResearchText } from '../../../../../src/shared/researchProse'
import { hasResearchLiteral, researchTopics } from '../../../../../src/shared/researchTopics'
import type { TreeNote } from '../../../../../src/shared/researchTree'
import { messageFor, type BrainstormClient } from '@/pages/research/brainstorm/client'
import { useChatStore } from '@/stores/chatStore'
import type { UIMessage } from '@/types/chat'
import type { TreeIndex } from './intent'
import { StudyBranches, type StudyBranch } from './studyBranches'
import { studyPath, type StudyPath } from './studyPath'
import type { ResearchWorkspace } from './workspace'

type Update = (fields: { recording?: boolean; error?: TranslationKey }, index?: TreeIndex) => void

type Plan = Pick<StudyPath, 'question' | 'objectives'>

// A matched plan can still contain an inline path or quotation. Keep its
// ordinal so later checks remain traceable without copying the private field.
function planTexts(path: Plan, t: (key: TranslationKey) => string) {
  const safe = (field: string) => field !== path.question.trim() && !/[\p{Cc}\p{Cs}]/u.test(field) &&
    !hasResearchLiteral(field) && researchTopics(field).status !== 'restricted' && groundedResearchText([field], () => [])
  return path.objectives.map(({ question, alternative, test }, index) => {
    const title = safe(question) ? question : t('research.plan.title') + ' #' + (index + 1)
    const fields = [title]
    if (safe(alternative)) fields.push(t('research.workspace.alternative') + ' · ' + alternative)
    if (safe(test)) fields.push(t('research.workspace.method') + ' · ' + test)
    return { title, text: fields.join('\n') }
  })
}

// Only the tree service may attach evidence or create findings. Every note
// from this channel is unverified, including a successfully reviewed result.
async function recordStudyPlan(client: BrainstormClient, path: Plan, signal: AbortSignal, update: Update) {
  const language = researchLanguage(path.question, useSettingsStore.getState().locale)
  await ensureLocaleLoaded(language)
  const t = (key: TranslationKey, number?: number) => translate(language, key, number ? { number } : undefined)
  const plans = planTexts(path, t)
  const { title } = plans[0]!
  signal.throwIfAborted()
  let tree = await client.createTree({ requestId: crypto.randomUUID(), question: title })
  signal.throwIfAborted()
  const root = tree.nodes[0]
  if (!root || root.kind !== 'question' || root.text !== title || tree.question !== title ||
      tree.nodes.length !== 1 || tree.revision !== 1) throw new Error('Project changed')
  const index = () => ({ id: tree.id, nodeIds: tree.nodes.map(node => node.id) })
  update({ recording: true }, index())

  async function append(nodeId: string, kind: TreeNote, text: string) {
    signal.throwIfAborted()
    const next = await client.tree(tree.id, {
      requestId: crypto.randomUUID(), expectedRevision: tree.revision, nodeId, action: 'add', kind, text,
    })
    signal.throwIfAborted()
    const note = next.nodes.at(-1)
    if (next.id !== tree.id || next.question !== title || next.revision !== tree.revision + 1 ||
        next.nodes.length !== tree.nodes.length + 1 || !note || note.parentId !== nodeId ||
        note.kind !== kind || note.status !== 'unverified' || note.text !== text || note.outdated ||
        tree.nodes.some((row, i) => row.id === note.id || row.id !== next.nodes[i]?.id)) {
      throw new Error('Study receipt changed')
    }
    tree = next
    update({ recording: true }, index())
    return note.id
  }

  const goals = new Map<string, string>()
  const notes: string[] = []
  for (const [i, objective] of path.objectives.entries()) {
    goals.set(objective.id, await append(root.id, 'plan', plans[i]!.text))
  }
  return async (branch: StudyBranch) => {
    const parent = branch.parent === undefined ? goals.get(branch.objective) : notes[branch.parent]
    if (!parent) throw new Error('Missing study branch')
    const text = branch.labels.map(key => t(key, branch.repair)).join(' · ')
    notes.push(await append(parent, branch.kind, text))
  }
}

export function watchStudy(
  sessionId: string, id: string, signal: AbortSignal, workspace: ResearchWorkspace, update: Update,
) {
  if (signal.aborted || workspace.closed) return
  const lifetime = new AbortController()
  const owner = lifetime.signal
  let last: readonly UIMessage[] | undefined
  let plan: Plan | undefined
  let notes: StudyBranch[] = []
  let append: Awaited<ReturnType<typeof recordStudyPlan>> | undefined
  let written = 0, busy = false, running = false, finished = false
  const unsubscribe = useChatStore.subscribe(check)
  const cancel = () => stop()
  function stop(error?: TranslationKey) {
    if (owner.aborted) return
    unsubscribe()
    signal.removeEventListener('abort', cancel)
    workspace.signal?.removeEventListener('abort', cancel)
    lifetime.abort()
    if (!signal.aborted && (busy || error)) update({ recording: false, ...(error && { error }) })
  }

  // There is one writer for this submission. While it awaits a revision,
  // incoming receipts extend the same queue. Never replay a lost write.
  async function drain(current: Plan) {
    busy = true
    update({ recording: true })
    try {
      if (!append) {
        // The first configured turn may replace the prewarmed CLI.
        const study = await workspace.connect(true, undefined, owner)
        owner.throwIfAborted()
        if (study.selection.treeVersion !== 1 || workspace.closed) return stop('research.tree.unavailable')
        append = await recordStudyPlan(study.client, current, owner, update)
      }
      while (written < notes.length) {
        owner.throwIfAborted()
        if (workspace.closed) return stop('research.tree.unavailable')
        await append(notes[written]!)
        written++
      }
      owner.throwIfAborted()
      busy = false
      update({ recording: false })
      if (finished) stop()
    } catch (error) {
      stop(messageFor(error))
    }
  }

  function check() {
    const session = useChatStore.getState().sessions[sessionId]
    if (!session || session.awaitingStopIdle || workspace.closed) return stop()
    const { messages } = session
    // The foreground can be idle while a background job still belongs to
    // this turn. Once both finish, drain only the receipts accepted so far.
    const sealed = finished
    if (session.chatState !== 'idle' || session.isPreparingTurn || session.cliRunState === 'running' ||
        session.awaitingReconnectSync) running = true
    else if (running || session.cliRunState === 'idle') finished = true
    if (last !== messages) {
      last = messages
      const branches = new StudyBranches()
      const path = studyPath(messages, branches)
      if (!path || path.id !== id) return stop()
      if (plan && (plan.question !== path.question || JSON.stringify(plan.objectives) !== JSON.stringify(path.objectives) ||
          JSON.stringify(notes) !== JSON.stringify(branches.notes.slice(0, notes.length)))) {
        return stop('research.brainstorm.changed')
      }
      if (!sealed && path.objectives.length && (!plan || branches.notes.length > notes.length)) {
        plan ??= { question: path.question, objectives: path.objectives }
        notes = branches.notes
        if (!busy) void drain(plan)
      }
    }
    if (finished && !busy) stop()
  }
  signal.addEventListener('abort', cancel, { once: true })
  workspace.signal?.addEventListener('abort', cancel, { once: true })
  check()
}
