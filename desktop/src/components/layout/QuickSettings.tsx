import { ArrowUpRight, Monitor, Moon, Settings2, Sun, X } from 'lucide-react'
import { memo, useId, useRef, useState } from 'react'
import { ModelSelector } from '@/components/controls/ModelSelector'
import { WorkspaceSceneryPicker } from '@/components/settings/WorkspaceSceneryPicker'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Switch } from '@/components/ui/Switch'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { useTranslation } from '@/i18n'
import { detectPlatform } from '@/lib/workspace/shortcuts'
import { useChatAppearanceStore } from '@/stores/chatAppearanceStore'
import { useChatStore } from '@/stores/chatStore'
import { useProviderStore } from '@/stores/providerStore'
import { DRAFT_RUNTIME_SELECTION_KEY, useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSideChatStore } from '@/stores/sideChatStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useTeamStore } from '@/stores/teamStore'
import { useUIStore } from '@/stores/uiStore'
import type { ChatSendBehavior, ThemeMode } from '@/types/settings'
import { applyQuickTheme } from './quickTheme'

// Keep chat subscriptions here. Streaming tokens must not re-render the drawer
// or rebuild model choices when the session's availability hasn't changed.
const QuickModel = memo(function QuickModel() {
  const t = useTranslation()
  const sessionId = useTabStore((s) => s.activeTabId)
  const chat = useTabStore((s) => s.tabs.some((tab) => tab.sessionId === s.activeTabId && tab.type === 'session'))
  const member = useTeamStore((s) => Boolean(sessionId && s.getMemberBySessionId(sessionId)))
  // Team members have their own controlled picker. Never write a regular
  // session selection into that runtime or into a non-chat tab.
  const id = chat && !member ? sessionId : null
  const runtimeKey = id ?? DRAFT_RUNTIME_SELECTION_KEY
  const busy = useChatStore((s) => Boolean(id && (s.sessions[id]?.chatState ?? 'idle') !== 'idle'))
  const selection = useSessionRuntimeStore((s) => s.selections[runtimeKey])
  const sideChat = useSideChatStore((s) => id ? s.entries[id] : undefined)
  const sessionProvider = useSessionStore((s) => id && !selection
    ? s.sessions.find((session) => session.id === id)?.runtimeProviderId : undefined)
  const antigravity = selection ? selection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
    : sessionProvider === ANTIGRAVITY_ACP_PROVIDER_ID || sideChat?.runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID
  const themeChat = sideChat?.parentSessionId === '__theme_diy__'
  const canSwitchEngine = useProviderStore((s) =>
    Boolean(themeChat && s.antigravityEnabled && s.antigravity && s.antigravity.status !== 'not_installed'))
  const label = sessionId && !id ? t('quickSettings.draftModel') : t('quickSettings.model')

  return (
    <div className="flex min-h-12 items-center justify-between gap-3">
      <span>{label}</span>
      <div className="flex min-w-0 flex-1">
        <ModelSelector
          key={runtimeKey}
          runtimeKey={runtimeKey}
          appearance="field"
          compact
          ariaLabel={label}
          disabled={busy}
          includeAntigravity={canSwitchEngine && !busy}
          allowCrossEngineSwitch={themeChat}
          lockedProviderId={themeChat ? undefined : antigravity ? ANTIGRAVITY_ACP_PROVIDER_ID
            : sideChat ? selection?.providerId ?? null : undefined}
        />
      </div>
    </div>
  )
})

function QuickConversation() {
  const t = useTranslation()
  const thinking = useSettingsStore((s) => s.thinkingEnabled)
  const send = useSettingsStore((s) => s.chatSendBehavior)
  const [savingThinking, setSavingThinking] = useState(false)
  const [savingSend, setSavingSend] = useState(false)
  const saveError = () => useUIStore.getState().addToast({ type: 'error', message: t('quickSettings.saveError') })

  async function changeThinking(enabled: boolean) {
    setSavingThinking(true)
    try {
      await useSettingsStore.getState().setThinkingEnabled(enabled)
      // The existing action rolls the value back without rejecting on failure.
      if (useSettingsStore.getState().thinkingEnabled !== enabled) saveError()
    } finally {
      setSavingThinking(false)
    }
  }

  async function changeSend(value: ChatSendBehavior) {
    if (value === send) return
    setSavingSend(true)
    try {
      await useSettingsStore.getState().setChatSendBehavior(value)
    } catch {
      saveError()
    } finally {
      setSavingSend(false)
    }
  }

  return (
    <section className="border-b border-[var(--color-border)] py-3">
      <QuickModel />
      <Switch
        className="min-h-12"
        label={t('quickSettings.thinking')}
        checked={thinking}
        disabled={savingThinking}
        onChange={(value) => void changeThinking(value)}
      />
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2">
        <span>{t('quickSettings.send')}</span>
        <SegmentedControl<ChatSendBehavior>
          label={t('quickSettings.send')}
          value={send}
          size="sm"
          onChange={(value) => void changeSend(value)}
          items={[
            { value: 'enter', label: t('quickSettings.enter'), disabled: savingSend },
            { value: 'modifierEnter', disabled: savingSend,
              label: t('quickSettings.modifierEnter', { key: detectPlatform() === 'mac' ? '⌘' : 'Ctrl' }) },
          ]}
        />
      </div>
    </section>
  )
}

