import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { startMock, statusMock, logoutMock } = vi.hoisted(() => ({
  startMock: vi.fn(),
  statusMock: vi.fn(),
  logoutMock: vi.fn(),
}))

vi.mock('../api/cloudspireDeepSeekOAuth', () => ({
  cloudspireDeepSeekOAuthApi: {
    start: startMock,
    status: statusMock,
    logout: logoutMock,
  },
}))

import { useCloudspireDeepSeekOAuthStore } from './cloudspireDeepSeekOAuthStore'
import { useSettingsStore } from './settingsStore'

const initialState = useCloudspireDeepSeekOAuthStore.getState()

describe('cloudspireDeepSeekOAuthStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    startMock.mockReset()
    statusMock.mockReset()
    logoutMock.mockReset()
    useSettingsStore.setState({ locale: 'en' })
    useCloudspireDeepSeekOAuthStore.setState({
      ...initialState,
      status: null,
      isPolling: false,
      isLoading: false,
      error: null,
    })
  })

  afterEach(() => {
    useCloudspireDeepSeekOAuthStore.getState().stopPolling()
    useCloudspireDeepSeekOAuthStore.setState(initialState)
    vi.useRealTimers()
  })

  it('returns the authorization URL, passes the UI locale and does not poll before the browser opens', async () => {
    useSettingsStore.setState({ locale: 'zh' })
    startMock.mockResolvedValue({
      authorizeUrl: 'https://platform.deepseek.com/oauth/authorize?state=ds-state',
      state: 'ds-state',
    })

    const result = await useCloudspireDeepSeekOAuthStore.getState().login()

    expect(result.authorizeUrl).toContain('state=ds-state')
    expect(startMock).toHaveBeenCalledWith('zh')
    expect(useCloudspireDeepSeekOAuthStore.getState().isPolling).toBe(false)
  })

  it('keeps the request error and rethrows when starting the login fails', async () => {
    startMock.mockRejectedValue(new Error('server unavailable'))

    await expect(useCloudspireDeepSeekOAuthStore.getState().login()).rejects.toThrow('server unavailable')

    expect(useCloudspireDeepSeekOAuthStore.getState()).toMatchObject({
      isLoading: false,
      error: 'server unavailable',
    })
  })

  it('polls every two seconds and stops once the account is logged in', async () => {
    statusMock
      .mockResolvedValueOnce({ loggedIn: false })
      .mockResolvedValueOnce({ loggedIn: true, name: 'Ada', contact: 'a***@example.com' })

    useCloudspireDeepSeekOAuthStore.getState().startPolling()
    expect(useCloudspireDeepSeekOAuthStore.getState().isPolling).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(statusMock).toHaveBeenCalledTimes(1)
    expect(useCloudspireDeepSeekOAuthStore.getState().isPolling).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(useCloudspireDeepSeekOAuthStore.getState().status).toMatchObject({
      loggedIn: true,
      name: 'Ada',
      contact: 'a***@example.com',
    })
    expect(useCloudspireDeepSeekOAuthStore.getState().isPolling).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(statusMock).toHaveBeenCalledTimes(2)
  })

  it('clears the status and stops polling on logout', async () => {
    logoutMock.mockResolvedValue({ ok: true })
    useCloudspireDeepSeekOAuthStore.setState({
      status: { loggedIn: true, name: null, contact: null },
      isPolling: true,
    })

    await useCloudspireDeepSeekOAuthStore.getState().logout()

    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(useCloudspireDeepSeekOAuthStore.getState()).toMatchObject({
      status: { loggedIn: false },
      isPolling: false,
      isLoading: false,
    })
  })
})
