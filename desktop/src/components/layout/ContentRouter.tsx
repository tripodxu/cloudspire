import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { useTranslation } from '@/i18n'
import { clearResearch, setResearchEnabled, stagePapers, stageRepository, useResearchChannel } from '@/pages/research/assistant/channel'
import { useUIStore } from '@/stores/uiStore'
import { researchParent, useTabStore } from '../../stores/tabStore'
import { loadActiveSessionModule } from '../../pages/activeSessionModule'
export { preloadActiveSession } from '../../pages/activeSessionModule'
import { WorkspaceBrowserGuestLayer } from '../workbench/WorkspaceBrowserGuestLayer'
import {
  useBrowserUseEventBridge,
  useWorkspaceBrowserEventBridge,
} from '@/components/workbench/useWorkspaceBrowserEvents'

const EmptySession = lazy(() =>
  import('../../pages/EmptySession').then((mod) => ({ default: mod.EmptySession })),
)

const ActiveSession = lazy(loadActiveSessionModule)
const ScheduledTasks = lazy(() =>
  import('../../pages/ScheduledTasks').then((mod) => ({ default: mod.ScheduledTasks })),
)
const ResearchLibrary = lazy(() => import('@/pages/research/library/ResearchLibrary'))
const GitHubIntelligence = lazy(() => import('@/pages/research/github/GitHubIntelligence'))
const ExtensionMarket = lazy(() =>
  import('@/pages/ExtensionMarket').then((mod) => ({ default: mod.ExtensionMarket })),
)
const Settings = lazy(() =>
  import('../../pages/Settings').then((mod) => ({ default: mod.Settings })),
)
const TerminalSettings = lazy(() =>
  import('../../pages/TerminalSettings').then((mod) => ({ default: mod.TerminalSettings })),
)
const SubagentRunPage = lazy(() =>
  import('../../pages/SubagentRunPage').then((mod) => ({ default: mod.SubagentRunPage })),
)
const TeamMemberRunPage = lazy(() =>
  import('../../pages/SubagentRunPage').then((mod) => ({ default: mod.TeamMemberRunPage })),
)
const AgentTeamsWorkbenchTab = lazy(() =>
  import('../agentTeams/AgentTeamsWorkbenchTab').then((mod) => ({
    default: mod.AgentTeamsWorkbenchTab,
  })),
)

type ContentRouterProps = {
  /**
   * What shows when no tab is active. The desktop shows the new-session page;
   * the phone shows its session list with the new-task composer under it.
   */
  homePage?: ReactNode
}

function ResearchLoading({ module }: { module: 'library' | 'github' }) {
  const t = useTranslation()
  return <LoadingState label={t(`research.${module}.title`) + ' · ' + t('common.loading')} />
}

function ResearchUnavailable({ sessionId, onBack }: { sessionId: string; onBack?: () => void }) {
  const t = useTranslation()
  const slot = useResearchChannel(s => s.active?.sessionId === sessionId ? s.active : undefined)
  return <div className="flex h-full flex-col items-center justify-center gap-3 p-6">
    <ErrorState title={t('research.workspace.unavailable')} retryLabel={t('common.retry')}
      onRetry={() => slot?.workspace ? void slot.workspace.retry() : setResearchEnabled(sessionId, true)} />
    <Button size="base" variant="secondary" onClick={onBack}>{t('research.workspace.back')}</Button>
  </div>
}

