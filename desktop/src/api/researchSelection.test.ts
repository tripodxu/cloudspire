import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from './client'
import { changeSelection, closeSelection, readSelection } from './researchSelection'

const base = 'http://127.0.0.1:34322'
const path = base + '/api/research/selection/s1'
const fetch = vi.fn<typeof globalThis.fetch>()
const active = {
  sessionId: 's1', version: 1, revision: 'global2', available: ['memory', 'insights', 'papers', 'github', 'brainstorm'],
  moduleRevisions: { memory: 'off', insights: 'i1', papers: 'p1', github: 'g1', brainstorm: 'b1' },
  selection: { version: 1, memory: 'standard', insights: true, papers: true, github: true, brainstorm: true },
}
const conflict = () => Response.json({}, { status: 409 })

beforeEach(() => {
  setBaseUrl(base)
  setAuthToken('local-fixture')
  vi.stubGlobal('fetch', fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetch.mockReset()
  setAuthToken(null)
  setBaseUrl(getDefaultBaseUrl())
})

describe('shared research selection', () => {
  it('serializes concurrent module closes while permitting unrelated sessions to finish', async () => {
    let resolve!: (value: Response) => void
    const first = new Promise<Response>(done => { resolve = done })
    const closed = (module: string, sessionId = 's1') => Response.json({
      ...active, sessionId, selection: { ...active.selection, [module]: false },
    })
    fetch.mockReturnValueOnce(first)
      .mockResolvedValueOnce(closed('papers', 's2'))
      .mockResolvedValueOnce(closed('github'))
    const a = closeSelection('papers', 's1', 'p1', 'global1', 'c1')
    const b = closeSelection('github', 's1', 'g1', 'global2', 'c2')
    await closeSelection('papers', 's2', 'p1', 'global1', 'c3')
    expect(fetch).toHaveBeenCalledTimes(2)
    resolve(closed('papers'))
    await Promise.all([a, b])
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).requestId)).toEqual(['c1', 'c3', 'c2'])
  })

  it('discards a queued release after a credential change', async () => {
    let resolve!: (value: Response) => void
    fetch.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
    const releases = Promise.allSettled([
      closeSelection('papers', 's1', 'p1', 'global1', 'c1'),
      closeSelection('github', 's1', 'g1', 'global2', 'c2'),
    ])
    setAuthToken('replacement')
    resolve(conflict())
    expect((await releases).map(row => row.status)).toEqual(['rejected', 'rejected'])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each(['papers', 'github', 'brainstorm'] as const)('closes %s across an unrelated selection change using one recheck', async module => {
    fetch.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(Response.json(active))
      .mockResolvedValueOnce(Response.json({
        ...active, revision: 'global3', selection: { ...active.selection, [module]: false },
        moduleRevisions: { ...active.moduleRevisions, [module]: 'off' },
      }))
    await closeSelection(module, 's1', active.moduleRevisions[module], 'global1', 'close-1')
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [path, 'PATCH'], [path, 'GET'], [path, 'PATCH'],
    ])
    const requests = fetch.mock.calls.filter(([, init]) => init?.body).map(([, init]) => JSON.parse(String(init?.body)))
    expect(requests).toEqual([
      { module, value: false, requestId: 'close-1', expectedRevision: 'global1' },
      { module, value: false, requestId: expect.any(String), expectedRevision: 'global2' },
    ])
    expect(requests[1].requestId).not.toBe('close-1')
    expect(fetch.mock.calls[2]![1]).toMatchObject({ keepalive: true, redirect: 'error', cache: 'no-store' })
  })

  it.each([true, false])('never disables a replacement grant or resends after disconnect (enabled=%s)', async enabled => {
    fetch.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(Response.json({
      ...active, selection: { ...active.selection, github: enabled },
      moduleRevisions: { ...active.moduleRevisions, github: enabled ? 'replacement' : 'off' },
    }))
    await closeSelection('github', 's1', 'g1', 'global1', 'close-1')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not send a second close across credential replacement, even when the old value is restored', async () => {
    fetch.mockResolvedValueOnce(conflict()).mockImplementationOnce(async () => {
      setAuthToken('replacement')
      setAuthToken('local-fixture')
      return Response.json(active)
    })
    await expect(closeSelection('papers', 's1', 'p1', 'global1', 'close-1')).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('requires a complete, current snapshot and does not treat a malformed reply as a successful opt-out', async () => {
    for (const bad of [
      { sessionId: 'foreign' }, { version: 3 }, { available: ['memory', 'memory'] },
      { moduleRevisions: { github: 'valid' } }, { moduleRevisions: { ...active.moduleRevisions, papers: '../wrong' } },
      { selection: { ...active.selection, memory: 'invalid' } }, { selection: { version: 1, github: false } },
    ]) {
      fetch.mockResolvedValueOnce(Response.json({ ...active, ...bad }))
      await expect(readSelection('s1', {})).rejects.toMatchObject({ status: 503 })
    }
    fetch.mockResolvedValueOnce(Response.json(active))
    await expect(changeSelection('s1', {
      module: 'insights', value: false, expectedRevision: 'global1', requestId: 'id',
    }, {})).rejects.toMatchObject({ status: 503 })
  })

  it('does not replay an interactive choice after a conflict or issue a cancelled request', async () => {
    const controller = new AbortController()
    const patch = () => changeSelection('s1', {
      module: 'insights', value: true, expectedRevision: 'global1', requestId: 'id',
    }, { signal: controller.signal })
    fetch.mockResolvedValueOnce(conflict())
    await expect(patch()).rejects.toMatchObject({ status: 409 })
    controller.abort()
    await expect(patch()).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
