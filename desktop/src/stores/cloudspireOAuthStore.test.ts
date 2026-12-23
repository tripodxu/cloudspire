import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { startMock, statusMock, logoutMock, settingsFetchAllMock } = vi.hoisted(() => ({
  startMock: vi.fn(),
  statusMock: vi.fn(),
  logoutMock: vi.fn(),
  settingsFetchAllMock: vi.fn(),
}))

vi.mock('../api/cloudspireOAuth', () => ({
  cloudspireOAuthApi: {
    start: startMock,
    status: statusMock,
    logout: logoutMock,
  },
}))

vi.mock('./settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({ fetchAll: settingsFetchAllMock }),
  },
}))

import { useCloudspireOAuthStore } from './cloudspireOAuthStore'

const initialState = useCloudspireOAuthStore.getState()

describe('cloudspireOAuthStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    startMock.mockReset()
    statusMock.mockReset()
    logoutMock.mockReset()
    settingsFetchAllMock.mockReset()
    settingsFetchAllMock.mockResolvedValue(undefined)
    useCloudspireOAuthStore.setState({
      ...initialState,
      status: null,
      isPolling: false,
      isLoading: false,
      error: null,
    })
  })

  afterEach(() => {
    useCloudspireOAuthStore.getState().stopPolling()
    useCloudspireOAuthStore.setState(initialState)
    vi.useRealTimers()
  })

  it('login does not start polling until the browser launch succeeds', async () => {
    startMock.mockResolvedValue({
      authorizeUrl: 'http://localhost:3456/api/cloudspire-oauth/callback',
      state: 'state-123',
    })

    const result = await useCloudspireOAuthStore.getState().login()

    expect(result.authorizeUrl).toContain('/api/cloudspire-oauth/callback')
    expect(useCloudspireOAuthStore.getState().isPolling).toBe(false)
  })

  it('startPolling stops after the status becomes logged in', async () => {
    statusMock
      .mockResolvedValueOnce({ loggedIn: false })
      .mockResolvedValueOnce({
        loggedIn: true,
        expiresAt: Date.now() + 60_000,
        scopes: ['user:inference'],
        subscriptionType: 'max',
      })

    useCloudspireOAuthStore.getState().startPolling()
    expect(useCloudspireOAuthStore.getState().isPolling).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(useCloudspireOAuthStore.getState().isPolling).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(useCloudspireOAuthStore.getState().status).toMatchObject({
      loggedIn: true,
      subscriptionType: 'max',
    })
    expect(useCloudspireOAuthStore.getState().isPolling).toBe(false)
    expect(settingsFetchAllMock).toHaveBeenCalledTimes(1)
  })

  it('does not refresh model settings for a logged-out status check', async () => {
    statusMock.mockResolvedValue({ loggedIn: false })

    await useCloudspireOAuthStore.getState().fetchStatus()

    expect(settingsFetchAllMock).not.toHaveBeenCalled()
  })
})
