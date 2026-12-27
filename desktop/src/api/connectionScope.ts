// Non-secret lifetime of one renderer connection, including desktop recovery.
let current = new AbortController()
// An opaque identity for retained components. It cannot reveal the URL or
// the credential. Only a same-profile desktop sidecar restart can keep it.
let profile = new AbortController()
let target = { server: Symbol(), signal: profile.signal } as const

export function connectionTarget() {
  return target
}

export function connectionSignal() {
  return current.signal
}

// The same controller is cancelled by a view change and by replacement of
// the server/credential. Disposing the view removes the connection listener.
export function connectionRequest() {
  const controller = new AbortController()
  current.signal.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal })
  return controller
}

export function rotateConnectionScope(change: 'server' | 'credential' | 'recovery') {
  // A credential change also invalidates pending reads. An explicit retry
  // is still allowed for that server, never for an unrelated profile.
  const oldProfile = profile
  if (change !== 'recovery') {
    profile = new AbortController()
    target = { server: change === 'server' ? Symbol() : target.server, signal: profile.signal }
  }
  const previous = current
  current = new AbortController()
  previous.abort()
  if (oldProfile !== profile) oldProfile.abort()
}
