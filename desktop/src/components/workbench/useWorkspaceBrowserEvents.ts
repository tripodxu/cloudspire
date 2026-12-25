import { useEffect } from 'react'
import { t } from '@/i18n'
import { useChatStore } from '@/stores/chatStore'
import { useTabStore } from '@/stores/tabStore'
import { useBrowserUseStore } from '@/stores/browserUseStore'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { discardNavigatedBrowserSelections, handleBrowserSelectionEvent } from '@/lib/workspace/browserSelections'
import { useWorkspaceBrowserStore } from '@/stores/workspaceBrowserStore'
import { openWorkspaceTarget, workspaceOpen } from '@/lib/workspace/openTarget'
import { getDesktopHost } from '@/lib/desktopHost'
import { subscribeWorkspaceBrowserEvents, workspaceBrowserHost } from '@/lib/workspace/browserHost'
import {
  ensureWorkspaceBrowserGuest,
  forgetLostWorkspaceBrowserGuest,
  isWorkspaceBrowserGuestRegistered,
} from '@/lib/workspace/browserGuests'
import { shouldSkipCursorAnimation } from './WorkspaceBrowserAgentOverlay'

/**
 * Bridge host page events into the stores, once per app.
 *
 * Two things have to be true at once, and the obvious implementation gets the
 * second one wrong:
 *
 * 1. The subscription must outlive any single tab's React surface — events keep
 *    arriving for pages whose surface is not mounted (a background tab finishing
 *    a load, a download completing).
 * 2. Each event belongs to the task that **owns the page**, which is not
 *    necessarily the task on screen. Routing by the foreground session drops
 *    every event for a backgrounded task's pages, and — far worse — makes a
 *    `window.open` from one task's page create a tab in whichever task the user
 *    happens to be reading.
 *
 * So the subscription is opened once and the owner is resolved from the page id.
 */
export function useWorkspaceBrowserEventBridge(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    let unsubscribe: (() => void) | undefined
    let cancelled = false

    void subscribeWorkspaceBrowserEvents((event) => {
      const store = useWorkspaceStore.getState()
      if (event.type === 'shortcut') {
        window.dispatchEvent(new CustomEvent('workspace-native-shortcut', { detail: event }))
        return
      }
      // Downloads outlive their source tab. Only their global entry may update
      // after close; page-specific events must not resurrect forgotten state.
      if (event.type === 'download') {
        useWorkspaceBrowserStore.getState().applyEvent(event)
        return
      }
      const owner = store.findBrowserTabOwner(event.tabId)
      // A page that no longer belongs to any tab has been closed; its late
      // events must not be applied to whatever took its place.
      if (!owner) return
      const previousNavigationId = useWorkspaceBrowserStore.getState().getPage(event.tabId).navigationId
      if (!useWorkspaceBrowserStore.getState().applyEvent(event)) return

      switch (event.type) {
        case 'state':
          if (event.navigationOutcome === 'pending' && (event.navigationId ?? 0) > previousNavigationId) {
            discardNavigatedBrowserSelections(event.tabId)
          }
          store.updateBrowserTab(owner.sessionId, event.tabId, {
            url: event.url || null,
            title: event.title || null,
            ...(event.navigationOutcome === 'succeeded' ? { loadError: null } : {}),
          })
          break
        case 'failed':
          store.updateBrowserTab(owner.sessionId, event.tabId, {
            loadError: event.errorDescription || String(event.errorCode),
          })
          break
        case 'destroyed':
          // A crashed guest still exists and reloads in place. Closed,
          // idle-suspended, and resource-limit guests have no backing webContents,
          // so drop the DOM element so reactivation or retry builds a fresh one.
          if (event.reason !== 'crashed') forgetLostWorkspaceBrowserGuest(event.tabId)
          if (event.reason === 'suspended') {
            // Normal background idle reclamation: forget volatile page state
            // without showing an error so switching back reloads transparently.
            useWorkspaceBrowserStore.getState().forgetTab(event.tabId)
            break
          }
          store.updateBrowserTab(owner.sessionId, event.tabId, {
            // A reason code is not a message. It reaches the error overlay, so
            // it has to be a translated sentence in all five languages.
            loadError: t(
              event.reason === 'crashed'
                ? 'workspace.browser.pageCrashed'
                : event.reason === 'resource-limit'
                  ? 'workspace.browser.pageStoppedResourceLimit'
                  : 'workspace.browser.pageClosed',
            ),
          })
          break
        case 'new-window':
          // A popup or `target=_blank` becomes a sibling tab in the task whose
          // page opened it, and never steals focus from a different task.
          workspaceOpen.browser(owner.sessionId, event.url, { background: true })
          break
        case 'screenshot':
          // The host does the capture and emits the result; without a consumer
          // the "capture screenshot" menu item did the work and threw it away.
          useChatStore.getState().queueComposerPrefill(owner.sessionId, {
            text: '',
            mode: 'append',
            attachments: [{
              type: 'image',
              name: `screenshot-${event.kind}.png`,
              mimeType: 'image/png',
              data: event.dataUrl,
            }],
          })
          break
        case 'agent':
          handleBrowserSelectionEvent(owner.sessionId, event.tabId, event.message)
          break
        default:
          break
      }
    }).then((dispose) => {
      if (cancelled) dispose()
      else unsubscribe = dispose
    })

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [enabled])
}

