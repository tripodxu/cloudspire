import type { SessionSocketHandler } from './resumableStreams.js'

type SessionRuntime = { handleWebSocket: SessionSocketHandler }

export function createLazySessionWebSocket(
  loaded: () => SessionRuntime | null,
  load: () => Promise<SessionRuntime>,
  onDisconnect: () => void,
): SessionSocketHandler {
  // All cold events share the same promise so a stream_end, revocation or
  // replacement cannot overtake open and leave a client registered forever.
  // Once ready, keep the normal path synchronous (including disconnect).
  let loading: Promise<SessionRuntime | null> | undefined
  function start() {
    if (!loading) {
      loading = load().catch(error => {
        console.error('[WS] Failed to load the session runtime', error)
        return null
      })
      void loading.then(() => { loading = undefined })
    }
    return loading
  }

  return {
    open(ws) {
      const current = loading ? null : loaded()
      if (current) {
        current.handleWebSocket.open?.(ws)
        return
      }
      void start().then(runtime => {
        if (runtime) runtime.handleWebSocket.open?.(ws)
        else ws.close(1011, 'Session runtime unavailable')
      })
    },
    message(ws, message) {
      const current = loading ? null : loaded()
      if (current) {
        current.handleWebSocket.message(ws, message)
        return
      }
      void start().then(runtime => {
        runtime?.handleWebSocket.message(ws, message)
      })
    },
    close(ws, code, reason) {
      if (loading) {
        void loading.then(runtime => {
          runtime?.handleWebSocket.close?.(ws, code, reason)
          onDisconnect()
        })
        return
      }
      loaded()?.handleWebSocket.close?.(ws, code, reason)
      onDisconnect()
    },
    drain(ws) {
      loaded()?.handleWebSocket.drain?.(ws)
    },
  }
}
