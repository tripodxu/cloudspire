import { ApiError } from '@/api/client'
import { connectionRequest } from '@/api/connectionScope'
import { wsManager } from '@/api/websocket'
import type { Selection } from '@/components/research/library/libraryApi'
import { acquireLibrary } from '@/components/research/library/libraryLease'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { isSideChatSession } from '@/lib/sideChatSessions'
import { useChatStore } from '@/stores/chatStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { expireSelectionScope } from '@/stores/selectionScope'
import { useSessionStore } from '@/stores/sessionStore'
import { useTabStore } from '@/stores/tabStore'
import { matches, requireSelectionScope } from './selectionChat'

// A stop or a selection change can revoke the paired CLI while the original
// library remains open. Observe only this chat, never create a socket here.
function watchChat(chatId: string, paperScope: string, release: () => void) {
  let detach: (() => void) | undefined
  const stop = useChatStore.subscribe((state, previous) => {
    const status = state.sessions[chatId]?.connectionState
    const before = previous.sessions[chatId]?.connectionState
    // A question prefill can create an idle draft before its first connection.
    if (status === before || (!before && status === 'disconnected')) return
    if (status === 'connected') {
      detach ??= wsManager.onMessage(chatId, message => {
        if (message.type === 'system_notification' && message.subtype === 'paper_library_revoked' &&
            (message.paperScope === undefined || message.paperScope === paperScope)) release()
      })
    } else if (status !== 'connecting') release()
  })
  return () => {
    stop()
    detach?.()
  }
}

// Only for a reviewed selection already bound to a new chat by the local server.
// The automatic workspace goes away as soon as its paired chat takes focus.
export async function openPairedChat(selection: Selection, ownerSignal: AbortSignal, title: string): Promise<void> {
  ownerSignal.throwIfAborted()
  const { sessionId, chatId, paperScope } = selection
  const changed = () => new ApiError(409, 'Selection changed')
  if (!chatId || !paperScope || chatId === sessionId || !selection.picks.length || !selection.selection.papers ||
      isSideChatSession(sessionId) || isSideChatSession(chatId)) throw changed()

  const session = (id: string) => useSessionStore.getState().sessions.find(s =>
    s.id === id && !s.archived && s.workDirExists !== false)
  const workDir = session(sessionId)?.workDir
  const profile = useServerConnectionStore.getState().activeProfileId
  const sourceTab = useTabStore.getState().activeTabId
  const paired = connectionRequest()
  const { signal } = paired
  const release = () => paired.abort()
  let opened = false
  const check = () => {
    const server = useServerConnectionStore.getState()
    const { tabs, activeTabId } = useTabStore.getState()
    const target = session(chatId)
    const source = tabs.find(tab => tab.sessionId === sourceTab)
    const fromOwner = source?.type === 'session' && sourceTab === sessionId ||
      source?.type === 'papers' && source.sourceSessionId === sessionId
    const active = opened
      ? activeTabId === chatId && tabs.some(tab => tab.type === 'session' && tab.sessionId === chatId)
      : activeTabId === sourceTab
    if (!active || !fromOwner || !tabs.some(tab => tab.type === 'session' && tab.sessionId === sessionId) ||
        !workDir || session(sessionId)?.workDir !== workDir || !target || target.workDir !== workDir ||
        target.agentProfile === 'lean' || target.runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID ||
        server.activeMode !== 'local' || server.switching ||
        server.activeProfileId !== profile) release()
  }

  const unsubscribe = [
    useTabStore.subscribe(check), useSessionStore.subscribe(check), useServerConnectionStore.subscribe(check),
    watchChat(chatId, paperScope, release),
  ]
  signal.addEventListener('abort', () => {
    unsubscribe.forEach(stop => stop())
    expireSelectionScope(chatId, paperScope)
  }, { once: true })
  ownerSignal.addEventListener('abort', release, { signal })
  try {
    check()
    signal.throwIfAborted()
    const reader = await acquireLibrary(sessionId, signal)
    reader.api.signal.throwIfAborted()
    reader.api.signal.addEventListener('abort', release, { signal })
    reader.subscribe(release)
    if (reader.state.revision !== selection.revision) throw changed()
    const current = await reader.api.state()
    if (current.chatId !== chatId || current.paperScope !== paperScope || !matches(current, selection)) throw changed()
    signal.throwIfAborted()
    // The switch synchronously unmounts the previous reader. Only the new
    // reference survives, and only while both tabs and the grant remain valid.
    requireSelectionScope(current)
    ownerSignal.removeEventListener('abort', release)
    opened = true
    useTabStore.getState().openTab(chatId, title, 'session')
    check()
    signal.throwIfAborted()
  } catch (error) {
    release()
    throw error
  }
}
