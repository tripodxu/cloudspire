import { useEffect, useState } from 'react'
import type { TranslationKey } from '@/i18n'
import { messageFor, retryAtFor, type GitHubClient } from '@/pages/research/github/client'

// A deadline changes the controls, never the request key. Wake only at the
// next transition, including when the renderer slept through the deadline.
export function useWaitClock(...deadlines: number[]) {
  const [tick, wake] = useState(0)
  const now = Date.now()
  const next = Math.min(...deadlines.filter(time => time > now))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => wake(n => n + 1), Math.min(2_147_483_647, Math.max(0, next - Date.now())))
    return () => clearTimeout(timer)
  }, [next, tick])
  return now
}

export function useRetryStatus(error?: TranslationKey, until = 0) {
  const now = useWaitClock(until)
  if (until > now) return { error, retryAt: until }
  return { error: until && error ? 'research.github.retryReady' as const : error, retryAt: 0 }
}

// The key includes the access epoch or a subscription generation. Never display
// a previous account's results while the next request is in flight.
export function useRequest<T>(client: GitHubClient, key: string, action: string | undefined, data?: unknown): {
  value?: T
  error?: TranslationKey
  retryAt: number
} {
  const payload = JSON.stringify(data)
  const stamp = JSON.stringify([key, action, payload])
  const [state, set] = useState<{ stamp: string; value?: T; error?: ReturnType<typeof messageFor>; retryAt?: number }>()
  useEffect(() => {
    if (!action) return
    const c = new AbortController()
    const body = payload ? JSON.parse(payload) : undefined
    void client.request<T>(action, body, c.signal).then(value => {
      if (!c.signal.aborted && !client.closed) set({ stamp, value })
    }).catch(error => {
      if (!c.signal.aborted && !client.closed) set({ stamp, error: messageFor(error), retryAt: retryAtFor(error) })
    })
    return () => c.abort()
  }, [action, stamp, payload, client])
  const current = state?.stamp === stamp ? state : undefined
  return { value: current?.value, ...useRetryStatus(current?.error, current?.retryAt) }
}