function QuickFontSize() {
  const t = useTranslation()
  const inputId = useId()
  const fontSize = useChatAppearanceStore((s) => s.appearance.fontSize)
  const [preview, setPreview] = useState<number | null>(null)
  const dragging = useRef(false)
  const size = preview ?? fontSize

  // Reflow long transcripts and persist only on release. Keyboard changes
  // still take effect immediately, and the sample tracks every pointer move.
  function commit(value: number) {
    dragging.current = false
    setPreview(null)
    if (value !== fontSize) useChatAppearanceStore.getState().setAppearance({ fontSize: value })
  }

  return (
    <>
      <div className="mt-4 flex min-h-12 items-center gap-3">
        <label htmlFor={inputId}>{t('settings.chatAppearance.fontSize')}</label>
        <input
          id={inputId}
          type="range"
          min={12}
          max={24}
          value={size}
          className="h-6 min-w-0 flex-1 cursor-pointer accent-[var(--color-brand)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
          onPointerDown={(event) => {
            dragging.current = true
            event.currentTarget.setPointerCapture?.(event.pointerId)
          }}
          onChange={(event) => dragging.current ? setPreview(event.target.valueAsNumber) : commit(event.target.valueAsNumber)}
          onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
          onPointerCancel={() => { dragging.current = false; setPreview(null) }}
          onBlur={(event) => { if (dragging.current) commit(event.currentTarget.valueAsNumber) }}
        />
        <output htmlFor={inputId} className="text-xs tabular-nums text-[var(--color-text-secondary)]">{size} px</output>
      </div>
      <p className="mt-2 break-words leading-relaxed text-[var(--color-text-tertiary)]"
        style={{ fontFamily: 'var(--chat-font-family)', fontSize: size }}>
        {t('quickSettings.sample')}
      </p>
    </>
  )
}

function QuickAppearance() {
  const t = useTranslation()
  const theme = useUIStore((s) => s.followSystemTheme ? 'system' : s.theme)
  return (
    <section className="py-5">
      <h3 className="mb-3">{t('quickSettings.appearance')}</h3>
      <SegmentedControl<ThemeMode | 'system'>
        layout="fill"
        size="sm"
        label={t('quickSettings.appearance')}
        value={theme}
        onChange={applyQuickTheme}
        items={[
          { value: 'white', label: t('settings.general.appearance.white'), icon: <Sun size={14} strokeWidth={1.75} aria-hidden="true" /> },
          { value: 'dark', label: t('settings.general.appearance.dark'), icon: <Moon size={14} strokeWidth={1.75} aria-hidden="true" /> },
          { value: 'system', label: t('quickSettings.system'), title: t('settings.general.appearance.followSystem'), icon: <Monitor size={14} strokeWidth={1.75} aria-hidden="true" /> },
        ]}
      />
      <div className="mt-4">
        <p className="mb-2 text-[12px] font-medium text-[var(--color-text-secondary)]">
          {t('quickSettings.scenery')}
        </p>
        <WorkspaceSceneryPicker compact />
      </div>
      <QuickFontSize />
    </section>
  )
}

export function QuickSettings({ onClose }: { onClose: () => void }) {
  const t = useTranslation()
  function openSettings() {
    onClose()
    const ui = useUIStore.getState()
    ui.setPendingSettingsTab(null)
    ui.setActiveSettingsTab('general')
    ui.setPendingGeneralSettingsCategory('appearance')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
  }

  return (
    <aside
      id="quick-panel"
      data-testid="quick-settings"
      aria-label={t('quickSettings.title')}
      className="flex h-full w-[336px] max-w-full shrink-0 flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)] px-5 text-sm text-[var(--color-text-primary)] [-webkit-app-region:no-drag]"
    >
      <header className="flex min-h-16 shrink-0 items-center justify-between border-b border-[var(--color-border)]">
        <h2 className="text-lg font-semibold">{t('quickSettings.title')}</h2>
        <IconButton autoFocus data-testid="quick-settings-close" label={t('quickSettings.close')}
          icon={<X size={17} strokeWidth={1.75} aria-hidden="true" />} onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <QuickConversation />
        <QuickAppearance />
      </div>
      <footer className="shrink-0 py-5">
        <Button block onClick={openSettings} icon={<Settings2 size={16} strokeWidth={1.75} aria-hidden="true" />}>
          {t('quickSettings.all')}
          <ArrowUpRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </footer>
    </aside>
  )
}
