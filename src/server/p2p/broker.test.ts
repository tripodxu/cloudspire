import { describe, expect, test } from 'bun:test'
import type { SessionConnection } from '../ws/handler.js'
import { createResumableSocketHandler, parseResumeRequest } from '../ws/resumableStreams.js'
import { P2PBroker, P2PError, p2pStateDiagnostic, type P2PStateEvent } from './broker.js'
import type { TunnelGateway } from './mux.js'
import { decodeFrame, encodeFrame, P2P_CHUNK, type P2PFrame } from './protocol.js'

const gateway: TunnelGateway = {
  fetch: async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
  socketHandlers: { open() {}, message() {}, close() {} },
  deviceIdFor: () => 'phone',
  publicUrl: () => 'https://desk.example.test',
}

/** A fake Electron endpoint: records what the broker sends and can answer offers. */
function endpoint(write?: (line: string) => number | void) {
  const lines: string[] = []
  return {
    lines,
    closed: undefined as number | undefined,
    send(text: string) {
      const status = write?.(text)
      if (status !== 0) lines.push(text)
      return status
    },
    close(code?: number) { this.closed = code },
    controls() { return lines.filter(line => line.startsWith('#')).map(line => JSON.parse(line.slice(1)) as Record<string, unknown>) },
  }
}

function setup(limits = {}) {
  const states: string[] = []
  const broker = new P2PBroker({ gateway: () => gateway, limits, onState: event => states.push(`${event.state}:${event.path ?? ''}`) })
  return { broker, states }
}

async function connect(broker: P2PBroker, ep: ReturnType<typeof endpoint>, deviceId = 'phone') {
  const pending = broker.offer(deviceId, { sdp: 'v=0 offer', candidates: ['candidate:1 1 udp 1 192.168.1.5 5000 typ host'], complete: false })
  await Promise.resolve()
  const offer = ep.controls().filter(message => message.type === 'offer').at(-1)!
  broker.receive(ep, '#' + JSON.stringify({ type: 'answer', peerId: offer.peerId, sdp: 'v=0 answer', candidates: [], complete: false }))
  return { answer: await pending, offer }
}

/** Exercise the broker, real mux and replay window with no network listener. */
function loopback(send: (frame: P2PFrame) => number | void) {
  const opened: SessionConnection[] = []
  const closed: SessionConnection[] = []
  const events: string[] = []
  const streams = createResumableSocketHandler({
    open(ws) { opened.push(ws) },
    close(ws) { closed.push(ws) },
    message() {},
  }, { epoch: 'e' })
  const handlers = streams as unknown as TunnelGateway['socketHandlers']
  const tunnel: TunnelGateway = {
    ...gateway,
    async fetch(request, server) {
      const resume = parseResumeRequest(new URL(request.url).searchParams)
      server.upgrade(request, { data: { channel: 'client', sessionId: 's', remoteDeviceId: 'phone', resume } })
      return undefined
    },
    socketHandlers: {
      open(ws) {
        events.push('open')
        handlers.open(ws)
      },
      close(ws, code, reason) {
        events.push('close')
        handlers.close(ws, code, reason)
      },
      message: handlers.message,
    },
  }
  const broker = new P2PBroker({ gateway: () => tunnel })
  const ep = endpoint(line => {
    const control = line.indexOf('|ctl|')
    if (control !== -1) return send(decodeFrame(line.slice(control + 5))!)
  })
  broker.attachEndpoint(ep)
  const open = async (resume = false) => {
    const { answer: { peerId } } = await connect(broker, ep)
    const prefix = peerId + '|ctl|'
    const path = '/ws/s?stream=' + 'A'.repeat(22) + (resume ? '&epoch=e&ack=0' : '')
    broker.receive(ep, prefix + encodeFrame({ t: 'wso', s: 1, p: path, h: {} }))
    await new Promise<void>(resolve => setImmediate(resolve))
    return {
      pause(paused: boolean) {
        broker.receive(ep, '#' + JSON.stringify({ type: 'flow', peerId, channel: 'ctl', paused }))
      },
      ack(ack: number) {
        const payload = JSON.stringify({ type: 'stream_ack', ack })
        broker.receive(ep, prefix + encodeFrame({ t: 'wsm', s: 1, fin: true }, payload))
      },
      messages() {
        const messages: string[] = []
        let partial = ''
        for (const line of ep.lines) {
          if (!line.startsWith(prefix)) continue
          const { header, payload } = decodeFrame(line.slice(prefix.length))!
          if (header.t !== 'wsm') continue
          partial += payload
          if (header.fin) {
            messages.push(partial)
            partial = ''
          }
        }
        return messages
      },
    }
  }
  return {
    open, opened, closed, events, streams, broker, ep,
    dispose() {
      broker.detachEndpoint(ep)
      streams.terminateIdentity('phone')
    },
  }
}

