import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { startMock, statusMock, logoutMock } = vi.hoisted(() => ({
  startMock: vi.fn(),
  statusMock: vi.fn(),
  logoutMock: vi.fn(),
}))

vi.mock('../api/cloudspireOpenAIOAuth', () => ({
  cloudspireOpenAIOAuthApi: {
    start: startMock,
    status: statusMock,
    logout: logoutMock,
  },
}))

import { useCloudspireOpenAIOAuthStore } from './cloudspireOpenAIOAuthStore'
import { useProviderStore } from './providerStore'
import { modelsApi } from '../api/models'

const initialState = useCloudspireOpenAIOAuthStore.getState()

describe('cloudspireOpenAIOAuthStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    startMock.mockReset()
    statusMock.mockReset()
    logoutMock.mockReset()
    useCloudspireOpenAIOAuthStore.setState({
      ...initialState,
      status: null,
      isPolling: false,
      isLoading: false,
      error: null,
    })
  })

  afterEach(() => {
    useCloudspireOpenAIOAuthStore.getState().stopPolling()
    useCloudspireOpenAIOAuthStore.setState(initialState)
    useProviderStore.setState(useProviderStore.getInitialState(), true)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('login returns authorizeUrl without starting polling', async () => {
    startMock.mockResolvedValue({
      authorizeUrl: 'http://localhost:3456/callback/openai?state=openai-state',
      state: 'openai-state',
    })

    const result = await useCloudspireOpenAIOAuthStore.getState().login()

    expect(result.authorizeUrl).toContain('/callback/openai')
    expect(useCloudspireOpenAIOAuthStore.getState().isPolling).toBe(false)
  })

  it('startPolling stops after OpenAI OAuth status becomes logged in', async () => {
    statusMock
      .mockResolvedValueOnce({ loggedIn: false })
      .mockResolvedValueOnce({
        loggedIn: true,
        expiresAt: Date.now() + 60_000,
        email: 'user@example.com',
        accountId: 'acct_123',
      })

    useCloudspireOpenAIOAuthStore.getState().startPolling()
    expect(useCloudspireOpenAIOAuthStore.getState().isPolling).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(useCloudspireOpenAIOAuthStore.getState().isPolling).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(useCloudspireOpenAIOAuthStore.getState().status).toMatchObject({
      loggedIn: true,
      email: 'user@example.com',
      accountId: 'acct_123',
    })
    expect(useCloudspireOpenAIOAuthStore.getState().isPolling).toBe(false)
  })

  it('logout clears status and stops polling', async () => {
    logoutMock.mockResolvedValue({ ok: true })
    useCloudspireOpenAIOAuthStore.setState({
      status: {
        loggedIn: true,
        expiresAt: Date.now() + 60_000,
        email: 'user@example.com',
        accountId: 'acct_123',
      },
    })
    useCloudspireOpenAIOAuthStore.getState().startPolling()

    await useCloudspireOpenAIOAuthStore.getState().logout()

    expect(logoutMock).toHaveBeenCalledTimes(1)
    expect(useCloudspireOpenAIOAuthStore.getState().status).toEqual({ loggedIn: false })
    expect(useCloudspireOpenAIOAuthStore.getState().isPolling).toBe(false)
  })

  it('preserves the signed-in account during a transient refresh error and clears the error after retry', async () => {
    const status = { loggedIn: true as const, expiresAt: 1, email: 'user@example.com', accountId: 'acct_123' }
    useCloudspireOpenAIOAuthStore.setState({ status })
    statusMock.mockRejectedValueOnce(new Error('Unable to verify OpenAI sign-in status right now. Please retry.'))
      .mockResolvedValueOnce({ ...status, expiresAt: 100_000 })
    await useCloudspireOpenAIOAuthStore.getState().fetchStatus()
    expect(useCloudspireOpenAIOAuthStore.getState().status).toEqual(status)
    expect(useCloudspireOpenAIOAuthStore.getState().error).toContain('Please retry')
    await useCloudspireOpenAIOAuthStore.getState().fetchStatus()
    expect(useCloudspireOpenAIOAuthStore.getState().status).toMatchObject({ loggedIn: true, expiresAt: 100_000 })
    expect(useCloudspireOpenAIOAuthStore.getState().error).toBeNull()
  })

  it('keeps first-load refresh failure unknown instead of treating it as signed out', async () => {
    statusMock.mockRejectedValueOnce(new Error('Please retry'))
    await useCloudspireOpenAIOAuthStore.getState().fetchStatus()
    expect(useCloudspireOpenAIOAuthStore.getState().status).toBeNull()
    expect(useCloudspireOpenAIOAuthStore.getState().error).toBe('Please retry')
  })

  it('clears cached official catalog on logout and discards in-flight stale fetches', async () => {
    logoutMock.mockResolvedValue({ ok: true })
    let resolveCatalog!: (value: { models: Array<{ id: string; name: string; description: string; context: string }> }) => void
    vi.spyOn(modelsApi, 'catalog').mockImplementationOnce(
      () => new Promise((resolve) => { resolveCatalog = resolve }),
    )
    useProviderStore.getState().setOfficialCatalog('openai-official', [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: '', context: '400000' },
    ])
    const pendingFetch = useProviderStore.getState().fetchOfficialCatalog('openai-official')
    useCloudspireOpenAIOAuthStore.setState({
      status: { loggedIn: true, expiresAt: Date.now() + 60_000, email: 'user@example.com', accountId: 'acct_123' },
    })

    await useCloudspireOpenAIOAuthStore.getState().logout()
    expect(useProviderStore.getState().officialCatalogs['openai-official']).toBeUndefined()

    resolveCatalog({
      models: [{ id: 'gpt-stale', name: 'Stale GPT', description: '', context: '400000' }],
    })
    await pendingFetch
    expect(useProviderStore.getState().officialCatalogs['openai-official']).toBeUndefined()
  })
})
