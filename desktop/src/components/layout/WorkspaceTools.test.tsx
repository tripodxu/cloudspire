import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { useUIStore } from '@/stores/uiStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { DesktopSettings } from '@/pages/Settings'
import { StandaloneShortcuts } from './StandaloneShortcuts'
import { useWorkspaceTools } from './WorkspaceTools'

vi.mock('@/pages/settings/ProviderSettings', () => ({ ProviderSettings: () => null }))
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
