import type { StoreApi } from 'zustand'
import { wsManager } from '../api/websocket'
import { hasRunningBackgroundTasks } from '../lib/backgroundTasks'
import { isSideChatSession } from '../lib/sideChatSessions'
import {
  areTeamMembersAllStopped,
  isAntigravitySwarmTeamName,
  isTeamPlanTerminal,
  isTeamRunning,
} from '../lib/teamRunning'
import { useCustomThemeStore } from './customThemeStore'
import { useTabStore, type Tab } from './tabStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamStore } from './teamStore'
import { changedSessionId, isRecoveringSessionCompletion, type PerSessionState } from './chatStore'

type HiddenSessionChatState = {
  sessions: Record<string, PerSessionState>
  disconnectSession: (sessionId: string, options?: { keepTranscript?: boolean }) => void
}

/**
 * Which sessions a client shows. On the desktop every open tab stays live,
 * active or not. The phone and tablet shells show one page at a time: the
 * rest of their tabs are only a way back, and keep their transcript cached.
 */
export type SessionDisplayScope = 'open-tabs' | 'active-tab'

/** Chat, team, member, subagent and legacy workbench tabs all read their session's socket. */
function tabReferences(tab: Tab): Array<string | undefined> {
  return [tab.sessionId, tab.sourceSessionId, tab.teamLeadSessionId, tab.workbenchSessionId]
}

function shownTabs(scope: SessionDisplayScope): Tab[] {
  const { tabs, activeTabId } = useTabStore.getState()
  if (scope === 'open-tabs') return tabs
  return tabs.filter((tab) => tab.sessionId === activeTabId)
}

function isActiveEphemeralSideSession(sessionId: string): boolean {
  if (!isSideChatSession(sessionId)) return false
  if (sessionId.startsWith('side-theme-')) {
    const themeStore = useCustomThemeStore.getState()
    return themeStore.studioOpen && themeStore.diySessionId === sessionId
  }
  return true
}

function isShown(sessionId: string, scope: SessionDisplayScope): boolean {
  return shownTabs(scope).some((tab) => tabReferences(tab).includes(sessionId))
}

/** The turn is still running, or it is the user's move (a prompt or question). */
export function hasForegroundWork(session: PerSessionState): boolean {
  return session.chatState !== 'idle' ||
    session.isPreparingTurn === true ||
    (session.queuedUserMessages?.length ?? 0) > 0 ||
    session.pendingPermission != null ||
    Object.keys(session.pendingPermissions ?? {}).length > 0 ||
    session.pendingComputerUsePermission != null ||
    Object.keys(session.pendingComputerUsePermissions ?? {}).length > 0
}

/**
 * The CLI reports `running` until its background tasks and the replies their
 * notifications trigger are all done. Before this connection has seen a run
 * state, a background task the session still shows is the best evidence left.
 */
export function isCliStillWorking(session: PerSessionState): boolean {
  if (session.cliRunState) return session.cliRunState === 'running'
  return hasRunningBackgroundTasks(session.backgroundAgentTasks)
}

/**
 * Whether a terminal plan applies to the currently active team rather than an
 * older team/incarnation or a child member-addition plan (`parentPlanId`) whose
 * cancellation/failure leaves the parent team running.
 */
function planTerminatesActiveTeam(
  plan: { state: string; teamName?: string; incarnationId?: string; parentPlanId?: string } | null | undefined,
  activeTeamName: string,
  activeIncarnationId: string | undefined,
): boolean {
  if (!isTeamPlanTerminal(plan) || !plan || plan.parentPlanId) return false
  if (plan.teamName && plan.teamName !== activeTeamName) return false
  if (plan.incarnationId && activeIncarnationId && plan.incarnationId !== activeIncarnationId) {
    return false
  }
  return true
}

/**
 * Whether a hidden session still needs its lead socket for team coordination.
 * Stopped/completed teams and idle Antigravity Swarms keep their team name on
 * disk (and in `teamNameBySession`), so checking `teamNameBySession` blindly
 * would hold the socket open forever once work is paused or finished.
 */
function hasActiveHiddenTeam(sessionId: string): boolean {
  const teamState = useTeamStore.getState()
  const plan = useTeamPlanStore.getState().bySession[sessionId]?.plan
  const latest = teamState.workbenchesBySession[sessionId]?.snapshots.at(-1)
  if (isTeamRunning(plan, latest)) return true
  const activeTeamName = teamState.teamNameBySession[sessionId]
  if (!activeTeamName) return false
  const activeIncarnationId = (
    latest && latest.team.name === activeTeamName ? latest.team.incarnationId : undefined
  )
    ?? teamState.teams.find((entry) => entry.name === activeTeamName)?.incarnationId
    ?? (teamState.activeTeam?.name === activeTeamName ? teamState.activeTeam.incarnationId : undefined)
  const terminatedByPlan = planTerminatesActiveTeam(plan, activeTeamName, activeIncarnationId)
  if (!latest || latest.team.name !== activeTeamName) return !terminatedByPlan
  if (latest.deletedAt) return false
  if (isAntigravitySwarmTeamName(latest.team.name)) return false
  if (terminatedByPlan) return false
  return !areTeamMembersAllStopped(latest.team)
}

