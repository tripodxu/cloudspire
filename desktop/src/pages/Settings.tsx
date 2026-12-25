import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Bot,
  Box,
  ChartNoAxesColumn,
  ChevronRight,
  Cloud,
  Cpu,
  Globe,
  HeartPulse,
  Info,
  MessageSquare,
  Mic,
  Monitor,
  Moon,
  MousePointer2,
  PawPrint,
  Plug,
  Puzzle,
  SlidersHorizontal,
  Smartphone,
  SquareTerminal,
  Sun,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { useTranslation, type TranslationKey } from '@/i18n'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { LoadingState } from '@/components/ui/LoadingState'
import { applyQuickTheme } from '@/components/layout/quickTheme'
import { useTabStore, SETTINGS_TAB_ID } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { computerUseApi } from '@/api/computerUse'
import { browserUseApi } from '@/api/browserUse'
import { getDesktopHost } from '@/lib/desktopHost'
import { SettingsDestinationContext, type SettingsDestination } from './SettingsDestination'
import { SettingsPageHeader } from '@/components/settings/SettingsSection'
import { Kbd } from '@/components/ui/Kbd'
import { SearchField } from '@/components/ui/SearchField'
import { useSkillStore } from '@/stores/skillStore'
import { SkillList } from '@/components/skills/SkillList'
import { SkillDetail } from '@/components/skills/SkillDetail'
import { usePluginStore } from '@/stores/pluginStore'
import { PluginList } from '@/components/plugins/PluginList'
import { PluginDetail } from '@/components/plugins/PluginDetail'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { ActivitySettings } from './ActivitySettings'
import { useUIStore, type GeneralSettingsCategory, type SettingsTab } from '@/stores/uiStore'
import { AgentManager } from '@/components/settings/AgentManager'
import { H5AccessSettings } from './settings/H5AccessSettings'
import { GeneralSettings } from './settings/GeneralSettings'
import { AboutSettings } from './settings/AboutSettings'
import { ProviderSettings } from './settings/ProviderSettings'
import { SERVER_CONNECTION_UI_ENABLED } from '@/lib/serverModeState'
import './Settings.css'

const H5Settings = lazy(() => import('./settings/H5Settings').then(m => ({ default: m.H5Settings })))
const AdapterSettings = lazy(() => import('./AdapterSettings').then(m => ({ default: m.AdapterSettings })))
const BrowserUseSettings = lazy(() => import('./BrowserUseSettings').then(m => ({ default: m.BrowserUseSettings })))
const ComputerUseSettings = lazy(() => import('./ComputerUseSettings').then(m => ({ default: m.ComputerUseSettings })))
const McpSettings = lazy(() => import('./McpSettings').then(m => ({ default: m.McpSettings })))
const TerminalSettings = lazy(() => import('./TerminalSettings').then(m => ({ default: m.TerminalSettings })))
const MemorySettings = lazy(() => import('./MemorySettings').then(m => ({ default: m.MemorySettings })))
const PetSettings = lazy(() => import('@/features/pets/PetSettings').then(m => ({ default: m.PetSettings })))
const VoiceInputSettings = lazy(() => import('./settings/VoiceInputSettings').then(m => ({ default: m.VoiceInputSettings })))
const ServerConnectionSettings = lazy(() => import('./settings/ServerConnectionSettings').then(m => ({ default: m.ServerConnectionSettings })))

export function Settings() {
  return getDesktopHost().isDesktop ? <DesktopSettings /> : <Suspense><H5Settings /></Suspense>
}

type SettingsNavEntry = {
  tab: SettingsTab
  icon: LucideIcon
  label: TranslationKey
  keywords: readonly string[]
}

