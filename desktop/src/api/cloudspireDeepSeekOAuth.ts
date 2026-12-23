import { api } from './client'

export type CloudspireDeepSeekOAuthStatus =
  | { loggedIn: false }
  | {
      loggedIn: true
      name: string | null
      /** Masked email or mobile number of the signed-in account. */
      contact: string | null
    }

export const cloudspireDeepSeekOAuthApi = {
  /** `locale` only picks the language of the DeepSeek login page. */
  start(localeOrOptions?: string | { locale?: string; manual?: boolean; redirectPort?: number }) {
    const body = typeof localeOrOptions === 'string'
      ? (localeOrOptions ? { locale: localeOrOptions } : {})
      : (localeOrOptions ?? {})
    return api.post<{
      authorizeUrl: string
      state: string
      redirectUri?: string
      manual?: boolean
      callbackPath?: string
    }>(
      '/api/cloudspire-deepseek-oauth/start',
      body,
    )
  },

  complete(payload: { code?: string; state?: string; callbackUrl?: string; callbackInput?: string }) {
    return api.post<{ ok: true; loggedIn: boolean }>('/api/cloudspire-deepseek-oauth/complete', payload)
  },

  status() {
    return api.get<CloudspireDeepSeekOAuthStatus>('/api/cloudspire-deepseek-oauth')
  },

  logout() {
    return api.delete<{ ok: true }>('/api/cloudspire-deepseek-oauth')
  },
}
