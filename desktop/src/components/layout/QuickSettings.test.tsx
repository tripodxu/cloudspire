import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsApi } from '@/api/settings'
import { createDefaultSessionState, useChatStore } from '@/stores/chatStore'
import { useChatAppearanceStore } from '@/stores/chatAppearanceStore'
import { useCloudspireDeepSeekOAuthStore } from '@/stores/cloudspireDeepSeekOAuthStore'
import { useCloudspireGrokOAuthStore } from '@/stores/cloudspireGrokOAuthStore'
import { useCloudspireOAuthStore } from '@/stores/cloudspireOAuthStore'
import { useCloudspireOpenAIOAuthStore } from '@/stores/cloudspireOpenAIOAuthStore'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useProviderStore } from '@/stores/providerStore'
import { DRAFT_RUNTIME_SELECTION_KEY, useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { SETTINGS_TAB_ID, useTabStore } from '@/stores/tabStore'
import { useUIStore } from '@/stores/uiStore'
import { QuickSettings } from './QuickSettings'

const selection = { providerId: 'fixture', modelId: 'alpha', effortLevel: 'high' } as const

beforeEach(() => {
  useSettingsStore.setState({
    locale: 'en', chatSendBehavior: 'enter', thinkingEnabled: false, activeProviderName: 'Fixture',
  })
  useProviderStore.setState({
    activeId: 'fixture', hasLoadedProviders: true, isLoading: false,
    providers: [{
      id: 'fixture', presetId: 'custom', name: 'Fixture', apiFormat: 'anthropic',
      apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
      models: { main: 'alpha', haiku: 'beta', sonnet: '', opus: '' },
    }],
  })
  useCloudspireOAuthStore.setState({ fetchStatus: vi.fn() })
  useCloudspireOpenAIOAuthStore.setState({ fetchStatus: vi.fn() })
  useCloudspireGrokOAuthStore.setState({ fetchStatus: vi.fn() })
  useCloudspireDeepSeekOAuthStore.setState({ fetchStatus: vi.fn() })
  useSessionRuntimeStore.setState({ selections: { [DRAFT_RUNTIME_SELECTION_KEY]: selection, chat: selection } })
  useTabStore.setState({ activeTabId: null, tabs: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useCustomThemeStore.setState(useCustomThemeStore.getInitialState(), true)
  useChatStore.setState(useChatStore.getInitialState(), true)
  useChatAppearanceStore.setState(useChatAppearanceStore.getInitialState(), true)
  useProviderStore.setState(useProviderStore.getInitialState(), true)
  useSessionRuntimeStore.setState(useSessionRuntimeStore.getInitialState(), true)
  useCloudspireOAuthStore.setState(useCloudspireOAuthStore.getInitialState(), true)
  useCloudspireOpenAIOAuthStore.setState(useCloudspireOpenAIOAuthStore.getInitialState(), true)
  useCloudspireGrokOAuthStore.setState(useCloudspireGrokOAuthStore.getInitialState(), true)
  useCloudspireDeepSeekOAuthStore.setState(useCloudspireDeepSeekOAuthStore.getInitialState(), true)
  localStorage.clear()
})

describe('QuickSettings', () => {
  it('uses the existing model picker, keeps draft changes separate and locks running chats', async () => {
    const apply = vi.fn()
    useChatStore.setState({ setSessionRuntime: apply })
    render(<QuickSettings onClose={vi.fn()} />)
    const model = () => screen.getByRole('button', { name: 'Chat model' })
    fireEvent.click(model())
    fireEvent.click(await screen.findByRole('option', { name: /beta/ }))
    expect(useSessionRuntimeStore.getState().selections[DRAFT_RUNTIME_SELECTION_KEY]?.modelId).toBe('beta')
    expect(apply).not.toHaveBeenCalled()

    act(() => useTabStore.getState().openTab('chat', 'Conversation', 'session'))
    expect(model()).toHaveTextContent('alpha')
    fireEvent.click(model())
    fireEvent.click(await screen.findByRole('option', { name: /beta/ }))
    expect(apply).toHaveBeenCalledWith('chat', expect.objectContaining({ modelId: 'beta' }))
    act(() => useChatStore.setState({ sessions: { chat: { ...createDefaultSessionState(), chatState: 'thinking' } } }))
    expect(model()).toBeDisabled()
    act(() => useTabStore.getState().openTab('terminal', 'Terminal', 'terminal'))
    expect(screen.getByRole('button', { name: 'New chat model' })).toHaveTextContent('beta')
  })

  it('persists thinking and rolls back the send shortcut on a rejected save', async () => {
    const save = vi.spyOn(settingsApi, 'updateUser').mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('offline'))
    const addToast = vi.fn()
    useUIStore.setState({ addToast })
    render(<QuickSettings onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Deep thinking' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith({ alwaysThinkingEnabled: true }))
    fireEvent.click(screen.getByRole('radio', { name: /\+ Enter/ }))
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })))
    expect(save).toHaveBeenCalledWith({ chatSendBehavior: 'modifierEnter' })
    expect(useSettingsStore.getState()).toMatchObject({ thinkingEnabled: true, chatSendBehavior: 'enter' })
  })

  it('previews a font drag locally and applies one patch on release', () => {
    const apply = vi.fn()
    useChatAppearanceStore.setState({ setAppearance: apply })
    render(<QuickSettings onClose={vi.fn()} />)
    const slider = screen.getByRole('slider')
    fireEvent.pointerDown(slider)
    fireEvent.change(slider, { target: { value: '17' } })
    fireEvent.change(slider, { target: { value: '19' } })
    expect(screen.getByText('19 px')).toBeVisible()
    expect(apply).not.toHaveBeenCalled()
    fireEvent.pointerUp(slider)
    expect(apply).toHaveBeenCalledExactlyOnceWith({ fontSize: 19 })
    fireEvent.change(slider, { target: { value: '20' } })
    expect(apply).toHaveBeenLastCalledWith({ fontSize: 20 })
  })

  it('switches manual and system themes through the existing theme overlay, then opens full settings', () => {
    const select = vi.fn()
    const sync = vi.fn()
    const close = vi.fn()
    useCustomThemeStore.setState({ selectBuiltinTheme: select, syncAppliedOverlay: sync })
    useUIStore.setState({ followSystemTheme: true, activeSettingsTab: 'providers' })
    render(<QuickSettings onClose={close} />)
    expect(screen.getByRole('button', { name: 'Close quick settings' })).toHaveFocus()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(select).toHaveBeenCalledWith('dark')
    expect(useUIStore.getState()).toMatchObject({ theme: 'dark', followSystemTheme: false })
    fireEvent.click(screen.getByRole('radio', { name: 'System' }))
    expect(sync).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().followSystemTheme).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'All settings' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(useTabStore.getState().activeTabId).toBe(SETTINGS_TAB_ID)
    expect(useUIStore.getState()).toMatchObject({ activeSettingsTab: 'general', pendingGeneralSettingsCategory: 'appearance' })
  })
})
