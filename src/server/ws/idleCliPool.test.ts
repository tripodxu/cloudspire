import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import {
  IdleCliPool,
  __resetIdleCliPoolConfigForTests,
  __setIdleCliPoolConfigForTests,
  type IdleCliHibernationReason,
} from './idleCliPool.js'
import {
  handleWebSocket,
  __getIdleCliPoolSessionIdsForTests,
  __resetWebSocketHandlerStateForTests,
  type SessionConnection,
} from './handler.js'
import { conversationService } from '../services/conversationService.js'
import { sessionService } from '../services/sessionService.js'

function createMockWs(sessionId: string): SessionConnection & { sent: string[] } {
  const sent: string[] = []
  return {
    data: {
      sessionId,
      channel: 'client',
      serverHost: '127.0.0.1',
      serverPort: 3001,
    },
    sent,
    send(payload: string) {
      sent.push(payload)
    },
    close() {},
  } as unknown as SessionConnection & { sent: string[] }
}

describe('IdleCliPool', () => {
  afterEach(() => {
    __resetIdleCliPoolConfigForTests()
    __resetWebSocketHandlerStateForTests()
    mock.restore()
  })

  it('evicts the least-recently-used eligible CLI when exceeding maxIdle and respects touch()', () => {
    const alive = new Set(['s1', 's2', 's3', 's4'])
    const instances = new Map([['s1', 1], ['s2', 2], ['s3', 3], ['s4', 4]])
    const hibernated: Array<{ id: string; instanceId: number | null; reason: IdleCliHibernationReason }> = []
    let now = 1_000

    const pool = new IdleCliPool({
      hasSession: (id) => alive.has(id),
      getInstanceId: (id) => instances.get(id) ?? null,
      isEligible: (id) => alive.has(id),
      onHibernate: (id, instanceId, reason) => {
        alive.delete(id)
        hibernated.push({ id, instanceId, reason })
      },
      getConfig: () => ({ maxIdle: 2, keepWarmCount: 1, idleMs: 0, longIdleMs: 0 }),
      now: () => now,
    })

    pool.markIdle('s1')
    now += 100
    pool.markIdle('s2')
    expect(pool.getIdleSessionIds()).toEqual(['s1', 's2'])

    // Touching s1 promotes it to MRU so s2 becomes the LRU eviction candidate.
    now += 100
    expect(pool.touch('s1')).toBe(true)
    expect(pool.getIdleSessionIds()).toEqual(['s2', 's1'])

    now += 100
    pool.markIdle('s3')
    expect(hibernated).toEqual([{ id: 's2', instanceId: 2, reason: 'lru_evict' }])
    expect(pool.getIdleSessionIds()).toEqual(['s1', 's3'])

    // Starting s4 frees a slot before spawning so peak never exceeds maxIdle.
    expect(pool.evictForIncomingStart('s4')).toBe(1)
    expect(hibernated).toEqual([
      { id: 's2', instanceId: 2, reason: 'lru_evict' },
      { id: 's1', instanceId: 1, reason: 'lru_evict' },
    ])
    expect(pool.getIdleSessionIds()).toEqual(['s3'])
    pool.clear()
  })

  it('hibernates background idle sessions on idleMs while keeping the warmest session until longIdleMs', async () => {
    const alive = new Set(['bg', 'fg'])
    const hibernated: Array<{ id: string; reason: IdleCliHibernationReason }> = []

    const pool = new IdleCliPool({
      hasSession: (id) => alive.has(id),
      getInstanceId: () => 1,
      isEligible: (id) => alive.has(id),
      onHibernate: (id, _inst, reason) => {
        alive.delete(id)
        hibernated.push({ id, reason })
      },
      getConfig: () => ({ maxIdle: 2, keepWarmCount: 1, idleMs: 30, longIdleMs: 140 }),
    })

    pool.markIdle('bg')
    pool.markIdle('fg')

    await new Promise((resolve) => setTimeout(resolve, 65))
    expect(hibernated).toEqual([{ id: 'bg', reason: 'idle_timeout' }])
    expect(alive.has('fg')).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 110))
    expect(hibernated).toEqual([
      { id: 'bg', reason: 'idle_timeout' },
      { id: 'fg', reason: 'long_idle_timeout' },
    ])
    pool.clear()
  })

  it('never hibernates ineligible sessions or stale instanceIds and cancels timers on markBusy()', async () => {
    const alive = new Set(['protected', 'restarted', 'busy'])
    const eligible = new Set(['protected', 'restarted', 'busy'])
    const instances = new Map([['protected', 10], ['restarted', 20], ['busy', 30]])
    const hibernated: string[] = []

    const pool = new IdleCliPool({
      hasSession: (id) => alive.has(id),
      getInstanceId: (id) => instances.get(id) ?? null,
      isEligible: (id) => alive.has(id) && eligible.has(id),
      onHibernate: (id) => {
        alive.delete(id)
        hibernated.push(id)
      },
      getConfig: () => ({ maxIdle: 5, keepWarmCount: 0, idleMs: 25, longIdleMs: 25 }),
    })

    pool.markIdle('protected')
    pool.markIdle('restarted')
    pool.markIdle('busy')

    eligible.delete('protected')
    instances.set('restarted', 21)
    pool.markBusy('busy')

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(hibernated).toEqual([])
    expect(pool.size()).toBe(0)
    pool.clear()
  })

  it('hibernates excess idle CLIs across connected tabs in handler.ts while keeping WS open and sending session_hibernated', () => {
    __setIdleCliPoolConfigForTests({ maxIdle: 2, keepWarmCount: 1, idleMs: 0, longIdleMs: 0 })

    const liveSessions = new Map<string, { instanceId: number; callbacks: Array<(msg: any) => void> }>([
      ['tab-1', { instanceId: 101, callbacks: [] }],
      ['tab-2', { instanceId: 102, callbacks: [] }],
      ['tab-3', { instanceId: 103, callbacks: [] }],
    ])

    spyOn(conversationService, 'hasSession').mockImplementation((id) => liveSessions.has(id))
    spyOn(conversationService, 'getSessionInstanceId').mockImplementation((id) => liveSessions.get(id)?.instanceId ?? null)
    spyOn(conversationService, 'isTeamWorkerSession').mockReturnValue(false)
    spyOn(conversationService, 'isAntigravitySession').mockReturnValue(false)
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([])
    spyOn(conversationService, 'hasPendingControlRequests').mockReturnValue(false)
    spyOn(conversationService, 'isProcessStartupPending').mockReturnValue(false)
    spyOn(conversationService, 'hasActivePromptSuggestionForSession').mockReturnValue(false)
    spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('/tmp/project')
    spyOn(conversationService, 'getSessionPermissionMode').mockReturnValue('default')
    spyOn(conversationService, 'onOutput').mockImplementation((id, cb) => {
      liveSessions.get(id)?.callbacks.push(cb)
    })
    spyOn(conversationService, 'removeOutputCallback').mockImplementation((id, cb) => {
      const entry = liveSessions.get(id)
      if (!entry) return
      entry.callbacks = entry.callbacks.filter((fn) => fn !== cb)
    })
    const stopSpy = spyOn(conversationService, 'stopSession').mockImplementation((id, opts) => {
      const entry = liveSessions.get(id)
      if (!entry) return false
      if (opts?.expectedInstanceId !== undefined && entry.instanceId !== opts.expectedInstanceId) return false
      liveSessions.delete(id)
      return true
    })
    spyOn(sessionService, 'getCustomTitle').mockResolvedValue(null)

    const ws1 = createMockWs('tab-1')
    const ws2 = createMockWs('tab-2')
    const ws3 = createMockWs('tab-3')
    handleWebSocket.open(ws1)
    handleWebSocket.open(ws2)
    handleWebSocket.open(ws3)

    // Emit session_state_changed -> idle on tab-1, tab-2, tab-3 in order.
    const emitIdle = (id: string) => {
      const callbacks = [...(liveSessions.get(id)?.callbacks ?? [])]
      for (const cb of callbacks) {
        cb({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
      }
    }

    emitIdle('tab-1')
    emitIdle('tab-2')
    expect(stopSpy).not.toHaveBeenCalled()
    expect(__getIdleCliPoolSessionIdsForTests()).toEqual(['tab-1', 'tab-2'])

    // Third idle session evicts tab-1 while leaving tab-1's WebSocket connected and notified.
    emitIdle('tab-3')
    expect(stopSpy).toHaveBeenCalledWith('tab-1', { expectedInstanceId: 101 })
    expect(__getIdleCliPoolSessionIdsForTests()).toEqual(['tab-2', 'tab-3'])
    const ws1Frames = ws1.sent.map((raw) => JSON.parse(raw) as { type: string; subtype?: string })
    expect(ws1Frames.some((frame) => frame.type === 'system_notification' && frame.subtype === 'session_hibernated')).toBe(true)

    // The socket survives hibernation, but each new CLI owns a fresh callback list.
    const revived = { instanceId: 104, callbacks: [] as Array<(msg: any) => void> }
    liveSessions.set('tab-1', revived)
    const secondClient = createMockWs('tab-1')
    handleWebSocket.open(secondClient)
    expect(revived.callbacks).toHaveLength(1)
    const emitText = (cb: (msg: any) => void) => cb({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'awake' } },
    })
    emitText(revived.callbacks[0]!)
    for (const client of [ws1, secondClient]) {
      expect(client.sent.filter(line => JSON.parse(line).type === 'content_delta')).toHaveLength(1)
    }

    // A runtime switch also replaces the subprocess without closing the socket.
    const replacement = { instanceId: 105, callbacks: [] as Array<(msg: any) => void> }
    liveSessions.set('tab-1', replacement)
    handleWebSocket.open(createMockWs('tab-1'))
    expect(replacement.callbacks).toHaveLength(1)
    emitText(revived.callbacks[0]!)
    emitText(replacement.callbacks[0]!)
    expect(ws1.sent.filter(line => JSON.parse(line).type === 'content_delta')).toHaveLength(2)

    handleWebSocket.close(ws3, 1000, 'reload')
    expect(__getIdleCliPoolSessionIdsForTests()).not.toContain('tab-3')
    handleWebSocket.open(createMockWs('tab-3'))
    expect(__getIdleCliPoolSessionIdsForTests()).toContain('tab-3')
  })
})