export function ContentRouter({ homePage }: ContentRouterProps = {}) {
  useBrowserUseEventBridge()
  useWorkspaceBrowserEventBridge(!homePage)
  const newSessionDraft = useUIStore(s => s.newSessionDraft)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const tabs = useTabStore((s) => s.tabs)
  const foreground = tabs.find(t => t.sessionId === activeTabId)
  const activeTabType = foreground?.type
  const terminalTabs = tabs.filter((tab) => tab.type === 'terminal')
  const activeSessionId = activeTabType === 'session' ? activeTabId : null
  const researchOwner = useResearchChannel(s => s.active?.enabled ? s.active.sessionId : undefined)
  const modules = useResearchChannel(s => s.active?.modules)
  const t = useTranslation()
  const [lastSessionId, setLastSessionId] = useState<string | null>(activeSessionId)
  // Opening a source directly from a new draft may create both tabs in one
  // render. Bind to the actual owner before falling back to the preceding tab.
  const sourceOwner = activeTabType === 'papers' || activeTabType === 'github'
    ? researchParent(tabs, foreground) ?? (foreground?.sourceSessionId ? null : researchOwner ?? lastSessionId)
    : lastSessionId
  const retainedSessionId = activeSessionId ?? (
    tabs.some((tab) => tab.sessionId === sourceOwner && tab.type === 'session') ? sourceOwner : null
  )
  const automatic = !!retainedSessionId && retainedSessionId === researchOwner
  const back = automatic ? () => {
    const store = useTabStore.getState()
    if (store.tabs.some(tab => tab.type === 'session' && tab.sessionId === researchOwner)) store.setActiveTab(researchOwner)
  } : undefined

  useEffect(() => {
    if (researchOwner && (!tabs.some(tab => tab.type === 'session' && tab.sessionId === researchOwner) ||
        (activeSessionId && activeSessionId !== researchOwner))) clearResearch(researchOwner)
  }, [activeSessionId, researchOwner, tabs])

  useEffect(() => {
    if (activeSessionId) setLastSessionId(activeSessionId)
    else if (lastSessionId && !retainedSessionId) setLastSessionId(null)
  }, [activeSessionId, lastSessionId, retainedSessionId])

  useEffect(() => {
    if (activeTabType !== 'workbench') return
    const legacy = tabs.find(tab => tab.sessionId === activeTabId)
    const source = legacy?.workbenchSessionId ?? legacy?.sourceSessionId
    if (!source || !legacy) return
    const store = useTabStore.getState()
    if (tabs.some(tab => tab.sessionId === source)) store.setActiveTab(source)
    else store.openTab(source, legacy.title)
    store.closeTab(legacy.sessionId)
  }, [activeTabId, activeTabType, tabs])

  const draftVisible = !activeTabId || !activeTabType
  // The retained draft is the desktop's new-session page. A shell with a home
  // of its own (the phone's session list, the tablet's new-task page) starts
  // tasks its own way, and a desktop draft left over from a wider window must
  // not cover that home.
  const retainsDraft = !homePage
  const draft = retainsDraft ? newSessionDraft : null
  useEffect(() => {
    // The initial desktop composer needs the same retained draft as Cmd+N.
    if (draftVisible && retainsDraft && !newSessionDraft) {
      useUIStore.getState().startNewSessionDraft()
    }
  }, [draftVisible, retainsDraft, newSessionDraft])

  let page: ReactNode = null
  if (!activeTabId || !activeTabType) {
    page = draft ? null : homePage ?? <EmptySession />
  } else if (activeTabType === 'settings') {
    page = <Settings />
  } else if (activeTabType === 'scheduled') {
    page = <ScheduledTasks />
  } else if (activeTabType === 'connectors' || activeTabType === 'market') {
    page = <ExtensionMarket />
  } else if (activeTabType === 'subagent') {
    const subagentTab = tabs.find((t) => t.sessionId === activeTabId)
    page = subagentTab?.sourceSessionId && subagentTab.subagentToolUseId
      ? (
        <SubagentRunPage
          sourceSessionId={subagentTab.sourceSessionId}
          toolUseId={subagentTab.subagentToolUseId}
          taskId={subagentTab.subagentTaskId}
          title={subagentTab.title}
        />
      )
      : <EmptySession />
  } else if (activeTabType === 'team-member') {
    const memberTab = tabs.find((tab) => tab.sessionId === activeTabId)
    page = memberTab?.teamLeadSessionId && memberTab.teamMemberAgentId
      ? (
        <TeamMemberRunPage
          tabId={activeTabId}
          leadSessionId={memberTab.teamLeadSessionId}
          agentId={memberTab.teamMemberAgentId}
          title={memberTab.title}
        />
      )
      : <EmptySession />
  } else if (activeTabType === 'workbench') {
    // An in-memory legacy tab returns to its task; restored storage is migrated
    // before reaching this router. Never mount a second workspace controller.
    page = <EmptySession />
  } else if (activeTabType === 'team') {
    const teamTab = tabs.find((t) => t.sessionId === activeTabId)
    page = teamTab?.teamLeadSessionId
      ? <AgentTeamsWorkbenchTab tabId={activeTabId} leadSessionId={teamTab.teamLeadSessionId} />
      : <EmptySession />
  } else if (activeTabType !== 'papers' && activeTabType !== 'github' && activeTabType !== 'terminal' && activeTabType !== 'session') {
    page = <EmptySession />
  }

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {/*
        Always rendered, even with no task to retain: the browser page layer
        inside it must outlive every task switch, because a page whose element
        is removed is destroyed and one that is moved reloads.
      */}
      <div
        aria-hidden={!activeSessionId}
        {...(activeSessionId ? {} : { inert: '' })}
        data-testid="session-tab-panel"
        className={`absolute inset-0 flex min-h-0 flex-col overflow-hidden ${
          activeSessionId ? 'z-[var(--z-raised)] opacity-100' : 'pointer-events-none z-0 opacity-0'
        }`}
      >
        {retainedSessionId ? (
          <Suspense fallback={null}>
            <ActiveSession sessionId={retainedSessionId} active={Boolean(activeSessionId)} />
          </Suspense>
        ) : null}
        <WorkspaceBrowserGuestLayer />
      </div>
      {draft && (
        <div
          hidden={!draftVisible}
          aria-hidden={!draftVisible}
          {...(draftVisible ? {} : { inert: '' })}
          data-testid="new-session-draft-panel"
          className={draftVisible ? 'absolute inset-0 z-[var(--z-raised)] flex min-h-0 flex-col overflow-hidden' : 'hidden'}
        >
          {/* Keyed by revision only: moving an empty draft to another project
              changes `initialWorkDir` and the composer follows it in place. */}
          <Suspense fallback={null}>
            <EmptySession key={draft.revision} draftRevision={draft.revision} initialWorkDir={draft.workDir} visible={draftVisible} />
          </Suspense>
        </div>
      )}
      {page && (
        <div className="absolute inset-0 z-[var(--z-raised)] flex min-h-0 flex-col overflow-hidden">
          <Suspense fallback={null}>
            {page}
          </Suspense>
        </div>
      )}
      {tabs.some(tab => tab.type === 'papers') && (
        <Suspense fallback={activeTabType === 'papers' ? <ResearchLoading module="library" /> : null}>
          {automatic && modules?.papers !== 'ready'
            ? activeTabType === 'papers' && (modules?.papers === 'connecting'
              ? <ResearchLoading module="library" /> : <ResearchUnavailable sessionId={researchOwner} onBack={back} />)
            : <ResearchLibrary
                active={activeTabType === 'papers'}
                autoEnable={automatic}
                onBack={back}
                onSelection={automatic ? selection => { stagePapers(researchOwner, selection, false) } : undefined}
                onUseSelection={automatic ? selection => {
                  if (stagePapers(researchOwner, selection, true)) back?.()
                  else useUIStore.getState().addToast({ type: 'error', message: t('research.assistant.busy') })
                } : undefined}
                withGitHub={activeTabType === 'github'}
                sessionId={automatic || activeTabType === 'papers' || activeTabType === 'github' ? retainedSessionId : activeSessionId}
              />}
        </Suspense>
      )}
      {tabs.some(tab => tab.type === 'github') && (
        <Suspense fallback={activeTabType === 'github' ? <ResearchLoading module="github" /> : null}>
          {automatic && modules?.github !== 'ready'
            ? activeTabType === 'github' && (modules?.github === 'connecting'
              ? <ResearchLoading module="github" /> : <ResearchUnavailable sessionId={researchOwner} onBack={back} />)
            : <GitHubIntelligence active={activeTabType === 'github'} autoEnable={automatic}
                onUseRepository={automatic ? (name, subscriptionId) => {
                  if (stageRepository(researchOwner, { name, subscriptionId })) back?.()
                } : undefined}
                onBack={back} sessionId={retainedSessionId} />}
        </Suspense>
      )}
      {terminalTabs.map((tab) => {
        const active = tab.sessionId === activeTabId
        const visible = activeTabType === 'terminal' && active
        return (
          <div
            key={tab.sessionId}
            aria-hidden={!visible}
            {...(visible ? {} : { inert: '' })}
            data-testid={`terminal-tab-panel-${tab.sessionId}`}
            className={`absolute inset-0 flex min-h-0 flex-col overflow-hidden ${
              visible ? 'z-[var(--z-sticky)] opacity-100' : 'pointer-events-none z-0 opacity-0'
            }`}
          >
            <Suspense fallback={null}>
              <TerminalSettings
                active={active}
                cwd={tab.terminalCwd}
                runtimeId={tab.terminalRuntimeId ?? tab.sessionId}
                workspace
                testId={`terminal-host-${tab.sessionId}`}
                onNewTerminal={() => useTabStore.getState().openTerminalTab(tab.terminalCwd)}
              />
            </Suspense>
          </div>
        )
      })}
    </div>
  )
}
