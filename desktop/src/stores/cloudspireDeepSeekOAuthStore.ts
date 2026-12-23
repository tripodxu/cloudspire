import { create } from 'zustand'
import { cloudspireDeepSeekOAuthApi, type CloudspireDeepSeekOAuthStatus } from '../api/cloudspireDeepSeekOAuth'
import { DEEPSEEK_ACCOUNT_PROVIDER_ID } from '../constants/deepseekAccountProvider'
import { useProviderStore } from './providerStore'
import { useSettingsStore } from './settingsStore'
import { useUsageSummaryStore } from './usageSummaryStore'

const POLL_INTERVAL_MS = 2_000

type CloudspireDeepSeekOAuthState = {
  status: CloudspireDeepSeekOAuthStatus | null
  isPolling: boolean
  isLoading: boolean
  error: string | null
  fetchStatus: () => Promise<void>
  login: () => Promise<{ authorizeUrl: string }>
  logout: () => Promise<void>
  startPolling: () => void
  stopPolling: () => void
}

export const useCloudspireDeepSeekOAuthStore = create<CloudspireDeepSeekOAuthState>((set, get) => {
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  return {
    status: null,
    isPolling: false,
    isLoading: false,
    error: null,

    fetchStatus: async () => {
      try {
        const previous = get().status
        const status = await cloudspireDeepSeekOAuthApi.status()
        set({ status, error: null })
        if (previous !== null && (
          previous.loggedIn !== status.loggedIn ||
          (previous.loggedIn && status.loggedIn && (
            previous.contact !== status.contact ||
            previous.name !== status.name
          ))
        )) {
          useProviderStore.getState().clearOfficialCatalog(DEEPSEEK_ACCOUNT_PROVIDER_ID)
        }
        if (previous !== null && previous.loggedIn !== status.loggedIn) {
          void useUsageSummaryStore.getState().fetchSummary({ force: true })
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) })
      }
    },

    login: async () => {
      set({ isLoading: true, error: null })
      try {
        const result = await cloudspireDeepSeekOAuthApi.start(useSettingsStore.getState().locale)
        set({ isLoading: false })
        return { authorizeUrl: result.authorizeUrl }
      } catch (err) {
        set({
          isLoading: false,
          error: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },

    logout: async () => {
      get().stopPolling()
      set({ isLoading: true, error: null })
      try {
        await cloudspireDeepSeekOAuthApi.logout()
        set({ status: { loggedIn: false }, isLoading: false })
        useProviderStore.getState().clearOfficialCatalog(DEEPSEEK_ACCOUNT_PROVIDER_ID)
        void useUsageSummaryStore.getState().fetchSummary({ force: true })
      } catch (err) {
        set({
          isLoading: false,
          error: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
    },

    startPolling: () => {
      if (pollTimer) return
      set({ isPolling: true })

      const scheduleNext = () => {
        pollTimer = setTimeout(async () => {
          pollTimer = null
          await get().fetchStatus()
          if (get().status?.loggedIn) {
            get().stopPolling()
          } else if (get().isPolling) {
            scheduleNext()
          }
        }, POLL_INTERVAL_MS)
      }
      scheduleNext()
    },

    stopPolling: () => {
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
      set({ isPolling: false })
    },
  }
})