const ALL_SETTINGS_NAV: SettingsNavEntry[] = [
  { tab: 'providers', icon: Cpu, label: 'settings.tab.providers', keywords: ['model', 'api', 'key', 'provider', 'claude', 'openai', 'deepseek', 'proxy', '模型', '供应商', '接口'] },
  { tab: 'serverConnection', icon: Cloud, label: 'settings.tab.serverConnection', keywords: ['server', 'cloud', 'remote', 'ubuntu', 'linux', 'docker', 'ssh', '服务端', '云端', '远程', '服务器'] },
  { tab: 'general', icon: SlidersHorizontal, label: 'settings.tab.general', keywords: ['theme', 'appearance', 'sidebar', 'layout', 'language', 'zoom', 'font', 'proxy', 'notification', 'storage', 'file', 'link', 'open', 'pip', 'preview', 'live', '主题', '外观', '侧边栏', '布局', '语言', '缩放', '代理', '通用', '文件', '打开方式', '小窗', '画中画', '实时操控', '回放'] },
  { tab: 'voice', icon: Mic, label: 'settings.tab.voice', keywords: ['speech', 'microphone', 'asr', 'dictation', 'shortcut', 'vocabulary', '语音', '麦克风', '听写'] },
  { tab: 'h5Access', icon: Smartphone, label: 'settings.tab.h5Access', keywords: ['phone', 'mobile', 'qr', 'remote', 'tunnel', 'h5', '手机', '远程', '扫码'] },
  { tab: 'adapters', icon: MessageSquare, label: 'settings.tab.adapters', keywords: ['im', 'wechat', 'feishu', 'lark', 'dingtalk', 'telegram', 'slack', 'discord', '微信', '飞书', '钉钉', '机器人'] },
  { tab: 'terminal', icon: SquareTerminal, label: 'settings.tab.terminal', keywords: ['shell', 'zsh', 'bash', 'xterm', 'font', '终端', '命令行'] },
  { tab: 'mcp', icon: Plug, label: 'settings.tab.mcp', keywords: ['server', 'tool', 'stdio', 'sse', 'http', '工具', '服务'] },
  { tab: 'agents', icon: Bot, label: 'settings.tab.agents', keywords: ['subagent', 'team', 'agent', '智能体', '代理'] },
  { tab: 'skills', icon: Box, label: 'settings.tab.skills', keywords: ['skill', 'slash', 'command', '技能'] },
  { tab: 'memory', icon: BookOpen, label: 'settings.tab.memory', keywords: ['claude.md', 'memory', 'context', '记忆'] },
  { tab: 'plugins', icon: Puzzle, label: 'settings.tab.plugins', keywords: ['plugin', 'extension', 'hook', '插件', '扩展'] },
  { tab: 'pets', icon: PawPrint, label: 'settings.tab.pets', keywords: ['pet', 'desktop', 'mascot', '桌宠', '宠物'] },
  { tab: 'browserUse', icon: Globe, label: 'settings.tab.browserUse', keywords: ['browser', 'chrome', 'edge', 'brave', 'cdp', 'web', 'automation', '浏览器', '网页', '操控'] },
  { tab: 'computerUse', icon: MousePointer2, label: 'settings.tab.computerUse', keywords: ['computer use', 'screen', 'accessibility', 'mouse', 'keyboard', 'control', '操作', '电脑', '操控', '权限'] },
  { tab: 'activity', icon: ChartNoAxesColumn, label: 'settings.tab.activity', keywords: ['token', 'usage', 'cost', 'heatmap', 'stats', 'chart', '用量', '统计', '账单'] },
  { tab: 'diagnostics', icon: HeartPulse, label: 'settings.tab.diagnostics', keywords: ['log', 'doctor', 'health', 'debug', 'repair', '诊断', '日志', '修复'] },
]

const SETTINGS_NAV: SettingsNavEntry[] = ALL_SETTINGS_NAV.filter(
  (entry) => SERVER_CONNECTION_UI_ENABLED || entry.tab !== 'serverConnection',
)

function resolveVisibleSettingsTab(tab: SettingsTab): SettingsTab {
  if (!SERVER_CONNECTION_UI_ENABLED && tab === 'serverConnection') {
    return 'providers'
  }
  return tab
}

const SETTINGS_NAV_ABOUT: SettingsNavEntry = {
  tab: 'about',
  icon: Info,
  label: 'settings.tab.about',
  keywords: ['version', 'update', 'changelog', 'github', 'author', '关于', '版本', '更新'],
}

