import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import { getSessionSeedWorkDir } from '@/lib/sessionWorkspace'
import { useSessionStore } from '@/stores/sessionStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'

// Exactly one owner handles new-chat requests, including when the sidebar is absent.
export function useWorkspaceDraft(restoreHiddenProjectForWorkDir?: (workDir?: string) => void) {
  const t = useTranslation()
  const addToast = useUIStore(s => s.addToast)
  const openDraftForWorkDir = useCallback((workDir?: string) => {
    // Do not allocate a standard server session before the user can choose
    // the immutable agent profile in the new-chat composer.
    useUIStore.getState().startNewSessionDraft(workDir)
    const draft = useUIStore.getState().newSessionDraft
    restoreHiddenProjectForWorkDir?.(draft?.workDir ?? workDir)
    // An empty draft has just moved to the requested project. Only one holding
    // unsent content stays where it was, and that is worth saying.
    if (draft && workDir !== undefined && draft.workDir !== workDir) {
      addToast({ type: 'info', message: t('sidebar.draftResumed') })
    }
    useSessionStore.getState().setActiveSession(null)
    useTabStore.getState().setActiveTab(null)
  }, [addToast, restoreHiddenProjectForWorkDir, t])

  // "New session" and its Cmd+N shortcut: a session in the project of the
  // chat on screen, with profile selection before its first send.
  const createSessionInCurrentProject = useCallback(() => {
    const tabId = useTabStore.getState().activeTabId
    const currentTabId = tabId === SETTINGS_TAB_ID ? useSessionStore.getState().activeSessionId : tabId
    const currentSession = currentTabId
      ? useSessionStore.getState().sessions.find((s) => s.id === currentTabId)
      : null
    const workDir = getSessionSeedWorkDir(currentSession)
      ?? (!currentTabId ? useUIStore.getState().newSessionDraft?.workDir : undefined)
    void openDraftForWorkDir(workDir)
  }, [openDraftForWorkDir])
  const newSessionRequest = useUIStore((s) => s.newSessionRequest)
  const handledNewSessionRequest = useRef(newSessionRequest)
  useEffect(() => {
    if (newSessionRequest === handledNewSessionRequest.current) return
    handledNewSessionRequest.current = newSessionRequest
    createSessionInCurrentProject()
  }, [createSessionInCurrentProject, newSessionRequest])

  return { openDraftForWorkDir, createSessionInCurrentProject }
}
