/* Browser-init telemetry for deterministic performance runs. No product objects are retained strongly. */
(() => {
  if (window.__cloudspirePerfTelemetry) return
  const listeners = new Set()
  const timeouts = new Set()
  const intervals = new Set()
  const animationFrames = new Set()
  const socketEvents = []
  let mutations = 0
  let submissions = 0

  const purge = () => {
    for (const record of [...listeners]) {
      if (!record.target.deref() || !record.listener.deref()) listeners.delete(record)
    }
    while (socketEvents.length > 500) socketEvents.shift()
  }
  const nativeAdd = EventTarget.prototype.addEventListener
  const nativeRemove = EventTarget.prototype.removeEventListener
  EventTarget.prototype.addEventListener = function(type, listener, options) {
    if (!listener || ((typeof listener !== 'function') && (typeof listener !== 'object'))) {
      return nativeAdd.call(this, type, listener, options)
    }
    purge()
    const capture = typeof options === 'boolean' ? options : !!options?.capture
    const once = typeof options === 'object' && !!options?.once
    for (const record of listeners) {
      if (record.target.deref() === this && record.listener.deref() === listener && record.type === type && record.capture === capture) return
    }
    const targetRef = new WeakRef(this)
    const listenerRef = new WeakRef(listener)
    const record = { target: targetRef, listener: listenerRef, type, capture, wrapped: undefined }
    let registered = listener
    if (once) {
      registered = function(...args) {
        listeners.delete(record)
        if (typeof listener === 'function') return listener.apply(this, args)
        return listener.handleEvent(...args)
      }
      record.wrapped = registered
    }
    listeners.add(record)
    return nativeAdd.call(this, type, registered, options)
  }
  EventTarget.prototype.removeEventListener = function(type, listener, options) {
    const capture = typeof options === 'boolean' ? options : !!options?.capture
    for (const record of [...listeners]) {
      if (record.target.deref() === this && record.listener.deref() === listener && record.type === type && record.capture === capture) {
        listeners.delete(record)
        return nativeRemove.call(this, type, record.wrapped || listener, options)
      }
    }
    return nativeRemove.call(this, type, listener, options)
  }

  const nativeSetTimeout = window.setTimeout.bind(window)
  const nativeSetInterval = window.setInterval.bind(window)
  const nativeClearTimeout = window.clearTimeout.bind(window)
  const nativeClearInterval = window.clearInterval.bind(window)
  window.setTimeout = (callback, delay, ...args) => {
    let id
    const wrapped = typeof callback === 'function' ? (...inner) => { timeouts.delete(id); return callback(...inner) } : callback
    id = nativeSetTimeout(wrapped, delay, ...args)
    timeouts.add(id)
    return id
  }
  window.setInterval = (callback, delay, ...args) => {
    const id = nativeSetInterval(callback, delay, ...args)
    intervals.add(id)
    return id
  }
  window.clearTimeout = id => { timeouts.delete(id); intervals.delete(id); return nativeClearTimeout(id) }
  window.clearInterval = id => { intervals.delete(id); timeouts.delete(id); return nativeClearInterval(id) }

  const nativeRaf = window.requestAnimationFrame.bind(window)
  const nativeCancelRaf = window.cancelAnimationFrame.bind(window)
  window.requestAnimationFrame = callback => {
    let id
    id = nativeRaf(time => { animationFrames.delete(id); return callback(time) })
    animationFrames.add(id)
    return id
  }
  window.cancelAnimationFrame = id => { animationFrames.delete(id); return nativeCancelRaf(id) }

  const NativeWebSocket = window.WebSocket
  const liveSockets = new Set()
  const nativeSocketClose = NativeWebSocket.prototype.close
  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args) {
      const socket = Reflect.construct(target, args)
      liveSockets.add(socket)
      for (const type of ['open', 'close', 'error']) {
        nativeAdd.call(socket, type, () => {
          socketEvents.push({ type, at: performance.now(), url: socket.url })
          if (type === 'open') telemetry.lastSocketOpenAt = performance.now()
          if (type === 'close') {
            telemetry.lastSocketCloseAt = performance.now()
            liveSockets.delete(socket)
          }
        })
      }
      return socket
    },
  })

  document.addEventListener('submit', () => { submissions++ }, true)
  new MutationObserver(entries => { mutations += entries.length }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })

  const telemetry = {
    lastSocketOpenAt: 0,
    lastSocketCloseAt: 0,
    recoveryStartedAt: 0,
    beginRecovery() { this.recoveryStartedAt = performance.now() },
    countSubmission() { submissions++ },
    /** Test fault injection: close live sockets with 4000 so the transport drop is observed promptly in headless Chrome. */
    dropConnections() {
      let count = 0
      for (const socket of [...liveSockets]) {
        // Only session sockets (/ws/<id>); the Vite HMR socket stays up.
        if (!socket.url.includes('/ws/')) continue
        try { nativeSocketClose.call(socket, 4000, 'perf-network-cut'); count++ } catch {}
      }
      return count
    },
    resetMutations() { mutations = 0 },
    snapshot() {
      purge()
      const listenerSummary = {}
      let connectedListeners = 0
      for (const record of listeners) {
        const target = record.target.deref()
        if (!target) continue
        let kind = 'other'
        if (target === window) kind = 'window'
        else if (target === document) kind = 'document'
        else if (typeof Node !== 'undefined' && target instanceof Node) kind = target.isConnected ? 'node-connected' : 'node-detached'
        else if (typeof EventSource !== 'undefined' && target instanceof EventSource) kind = 'eventsource'
        else if (typeof AbortSignal !== 'undefined' && target instanceof AbortSignal) kind = 'abort-signal'
        if (kind === 'window' || kind === 'document' || kind === 'node-connected' || kind === 'other') connectedListeners++
        const key = `${kind}:${record.type}:${record.capture ? 'capture' : 'bubble'}`
        listenerSummary[key] = (listenerSummary[key] ?? 0) + 1
      }
      return {
        at: performance.now(),
        listeners: listeners.size,
        connectedListeners,
        detachedListeners: listeners.size - connectedListeners,
        listenerSummary,
        timeouts: timeouts.size,
        intervals: intervals.size,
        animationFrames: animationFrames.size,
        mutations,
        submissions,
        domNodes: document.getElementsByTagName('*').length,
        heapBytes: performance.memory?.usedJSHeapSize ?? null,
        socketEvents: [...socketEvents],
        recoveryMs: this.recoveryStartedAt > 0 && this.lastSocketOpenAt >= this.recoveryStartedAt ? this.lastSocketOpenAt - this.recoveryStartedAt : null,
      }
    },
  }
  Object.defineProperty(window, '__cloudspirePerfTelemetry', { value: telemetry, configurable: false })
})()