const entries = [...SETTINGS_NAV, SETTINGS_NAV_ABOUT]
type Group = { id: string; label: TranslationKey; icon: LucideIcon; tab?: SettingsTab; sections?: { label?: TranslationKey; tabs: SettingsTab[] }[] }
const groups: Group[] = [
  { id: 'general', label: 'settings.tab.general', icon: SlidersHorizontal, tab: 'general' },
  { id: 'providers', label: 'settings.tab.providers', icon: Cpu, tab: 'providers' },
  { id: 'tools', label: 'settings.nav.tools', icon: Wrench, sections: [{ tabs: ['voice', 'terminal', 'pets'] }] },
  {
    id: 'extensions', label: 'settings.nav.extensions', icon: Bot, sections: [
      { label: 'settings.nav.agentGroup', tabs: ['agents', 'memory'] },
      { label: 'settings.nav.extensionGroup', tabs: ['skills', 'plugins', 'mcp'] },
    ]
  },
  {
    id: 'connections', label: 'settings.nav.connections', icon: Globe, sections: [
      { label: 'settings.nav.connectGroup', tabs: ['serverConnection', 'h5Access', 'adapters'] },
      { label: 'settings.nav.controlGroup', tabs: ['browserUse', 'computerUse'] },
    ]
  },
  { id: 'system', label: 'settings.nav.system', icon: Activity, sections: [{ tabs: ['activity', 'diagnostics', 'about'] }] },
]
function parentGroup(tab: SettingsTab) {
  return groups.find(item => item.tab === tab || item.sections?.some(section => section.tabs.includes(tab)))!
}

const platforms = ['telegram', 'feishu', 'wechat', 'dingtalk', 'whatsapp', 'wecom', 'qq', 'slack'] as const
const generalShortcuts: [GeneralSettingsCategory, string][] = [
  ['appearance', 'theme font zoom colors layout 主题 字号 字体 气泡 缩放 浅色 深色 对话宽度 背景'],
  ['workflow', 'language editor send tabs files 回复语言 编辑器 发送方式 标签页 文件链接'],
  ['agent', 'team thinking permissions reasoning 团队 思考 推理 输出风格 权限 并发 自动回答'],
  ['desktop', 'notification sleep pip startup 通知 小窗 启动 休眠 用量'],
  ['network', 'proxy storage timeout migration 代理 超时 迁移 存储 保留 搜索 预检'],
]
type Target = SettingsDestination & { tab: SettingsTab; searchRequest?: { query: string } }
const folds: [SettingsTab, NonNullable<SettingsDestination['fold']>, TranslationKey, string][] = [
  ['adapters', 'pairing', 'settings.connectionDetail.pairing', 'pairing 配对码'],
  ['adapters', 'folders', 'settings.connectionDetail.folders', 'folders 访问目录'],
  ['serverConnection', 'host', 'settings.connectionDetail.host', 'host 本机作为服务端'],
  ['serverConnection', 'capabilities', 'serverConnection.capabilitiesTitle', 'capabilities 远程运行'],
  ['browserUse', 'chrome', 'settings.connectionDetail.chrome', 'chrome cdp edge brave'],
  ['h5Access', 'install', 'settings.connectionDetail.install', 'install 安装手机'],
]

const emptySearchRequest = { query: '' }

