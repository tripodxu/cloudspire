import { describe, expect, test } from 'bun:test'
import type { StdoutMessage } from '../../entrypoints/sdk/controlTypes.js'
import { WebSocketTransport } from './WebSocketTransport.js'

type TestTransport = {
  state: string
  ws: { send: (line: string) => void; close: () => void; off: () => void }
  replayBufferedMessages: (lastId: string) => void
  unsentBytes: number
}

function frame(uuid: string) {
  return { type: 'result', uuid } as unknown as StdoutMessage
}

describe('WebSocket output replay', () => {
  test.each(['reconnecting', 'connected'] as const)('replays a large image and its result in order after a %s write', async state => {
    const transport = new WebSocketTransport(new URL('ws://127.0.0.1:1/fixture'))
    const replayed: string[] = []
    const socket = { send: () => { throw new Error('dropped') }, close() {}, off() {} }
    const t = transport as unknown as TestTransport
    try {
      t.state = state
      if (state === 'connected') t.ws = socket
      await transport.write({ type: 'user', uuid: 'image', message: {
        role: 'user', content: [{ type: 'image', source: { data: 'a'.repeat(5 * 1024 * 1024) } }],
      } } as unknown as StdoutMessage)
      await transport.write({ type: 'result', uuid: 'done' } as unknown as StdoutMessage)
      t.state = 'connected'
      t.ws = { ...socket, send: (line: string) => replayed.push(JSON.parse(line).uuid) }
      t.replayBufferedMessages('')
      expect(replayed).toEqual(['image', 'done'])
      replayed.length = 0
      t.replayBufferedMessages('image')
      expect(replayed).toEqual(['done'])
    } finally {
      transport.close()
    }
  })

  test('resumes an interrupted drain and preserves the original wire data', async () => {
    const transport = new WebSocketTransport(new URL('ws://127.0.0.1:1/fixture'))
    const t = transport as unknown as TestTransport
    const received: string[] = []
    try {
      t.state = 'reconnecting'
      const first = frame('first')
      await transport.write(first)
      Object.assign(first, { uuid: 'mutated' })
      await transport.write(frame('second'))
      await transport.write(frame('third'))
      t.state = 'connected'
      t.ws = {
        send(line) {
          if (received.length === 1) throw new Error('disconnect during replay')
          received.push(JSON.parse(line).uuid)
        },
        close() {}, off() {},
      }
      t.replayBufferedMessages('')
      expect(transport.getStateLabel()).toBe('reconnecting')
      expect(received).toEqual(['first'])
      expect(t.unsentBytes).toBeGreaterThan(0)
      t.state = 'connected'
      t.ws = { send: line => received.push(JSON.parse(line).uuid), close() {}, off() {} }
      t.replayBufferedMessages('first')
      expect(received).toEqual(['first', 'second', 'third'])
      expect(t.unsentBytes).toBe(0)
    } finally {
      transport.close()
    }
  })

  test('reports an exhausted outbox without silently evicting pending frames', async () => {
    const transport = new WebSocketTransport(new URL('ws://127.0.0.1:1/fixture'))
    const t = transport as unknown as TestTransport
    try {
      for (let n = 0; n < 1000; n++) await transport.write(frame(String(n)))
      await expect(transport.write(frame('overflow'))).rejects.toThrow('pending output limit')
      const received: string[] = []
      t.state = 'connected'
      t.ws = { send: line => received.push(JSON.parse(line).uuid), close() {}, off() {} }
      t.replayBufferedMessages('')
      expect(received).toEqual(Array.from({ length: 1000 }, (_, n) => String(n)))
      t.state = 'reconnecting'
      await transport.write(frame('last'))
    } finally {
      transport.close()
    }
    expect(t.unsentBytes).toBe(0)
  })
})
