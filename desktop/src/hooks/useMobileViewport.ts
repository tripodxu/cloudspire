import { useSyncExternalStore } from 'react'
import {
  COARSE_POINTER_QUERY,
  FINE_POINTER_QUERY,
  isTouchPrimaryPointer,
} from '../lib/touchH5'

const MOBILE_VIEWPORT_QUERY = '(max-width: 767px)'

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  try {
    return window.matchMedia(query)
  } catch {
    return null
  }
}

function subscribeMediaQuery(
  mediaQuery: MediaQueryList | null,
  listener: () => void,
): () => void {
  if (!mediaQuery) return () => {}
  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', listener)
    return () => mediaQuery.removeEventListener('change', listener)
  }
  if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(listener)
    return () => mediaQuery.removeListener?.(listener)
  }
  return () => {}
}

type MatchMediaFn = typeof window.matchMedia

const subscribers = new Set<() => void>()
let attachedMatchMedia: MatchMediaFn | null = null
let detachMediaQueries: Array<() => void> = []
let widthQuery: MediaQueryList | null = null

function computeMobileViewport(): boolean {
  const narrow = widthQuery
    ? widthQuery.matches
    : (safeMatchMedia(MOBILE_VIEWPORT_QUERY)?.matches ?? false)
  return narrow || isTouchPrimaryPointer()
}

function detachAll(): void {
  for (const unsubscribe of detachMediaQueries) unsubscribe()
  detachMediaQueries = []
  widthQuery = null
  attachedMatchMedia = null
}

function notifySubscribers(): void {
  for (const listener of subscribers) listener()
}

function ensureAttached(): void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    detachAll()
    return
  }
  if (attachedMatchMedia === window.matchMedia && detachMediaQueries.length > 0) return
  detachAll()
  attachedMatchMedia = window.matchMedia
  widthQuery = safeMatchMedia(MOBILE_VIEWPORT_QUERY)
  const coarseQuery = safeMatchMedia(COARSE_POINTER_QUERY)
  const fineQuery = safeMatchMedia(FINE_POINTER_QUERY)
  detachMediaQueries = [
    subscribeMediaQuery(widthQuery, notifySubscribers),
    subscribeMediaQuery(coarseQuery, notifySubscribers),
    subscribeMediaQuery(fineQuery, notifySubscribers),
  ]
}

function subscribe(listener: () => void): () => void {
  ensureAttached()
  subscribers.add(listener)
  return () => {
    subscribers.delete(listener)
    if (subscribers.size === 0) detachAll()
  }
}

function getSnapshot(): boolean {
  if (typeof window === 'undefined') return false
  if (attachedMatchMedia !== window.matchMedia) {
    // Tests may swap window.matchMedia between renders without unmounting.
    if (subscribers.size > 0) ensureAttached()
    else widthQuery = null
  }
  return computeMobileViewport()
}

function getServerSnapshot(): boolean {
  return false
}

/**
 * True when controls should take their touch form: narrower than a tablet, or
 * any touch H5 browser. A tablet is wide enough for the desktop sizes but has
 * no hover and no precise pointer, so it gets the same 44px targets and bottom
 * sheets as a phone; only the page layout around them differs.
 *
 * Uses a single module-level media-query subscription shared across all callers
 * instead of registering 3 `matchMedia` listeners per mounted message row.
 */
export function useMobileViewport() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