const SettingsPane = memo(function SettingsPane({ activeTab, searchRequest }: { activeTab: SettingsTab; searchRequest?: { query: string } }) {
  const t = useTranslation()
  return (
    <Suspense fallback={<LoadingState label={t('common.loading')} />}>
      {activeTab === 'providers' && <ProviderSettings />}
      {SERVER_CONNECTION_UI_ENABLED && activeTab === 'serverConnection' && <ServerConnectionSettings />}
      {activeTab === 'activity' && <ActivitySettings />}
      {activeTab === 'general' && <GeneralSettings searchRequest={searchRequest ?? emptySearchRequest} />}
      {activeTab === 'voice' && <VoiceInputSettings />}
      {activeTab === 'h5Access' && <H5AccessSettings />}
      {activeTab === 'adapters' && <AdapterSettings />}
      {activeTab === 'terminal' && <TerminalSettings showPreferences />}
      {activeTab === 'mcp' && <McpSettings />}
      {activeTab === 'agents' && <AgentManager />}
      {activeTab === 'skills' && <SkillSettings />}
      {activeTab === 'memory' && <MemorySettings />}
      {activeTab === 'plugins' && <PluginSettings />}
      {activeTab === 'pets' && <PetSettings />}
      {activeTab === 'browserUse' && <BrowserUseSettings />}
      {activeTab === 'computerUse' && <ComputerUseSettings />}
      {activeTab === 'diagnostics' && <DiagnosticsSettings />}
      {activeTab === 'about' && <AboutSettings />}
    </Suspense>
  )
})

function Status({ tab }: { tab: SettingsTab }) {
  const t = useTranslation()
  const remote = useServerConnectionStore(s => s.activeMode === 'remote')
  const blocked = useServerConnectionStore(s => s.activeMode === 'remote' && (!s.capabilities.computerUse || s.capabilities.localOpenWith))
  const phone = useSettingsStore(s => tab === 'h5Access' && s.h5Access?.enabled)
  const server = useServerConnectionStore(s => s.activeProfileId)
  const [enabled, setEnabled] = useState<boolean>()
  useEffect(() => {
    // Read only the config flags on entry. Never start browser discovery or device checks here.
    if (tab !== 'browserUse' && tab !== 'computerUse') return
    setEnabled(undefined)
    if (tab === 'computerUse' && blocked) return
    let disposed = false
    const request = tab === 'browserUse' ? browserUseApi.getConfig() : computerUseApi.getAuthorizedApps()
    request.then(result => {
      if (!disposed) setEnabled(result.enabled)
    }).catch(() => { /* An unavailable status is left blank. */ })
    return () => { disposed = true }
  }, [tab, blocked, remote, server])
  const on = tab === 'h5Access' ? phone : enabled
  const text = tab === 'serverConnection' ? t(remote ? 'serverConnection.remoteBadge' : 'serverConnection.localBadge')
    : tab === 'adapters' ? t('settings.nav.platforms', { count: platforms.length })
      : on == null ? '' : t(on ? 'settings.nav.enabled' : 'settings.nav.disabled')
  return <span className="settings-status" data-on={tab === 'serverConnection' || on}>{text}</span>
}

function Directory({ group, open }: { group: Group; open: (target: Target) => void }) {
  const t = useTranslation()
  return <>
    <SettingsPageHeader title={t(group.label)} />
    {group.sections?.map(section => <section key={section.label || group.id} className="settings-section">
      {section.label && <h3>{t(section.label)}</h3>}
      {section.tabs.map(tab => {
        const entry = entries.find(item => item.tab === tab)
        if (!entry || tab === 'general' || tab === 'providers') return null
        return <button type="button" key={tab} className="settings-entry" aria-label={t(entry.label)}
          onClick={() => open({ tab })}>
          <entry.icon size={20} strokeWidth={1.75} aria-hidden="true" />
          <span><strong>{t(entry.label)}</strong><small>{t(`settings.nav.${tab}`)}</small></span>
          {group.id === 'connections' && <Status tab={tab} />}
          <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      })}
    </section>)}
  </>
}

function AppearanceControls() {
  const t = useTranslation()
  const theme = useUIStore(s => s.followSystemTheme ? 'system' : s.theme)
  return <div className="settings-mode">
    {([['white', Sun], ['dark', Moon], ['system', Monitor]] as const).map(([mode, Icon]) =>
      <IconButton key={mode} label={t('settings.general.tab.appearance') + ' · ' + t(mode === 'system'
        ? 'settings.general.appearance.followSystem' : `settings.general.appearance.${mode}`)}
        icon={<Icon size={16} strokeWidth={1.75} />} pressed={theme === mode} onClick={() => applyQuickTheme(mode)} />)}
  </div>
}

