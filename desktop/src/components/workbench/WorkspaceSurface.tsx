import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { openSideChat } from '@/lib/workspace/openSideChat'
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from '../../i18n'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useWorkspaceContentStore } from '../../stores/workspaceContentStore'
import { openWorkspaceTarget } from '../../lib/workspace/openTarget'
import type { WorkspaceCloseScope, WorkspaceDock, WorkspaceTabKind } from '../../lib/workspace/types'
import { WorkspaceTabStrip } from './WorkspaceTabStrip'
import { WorkspaceLauncher } from './WorkspaceLauncher'
import { WorkspaceAddMenu } from './WorkspaceAddMenu'
import { WorkspaceBrowserTab } from './WorkspaceBrowserTab'
import { WorkspaceTerminalTab } from './WorkspaceTerminalTab'
import { useWorkspaceFileWatch } from '@/lib/workspace/useWorkspaceFileWatch'

const SideChatSurface = lazy(() =>
  import('@/components/sideChat/SideChatSurface').then((mod) => ({ default: mod.SideChatSurface })),
)
const WorkspaceRemoteBrowserTab = lazy(() =>
  import('./WorkspaceRemoteBrowserTab').then((mod) => ({ default: mod.WorkspaceRemoteBrowserTab })),
)
const WorkspaceBackgroundTaskTab = lazy(() =>
  import('./WorkspaceBackgroundTaskTab').then((mod) => ({ default: mod.WorkspaceBackgroundTaskTab })),
)
const WorkspaceFileTab = lazy(() =>
  import('./WorkspaceFileTab').then((mod) => ({ default: mod.WorkspaceFileTab })),
)
const WorkspaceReviewTab = lazy(() =>
  import('./WorkspaceReviewTab').then((mod) => ({ default: mod.WorkspaceReviewTab })),
)

export type WorkspaceSurfaceProps = {
  sessionId: string
  dock: WorkspaceDock
  /** Where a new terminal starts, and the root the file tree reads. */
  cwd: string
  /** Reason the review entry is unavailable here, e.g. "not a Git repository". */
  reviewUnavailableReason?: string | null
  /** False when the current session cannot fork a side chat. */
  sideChatAvailable?: boolean
  /**
   * Whether this dock is on screen. The bottom dock stays mounted while hidden
   * so xterm keeps its geometry, so "mounted" and "visible" are not the same
   * question and the content needs to be told which one it is.
   */
  visible?: boolean
}

/**
 * One dock of the workspace: a mixed tab strip over the active tab's content.
 *
 * The strip is always present, including for a single tab — the reference does
 * the same, and it is what makes "this panel holds resources, and here they
 * are" true at every moment instead of only once a second thing is open.
 */