/**
 * Idle timeout after which an inactive (non-active) open desktop tab releases
 * its WebSocket while retaining its transcript in memory. Releasing the socket
 * lets the server reclaim idle CLI subprocesses and MCP servers for tabs left
 * open in the background (W2 / S2), while reconnecting transparently on return.
 */
export const DEFAULT_INACTIVE_TAB_IDLE_RELEASE_MS = 180_000

/**
 * A session's socket is what keeps its CLI — and the MCP servers and shells
 * under it — alive: the server reclaims a runtime only after the last client
 * socket of that session closes. "Keep running" on a tab close keeps the
 * socket so the work can finish and still notify, and the phone keeps a
 * socket for every session it has opened, so nothing released them and each
 * held its runtime until the page or the app went away (#1485).
 *
 * Release a session's socket once nothing on screen reads it and the work it
 * was kept for is done. Kept: a pending prompt (the user's move; its
 * notification or the waiting list brings them back), a CLI still running
 * background work, and a team lead, whose socket carries every member's
 * approvals and team events. Side chats are shown by their parent's workspace
 * and released with it. A session that still has a tab keeps its transcript.
 *
 * When `inactiveTabIdleMs` is set alongside `scope: 'open-tabs'`, open tabs
 * that are not the active tab and have no foreground/background/team/approval
 * work release their socket after that idle budget (keeping their transcript),
 * and cancel the timer immediately if focused or given new work.
 */
