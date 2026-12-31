import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Columns2, Moon, SlidersHorizontal, SquarePen, Sun, Zap } from 'lucide-react'
import { IconButton } from '@/components/ui/IconButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Spinner } from '@/components/ui/Spinner'
import { useTranslation } from '@/i18n'
import { useUIStore } from '@/stores/uiStore'
import { useTabStore } from '@/stores/tabStore'
import { useSessionStore } from '@/stores/sessionStore'
import { ResearchActions } from '@/pages/research/assistant/ResearchActions'
import { applyQuickTheme } from './quickTheme'

const QuickSettings = lazy(() => import('./QuickSettings').then(module => ({ default: module.QuickSettings })))

export function useWorkspaceTools(enabled: boolean, chat: boolean, settings: boolean) {
  const [swift, setSwift] = useState(false)
  const [quick, setQuick] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const restore = useRef<HTMLElement | null>(null)
  const available = enabled && !settings
  const close = useCallback(() => {
    setQuick(false)
    const previous = restore.current
    restore.current = null
    requestAnimationFrame(() => {
      if (previous?.isConnected && !previous.closest('[hidden],[inert],[aria-hidden=true]')) {
        previous.focus({ preventScroll: true })
      } else trigger.current?.focus({ preventScroll: true })
    })
  }, [])
  const toggle = useCallback(() => {
    if (quick) close()
    else {
      restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setQuick(true)
    }
  }, [close, quick])

  useEffect(() => {
    if (!available) {
      setQuick(false)
      return
    }
    if (!chat) setSwift(false)
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      const shortcut = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === ','
      if (!shortcut && !(quick && event.key === 'Escape')) return
      if (document.querySelector('[role="dialog"],[role="menu"],[role="listbox"],[data-testid="model-selector-dropdown"]')) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [available, chat, quick, toggle])

  const rapid = swift && available && chat
  const actions = available && (
    <WorkspaceTools rapid={rapid} onModeChange={setSwift} quick={quick} toggle={toggle} trigger={trigger} />
  )
  const panel = quick && available && (
    <>
      <div className="quick-scrim" aria-hidden="true" onClick={close} />
      <div className="workspace-quick">
        <Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner size={16} /></div>}>
          <QuickSettings onClose={close} />
        </Suspense>
      </div>
    </>
  )
  return { rapid, actions, panel }
}

type ToolsProps = {
  rapid: boolean
  onModeChange: (value: boolean) => void
  quick: boolean
  toggle: () => void
  trigger: React.RefObject<HTMLButtonElement>
}

function WorkspaceTools({ rapid, onModeChange, quick, toggle, trigger }: ToolsProps) {
  const t = useTranslation()
  const theme = useUIStore(state => state.theme)
  const hasActiveTab = useTabStore(state => state.activeTabId !== null)
  const dark = theme === 'dark'
  return (
    <div className="workspace-tools tab-bar-interactive flex shrink-0 items-center gap-2 px-3 [-webkit-app-region:no-drag]">
      {rapid && hasActiveTab && <IconButton
        label={t('sidebar.newSession')} size="lg" icon={<SquarePen size={17} strokeWidth={1.75} />}
        onClick={() => useUIStore.getState().requestNewSession()}
      />}
      <ResearchActions />
      <SegmentedControl
        value={rapid ? 'swift' : 'standard'} label={t('workspaceMode.mode')}
        items={[
          { value: 'standard', icon: <Columns2 size={14} strokeWidth={1.75} />, label: t('workspaceMode.standard') },
          { value: 'swift', icon: <Zap size={14} strokeWidth={1.75} />, label: t('workspaceMode.swift') },
        ]}
        onChange={mode => {
          if (mode === 'swift') {
            const state = useTabStore.getState()
            if (state.activeTabId && !state.tabs.some(tab => tab.sessionId === state.activeTabId && tab.type === 'session')) {
              useSessionStore.getState().setActiveSession(null)
              state.setActiveTab(null)
              useUIStore.getState().startNewSessionDraft()
            }
          }
          onModeChange(mode === 'swift')
        }}
      />
      <IconButton size="lg" label={dark ? t('workspaceMode.light') : t('workspaceMode.dark')}
        icon={dark ? <Sun size={17} strokeWidth={1.75} /> : <Moon size={17} strokeWidth={1.75} />}
        onClick={() => applyQuickTheme(dark ? 'white' : 'dark')} />
      <IconButton size="lg" ref={trigger} label={t('workspaceMode.quick')} data-testid="quick-settings-toggle"
        aria-expanded={quick} aria-controls={quick ? 'quick-panel' : undefined}
        aria-keyshortcuts="Control+, Meta+," pressed={quick}
        icon={<SlidersHorizontal size={17} strokeWidth={1.75} />} onClick={toggle} />
    </div>
  )
}