const exit = () => useTabStore.getState().closeTab(SETTINGS_TAB_ID)

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function DesktopSettings() {
  const t = useTranslation()
  const stored = useUIStore(s => s.activeSettingsTab)
  const pending = useUIStore(s => s.pendingSettingsTab)
  const active = resolveVisibleSettingsTab(pending ?? stored)
  const [directory, setDirectory] = useState<Group | null>(null)
  const [destination, setDestination] = useState<Target | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<number | null>(null)
  const current = directory ?? parentGroup(active)
  const nested = !directory && !!current.sections

  function resetSearch() {
    setQuery('')
    setCursor(null)
    search.current?.blur()
  }
  function open(target: Target) {
    resetSearch()
    setDirectory(null)
    setDestination(target)
    useUIStore.getState().setActiveSettingsTab(target.tab)
    if (content.current) content.current.scrollTop = 0
  }
  function visit(group: Group) {
    if (group.tab) return open({ tab: group.tab })
    resetSearch()
    setDirectory(group)
    setDestination(null)
    if (content.current) content.current.scrollTop = 0
  }
  useEffect(() => {
    const ui = useUIStore.getState()
    if (active !== stored) ui.setActiveSettingsTab(active)
    setDirectory(null)
    if (pending) {
      setDestination(null)
      resetSearch()
      ui.setPendingSettingsTab(null)
    }
    if (content.current) content.current.scrollTop = 0
  }, [pending, active, stored])

  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return
      const shortcut = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey
      const focusSearch = (shortcut && !isEditableElement(event.target)) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')
      if (!focusSearch && (event.key !== 'Escape' || isEditableElement(event.target))) return
      if (document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')) return
      event.preventDefault()
      if (focusSearch) {
        search.current?.focus()
        search.current?.select()
        return
      }
      if (query) resetSearch()
      else if (nested) {
        setDirectory(current)
        setDestination(null)
        if (content.current) content.current.scrollTop = 0
      } else exit()
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [query, current, nested])

  const term = query.trim().toLowerCase()
  const matches = (...keys: string[]) => keys.some(key => key.toLowerCase().includes(term))
  const items: { key: string; label: string; icon: LucideIcon; selected: boolean; select: () => void }[] = []
  if (!term) {
    for (const group of groups) items.push({ key: group.id, label: t(group.label), icon: group.icon, selected: current === group, select: () => visit(group) })
  } else {
    const platform = term.length > 1 ? platforms.find(id => matches(id, t(`settings.adapters.${id}`), id === 'feishu' ? 'lark 飞书' : id === 'wechat' ? '微信' : '')) : undefined
    if (term.length > 1 && !entries.some(item => matches(t(item.label)))) {
      for (const [tab, fold, label, keywords] of folds) {
        const entry = entries.find(item => item.tab === tab)
        if (entry && matches(t(label), keywords)) items.push({ key: fold, label: t(label), icon: entry.icon, selected: false, select: () => open({ tab, fold }) })
      }
      for (const [category, keywords] of generalShortcuts) {
        const label = t(`settings.general.tab.${category}`)
        if (!matches(label, category, keywords)) continue
        items.push({
          key: `general-${category}`, label, icon: SlidersHorizontal, selected: false,
          select: () => {
            useUIStore.getState().setPendingGeneralSettingsCategory(category)
            open({ tab: 'general' })
          },
        })
      }
    }
    for (const entry of entries) {
      const tab = entry.tab
      const value = tab === 'adapters' ? platform : undefined
      const summary = tab === 'providers' || tab === 'general' ? '' : t(`settings.nav.${tab}`)
      if (!value && !matches(tab, t(entry.label), summary, t(parentGroup(tab).label), ...entry.keywords)) continue
      const label = value ? t(entry.label) + ' · ' + t(`settings.adapters.${value}`) : t(entry.label)
      items.push({ key: tab, label, icon: entry.icon, selected: active === tab && !directory, select: () => open({ tab, platform: value }) })
    }
    items.push({
      key: 'general-search', label: t('settings.nav.generalSearch', { query: query.trim() }), icon: SlidersHorizontal, selected: false,
      select: () => open({ tab: 'general', searchRequest: { query: query.trim() } })
    })
  }

  return <div data-testid="desktop-settings-root" className="settings-shell bg-[var(--color-surface)]">
    <nav data-testid="settings-navigation" aria-label={t('settings.title')} className="settings-rail border-r border-[var(--color-border)] bg-[var(--color-surface)]">
      <h1>{t('settings.title')}</h1>
      <SearchField ref={search} value={query} onChange={value => { setQuery(value); setCursor(null) }}
        label={t('settings.nav.search')} placeholder={t('settings.nav.search')} clearLabel={t('common.clearSearch')}
        trailing={<Kbd size="xs">/</Kbd>} data-testid="settings-nav-search"
        onNavigate={direction => {
          if (items.length) setCursor(i => ((i ?? (term || direction === 'up' ? 0 : -1)) + (direction === 'down' ? 1 : -1) + items.length) % items.length)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            resetSearch()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            items[cursor ?? 0]?.select()
          }
        }}
      />
      <div className="settings-options scrollbar-autohide">
        {term && items.length === 1 && <p data-testid="settings-nav-empty">{t('search.global.noResults')}</p>}
        {items.map((item, index) => <TabButton key={item.key} icon={item.icon} label={item.label} active={item.selected}
          highlighted={(cursor ?? (term ? 0 : -1)) === index} onClick={item.select} />)}
      </div>
      <AppearanceControls />
      <Button variant="ghost" onClick={exit} icon={<ArrowLeft size={16} strokeWidth={1.75} />} className="settings-return">
        {t('settings.nav.return')}{!nested && <Kbd size="xs">Esc</Kbd>}
      </Button>
    </nav>
    <div ref={content} className="settings-content scrollbar-autohide">
      <div data-testid="settings-page-frame" data-page={directory?.id ?? active} className="settings-frame">
        {nested && <Button variant="link" onClick={() => visit(current)} icon={<ArrowLeft size={15} strokeWidth={1.75} />}
          className="settings-parent">{t('settings.nav.back', { group: t(current.label) })}</Button>}
        {directory ? <Directory group={directory} open={open} /> :
          <SettingsDestinationContext.Provider value={destination?.tab === active ? destination : emptyDestination}>
            <SettingsPane activeTab={active} searchRequest={destination?.searchRequest} />
          </SettingsDestinationContext.Provider>}
      </div>
    </div>
  </div>
}