export function installHiddenSessionRelease(
  chatStore: Pick<StoreApi<HiddenSessionChatState>, 'getState' | 'subscribe'>,
  {
    scope = 'open-tabs',
    inactiveTabIdleMs = null,
  }: { scope?: SessionDisplayScope; inactiveTabIdleMs?: number | null } = {},
): () => void {
  let installed = true
  const scheduled = new Set<string>()
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const cancelIdleTimer = (sessionId: string) => {
    const timer = idleTimers.get(sessionId)
    if (timer !== undefined) {
      clearTimeout(timer)
      idleTimers.delete(sessionId)
    }
  }

  const isSessionConnected = (sessionId: string): boolean => {
    if (typeof (wsManager as { hasConnection?: (id: string) => boolean }).hasConnection === 'function') {
      return (wsManager as { hasConnection: (id: string) => boolean }).hasConnection(sessionId)
    }
    return wsManager.getConnectedSessionIds().includes(sessionId)
  }

  const isReleasableSession = (sessionId: string, session: PerSessionState | undefined): boolean => {
    if (
      !session ||
      isActiveEphemeralSideSession(sessionId) ||
      !isSessionConnected(sessionId) ||
      hasForegroundWork(session) ||
      isRecoveringSessionCompletion(sessionId) ||
      isCliStillWorking(session) ||
      hasActiveHiddenTeam(sessionId)
    ) return false
    return true
  }

  const releaseIfDone = (sessionId: string) => {
    const { sessions, disconnectSession } = chatStore.getState()
    const session = sessions[sessionId]
    if (isShown(sessionId, scope) || !isReleasableSession(sessionId, session)) return
    cancelIdleTimer(sessionId)
    if (sessionId.startsWith('side-theme-')) {
      void useCustomThemeStore.getState().disposeDiySession()
      return
    }
    const stillOpen = isShown(sessionId, 'open-tabs')
    disconnectSession(sessionId, stillOpen ? { keepTranscript: true } : undefined)
  }

  const syncInactiveOpenTabIdleTimer = (sessionId: string) => {
    if (scope !== 'open-tabs' || !inactiveTabIdleMs || inactiveTabIdleMs <= 0) {
      cancelIdleTimer(sessionId)
      return
    }
    const { sessions } = chatStore.getState()
    const session = sessions[sessionId]
    const isInactiveOpenTab = isShown(sessionId, 'open-tabs') && !isShown(sessionId, 'active-tab')
    if (!isInactiveOpenTab || !isReleasableSession(sessionId, session)) {
      cancelIdleTimer(sessionId)
      return
    }
    if (idleTimers.has(sessionId)) return
    const timer = setTimeout(() => {
      if (idleTimers.get(sessionId) !== timer) return
      idleTimers.delete(sessionId)
      if (!installed) return
      const current = chatStore.getState()
      const currentSession = current.sessions[sessionId]
      const stillInactiveOpenTab = isShown(sessionId, 'open-tabs') && !isShown(sessionId, 'active-tab')
      if (!stillInactiveOpenTab || !isReleasableSession(sessionId, currentSession)) return
      current.disconnectSession(sessionId, { keepTranscript: true })
    }, inactiveTabIdleMs)
    idleTimers.set(sessionId, timer)
  }

  const schedule = (sessionId: string | undefined) => {
    if (!sessionId) return
    if (!isShown(sessionId, scope)) {
      cancelIdleTimer(sessionId)
      if (scheduled.has(sessionId)) return
      scheduled.add(sessionId)
      // Decide after the current update: the same task may reopen the tab or send
      // a queued message right after the session first looks done.
      queueMicrotask(() => {
        scheduled.delete(sessionId)
        if (installed) releaseIfDone(sessionId)
      })
      return
    }
    syncInactiveOpenTabIdleTimer(sessionId)
  }

  // Runs on every chat update, streaming deltas included: compare lifecycle fields
  // in place so pure streaming text / elapsed timer ticks exit in O(1).
  const hasLifecycleChange = (prev: PerSessionState | undefined, next: PerSessionState | undefined): boolean => {
    if (!prev || !next) return prev !== next
    return (
      prev.chatState !== next.chatState ||
      prev.connectionState !== next.connectionState ||
      prev.cliRunState !== next.cliRunState ||
      prev.pendingPermission !== next.pendingPermission ||
      prev.pendingPermissions !== next.pendingPermissions ||
      prev.pendingComputerUsePermission !== next.pendingComputerUsePermission ||
      prev.pendingComputerUsePermissions !== next.pendingComputerUsePermissions ||
      prev.activeToolUseId !== next.activeToolUseId ||
      prev.isPreparingTurn !== next.isPreparingTurn ||
      (prev.queuedUserMessages?.length ?? 0) !== (next.queuedUserMessages?.length ?? 0) ||
      prev.backgroundAgentTasks !== next.backgroundAgentTasks
    )
  }

  const unsubscribeChat = chatStore.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return
    const changed = changedSessionId(previous.sessions, state.sessions)
    if (changed !== undefined) {
      if (hasLifecycleChange(previous.sessions[changed], state.sessions[changed])) schedule(changed)
      return
    }
    for (const sessionId in state.sessions) {
      const next = state.sessions[sessionId]
      const prev = previous.sessions[sessionId]
      if (next !== prev && hasLifecycleChange(prev, next)) schedule(sessionId)
    }
    for (const sessionId in previous.sessions) {
      if (!(sessionId in state.sessions)) cancelIdleTimer(sessionId)
    }
  })
  const unsubscribeTabs = useTabStore.subscribe((state, previous) => {
    if (state.tabs === previous.tabs && state.activeTabId === previous.activeTabId) return
    const candidateIds = new Set<string>()
    for (const tab of previous.tabs) {
      for (const sessionId of tabReferences(tab)) {
        if (sessionId) candidateIds.add(sessionId)
      }
    }
    for (const tab of state.tabs) {
      for (const sessionId of tabReferences(tab)) {
        if (sessionId) candidateIds.add(sessionId)
      }
    }
    for (const sessionId of candidateIds) schedule(sessionId)
  })
  const unsubscribeTeams = useTeamStore.subscribe((state, previous) => {
    if (
      state.teamNameBySession === previous.teamNameBySession &&
      state.workbenchesBySession === previous.workbenchesBySession
    ) return
    for (const sessionId in previous.teamNameBySession) {
      if (!state.teamNameBySession[sessionId]) schedule(sessionId)
    }
    if (state.workbenchesBySession !== previous.workbenchesBySession) {
      const workbenchSessionIds = new Set([
        ...Object.keys(previous.workbenchesBySession),
        ...Object.keys(state.workbenchesBySession),
      ])
      for (const sessionId of workbenchSessionIds) {
        if (state.workbenchesBySession[sessionId] !== previous.workbenchesBySession[sessionId]) {
          schedule(sessionId)
        }
      }
    }
  })
  const unsubscribeTeamPlans = useTeamPlanStore.subscribe((state, previous) => {
    if (state.bySession === previous.bySession) return
    const sessionIds = new Set([...Object.keys(previous.bySession), ...Object.keys(state.bySession)])
    for (const sessionId of sessionIds) {
      if (state.bySession[sessionId] !== previous.bySession[sessionId]) {
        schedule(sessionId)
      }
    }
  })
  // Sessions already off screen or inactive when this starts.
  for (const sessionId in chatStore.getState().sessions) {
    schedule(sessionId)
  }

  return () => {
    installed = false
    for (const timer of idleTimers.values()) clearTimeout(timer)
    idleTimers.clear()
    unsubscribeChat()
    unsubscribeTabs()
    unsubscribeTeams()
    unsubscribeTeamPlans()
  }
}
