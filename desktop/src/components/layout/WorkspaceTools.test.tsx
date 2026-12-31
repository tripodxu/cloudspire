import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { useUIStore } from '@/stores/uiStore'
import { GITHUB_TAB_ID, PAPERS_TAB_ID, SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'
import { useResearchChannel } from '@/pages/research/assistant/channel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { DesktopSettings } from '@/pages/Settings'
import { StandaloneShortcuts } from './StandaloneShortcuts'
import { useWorkspaceTools } from './WorkspaceTools'

vi.mock('@/pages/settings/ProviderSettings', () => ({ ProviderSettings: () => null }))
vi.mock('@/pages/research/brainstorm/Brainstorm', () => ({
  default: ({ initialSessionId }: { initialSessionId?: string }) => <div>Brainstorm for {initialSessionId}</div>,
}))
vi.mock('@/pages/research/assistant/ResearchOverview', () => ({
  default: ({ sessionId }: { sessionId: string }) => <div>Study for {sessionId}</div>,
}))
vi.mock('./QuickSettings', () => ({
  QuickSettings: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>Dismiss settings</button>,
}))

function Harness({ settings = false }: { settings?: boolean }) {
  useKeyboardShortcuts()
  const { rapid, actions, panel } = useWorkspaceTools(true, true, settings)
  return <div data-testid="frame" data-swift={rapid}>
    {actions}
    <textarea aria-label="draft" />
    {panel}
    {(rapid || settings) && <StandaloneShortcuts />}
  </div>
}

describe('workspace controls', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useTabStore.setState({ tabs: [], activeTabId: null })
    useUIStore.getState().startNewSessionDraft()
  })
  afterEach(() => {
    cleanup()
    useSessionStore.setState(useSessionStore.getInitialState(), true)
    useTabStore.setState(useTabStore.getInitialState(), true)
    useUIStore.setState(useUIStore.getInitialState(), true)
  })

  describe('project research shortcuts', () => {
    const host = window.desktopHost
    beforeEach(() => {
      window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
      useServerConnectionStore.setState({ activeMode: 'local', switching: false })
    })
    afterEach(() => {
      window.desktopHost = host
      useResearchChannel.setState({ active: undefined, draft: undefined, openPanel: undefined })
      useServerConnectionStore.setState({ activeMode: 'local', switching: false })
    })

    it('keeps research next to the current draft in standard and Swift modes', () => {
      useResearchChannel.setState({ draft: Symbol() })
      render(<Harness />)
      const group = screen.getByRole('group', { name: 'Research' })
      expect(group.closest('.workspace-tools')).not.toBeNull()
      fireEvent.click(screen.getByRole('radio', { name: 'Swift' }))
      const library = screen.getByRole('button', { name: 'Research library' })
      expect(library).toHaveAttribute('aria-description', 'Starts when you send')
      fireEvent.click(library)
      expect(useUIStore.getState().draftWorkspaceRequest).toMatchObject({ action: 'research-papers' })
      expect(useTabStore.getState().tabs).toHaveLength(0)
    })

    it('binds sources to the originating chat, even when the session store is stale', async () => {
      const tabs = useTabStore.getState()
      tabs.openTab('parent', 'Owner')
      useSessionStore.setState({ activeSessionId: 'unrelated' })
      render(<Harness />)
      fireEvent.click(screen.getByRole('button', { name: 'Research library' }))
      fireEvent.click(screen.getByRole('button', { name: 'GitHub tracking' }))
      fireEvent.click(screen.getByRole('button', { name: 'Brainstorm' }))
      const dialog = screen.getByRole('dialog', { name: 'Brainstorm' })
      expect(await screen.findByText('Brainstorm for parent')).toBeVisible()
      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(dialog).not.toBeInTheDocument()
      expect(useTabStore.getState().tabs.map(tab => tab.sessionId)).toEqual(['parent', PAPERS_TAB_ID, GITHUB_TAB_ID])
      act(() => tabs.openTab('next', 'Next'))
      act(() => tabs.setActiveTab(PAPERS_TAB_ID))
      fireEvent.click(screen.getByRole('button', { name: 'Brainstorm' }))
      expect(await screen.findByText('Brainstorm for next')).toBeVisible()
      act(() => tabs.setActiveTab('parent'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('uses only the matching research workspace and closes it on a server or scope change', async () => {
      const tabs = useTabStore.getState()
      tabs.openTab('owner', 'Owner')
      useResearchChannel.setState({ active: { sessionId: 'owner', enabled: true,
        modules: { papers: 'ready', github: 'unavailable', brainstorm: 'ready' } }, openPanel: 'owner' })
      render(<Harness />)
      expect(await screen.findByText('Study for owner')).toBeVisible()
      act(() => useServerConnectionStore.setState({ switching: true }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.queryByRole('group', { name: 'Research' })).not.toBeInTheDocument()
      act(() => useServerConnectionStore.setState({ switching: false }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      act(() => tabs.openTab('__scheduled__', 'Scheduled', 'scheduled'))
      expect(screen.queryByRole('button', { name: 'Research library' })).not.toBeInTheDocument()
      act(() => tabs.setActiveTab('owner'))
      act(() => useServerConnectionStore.setState({ activeMode: 'remote' }))
      expect(screen.queryByRole('button', { name: 'GitHub tracking' })).not.toBeInTheDocument()
    })
  })

  it('opens session and page search in Swift without a sidebar', () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole('radio', { name: 'Swift' }))
    fireEvent.keyDown(document, { ctrlKey: true, key: 'k' })
    expect(screen.getByRole('dialog', { name: 'Search projects and chats…' })).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
    expect(screen.getByRole('dialog', { name: 'Find in page' })).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lets Settings claim Ctrl+K once and still supports page search and new chat', () => {
    useUIStore.setState({ activeSettingsTab: 'providers' })
    useTabStore.setState({ activeTabId: SETTINGS_TAB_ID })
    render(<><Harness settings /><DesktopSettings /></>)
    fireEvent.keyDown(document, { ctrlKey: true, key: 'k' })
    expect(screen.getByTestId('settings-nav-search')).toHaveFocus()
    expect(useUIStore.getState().activeModal).toBeNull()
    fireEvent.keyDown(document, { ctrlKey: true, key: 'f' })
    expect(screen.getByRole('dialog', { name: 'Find in page' })).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
    fireEvent.keyDown(document, { ctrlKey: true, key: 'n' })
    expect(useTabStore.getState().activeTabId).toBeNull()
  })

  it('seeds a Swift draft from the current project and resumes unsent work on Ctrl+N', () => {
    function activate(id: string) {
      useSessionStore.setState({
        activeSessionId: id,
        sessions: [{
          id, title: id, projectPath: id, workDir: '/' + id, workDirExists: true,
          createdAt: '', modifiedAt: '', messageCount: 1,
        }],
      })
      useTabStore.setState({ activeTabId: id, tabs: [{ sessionId: id, title: id, type: 'session', status: 'idle' }] })
    }
    activate('alpha')
    render(<Harness />)
    fireEvent.click(screen.getByRole('radio', { name: 'Swift' }))
    fireEvent.click(screen.getByRole('button', { name: 'New session' }))
    expect(useSessionStore.getState().activeSessionId).toBeNull()
    expect(useTabStore.getState().activeTabId).toBeNull()
    const ui = useUIStore.getState()
    expect(ui.newSessionDraft?.workDir).toBe('/alpha')
    ui.setNewSessionDraftContent(ui.newSessionDraft!.revision, true)
    const draft = useUIStore.getState().newSessionDraft
    act(() => activate('beta'))
    fireEvent.keyDown(document, { ctrlKey: true, key: 'n' })
    expect(useTabStore.getState().activeTabId).toBeNull()
    expect(useUIStore.getState().newSessionDraft).toBe(draft)
  })
  it('keeps the composer mounted and restores the mode when returning from settings', () => {
    const { rerender } = render(<Harness />)
    const draft = screen.getByRole('textbox')
    fireEvent.change(draft, { target: { value: 'unsent' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Swift' }))
    expect(screen.getByTestId('frame')).toHaveAttribute('data-swift', 'true')
    rerender(<Harness settings />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
    rerender(<Harness />)
    expect(screen.getByRole('radio', { name: 'Swift' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox')).toBe(draft)
    expect(draft).toHaveValue('unsent')
  })

  it('mounts quick settings on demand and leaves Escape to an inner modal', async () => {
    render(<Harness />)
    expect(screen.queryByText('Dismiss settings')).toBeNull()
    fireEvent.keyDown(window, { ctrlKey: true, key: ',' })
    const close = await screen.findByText('Dismiss settings')
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    document.body.append(modal)
    fireEvent.keyDown(modal, { key: 'Escape' })
    expect(close).toBeInTheDocument()
    modal.remove()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toBeInTheDocument()
  })
})
