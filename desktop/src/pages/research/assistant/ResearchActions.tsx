import { lazy, Suspense, useEffect, useState } from 'react'
import { FlaskConical, Github, LibraryBig } from 'lucide-react'
import { StatusDot } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { Tooltip } from '@/components/ui/Tooltip'
import { useTranslation } from '@/i18n'
import { getDesktopHost } from '@/lib/desktopHost'
import { useSelectionScope } from '@/stores/selectionScope'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { GITHUB_TAB_ID, PAPERS_TAB_ID, researchParent, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'
import { useResearchChannel } from './channel'
import type { ResearchModules } from './workspace'

const Brainstorm = lazy(() => import('@/pages/research/brainstorm/Brainstorm'))
const ResearchOverview = lazy(() => import('./ResearchOverview'))

export function ResearchActions() {
  const local = useServerConnectionStore(s => s.activeMode === 'local' && !s.switching)
  const profile = useServerConnectionStore(s => s.activeProfileId)
  const foreground = useTabStore(s => s.tabs.find(tab => tab.sessionId === s.activeTabId))
  const sessionId = useTabStore(s => researchParent(s.tabs, foreground))
  const draft = useTabStore(s => !s.activeTabId)
  const source = foreground?.type === 'papers' || foreground?.type === 'github'
  const reading = useSelectionScope(sessionId)
  if (reading || !getDesktopHost().isDesktop || !local || (!draft && !source && !sessionId)) return null
  return <Shortcuts key={JSON.stringify([profile, sessionId])} sessionId={sessionId} draft={draft} tab={foreground?.type} />
}

function Shortcuts({ sessionId, draft, tab }: { sessionId: string | null; draft: boolean; tab?: string }) {
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  const armed = useResearchChannel(s => draft && !!s.draft)
  const active = useResearchChannel(s => !!sessionId && s.active?.sessionId === sessionId && s.active.enabled)
  const modules = useResearchChannel(s => active ? s.active?.modules : undefined)
  const pending = useResearchChannel(s => s.openPanel)
  const project = useUIStore(s => draft && !!s.newSessionDraft?.workDir)
  useEffect(() => {
    if (!pending || pending !== sessionId) return
    setOpen(true)
    useResearchChannel.setState({ openPanel: undefined })
  }, [pending, sessionId])

  function show(module: keyof ResearchModules) {
    if (armed || project) {
      useUIStore.getState().requestDraftWorkspace(`research-${module}`)
    } else if (module === 'brainstorm') setOpen(true)
    else if (module === 'papers') useTabStore.getState().openTab(PAPERS_TAB_ID, t('research.library.title'), 'papers')
    else useTabStore.getState().openTab(GITHUB_TAB_ID, t('research.github.title'), 'github')
  }

  const actions = [
    ['papers', LibraryBig, t('research.library.title')],
    ['github', Github, t('research.github.title')],
    ['brainstorm', FlaskConical, t('research.workspace.brainstorm')],
  ] as const

  return <>
    <div role="group" aria-label={t('research.workspace.title')}
      className="flex shrink-0 items-center gap-0.5 border-r border-[var(--color-border)] pr-2">
      {actions.map(([module, Icon, label]) => {
        const state = armed ? 'draft' : active ? modules?.[module] ?? 'unavailable' : undefined
        const description = state && t(`research.workspace.${state}`)
        const selected = module === 'brainstorm' ? open : tab === module
        return <Tooltip key={module} placement="bottom-end" appearance="surface" content={description ? label + ' · ' + description : label}>
          <IconButton showTooltip={false} size="lg" label={label} pressed={selected} tone="secondary"
            aria-description={description}
            aria-haspopup={module === 'brainstorm' ? 'dialog' : undefined}
            icon={<span className="relative" aria-hidden="true">
              <Icon size={17} strokeWidth={1.75} />
              {state && <span className="absolute -right-1.5 -top-1 flex">
                <StatusDot tone={state === 'unavailable' ? 'warning' : state === 'ready' ? 'success'
                  : state === 'draft' ? 'neutral' : 'info'} pulse={state === 'connecting'} />
              </span>}
            </span>} onClick={() => show(module)} />
        </Tooltip>
      })}
    </div>
    {open && <Modal open width={940} title={t('research.workspace.brainstorm')} typography="interface" onClose={() => setOpen(false)}>
      <Suspense fallback={<LoadingState label={t('common.loading')} />}>
        {active && sessionId
          ? <ResearchOverview sessionId={sessionId} onBack={() => {
              setOpen(false)
              useTabStore.getState().setActiveTab(sessionId)
            }} />
          : <Brainstorm initialSessionId={sessionId} />}
      </Suspense>
    </Modal>}
  </>
}
