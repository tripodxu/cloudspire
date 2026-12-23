import { api, getBaseUrl } from './client'

export type CloudspireGrokOAuthStatus =
  | { loggedIn: false }
  | {
      loggedIn: true
      expiresAt: number | null
      email: string | null
    }

function currentServerPort(): number {
  const parsedUrl = new URL(getBaseUrl())
  if (parsedUrl.port) {
    const parsed = Number.parseInt(parsedUrl.port, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return parsedUrl.protocol === 'https:' ? 443 : 80
}

export const cloudspireGrokOAuthApi = {
  start(options?: { manual?: boolean; redirectPort?: number }) {
    return api.post<{
      authorizeUrl: string
      state: string
      redirectUri?: string
      manual?: boolean
      callbackPath?: string
    }>(
      '/api/cloudspire-grok-oauth/start',
      options?.manual
        ? { manual: true, ...(options.redirectPort ? { redirectPort: options.redirectPort } : {}) }
        : { serverPort: currentServerPort() },
    )
  },

  complete(payload: { code?: string; state?: string; callbackUrl?: string; callbackInput?: string }) {
    return api.post<{ ok: true; loggedIn: true }>('/api/cloudspire-grok-oauth/complete', payload)
  },

  status() {
    return api.get<CloudspireGrokOAuthStatus>('/api/cloudspire-grok-oauth')
  },

  successUrl() {
    return `${getBaseUrl()}/api/cloudspire-grok-oauth/success`
  },

  logout() {
    return api.delete<{ ok: true }>('/api/cloudspire-grok-oauth')
  },
}