describe('P2P loopback delivery', () => {
  test('a refused middle fragment cannot truncate a message or release later sequences before replay', async () => {
    let parts = 0
    const f = loopback(frame => {
      if (frame.header.t === 'wsm' && !frame.header.fin && ++parts === 2) return 0
    })
    try {
      const first = await f.open()
      const other = (await connect(f.broker, f.ep)).answer.peerId
      const body = 'x'.repeat(P2P_CHUNK * 3)
      const session = f.opened[0]!
      session.send(JSON.stringify({ body }))
      session.send('{"tail":true}')
      // A missing run of 'x' would still leave syntactically valid JSON.
      expect(first.messages().slice(1).map(text => text.length)).toEqual([])
      expect(f.broker.peerCount).toBe(1)
      expect(f.ep.closed).toBeUndefined()
      f.broker.receive(f.ep, other + '|ctl|' + encodeFrame({ t: 'ping', n: 1 }))
      expect(f.ep.lines.at(-1)).toBe(other + '|ctl|' + encodeFrame({ t: 'pong', n: 1 }))
      first.ack(2) // A stale acknowledgement cannot cross the dropped fragment.
      const next = await f.open(true)
      const replay = next.messages()
      expect(JSON.parse(replay[0]!)).toMatchObject({ resumed: true, next: 1, last: 2 })
      expect(replay.slice(1)).toEqual([JSON.stringify({ seq: 1, body }), '{"seq":2,"tail":true}'])
      next.ack(2)
      expect(f.streams.replayBufferUsage.frames).toBe(0)
      expect(f.opened).toHaveLength(1)
      expect(f.closed).toHaveLength(0)
    } finally {
      f.dispose()
    }
  })

  test('an exception draining paused output closes the peer and keeps the complete replay', async () => {
    let refused = false
    const f = loopback(frame => {
      if (!refused && frame.payload.startsWith('{"seq":1,')) {
        refused = true
        throw new Error('loopback closed')
      }
    })
    try {
      const first = await f.open()
      first.pause(true)
      f.opened[0]!.send('{"n":1}')
      f.opened[0]!.send('{"n":2}')
      expect(refused).toBe(false)
      first.pause(false)
      expect(refused).toBe(true)
      expect(first.messages()).toHaveLength(1)
      expect(f.broker.peerCount).toBe(0)
      const next = await f.open(true)
      expect(next.messages().slice(1)).toEqual(['{"seq":1,"n":1}', '{"seq":2,"n":2}'])
    } finally {
      f.dispose()
    }
  })

  for (const stage of ['wsa', 'wsm']) {
    test('a refused ' + stage + ' handshake does not open a session or close an unopened socket', async () => {
      const f = loopback(frame => frame.header.t === stage ? 0 : undefined)
      try {
        await f.open()
        expect(f.events).toEqual(stage === 'wsa' ? [] : ['open', 'close'])
        expect(f.opened).toHaveLength(0)
        expect(f.closed).toHaveLength(0)
        expect(f.streams.streamCount).toBe(0)
        expect(f.broker.peerCount).toBe(0)
      } finally {
        f.dispose()
      }
    })
  }

  test('queued, void and empty sends stay ordered and are not retried', async () => {
    const f = loopback(frame => frame.payload.includes('first') ? -1 : undefined)
    try {
      const first = await f.open()
      const session = f.opened[0]!
      session.send('{"first":true}')
      session.send('')
      session.send('{"last":true}')
      expect(first.messages().slice(1)).toEqual(['{"seq":1,"first":true}', '', '{"seq":3,"last":true}'])
      expect(f.broker.peerCount).toBe(1)
      expect(f.events).toEqual(['open'])
    } finally {
      f.dispose()
    }
  })
})

