import { ApiError } from '@/api/client'
import { sessionsApi } from '@/api/sessions'
import { bindSelectionScope, getSelectionScope } from '@/stores/selectionScope'
import { useSessionStore } from '@/stores/sessionStore'
import type { Locale } from '@/i18n'
import type { LibraryApi, Selection } from '@/components/research/library/libraryApi'

type Review = Pick<Selection, 'sessionId' | 'revision' | 'picks'>
export type PendingChat = Awaited<ReturnType<typeof sessionsApi.create>>

export function matches(value: Selection, review: Review) {
  return value.sessionId === review.sessionId && value.revision === review.revision &&
    value.picks.length === review.picks.length && value.picks.every((pick, i) => {
      const reviewed = review.picks[i]!
      return pick.id === reviewed.id && pick.sourceId === reviewed.sourceId &&
        pick.revision === reviewed.revision && pick.sourceRevision === reviewed.sourceRevision
    })
}

export function selectionNames(
  review: { sourceId: string; title?: string; file?: string }[], picks: Selection['picks'], metadata: string,
) {
  if (!picks.length || review.length !== picks.length || review.some((r, i) => r.sourceId !== picks[i]?.sourceId)) {
    throw new ApiError(409, null)
  }
  return review.map(({ title, file }, i) => {
    const pick = picks[i]!
    const revision = (pick.sourceRevision ?? pick.revision).slice(0, 10)
    return [title, file || metadata, revision].filter(Boolean).join(' · ')
  })
}

export function requireSelectionScope({ chatId, paperScope, sessionId, picks }: Selection, language?: Locale) {
  if (!chatId || !paperScope || !picks.length || sessionId === chatId) throw new ApiError(409, null)
  bindSelectionScope(chatId, { ownerId: sessionId, paperScope, count: picks.length, language })
  if (!getSelectionScope(chatId)?.active) throw new ApiError(409, null)
}

// Opening a tab before the server has bound its limited tool set would start
// an ordinary agent. Only return the exact reviewed, server-bound selection.
export async function bindSelectionChat(
  api: LibraryApi, sharing: Review, workDir: string, title: string,
  pending: { current?: PendingChat }, active: () => boolean, acknowledge?: (selection: Selection) => void,
  language?: Locale,
) {
  if (!active()) return
  let selection = await api.state()
  if (!active()) return
  if (!matches(selection, sharing) || selection.chatId && selection.chatId !== pending.current?.sessionId) {
    acknowledge?.(selection)
    throw new ApiError(409, null)
  }
  const target = pending.current ?? await sessionsApi.create({
    workDir, agentProfile: 'standard', permissionMode: 'default',
  }, { signal: api.signal, pinServer: true })
  if (!active()) return
  pending.current = target
  if (!selection.chatId) {
    try {
      selection = await api.chat(target.sessionId, sharing.picks)
    } catch (cause) {
      if (!active()) return
      // A lost receipt can follow a committed grant. Reconcile against the
      // original session and picks before considering any explicit retry.
      selection = await api.state()
      if (!active()) return
      if (!selection.chatId) {
        acknowledge?.(selection)
        throw cause
      }
    }
  }
  if (!active()) return
  acknowledge?.(selection)
  if (selection.chatId !== target.sessionId || !matches(selection, sharing)) throw new ApiError(409, null)
  requireSelectionScope(selection, language)
  pending.current = undefined
  const now = new Date().toISOString()
  const directory = target.workDir ?? workDir
  useSessionStore.getState().hydrateHistoricalSessions([{
    id: target.sessionId, title, createdAt: now, modifiedAt: now, messageCount: 0,
    workDir: directory, projectRoot: directory, workDirExists: true, projectPath: '',
    agentProfile: 'standard', permissionMode: 'default',
  }])
  return selection
}