export function WorkspaceSurface({
  sessionId,
  dock,
  cwd,
  reviewUnavailableReason = null,
  sideChatAvailable = true,
  visible = true,
}: WorkspaceSurfaceProps) {
  const t = useTranslation()
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pendingClose, setPendingClose] = useState<{ sessionId: string; tabId: string; scope: WorkspaceCloseScope } | null>(null)
  const menuId = useId()
  const initialMenuFocus = useRef<'first' | 'last'>('first')
  const pendingMenuSelection = useRef<WorkspaceTabKind | null>(null)
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const watchError = useWorkspaceFileWatch(sessionId, dock === 'side' && visible)
  const contentRef = useRef<HTMLDivElement>(null)

  const tabs = useWorkspaceStore(
    useShallow((state) => (state.bySession[sessionId]?.tabs ?? []).filter((tab) => tab.dock === dock)),
  )
  const activeTabId = useWorkspaceStore((state) =>
    dock === 'side'
      ? state.bySession[sessionId]?.activeSideTabId ?? null
      : state.bySession[sessionId]?.activeBottomTabId ?? null,
  )
  const canReopenClosed = useWorkspaceStore(
    (state) => (state.bySession[sessionId]?.closed.length ?? 0) > 0,
  )
  const focus = useWorkspaceStore((state) => state.bySession[sessionId]?.focus ?? null)
  // Without this the branch comparison is unreachable: the picker only offers it
  // when it knows which branch to compare against.
  const defaultBranchRef = useWorkspaceContentStore(
    (state) => state.statusBySession[sessionId]?.branch ?? null,
  )
  const isRemoteMode = useServerConnectionStore((state) => state.activeMode === 'remote')
  const remoteHostName = useServerConnectionStore((state) => state.hostInfo?.hostname ?? null)

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null

  useEffect(() => {
    // A chooser belongs to the dock and task where it was opened. A reused
    // surface must show the next task's content, not the previous task's menu.
    setMenuOpen(false)
    setPendingClose(null)
    menuTriggerRef.current = null
    pendingMenuSelection.current = null
  }, [dock, sessionId, visible])

  const closeMenu = useCallback(() => setMenuOpen(false), [])

  /*
    This surface can only ever honour a request to focus its *content*. The two
    toggle targets are handled by `useWorkspaceFocusReturn`, which lives in a
    component that outlives the panel — hiding the workspace unmounts everything
    here, so a `side-toggle` request raised by that very action could never be
    consumed from inside it, and would then fire stale on the next reopen and
    park focus on the button that hides the panel again.
  */
  useEffect(() => {
    if (!focus) return
    const wanted = dock === 'side' ? 'active-side-tab' : 'active-bottom-tab'
    if (focus.target !== wanted) return
    const target = contentRef.current?.querySelector<HTMLElement>('[data-workspace-autofocus]') ?? contentRef.current
    target?.focus({ preventScroll: true })
    useWorkspaceStore.getState().consumeFocusRequest(sessionId)
  }, [dock, focus, sessionId])

  const handleLauncherSelect = useCallback((kind: WorkspaceTabKind) => {
    setMenuOpen(false)
    // A + action adds a resource; even an uncommitted browser page belongs
    // to its existing tab and must not be consumed as a blank placeholder.
    switch (kind) {
      case 'side-chat':
        if (sideChatAvailable) void openSideChat(sessionId)
        break
      case 'review':
        openWorkspaceTarget({ sessionId, target: { kind: 'review' } })
        break
      case 'terminal':
        openWorkspaceTarget({
          sessionId,
          target: { kind: 'terminal', cwd, dock },
        })
        break
      case 'browser':
        openWorkspaceTarget({ sessionId, target: { kind: 'browser' } })
        break
      case 'remote-browser':
        openWorkspaceTarget({
          sessionId,
          target: {
            kind: 'remote-browser',
            remoteTabId: null,
            ...(remoteHostName ? { hostLabel: remoteHostName } : {}),
          },
        })
        break
      case 'file':
        // The tree comes with the file view, so opening "Files" with nothing
        // chosen yet is a tree with an empty content pane rather than a modal.
        openWorkspaceTarget({
          sessionId,
          target: { kind: 'file', path: '' },
          preview: true,
        })
        break
    }
  }, [cwd, dock, remoteHostName, sessionId, sideChatAvailable])

  // Let the menu finish its own focus cleanup before opening/focusing a resource.
  // Otherwise its close autofocus can pull focus out of a new address bar or tree.
  useEffect(() => {
    if (menuOpen || !visible) return
    const kind = pendingMenuSelection.current
    pendingMenuSelection.current = null
    if (kind) handleLauncherSelect(kind)
  }, [handleLauncherSelect, menuOpen, visible])

  const selectFromMenu = useCallback((kind: WorkspaceTabKind) => {
    pendingMenuSelection.current = kind
    setMenuOpen(false)
  }, [])

  useEffect(() => {
    if (!visible || dock !== 'side') return
    const request = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; tabId: string }>).detail
      if (detail?.sessionId === sessionId && tabs.some(tab => tab.id === detail.tabId && tab.kind === 'side-chat')) {
        setPendingClose({ sessionId, tabId: detail.tabId, scope: 'current' })
      }
    }
    window.addEventListener('workspace-close-request', request)
    return () => window.removeEventListener('workspace-close-request', request)
  }, [dock, sessionId, tabs, visible])

  const requestClose = (tabId: string, scope: WorkspaceCloseScope = 'current') => {
    const index = tabs.findIndex(tab => tab.id === tabId)
    const affected = tabs.filter((tab, position) => scope === 'all' ||
      (scope === 'current' && tab.id === tabId) || (scope === 'others' && tab.id !== tabId) ||
      (scope === 'left' && position < index) || (scope === 'right' && position > index))
    if (affected.some(tab => tab.kind === 'side-chat')) {
      setPendingClose({ sessionId, tabId, scope })
      return
    }
    useWorkspaceStore.getState().closeTabs(sessionId, tabId, scope)
  }

  const tabStrip = tabs.length > 0 ? (
      <WorkspaceTabStrip
        sessionId={sessionId}
        dock={dock}
        placement="dock"
        tabs={tabs}
        activeTabId={activeTabId}
        canReopenClosed={canReopenClosed}
        onActivate={(tabId) => {
          // Choosing an existing tab is also a way of cancelling the picker.
          setMenuOpen(false)
          useWorkspaceStore.getState().activateTab(sessionId, tabId)
        }}
        onPin={(tabId) => useWorkspaceStore.getState().pinTab(sessionId, tabId)}
        onClose={(tabId) => requestClose(tabId)}
        onCloseScope={requestClose}
        onReorder={(tabId, index) => useWorkspaceStore.getState().moveTab(sessionId, tabId, index)}
        onMoveDock={(tabId, nextDock) =>
          useWorkspaceStore.getState().moveTabToDock(sessionId, tabId, nextDock)}
        onReopenClosed={() => useWorkspaceStore.getState().reopenClosedTab(sessionId)}
        addMenuId={menuId}
        addMenuOpen={menuOpen}
        onAdd={(trigger, initialFocus = 'first') => {
          menuTriggerRef.current = trigger
          initialMenuFocus.current = initialFocus
          setMenuOpen((open) => !open)
        }}
      />
  ) : null

  return (
    <div
      ref={surfaceRef}
      data-testid={`workspace-surface-${dock}`}
      aria-label={t('workspace.panelLabel')}
      className="v6c-main-canvas flex h-full min-h-0 w-full flex-col"
    >
      {watchError ? <p role="status" className="shrink-0 px-3 py-1 text-xs text-[var(--color-text-tertiary)]">{t('workspace.files.watchFailed', { reason: watchError })}</p> : null}
      {tabStrip}

      <div
        ref={contentRef}
        tabIndex={-1}
        role="tabpanel"
        id={`workspace-tabpanel-${dock}`}
        // The strip emits this exact id on every `role="tab"`; without the
        // pairing the tablist announces a control that governs nothing.
        {...(activeTabId ? { 'aria-labelledby': `workspace-tab-${dock}-${activeTabId}` } : {})}
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        {tabs.length === 0 ? (
          <WorkspaceLauncher
            onSelect={handleLauncherSelect}
            dock={dock}
            reviewUnavailableReason={reviewUnavailableReason}
            sideChatAvailable={sideChatAvailable}
            remoteBrowserAvailable={isRemoteMode}
          />
        ) : activeTab === null ? null : activeTab.kind === 'browser' ? (
          <WorkspaceBrowserTab sessionId={sessionId} tab={activeTab} active={visible} />
        ) : activeTab.kind === 'terminal' ? (
          <WorkspaceTerminalTab sessionId={sessionId} tab={activeTab} active={visible} />
        ) : (
          <Suspense fallback={null}>
            {activeTab.kind === 'side-chat' ? (
              <SideChatSurface parentSessionId={sessionId} sideChatId={activeTab.sideChatId} visible={visible} />
            ) : activeTab.kind === 'background-task' ? (
              <WorkspaceBackgroundTaskTab sessionId={sessionId} tab={activeTab} active={visible} />
            ) : activeTab.kind === 'remote-browser' ? (
              <WorkspaceRemoteBrowserTab sessionId={sessionId} tab={activeTab} active={visible} />
            ) : activeTab.kind === 'file' ? (
              <WorkspaceFileTab sessionId={sessionId} tab={activeTab} />
            ) : (
              <WorkspaceReviewTab
                active={visible}
                sessionId={sessionId}
                tab={activeTab}
                defaultBranchRef={defaultBranchRef}
              />
            )}
          </Suspense>
        )}
      </div>
      <ConfirmDialog open={Boolean(pendingClose && pendingClose.sessionId === sessionId && visible)}
        title={t('sideChat.closeTitle')} body={t('sideChat.closeBody')}
        confirmLabel={t('common.close')} cancelLabel={t('common.cancel')}
        onClose={() => setPendingClose(null)} onConfirm={() => {
          if (pendingClose) useWorkspaceStore.getState().closeTabs(pendingClose.sessionId, pendingClose.tabId, pendingClose.scope)
          setPendingClose(null)
        }} />
      {menuOpen && visible ? (
        <WorkspaceAddMenu
          id={menuId}
          anchorRef={menuTriggerRef}
          dock={dock}
          initialFocus={initialMenuFocus.current}
          reviewUnavailableReason={reviewUnavailableReason}
          sideChatAvailable={sideChatAvailable}
          remoteBrowserAvailable={isRemoteMode}
          onSelect={selectFromMenu}
          onClose={closeMenu}
        />
      ) : null}
    </div>
  )
}