describe('P2P broker', () => {
  test('without a desktop endpoint an offer is refused as unavailable', async () => {
    const { broker } = setup()
    await expect(broker.offer('phone', { sdp: 'v=0' })).rejects.toMatchObject({ status: 503, code: 'P2P_UNAVAILABLE' })
  })

  test('relays an offer to the endpoint and returns its answer with the ICE servers it was given', async () => {
    const { broker } = setup()
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const { answer, offer } = await connect(broker, ep)
    expect(offer).toMatchObject({ sdp: 'v=0 offer', candidates: ['candidate:1 1 udp 1 192.168.1.5 5000 typ host'], complete: false })
    expect(offer.iceServers).toEqual(broker.iceServers())
    expect(answer).toEqual({ peerId: offer.peerId as string, sdp: 'v=0 answer', candidates: [], complete: false })
  })

  test('an endpoint that does not answer in time fails the offer and forgets the peer', async () => {
    const { broker } = setup({ answerMs: 10 })
    broker.attachEndpoint(endpoint())
    await expect(broker.offer('phone', { sdp: 'v=0' })).rejects.toMatchObject({ status: 504, code: 'P2P_TIMEOUT' })
    expect(broker.peerCount).toBe(0)
  })

  test('candidates trickle both ways; a long poll wakes when the endpoint finishes gathering', async () => {
    const { broker } = setup({ candidatePollMs: 5000 })
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const { answer } = await connect(broker, ep)
    const poll = broker.candidates('phone', { peerId: answer.peerId, candidates: ['candidate:2 1 udp 1 10.0.0.2 5001 typ host'], complete: true })
    await Promise.resolve()
    expect(ep.controls().at(-1)).toEqual({ type: 'candidates', peerId: answer.peerId, candidates: ['candidate:2 1 udp 1 10.0.0.2 5001 typ host'], complete: true })
    broker.receive(ep, '#' + JSON.stringify({ type: 'candidates', peerId: answer.peerId, candidates: ['candidate:3 1 udp 1 10.0.0.9 6000 typ host'], complete: true }))
    expect(await poll).toEqual({ candidates: ['candidate:3 1 udp 1 10.0.0.9 6000 typ host'], complete: true })
  })

  test('a peer belongs to the device that opened it', async () => {
    const { broker } = setup()
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const { answer } = await connect(broker, ep, 'phone-a')
    await expect(broker.candidates('phone-b', { peerId: answer.peerId, candidates: [] })).rejects.toBeInstanceOf(P2PError)
  })

  test('caps peers per device by closing the oldest', async () => {
    const { broker } = setup({ peersPerDevice: 2 })
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const first = await connect(broker, ep)
    await connect(broker, ep)
    await connect(broker, ep)
    expect(broker.peerCount).toBe(2)
    expect(ep.controls()).toContainEqual({ type: 'close', peerId: first.answer.peerId })
  })

  test('revoking a device closes its peers; a replaced endpoint closes everything', async () => {
    const { broker, states } = setup()
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const a = await connect(broker, ep, 'phone-a')
    await connect(broker, ep, 'phone-b')
    broker.receive(ep, '#' + JSON.stringify({ type: 'state', peerId: a.answer.peerId, state: 'open', path: 'lan' }))
    broker.closeDevice('phone-a')
    expect(broker.peerCount).toBe(1)
    expect(states).toEqual(['open:lan', 'closed:lan'])
    const next = endpoint()
    broker.attachEndpoint(next)
    expect(ep.closed).toBe(4000)
    expect(broker.peerCount).toBe(0)
  })

  test('path changes reach diagnostics as a label, never an address', async () => {
    const events: P2PStateEvent[] = []
    const broker = new P2PBroker({ gateway: () => gateway, onState: event => events.push(event) })
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const a = await connect(broker, ep, 'phone-a')
    const b = await connect(broker, ep, 'phone-b')
    broker.receive(ep, '#' + JSON.stringify({ type: 'state', peerId: a.answer.peerId, state: 'open', path: 'lan' }))
    // An endpoint that reports something other than a path label (an address here) is not repeated.
    broker.receive(ep, '#' + JSON.stringify({ type: 'state', peerId: b.answer.peerId, state: 'open', path: '192.168.1.5:5000' }))
    broker.closeDevice('phone-a')
    expect(events.map(event => [event.state, event.path])).toEqual([['open', 'lan'], ['open', undefined], ['closed', 'lan']])
    const diagnostics = events.map(p2pStateDiagnostic)
    expect(diagnostics[0]).toEqual({
      type: 'p2p_path_changed',
      severity: 'info',
      summary: 'Direct connection open (lan)',
      details: { state: 'open', path: 'lan', peerId: a.answer.peerId },
    })
    expect(diagnostics[2]).toMatchObject({ type: 'p2p_path_changed', severity: 'info', summary: 'Direct connection closed' })
    expect(JSON.stringify(diagnostics)).not.toContain('192.168')
    expect(JSON.stringify(diagnostics)).not.toContain('phone-')
  })

  test('rejects oversized offers and too many candidates', async () => {
    const { broker } = setup()
    broker.attachEndpoint(endpoint())
    await expect(broker.offer('phone', { sdp: 'x'.repeat(17 * 1024) })).rejects.toMatchObject({ status: 400 })
    await expect(broker.offer('phone', { sdp: 'v=0', candidates: Array.from({ length: 33 }, () => 'c') })).rejects.toMatchObject({ status: 400 })
  })

  test('data lines reach the peer and its replies go back through the endpoint', async () => {
    const { broker } = setup()
    const ep = endpoint()
    broker.attachEndpoint(ep)
    const { answer } = await connect(broker, ep)
    broker.receive(ep, `${answer.peerId}|ctl|{"t":"ping","n":7}\n`)
    expect(ep.lines.at(-1)).toBe(`${answer.peerId}|ctl|{"t":"pong","n":7}\n`)
    // Lines from a stale endpoint are ignored.
    const stale = endpoint()
    broker.receive(stale, `${answer.peerId}|ctl|{"t":"ping","n":8}\n`)
    expect(ep.lines.at(-1)).toBe(`${answer.peerId}|ctl|{"t":"pong","n":7}\n`)
  })
})
