import { describe, expect, test } from 'bun:test'
import type { SessionConnection, WebSocketData } from './handler.js'
import { createLazySessionWebSocket } from './lazySessionWebSocket.js'
import {
  createResumableSocketHandler,
  parseResumeRequest,
  RESUME_LIMITS,
  STREAM_NOT_RESUMABLE_CLOSE_CODE,
  STREAM_SUPERSEDED_CLOSE_CODE,
  type ResumeRequest,
} from './resumableStreams.js'

const STREAM = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB'
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

class FakeSocket {
  sent: string[] = []
  closed?: { code?: number; reason?: string }
  constructor(public data: WebSocketData & { resume?: ResumeRequest; remoteDeviceId?: string; terminal?: boolean }) {}
  send(text: string) {
    if (this.closed) return 0
    this.sent.push(text)
    return text.length
  }
  close(code?: number, reason?: string) {
    this.closed ??= { code, reason }
  }
  frames() {
    return this.sent.map((text) => JSON.parse(text) as Record<string, unknown>)
  }
}

/** A stand-in for the session handler: records what it sees and lets a test emit output. */
function fakeInner() {
  const opened: SessionConnection[] = []
  const closed: { ws: SessionConnection; code: number; reason: string }[] = []
  const received: { ws: SessionConnection; text: string }[] = []
  return {
    opened,
    closed,
    received,
    handler: {
      maxPayloadLength: 1234,
      open(ws: SessionConnection) {
        opened.push(ws)
        ws.send(JSON.stringify({ type: 'connected', sessionId: ws.data.sessionId }))
      },
      message(ws: SessionConnection, message: string | Buffer) {
        received.push({ ws, text: String(message) })
      },
      close(ws: SessionConnection, code: number, reason: string) {
        closed.push({ ws, code, reason })
      },
    },
  }
}