const emptyDestination: SettingsDestination = {}

function TabButton({ icon: Icon, label, active, highlighted, onClick }: {
  icon: LucideIcon; label: string; active: boolean; highlighted: boolean; onClick: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active || highlighted) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active, highlighted])
  return <button type="button" ref={ref} aria-current={active ? 'page' : undefined} data-highlight={highlighted}
    onClick={onClick} className={`settings-option rounded-[var(--radius-control)] px-2.5 ${active ? 'v6c-row-highlight' : ''}`}>
    <Icon size={17} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
  </button>
}

// ─── Skill Settings ──────────────────────────────────────

function SkillSettings() {
  const selectedSkill = useSkillStore((s) => s.selectedSkill)
  const t = useTranslation()

  if (selectedSkill) {
    return (
      <div className="w-full min-w-0">
        <SkillDetail />
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      <SettingsPageHeader
        title={t('settings.tab.skills')}
        description={t('settings.skills.description')}
        className="mb-5"
      />
      <SkillList />
    </div>
  )
}

function PluginSettings() {
  const selectedPlugin = usePluginStore((s) => s.selectedPlugin)
  const t = useTranslation()

  if (selectedPlugin) {
    return (
      <div className="w-full min-w-0">
        <PluginDetail />
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      <SettingsPageHeader
        title={t('settings.tab.plugins')}
        description={t('settings.plugins.description')}
        className="mb-5"
      />
      <PluginList />
    </div>
  )
}
