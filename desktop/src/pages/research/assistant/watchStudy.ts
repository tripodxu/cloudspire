import { ensureLocaleLoaded, translate, type TranslationKey } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { researchLanguage } from '../../../../../src/shared/researchLanguage'
import { messageFor, type BrainstormClient } from '@/pages/research/brainstorm/client'
import { useChatStore } from '@/stores/chatStore'
import type { UIMessage } from '@/types/chat'
import type { TreeIndex } from './intent'
import { studyPath, type StudyPath } from './studyPath'
import type { ResearchWorkspace } from './workspace'

type Update = (fields: { recording?: boolean; error?: TranslationKey }, index?: TreeIndex) => void

// Only the bounded questions in a plan receipt are copied to project notes.
// Keep attachments, path-rich prompts, tool responses and reasoning out of it.
// Notes are unverified. The separate report attachment route handles evidence.
export async function recordStudyPlan(
  client: BrainstormClient, path: StudyPath, signal: AbortSignal, update: Update,
) {
  if (!path.objectives.length) return
  const title = path.objectives[0]!.question
  const language = researchLanguage(path.question, useSettingsStore.getState().locale)
  await ensureLocaleLoaded(language)
  const t = (key: TranslationKey) => translate(language, key)
  signal.throwIfAborted()
  let tree = await client.createTree({ requestId: crypto.randomUUID(), question: title })
  signal.throwIfAborted()
  const root = tree.nodes[0]
  if (!root || root.kind !== 'question' || tree.question !== title) throw new Error('Project changed')
  const index = () => ({ id: tree.id, nodeIds: tree.nodes.map(node => node.id) })
  update({ recording: true }, index())
  for (const objective of path.objectives) {
    const text = [objective.question, t('research.workspace.alternative') + ' · ' + objective.alternative,
      t('research.workspace.method') + ' · ' + objective.test].join('\n')
    signal.throwIfAborted()
    const next = await client.tree(tree.id, {
      requestId: crypto.randomUUID(), expectedRevision: tree.revision, nodeId: root.id, action: 'add', kind: 'plan', text,
    })
    signal.throwIfAborted()
    if (next.id !== tree.id || next.revision <= tree.revision || !next.nodes.some(row =>
      row.parentId === root.id && row.kind === 'plan' && row.status === 'unverified' && row.text === text &&
      !tree.nodes.some(previous => previous.id === row.id))) throw new Error('Plan receipt changed')
    tree = next
    update({ recording: true }, index())
  }
  update({ recording: false }, index())
}

export function watchStudy(
  sessionId: string, id: string, signal: AbortSignal, workspace: ResearchWorkspace, update: Update,
) {
  if (signal.aborted) return
  let last: readonly UIMessage[] | undefined
  const unsubscribe = useChatStore.subscribe(check)
  function stop() {
    unsubscribe()
    signal.removeEventListener('abort', stop)
  }
  function check() {
    const messages = useChatStore.getState().sessions[sessionId]?.messages
    if (!messages) return stop()
    if (last === messages) return
    last = messages
    const path = studyPath(messages)
    if (!path || path.id !== id) return stop()
    if (!path.objectives.length) return
    stop()
    update({ recording: true })
    // The first configured turn can replace a prewarmed CLI. Acquire the
    // post-startup binding before the first write, never replay a write after
    // a lost response. The session and turn signals fence the asynchronous open.
    void workspace.connect(true, undefined, signal).then(async study => {
      if (signal.aborted) return
      if (study.selection.treeVersion !== 1 || workspace.closed) {
        return update({ recording: false, error: 'research.tree.unavailable' })
      }
      await recordStudyPlan(study.client, path, signal, update)
    }).catch(error => {
      if (!signal.aborted) update({ recording: false, error: messageFor(error) })
    })
  }
  signal.addEventListener('abort', stop, { once: true })
  check()
}
