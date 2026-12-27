import { useEffect, useState } from 'react'
import { messageFor, type GitHubClient } from '@/pages/research/github/client'

// The key includes the access epoch or a subscription generation. Never display
// a previous account's results while the next request is in flight.
export function useRequest<T>(client: GitHubClient, key: string, action: string | undefined, data?: unknown): {
  value?: T
  error?: ReturnType<typeof messageFor>
} {
  const payload = JSON.stringify(data)
  const stamp = JSON.stringify([key, action, payload])
  const [state, set] = useState<{ stamp: string; value?: T; error?: ReturnType<typeof messageFor> }>()
  useEffect(() => {
    if (!action) return
    const c = new AbortController()
    const body = payload ? JSON.parse(payload) : undefined
    void client.request<T>(action, body, c.signal).then(value => {
      if (!c.signal.aborted && !client.closed) set({ stamp, value })
    }).catch(error => {
      if (!c.signal.aborted && !client.closed) set({ stamp, error: messageFor(error) })
    })
    return () => c.abort()
  }, [action, stamp, payload, client])
  return state?.stamp === stamp ? state : {}
}