function timers() {
  const jobs = new Map<number, () => void>()
  let id = 0
  return {
    set: (callback: () => void) => {
      jobs.set(++id, callback)
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clear: (timer: ReturnType<typeof setTimeout>) => {
      jobs.delete(timer as unknown as number)
    },
    fire: () => {
      for (const [key, run] of [...jobs]) {
        jobs.delete(key)
        run()
      }
    },
    size: () => jobs.size,
  }
}

function socket(resume?: ResumeRequest, extra: Partial<WebSocketData> & { remoteDeviceId?: string } = {}) {
  return new FakeSocket({
    sessionId: 'session',
    connectedAt: 0,
    channel: 'client',
    clientKind: 'full',
    sdkToken: null,
    serverPort: 1,
    serverHost: '127.0.0.1',
    ...(resume ? { resume } : {}),
    ...extra,
  })
}

function setup(limits = {}) {
  const inner = fakeInner()
  const clock = timers()
  const handler = createResumableSocketHandler(inner.handler, {
    epoch: 'epoch1',
    limits,
    setTimer: clock.set,
    clearTimer: clock.clear,
  })
  return { inner, clock, handler }
}

describe('resumable session streams', () => {
  test('a cold session receives accepted commands and exactly one close even if its stream already ended', async () => {
    const events: string[] = []
    const active = new Set<SessionConnection>()
    const runtime = {
      handleWebSocket: {
        open(ws: SessionConnection) {
          active.add(ws)
          events.push('open')
        },
        message(ws: SessionConnection, message: string | Buffer) {
          events.push(active.has(ws) ? String(message) : 'stale')
        },
        close(ws: SessionConnection, code: number, reason: string) {
          events.push(active.delete(ws) ? `close ${code} ${reason}` : 'stale')
        },
      },
    }
    let ready = false
    let release!: (value: typeof runtime) => void
    const loading = new Promise<typeof runtime>(resolve => { release = resolve })
    const lazy = createLazySessionWebSocket(
      () => ready ? runtime : null,
      () => loading,
      () => events.push('trim'),
    )
    const handler = createResumableSocketHandler(lazy)
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.message(first, '{"cseq":1,"type":"first"}')
    handler.message(first, '{"type":"stream_end"}')
    handler.close(first, 1000, 'physical closed')
    expect(handler.streamCount).toBe(0)
    ready = true
    release(runtime)
    await flush()
    expect(events).toEqual(['open', '{"type":"first"}', 'close 1000 Client ended stream', 'trim'])
    expect(active.size).toBe(0)

    // A loaded runtime must still accept and release plain sockets synchronously.
    const plain = socket()
    handler.open(plain)
    handler.message(plain, 'second')
    handler.close(plain, 1001, 'done')
    expect(events.slice(4)).toEqual(['open', 'second', 'close 1001 done', 'trim'])
    expect(active.size).toBe(0)
  })

  test('a failed cold import closes the stream and the next client can retry', async () => {
    const inner = fakeInner()
    let loads = 0
    let ready = false
    const runtime = { handleWebSocket: inner.handler }
    const lazy = createLazySessionWebSocket(
      () => ready ? runtime : null,
      async () => {
        if (++loads === 1) throw new Error('fixture failed to load')
        ready = true
        return runtime
      },
      () => {},
    )
    const handler = createResumableSocketHandler(lazy)
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.message(first, '{"type":"ignored"}')
    await flush()
    expect(first.closed?.code).toBe(1011)
    expect(handler.streamCount).toBe(0)
    expect(inner.received).toHaveLength(0)
    const next = socket({ streamId: OTHER, ack: 0 })
    handler.open(next)
    handler.message(next, '{"type":"retry"}')
    await flush()
    expect(loads).toBe(2)
    expect(inner.opened).toHaveLength(1)
    expect(inner.received.map(m => m.text)).toEqual(['{"type":"retry"}'])
    handler.message(next, '{"type":"stream_end"}')
    expect(inner.closed).toHaveLength(1)
  })

  test('an accepted zero-length replay frame does not suppress the following durable output', () => {
    const { handler, inner } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.close(first, 1006, '')
    inner.opened[0]!.send('')
    inner.opened[0]!.send('{"text":"after"}')
    const next = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(next)
    expect(next.sent.slice(1)).toEqual(['', '{"seq":3,"text":"after"}'])
    expect(next.closed).toBeUndefined()
  })

  test('a failed terminal write cannot keep a revoked stream alive for replay', () => {
    const { handler, inner, clock } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    first.data.terminal = true
    first.send = () => 0
    inner.opened[0]!.send('{"i":2}')
    handler.close(first, 1006, '')
    expect(inner.closed).toHaveLength(1)
    expect(handler.streamCount).toBe(0)
    expect(clock.size()).toBe(0)
  })

  test('a dropped initial handshake does not open an unreachable session', () => {
    const { handler, inner } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    first.send = () => 0
    handler.open(first)
    expect(first.closed?.code).toBe(1011)
    expect(inner.opened).toHaveLength(0)
    expect(inner.closed).toHaveLength(0)
    expect(handler.streamCount).toBe(0)
  })

  test('losing a handshake or a replay frame never lets a later ACK skip the missing frame', async () => {
    const { handler, inner, clock } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.close(first, 1006, '')
    const virtual = inner.opened[0]!
    const body = '中文'.repeat(64 * 1024)
    for (let i = 0; i < 5; i++) virtual.send(JSON.stringify({ i, body }))
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBeGreaterThan(0)

    const resume = { streamId: STREAM, ack: 1, epoch: 'epoch1' }
    for (const lose of ['attach', 'frame']) {
      const broken = socket(resume)
      const send = broken.send.bind(broken)
      broken.send = text => {
        const frame = JSON.parse(text)
        if (lose === 'attach' && frame.type === 'stream_attached') return 0
        if (lose === 'frame' && frame.seq === 3) throw new Error('socket closed during replay')
        return send(text)
      }
      handler.open(broken)
      expect(broken.frames().map(f => f.seq)).toEqual(lose === 'attach' ? [] : [undefined, 2])
      expect(broken.closed?.code).toBe(1011)
      handler.message(broken, '{"type":"stream_ack","ack":6}')
      handler.close(broken, 1006, '')
      expect(clock.size()).toBe(1)
      expect(inner.closed).toHaveLength(0)
    }
    const next = socket(resume)
    handler.open(next)
    expect(clock.size()).toBe(0)
    expect(next.frames().slice(1)).toEqual(Array.from({ length: 5 }, (_, i) => ({ seq: i + 2, i, body })))
    expect(inner.opened).toEqual([virtual])
  })

  test('backpressured frames stay queued but a dropped live frame switches to resumable delivery', () => {
    const { handler, inner, clock } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    const send = first.send.bind(first)
    first.send = text => {
      if (JSON.parse(text).seq === 3) return 0
      send(text)
      return -1
    }
    expect(virtual.send('{"i":2}')).toBe(-1)
    expect(first.closed).toBeUndefined()
    expect(virtual.send('{"i":3}')).toBe(0)
    virtual.send('{"i":4}')
    expect(first.frames().slice(1)).toEqual([{ seq: 1, type: 'connected', sessionId: 'session' }, { seq: 2, i: 2 }])
    expect(first.closed?.code).toBe(1011)
    expect(clock.size()).toBe(1)
    const next = socket({ streamId: STREAM, ack: 2, epoch: 'epoch1' })
    handler.open(next)
    expect(next.frames().slice(1)).toEqual([{ seq: 3, i: 3 }, { seq: 4, i: 4 }])
    expect(inner.opened).toHaveLength(1)
    expect(clock.size()).toBe(0)
  })

  test('detached compression preserves exact per-client text, sequence gaps, partial acks and the legacy window', async () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    const before: string[] = []
    for (let i = 0; i < 32; i++) {
      const body = ('中文 ' + i + '🙂x\\n').repeat(2100)
      const original = '{"type":"content_delta","text":"' + body + '"}'
      virtual.send(original)
      before.push(first.sent.at(-1)!)
    }
    // Frames smaller in UTF-16 than UTF-8 must retain their entire old window.
    handler.close(first, 1006, '')
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBe(first.sent.length - 1)
    expect(handler.replayBufferUsage.utf8Bytes).toBe(first.sent.slice(1).reduce((sum, line) => sum + Buffer.byteLength(line), 0))
    virtual.send('{"type":"status","state":"idle"}')
    const second = socket({ streamId: STREAM, ack: 5, epoch: 'epoch1' })
    handler.open(second)
    expect(second.sent.slice(1)).toEqual([...before.slice(4), '{"seq":34,"type":"status","state":"idle"}'])
    handler.message(second, '{"type":"stream_ack","ack":28}')
    expect(handler.replayBufferUsage.frames).toBe(6)
    const stale = socket({ streamId: STREAM, ack: 27, epoch: 'epoch1' })
    handler.open(stale)
    expect(stale.frames()[0]).toMatchObject({ resumed: false, reason: 'gap' })
    handler.message(second, '{"type":"stream_ack","ack":34}')
    expect(handler.replayBufferUsage).toEqual({ frames: 0, packedFrames: 0, utf8Bytes: 0, packedBytes: 0 })
  })

  test('packed frames still exhaust the original disconnect budget', async () => {
    const payload = '{"type":"content_delta","text":"' + '大'.repeat(96 * 1024) + '"}'
    const { inner, handler } = setup({ bytes: 6 * (payload.length + 64) })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.message(first, '{"type":"stream_ack","ack":1}')
    handler.close(first, 1006, '')
    for (let i = 0; i < 6; i++) inner.opened[0]!.send(payload)
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBe(6)
    expect(handler.replayBufferUsage.packedBytes).toBeLessThan(1024)
    expect(handler.streamCount).toBe(1)
    inner.opened[0]!.send(payload)
    await flush()
    expect(handler.streamCount).toBe(0)
    expect(inner.closed[0]?.reason).toBe('Resume buffer overflow')
    expect(handler.replayBufferUsage.utf8Bytes).toBe(0)
  })

  test('reattaching or revoking before a pending compaction cancels the work', async () => {
    const { inner, handler } = setup()
    const data = { remoteDeviceId: 'one' }
    const first = socket({ streamId: STREAM, ack: 0 }, data)
    handler.open(first)
    const content = '{"type":"status","text":"' + 'z'.repeat(96 * 1024) + '"}'
    for (let i = 0; i < 6; i++) inner.opened[0]!.send(content)
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' }, data)
    handler.open(second)
    await new Promise(resolve => setImmediate(resolve))
    expect(second.sent[1]).toBe(first.sent[2])
    expect(handler.replayBufferUsage.packedFrames).toBe(0)
    handler.close(second, 1006, '')
    handler.terminateIdentity('one')
    await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.frames).toBe(0)
    expect(inner.closed).toHaveLength(1)
  })

  test('a quick second detach rechecks the threshold after a partial acknowledgement', async () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    for (let i = 0; i < 10; i++) inner.opened[0]!.send('a'.repeat(60 * 1024))
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 10, epoch: 'epoch1' })
    handler.open(second)
    handler.close(second, 1006, '')
    await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage).toMatchObject({ frames: 1, packedFrames: 0 })
  })

  test('repeated detaches handle partial block eviction, fresh output and cumulative acknowledgements', async () => {
    const { inner, handler } = setup({ frames: 17 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    const emit = (i: number) => virtual.send(JSON.stringify({ type: 'output', i, text: '🐳'.repeat(20 * 1024) }))
    for (let i = 0; i < 16; i++) emit(i)
    handler.close(first, 1006, '')
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBe(17)
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    for (let i = 16; i < 19; i++) emit(i)
    // The frame limit evicted seq 2 and 3 from a block while attached.
    expect(handler.replayBufferUsage.frames).toBe(17)
    handler.close(second, 1006, '')
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
    const third = socket({ streamId: STREAM, ack: 3, epoch: 'epoch1' })
    handler.open(third)
    expect(third.sent.slice(1)).toEqual(second.sent.slice(3))
    handler.message(third, '{"type":"ping","ack":20}')
    expect(handler.replayBufferUsage.frames).toBe(0)
    expect(handler.replayBufferUsage.packedBytes).toBe(0)
  })

  test('incompressible data stops further compression attempts for this detach without changing the replay', async () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const bytes = Buffer.alloc(128 * 1024)
    let seed = 321
    for (let i = 0; i < bytes.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0
      bytes[i] = seed >>> 24
    }
    const virtual = inner.opened[0]!
    virtual.send(JSON.stringify({ type: 'data', value: bytes.toString('base64') }))
    for (let i = 0; i < 4; i++) virtual.send('A'.repeat(96 * 1024))
    handler.close(first, 1006, '')
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBe(0)
    const second = socket({ streamId: STREAM, ack: 0, epoch: 'epoch1' })
    handler.open(second)
    expect(second.sent.slice(1)).toEqual(first.sent.slice(1))
  })

  test('a failed replay block closes the stream before a later sequence can mask the gap', async () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    for (let i = 0; i < 8; i++) virtual.send(JSON.stringify({ type: 'item', i, text: 'z'.repeat(80 * 1024) }))
    handler.close(first, 1006, '')
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve))
    expect(handler.replayBufferUsage.packedFrames).toBe(9)
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    const decode = Bun.zstdDecompressSync
    let calls = 0
    try {
      Bun.zstdDecompressSync = ((...args: Parameters<typeof decode>) => {
        if (++calls === 2) throw new Error('simulated decoder failure')
        return decode(...args)
      }) as typeof decode
      handler.open(second)
    } finally {
      Bun.zstdDecompressSync = decode
    }
    expect(calls).toBe(2)
    expect(second.closed?.code).toBe(STREAM_NOT_RESUMABLE_CLOSE_CODE)
    expect(handler.streamCount).toBe(0)
    const delivered = second.sent.length
    expect(virtual.send('{"type":"later"}')).toBe(0)
    expect(second.sent).toHaveLength(delivered)
    const third = socket({ streamId: STREAM, ack: 3, epoch: 'epoch1' })
    handler.open(third)
    expect(third.frames()[0]).toMatchObject({ resumed: false, reason: 'expired' })
    expect(inner.closed).toHaveLength(1)
  })

  test('non-UTF8 strings and a single over-budget payload round-trip unchanged', async () => {
    for (const oversize of [false, true]) {
      const { inner, handler } = setup()
      const first = socket({ streamId: STREAM, ack: 0 })
      handler.open(first)
      handler.message(first, '{"type":"stream_ack","ack":1}')
      const text = oversize ? 'x'.repeat(RESUME_LIMITS.bytes + 1) : '\ud800' + 'z'.repeat(64 * 1024)
      for (let i = 0; i < (oversize ? 1 : 9); i++) inner.opened[0]!.send(text)
      handler.close(first, 1006, '')
      await new Promise(resolve => setImmediate(resolve))
      expect(handler.replayBufferUsage.packedFrames).toBe(0)
      const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
      handler.open(second)
      expect(second.sent.slice(1)).toEqual(first.sent.slice(2))
    }
  })

  test('a client that does not opt in is passed through byte for byte', () => {
    const { inner, handler } = setup()
    const ws = socket()
    handler.open(ws)
    expect(inner.opened).toEqual([ws as unknown as SessionConnection])
    expect(ws.sent).toEqual([JSON.stringify({ type: 'connected', sessionId: 'session' })])
    handler.message(ws, '{"type":"ping"}')
    expect(inner.received[0]!.text).toBe('{"type":"ping"}')
    handler.close(ws, 1006, '')
    expect(inner.closed).toHaveLength(1)
    expect(handler.maxPayloadLength).toBe(1234)
  })

  test('a new stream announces itself first, then numbers every handler frame', () => {
    const { inner, handler } = setup()
    const ws = socket({ streamId: STREAM, ack: 0 })
    handler.open(ws)
    const virtual = inner.opened[0]!
    expect(virtual).not.toBe(ws as unknown as SessionConnection)
    virtual.send(JSON.stringify({ type: 'status', state: 'idle' }))
    expect(ws.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: false, reason: 'new', cack: 0, next: 1, last: 0 },
      { seq: 1, type: 'connected', sessionId: 'session' },
      { seq: 2, type: 'status', state: 'idle' },
    ])
  })

  test('a dropped socket reattaches and receives exactly the frames it missed, without reopening the session', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    virtual.send('{"type":"content_delta","text":"a"}')
    handler.close(first, 1006, '')
    virtual.send('{"type":"content_delta","text":"b"}')
    virtual.send('{"type":"message_complete"}')
    const second = socket({ streamId: STREAM, ack: 2, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: true, cack: 0, next: 3, last: 4 },
      { seq: 3, type: 'content_delta', text: 'b' },
      { seq: 4, type: 'message_complete' },
    ])
    expect(inner.opened).toHaveLength(1)
    expect(inner.closed).toHaveLength(0)
    virtual.send('{"type":"status","state":"idle"}')
    expect(second.frames().at(-1)).toEqual({ seq: 5, type: 'status', state: 'idle' })
  })

  test('stream_end closes the session connection exactly once', () => {
    const { inner, handler } = setup()
    const ws = socket({ streamId: STREAM, ack: 0 })
    handler.open(ws)
    handler.message(ws, '{"type":"stream_end"}')
    handler.close(ws, 1000, 'Client disconnected')
    expect(inner.closed.map((item) => item.reason)).toEqual(['Client ended stream'])
    expect(ws.closed?.code).toBe(1000)
  })

  test('a stream nobody comes back for ends when its window expires', () => {
    const { inner, handler, clock } = setup()
    const ws = socket({ streamId: STREAM, ack: 0 })
    handler.open(ws)
    handler.close(ws, 1006, '')
    expect(inner.closed).toHaveLength(0)
    clock.fire()
    expect(inner.closed).toHaveLength(1)
    expect(handler.streamCount).toBe(0)
  })

  test('overflowing the buffer while detached ends the stream; a later resume is refused', async () => {
    const { inner, handler } = setup({ frames: 3 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    handler.close(first, 1006, '')
    for (let i = 0; i < 4; i++) virtual.send(`{"type":"content_delta","text":"${i}"}`)
    await flush()
    expect(inner.closed).toHaveLength(1)
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: false, reason: 'expired', cack: 0, next: 1, last: 0 },
    ])
    expect(second.closed).toEqual({ code: STREAM_NOT_RESUMABLE_CLOSE_CODE, reason: 'Stream not resumable' })
    expect(inner.opened).toHaveLength(1)
    handler.close(second, STREAM_NOT_RESUMABLE_CLOSE_CODE, 'Stream not resumable')
    expect(inner.closed).toHaveLength(1)
  })

  test('a gap the server can no longer fill refuses the resume instead of skipping frames', () => {
    const { inner, handler } = setup({ frames: 2 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    for (let i = 0; i < 4; i++) virtual.send(`{"type":"content_delta","text":"${i}"}`)
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: false, reason: 'gap', cack: 0, next: 1, last: 0 },
    ])
    expect(second.closed?.code).toBe(STREAM_NOT_RESUMABLE_CLOSE_CODE)
    expect(inner.closed).toHaveLength(1)
    expect(inner.opened).toHaveLength(1)
    expect(handler.streamCount).toBe(0)
  })

  test('a refused resume also closes the old socket if it is still attached', () => {
    const { inner, handler } = setup({ frames: 3 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    // Output while the old socket looks open but the phone stopped acknowledging.
    for (let i = 0; i < 10; i++) inner.opened[0]!.send(`{"type":"content_delta","text":"${i}"}`)
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()[0]).toMatchObject({ resumed: false, reason: 'gap' })
    expect(first.closed?.code).toBe(STREAM_NOT_RESUMABLE_CLOSE_CODE)
    expect(inner.closed).toHaveLength(1)
    // The old socket no longer belongs to any stream: nothing answers it, nothing reaches the session.
    const before = first.sent.length
    handler.message(first, '{"type":"ping","ack":0}')
    handler.close(first, STREAM_NOT_RESUMABLE_CLOSE_CODE, 'Stream not resumable')
    expect(first.sent).toHaveLength(before)
    expect(inner.received).toHaveLength(0)
    expect(inner.closed).toHaveLength(1)
  })

  test('a new stream that reuses a known id replaces the old stream', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const second = socket({ streamId: STREAM, ack: 0 })
    handler.open(second)
    expect(first.closed?.code).toBe(STREAM_SUPERSEDED_CLOSE_CODE)
    expect(second.frames()[0]).toMatchObject({ resumed: false, reason: 'new' })
    expect(inner.opened).toHaveLength(2)
    expect(inner.closed).toHaveLength(1)
    expect(handler.streamCount).toBe(1)
  })

  test('evicting a stream at the global cap closes its socket too', () => {
    expect(RESUME_LIMITS.streams).toBe(256)
    const { inner, handler } = setup({ streams: 2 })
    const sockets = [STREAM, OTHER, 'CCCCCCCCCCCCCCCCCCCCCC'].map((id, index) => socket({ streamId: id, ack: 0 }, { remoteDeviceId: `phone-${index}` }))
    for (const ws of sockets) handler.open(ws)
    expect(sockets[0]!.closed?.code).toBe(1001)
    expect(sockets[1]!.closed).toBeUndefined()
    expect(inner.closed).toHaveLength(1)
    expect(handler.streamCount).toBe(2)
    const before = sockets[0]!.sent.length
    handler.message(sockets[0]!, '{"type":"ping"}')
    expect(sockets[0]!.sent).toHaveLength(before)
  })

  test('an attach while the old socket is still open replaces it, and the old one receives nothing more', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(first.closed?.code).toBe(STREAM_SUPERSEDED_CLOSE_CODE)
    // The old socket's close has not arrived yet; a command it still sends must not reach the session.
    handler.message(first, '{"cseq":1,"type":"permission_response","requestId":"r1","allowed":true}')
    handler.message(first, '{"type":"stop_generation"}')
    expect(inner.received).toHaveLength(0)
    handler.close(first, STREAM_SUPERSEDED_CLOSE_CODE, 'Stream superseded')
    virtual.send('{"type":"status","state":"idle"}')
    expect(first.sent).toHaveLength(2)
    expect(second.frames().at(-1)).toEqual({ seq: 2, type: 'status', state: 'idle' })
    expect(inner.closed).toHaveLength(0)
  })

  test('a command resent after a drop reaches the session once, and every copy is acknowledged', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.message(first, '{"cseq":1,"type":"permission_response","requestId":"r1","allowed":true}')
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()[0]).toMatchObject({ resumed: true, cack: 1 })
    handler.message(second, '{"cseq":1,"type":"permission_response","requestId":"r1","allowed":true}')
    handler.message(second, '{"cseq":2,"type":"sync_state"}')
    expect(inner.received.map((item) => item.text)).toEqual([
      '{"type":"permission_response","requestId":"r1","allowed":true}',
      '{"type":"sync_state"}',
    ])
    expect(first.frames().filter((frame) => frame.type === 'command_ack')).toEqual([{ type: 'command_ack', cseq: 1 }])
    expect(second.frames().filter((frame) => frame.type === 'command_ack')).toEqual([
      { type: 'command_ack', cseq: 1 },
      { type: 'command_ack', cseq: 2 },
    ])
  })

  test('another device cannot attach to a stream it does not own', () => {
    const { inner, handler } = setup()
    const owner = socket({ streamId: STREAM, ack: 0 }, { remoteDeviceId: 'phone-a' })
    handler.open(owner)
    inner.opened[0]!.send('{"type":"content_delta","text":"secret"}')
    handler.close(owner, 1006, '')
    const intruder = socket({ streamId: STREAM, ack: 0, epoch: 'epoch1' }, { remoteDeviceId: 'phone-b' })
    handler.open(intruder)
    expect(intruder.sent.join('')).not.toContain('secret')
    expect(intruder.frames()).toEqual([expect.objectContaining({ resumed: false, reason: 'expired' })])
    expect(intruder.closed?.code).toBe(STREAM_NOT_RESUMABLE_CLOSE_CODE)
    // The owner's stream is untouched and still resumable.
    expect(inner.opened).toHaveLength(1)
    expect(inner.closed).toHaveLength(0)
    expect(handler.streamCount).toBe(1)
  })

  test('a different server epoch cannot resume', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'older-server' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: false, reason: 'epoch', cack: 0, next: 1, last: 0 },
    ])
    expect(second.closed?.code).toBe(STREAM_NOT_RESUMABLE_CLOSE_CODE)
    expect(inner.closed).toHaveLength(1)
    expect(inner.opened).toHaveLength(1)
  })

  test('replayed frames are the per-client bytes the handler produced, untouched', () => {
    const { inner, handler } = setup()
    const first = socket({ streamId: STREAM, ack: 0 }, { mediaRefs: true })
    handler.open(first)
    const virtual = inner.opened[0]!
    expect(virtual.data.mediaRefs).toBe(true)
    const projected = '{"type":"tool_result","content":[{"type":"image_ref","path":"/api/sessions/s/tool-images/t/0"}]}'
    handler.close(first, 1006, '')
    virtual.send(projected)
    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' }, { mediaRefs: true })
    handler.open(second)
    expect(second.sent.at(-1)).toBe(`{"seq":2,${projected.slice(1)}`)
  })

  test('a terminal close (revoke, origin change, user disable) cannot be resumed', () => {
    const { inner, handler } = setup()
    const ws = socket({ streamId: STREAM, ack: 0 }, { remoteDeviceId: 'phone' })
    handler.open(ws)
    ws.data.terminal = true
    handler.close(ws, 1008, 'Remote access revoked')
    expect(inner.closed).toHaveLength(1)
    expect(handler.streamCount).toBe(0)
  })

  test('revoking a device ends its detached streams too', () => {
    const { inner, handler } = setup()
    const a = socket({ streamId: STREAM, ack: 0 }, { remoteDeviceId: 'phone-a' })
    const b = socket({ streamId: OTHER, ack: 0 }, { remoteDeviceId: 'phone-b' })
    handler.open(a)
    handler.open(b)
    handler.close(a, 1006, '')
    handler.terminateIdentity('phone-a')
    expect(inner.closed.map((item) => item.code)).toEqual([1008])
    expect(handler.streamCount).toBe(1)
    expect(b.closed).toBeUndefined()
  })

  test('ping is answered by the stream layer and acknowledged frames are released', () => {
    const { inner, handler } = setup({ frames: 3 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    virtual.send('{"type":"a"}')
    virtual.send('{"type":"b"}')
    handler.message(first, '{"type":"ping","ack":3}')
    expect(first.frames().at(-1)).toEqual({ type: 'pong' })
    expect(inner.received).toHaveLength(0)
    // Frames 1-3 are acknowledged, so the buffer has room again and nothing is lost.
    virtual.send('{"type":"c"}')
    virtual.send('{"type":"d"}')
    handler.close(first, 1006, '')
    const second = socket({ streamId: STREAM, ack: 3, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames().slice(1)).toEqual([{ seq: 4, type: 'c' }, { seq: 5, type: 'd' }])
  })

  test('the handler closing its connection ends the stream and the physical socket', async () => {
    const { inner, handler } = setup()
    const ws = socket({ streamId: STREAM, ack: 0 })
    handler.open(ws)
    inner.opened[0]!.close(1009, 'Client message exceeds 16 MiB')
    expect(ws.closed?.code).toBe(1009)
    handler.close(ws, 1009, 'Client message exceeds 16 MiB')
    await flush()
    expect(inner.closed.map((item) => item.code)).toEqual([1009])
  })

  test('ephemeral computer_use_preview frames bypass numbering and never fill or overflow the resume buffer', async () => {
    const { inner, handler } = setup({ frames: 3, bytes: 256 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    const largePreview = JSON.stringify({
      type: 'computer_use_preview',
      preview: { status: 'active', frameDataUrl: `data:image/jpeg;base64,${'A'.repeat(1024)}` },
    })

    // While attached, ephemeral frames pass through unnumbered without advancing seq.
    virtual.send(largePreview)
    expect(first.frames().at(-1)).toMatchObject({ type: 'computer_use_preview' })
    expect(first.frames().at(-1)?.seq).toBeUndefined()

    // While detached, flooding ephemeral frames must not overflow the buffer or evict durable frames.
    handler.close(first, 1006, '')
    virtual.send('{"type":"content_delta","text":"kept"}')
    for (let i = 0; i < 10; i++) virtual.send(largePreview)
    await flush()
    expect(inner.closed).toHaveLength(0)

    const second = socket({ streamId: STREAM, ack: 1, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: true, cack: 0, next: 2, last: 2 },
      { seq: 2, type: 'content_delta', text: 'kept' },
    ])
  })

  test('high-churn acknowledgements compact the O(1) frame queue without losing subsequent replay ordering', () => {
    const { inner, handler } = setup({ frames: 1000, bytes: 1024 * 1024 })
    const first = socket({ streamId: STREAM, ack: 0 })
    handler.open(first)
    const virtual = inner.opened[0]!
    // Keep two unacknowledged frames. A full ACK would only exercise the clear path.
    for (let i = 1; i <= 600; i++) {
      virtual.send(JSON.stringify({ type: 'delta', idx: i }))
      if (i % 150 === 0) {
        handler.message(first, JSON.stringify({ type: 'ping', ack: i - 1 }))
      }
    }
    handler.close(first, 1006, '')
    virtual.send('{"type":"delta","idx":601}')
    virtual.send('{"type":"delta","idx":602}')

    const second = socket({ streamId: STREAM, ack: 599, epoch: 'epoch1' })
    handler.open(second)
    expect(second.frames()).toEqual([
      { type: 'stream_attached', v: 1, stream: STREAM, epoch: 'epoch1', resumed: true, cack: 0, next: 600, last: 603 },
      { seq: 600, type: 'delta', idx: 599 },
      { seq: 601, type: 'delta', idx: 600 },
      { seq: 602, type: 'delta', idx: 601 },
      { seq: 603, type: 'delta', idx: 602 },
    ])
  })
})

describe('resume request parsing', () => {
  test('accepts a well-formed request and ignores anything else', () => {
    expect(parseResumeRequest(new URLSearchParams(`stream=${STREAM}&ack=12&epoch=epoch1`))).toEqual({ streamId: STREAM, ack: 12, epoch: 'epoch1' })
    expect(parseResumeRequest(new URLSearchParams(`stream=${STREAM}`))).toEqual({ streamId: STREAM, ack: 0 })
    expect(parseResumeRequest(new URLSearchParams('stream=short'))).toBeUndefined()
    expect(parseResumeRequest(new URLSearchParams(`stream=${STREAM}&ack=-1`))).toBeUndefined()
    expect(parseResumeRequest(new URLSearchParams(`stream=${STREAM}&epoch=bad epoch`))).toBeUndefined()
    expect(parseResumeRequest(new URLSearchParams(''))).toBeUndefined()
  })
})