/**
 * Window-level Browser Use host event bridge.
 *
 * Mounted once in `ContentRouter` alongside `WorkspaceBrowserGuestLayer` (NOT
 * gated on `ActiveSession`), so `ensure-tab`, `control-state`, `move-cursor`,
 * `click-ripple`, `focus-tab`, and `close-tab` never drop when the user visits
 * Settings, Market, Scheduled, Terminal, or EmptySession.
 */
export function useBrowserUseEventBridge() {
  useEffect(() => {
    let cancelled = false
    let unsubscribeBrowserUse: (() => void) | undefined
    const host = getDesktopHost()

    void host.browserUse.onEvent((event) => {
      const workspaceStore = useWorkspaceStore.getState()
      const browserUseStore = useBrowserUseStore.getState()
      switch (event.type) {
        case 'ensure-tab': {
          const explicitSessionId = event.sessionId?.trim() || ''
          const rawOwner = event.tabId ? workspaceStore.findBrowserTabOwner(event.tabId) : null
          // Never hijack another session's browser tab when the request names a session.
          const existingOwner = rawOwner && (!explicitSessionId || rawOwner.sessionId === explicitSessionId)
            ? rawOwner
            : null
          const tabStore = useTabStore.getState()
          const activeSessionTabId = tabStore.tabs.find(
            (tab) => tab.sessionId === tabStore.activeTabId && tab.type === 'session',
          )?.sessionId
          const targetSessionId =
            explicitSessionId
            || existingOwner?.sessionId
            || activeSessionTabId
            || Object.keys(workspaceStore.bySession)[0]
          if (!targetSessionId) {
            void host.browserUse.reportTabReady({
              requestId: event.requestId,
              tabId: event.tabId ?? '',
              ok: false,
              error: 'No active session available for workspace browser tab',
            }).catch(() => {})
            return
          }
          const sessionWorkspace = workspaceStore.getSession(targetSessionId)
          const activeBrowserTab = sessionWorkspace.activeSideTabId
            ? sessionWorkspace.tabs.find(
                (tab) => tab.id === sessionWorkspace.activeSideTabId && tab.kind === 'browser',
              )
            : undefined
          let targetTab = event.createNew
            ? undefined
            : existingOwner
              ? workspaceStore.getSession(existingOwner.sessionId).tabs.find(
                  (tab) => tab.id === existingOwner.tabId && tab.kind === 'browser',
                )
              : activeBrowserTab ?? sessionWorkspace.tabs.find((tab) => tab.kind === 'browser')
          const ownerSessionId = !event.createNew && existingOwner ? existingOwner.sessionId : targetSessionId
          const reusedExisting = Boolean(targetTab)
          if (!targetTab) {
            // Browser Use enforces strict 1:1 session ownership between the
            // workspace store, Electron guest host, and server bridge. Open
            // directly on targetSessionId so side-chat ensure-tab stays scoped
            // to its own protocol session instead of splitting store vs host.
            const livePipEnabled = useLivePreviewPipStore.getState().enabled
            const shouldReveal = event.revealWorkbench !== false && !livePipEnabled
            const openedId = workspaceStore.openTarget(
              targetSessionId,
              { kind: 'browser', ...(event.url ? { url: event.url } : {}) },
              { background: event.focus === false, reveal: shouldReveal },
            )
            if (openedId) {
              targetTab = useWorkspaceStore.getState().getTab(targetSessionId, openedId) ?? undefined
              if (targetTab && event.focus !== false) {
                useWorkspaceStore.getState().activateTab(targetSessionId, targetTab.id)
              }
            }
          } else if (event.focus !== false) {
            workspaceStore.activateTab(ownerSessionId, targetTab.id)
          }
          if (!targetTab || targetTab.kind !== 'browser') {
            void host.browserUse.reportTabReady({
              requestId: event.requestId,
              tabId: event.tabId ?? '',
              ok: false,
              error: 'Failed to create workspace browser tab',
            }).catch(() => {})
            return
          }
          if (
            event.revealWorkbench !== false
            && !useLivePreviewPipStore.getState().enabled
            && useWorkspaceStore.getState().getSession(ownerSessionId).layout === 'hidden'
          ) {
            workspaceStore.setLayout(ownerSessionId, 'split')
          }
          const browserTabId = targetTab.browserTabId
          const storageId = targetTab.storageId
          const alreadyRegistered = isWorkspaceBrowserGuestRegistered(browserTabId)
          let createdWithUrl = false
          const ensurePromise = alreadyRegistered
            ? Promise.resolve()
            : ensureWorkspaceBrowserGuest(browserTabId, async (webContentsId) => {
                createdWithUrl = Boolean(event.url)
                const res = await workspaceBrowserHost.create(browserTabId, {
                  sessionId: ownerSessionId,
                  storageId,
                  webContentsId,
                  ...(event.url ? { url: event.url } : {}),
                })
                if (!res.ok) throw new Error('Workspace browser unavailable')
              })
          void ensurePromise.then(async () => {
            if (
              reusedExisting
              && !createdWithUrl
              && !event.createNew
              && event.url
              && targetTab.url !== event.url
            ) {
              await workspaceBrowserHost.navigate(browserTabId, event.url).catch(() => {})
            }
            void host.browserUse.reportTabReady({
              requestId: event.requestId,
              tabId: browserTabId,
              ok: true,
            }).catch(() => {})
          }).catch((error: unknown) => {
            void host.browserUse.reportTabReady({
              requestId: event.requestId,
              tabId: browserTabId,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }).catch(() => {})
          })
          break
        }
        case 'focus-tab': {
          const owner = workspaceStore.findBrowserTabOwner(event.tabId)
          if (!owner) return
          if (event.sessionId && owner.sessionId !== event.sessionId) return
          workspaceStore.activateTab(owner.sessionId, owner.tabId)
          if (
            event.revealWorkbench !== false
            && !useLivePreviewPipStore.getState().enabled
            && workspaceStore.getSession(owner.sessionId).layout === 'hidden'
          ) {
            workspaceStore.setLayout(owner.sessionId, 'split')
          }
          break
        }
        case 'close-tab': {
          const owner = workspaceStore.findBrowserTabOwner(event.tabId)
          if (event.sessionId && owner && owner.sessionId !== event.sessionId) return
          browserUseStore.applyHostEvent(event)
          if (owner) workspaceStore.closeTab(owner.sessionId, owner.tabId)
          break
        }
        case 'control-state': {
          const owner = workspaceStore.findBrowserTabOwner(event.tabId)
          if (event.sessionId && owner && owner.sessionId !== event.sessionId) return
          browserUseStore.applyHostEvent(event)
          const livePipEnabled = useLivePreviewPipStore.getState().enabled
          const shouldReveal = livePipEnabled
            ? false
            : (event.autoReveal ?? browserUseStore.config?.autoOpenWorkspacePanel ?? true)
          if (event.state !== 'idle' && shouldReveal) {
            if (owner && workspaceStore.getSession(owner.sessionId).layout === 'hidden') {
              workspaceStore.setLayout(owner.sessionId, 'split')
            }
          }
          break
        }
        case 'move-cursor': {
          browserUseStore.applyHostEvent(event)
          const showOverlay = useBrowserUseStore.getState().tabStates[event.tabId]?.showOverlay
            ?? browserUseStore.config?.showCursorOverlay
            ?? true
          // If the tab is hidden/unmounted (e.g. user switched to a code file
          // or Settings), ACK immediately in 0ms so Electron host never stalls.
          if (shouldSkipCursorAnimation(event.tabId, showOverlay)) {
            void host.browserUse.reportCursorArrived({
              moveId: event.moveId,
              tabId: event.tabId,
              skipped: true,
            }).catch(() => {})
          }
          break
        }
        case 'click-ripple':
          browserUseStore.applyHostEvent(event)
          break
      }
    }).then((dispose) => {
      if (cancelled) dispose()
      else unsubscribeBrowserUse = dispose
    })

    const autoOpenedRemoteTabs = new Set<string>()
    const unsubscribeRemoteStore = useBrowserUseStore.subscribe((state, prevState) => {
      const serverConn = useServerConnectionStore.getState()
      if (serverConn.activeMode !== 'remote') return
      const hostLabel = serverConn.hostInfo?.hostname ?? null
      const livePipEnabled = useLivePreviewPipStore.getState().enabled
      const autoReveal = !livePipEnabled && state.config?.autoOpenWorkspacePanel !== false

      if (state.activitiesBySession !== prevState.activitiesBySession) {
        for (const [sessionId, activities] of Object.entries(state.activitiesBySession)) {
          if (!activities || activities.length === 0 || activities === prevState.activitiesBySession[sessionId]) {
            continue
          }
          const latest = activities[activities.length - 1]
          if (!latest || latest.target !== 'chrome') continue
          const workspaceStore = useWorkspaceStore.getState()
          const existing = workspaceStore.getSession(sessionId).tabs.find(
            (tab) => tab.kind === 'remote-browser',
          )
          if (existing && existing.kind === 'remote-browser') {
            workspaceStore.updateRemoteBrowserTab(sessionId, existing.id, {
              ...(latest.tabId ? { remoteTabId: latest.tabId } : {}),
              ...(latest.url ? { url: latest.url } : {}),
              ...(latest.title ? { title: latest.title } : {}),
              ...(hostLabel ? { hostLabel } : {}),
            })
            continue
          }
          if (!autoReveal) continue
          const openKey = `${sessionId}:${latest.tabId || 'active'}`
          if (autoOpenedRemoteTabs.has(openKey)) continue
          autoOpenedRemoteTabs.add(openKey)
          openWorkspaceTarget({
            sessionId,
            target: {
              kind: 'remote-browser',
              remoteTabId: latest.tabId || null,
              url: latest.url ?? null,
              title: latest.title ?? null,
              hostLabel,
            },
          })
        }
      }

      if (state.takeoverBySession !== prevState.takeoverBySession) {
        for (const [sessionId, takeover] of Object.entries(state.takeoverBySession)) {
          if (!takeover || takeover === prevState.takeoverBySession[sessionId]) continue
          if (takeover.status !== 'pending' || takeover.target !== 'chrome') continue
          if (livePipEnabled) continue
          openWorkspaceTarget({
            sessionId,
            target: {
              kind: 'remote-browser',
              remoteTabId: takeover.tabId || null,
              url: takeover.url ?? null,
              hostLabel,
            },
          })
        }
      }
    })

    return () => {
      cancelled = true
      unsubscribeBrowserUse?.()
      unsubscribeRemoteStore()
    }
  }, [])
}
