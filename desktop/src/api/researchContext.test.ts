import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setBaseUrl } from '@/api/client'
import { researchContextApi, type SessionMemory } from './researchContext'

const state: SessionMemory = {
  sessionId: 'test-session',
  revision: 'r2',
  memoryRevision: 'm2',
  memory: 'billion-context',
  available: true,
  authorized: false,
  authorizedUntil: null,
  pending: false,
}

const ordinary = {
  version: 1,
  sessionId: state.sessionId,
  revision: 'r3',
  moduleRevisions: { memory: 'm3', insights: 'i1', papers: 'off', github: 'off', brainstorm: 'off' },
  available: ['memory', 'insights'],
  authorizedUntil: null,
  pending: false,
  authorized: false,
  selection: {
    version: 1,
    memory: 'standard',
    insights: true,
    papers: false,
    github: false,
    brainstorm: false,
  },
}

afterEach(() => {
  setBaseUrl(getDefaultBaseUrl())
  vi.restoreAllMocks()
})

describe('session memory controls', () => {
  it('sends only the chosen module and binds each action to a selection revision', async () => {
    setBaseUrl('http://127.0.0.1:3456')
    const signal = new AbortController().signal
    const authorizedUntil = Date.now() + 300_000
    const transport = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(ordinary))
      .mockResolvedValueOnce(Response.json({ version: 1, sessionId: state.sessionId, revision: 'm4', authorized: true, authorizedUntil }))
      .mockResolvedValueOnce(Response.json({
        ...ordinary, revision: 'r4', moduleRevisions: { ...ordinary.moduleRevisions, memory: 'm4' },
        selection: { ...ordinary.selection, memory: 'billion-context' }, authorized: true, authorizedUntil,
      }))

    const selected = await researchContextApi.select(state, 'standard', signal)
    expect(selected).toMatchObject({ memory: 'standard', revision: 'r3', authorized: false })
    const granted = await researchContextApi.authorize(state, signal)
    expect(granted).toMatchObject({ memory: 'billion-context', revision: 'r4', authorized: true })
    expect(transport.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['http://127.0.0.1:3456/api/research/selection/test-session', 'PATCH'],
      ['http://127.0.0.1:3456/api/research/context/test-session/authorize', 'POST'],
      ['http://127.0.0.1:3456/api/research/selection/test-session', 'GET'],
    ])
    const bodies = transport.mock.calls.filter(([, init]) => init?.body).map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies).toEqual([
      { module: 'memory', value: 'standard', expectedRevision: 'r2', requestId: expect.any(String) },
      { expectedRevision: 'm2', requestId: expect.any(String) },
    ])
    expect(bodies[0].requestId).not.toBe(bodies[1].requestId)
  })

  it('propagates cancellation through the existing PATCH client without replay', async () => {
    const controller = new AbortController()
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason))
      })
    })
    const selection = researchContextApi.select(state, 'standard', controller.signal)
    controller.abort()
    await expect(selection).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it.each([
    { ...ordinary, version: 2 },
    { ...ordinary, sessionId: 'other-session' },
    { ...ordinary, revision: '../invalid' },
    { ...ordinary, selection: { version: 1, memory: 'standard' } },
    { ...ordinary, selection: { ...ordinary.selection, insights: 'on' } },
    { ...ordinary, selection: { ...ordinary.selection, memory: 'unknown' } },
    { ...ordinary, pending: true },
    { ...ordinary, authorized: true },
    { ...ordinary, authorizedUntil: '2027-01-01' },
    { ...ordinary, authorizedUntil: Date.now() + 300_000 },
    { ...ordinary, available: undefined },
  ])('never confirms a corrupted, stale or cross-session receipt %#', async payload => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(payload))
    await expect(researchContextApi.select(state, 'standard', new AbortController().signal)).rejects.toThrow()
  })

  it('rejects invalid session IDs, inactive grants and stale acknowledgements', async () => {
    const transport = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(ordinary))
    const signal = new AbortController().signal
    await expect(researchContextApi.read('../escape', signal)).rejects.toThrow()
    for (const unavailable of [{ pending: true }, { authorized: true }, { available: false }, { memory: 'standard' as const }]) {
      await expect(researchContextApi.authorize({ ...state, ...unavailable }, signal)).rejects.toThrow()
    }
    expect(transport).not.toHaveBeenCalled()
    await expect(researchContextApi.authorize(state, signal)).rejects.toThrow()
    await expect(researchContextApi.select(state, 'billion-context', signal)).rejects.toThrow()
  })
})
