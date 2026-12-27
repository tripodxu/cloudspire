import { useEffect, useState } from 'react'
import { ApiError } from '@/api/client'
import { connectionRequest } from '@/api/connectionScope'

export type Resource<T> = { data?: T; error?: 'loadFailed' | 'changed' | 'indexUnavailable' }

export function failure(error: unknown): Resource<never>['error'] {
  if (error instanceof ApiError && error.status === 409) return 'changed'
  if (error instanceof ApiError && error.status === 503 && (error.body as { error?: string } | null)?.error === 'INDEX_NOT_READY') {
    return 'indexUnavailable'
  }
  return 'loadFailed'
}

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, revoke: () => void) {
  const [resource, setResource] = useState<Resource<T>>({})
  useEffect(() => {
    const controller = connectionRequest()
    const { signal } = controller
    setResource({})
    void load(signal).then(data => {
      if (!signal.aborted) setResource({ data })
    }).catch(error => {
      if (signal.aborted) return
      if (error instanceof ApiError && [401, 403].includes(error.status)) revoke()
      else setResource({ error: failure(error) })
    })
    return () => controller.abort()
  }, [load, revoke])
  return resource
}
