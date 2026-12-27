import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import './abortSignalAny.testHelpers'
import { connectionSignal } from '@/api/connectionScope'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { setActiveServerMode } from '@/lib/serverModeState'
import { closeLibrary, libraryApi, localLibraryAvailable, openLibrary, watchLibrary, type Selection } from './libraryApi'

const base = 'http://127.0.0.1:20104'
const path = base + '/api/research/selection/s1'
const enabled: Selection = {
  sessionId: 's1', revision: 'open', version: 1,
  selection: { version: 1, memory: 'standard', insights: false, papers: true, github: false, brainstorm: false },
  available: ['papers'], picks: [],
}
const moduleRevisions = { memory: 'off', insights: 'off', papers: 'open', github: 'off', brainstorm: 'off' }
const active = { ...enabled, revision: 'all-open', moduleRevisions }
const disabled = { ...active, revision: 'all-off', moduleRevisions: { ...moduleRevisions, papers: 'off' }, selection: { ...enabled.selection, papers: false } }
const grant = () => ({ ...enabled, selectionRevision: active.revision, owner: connectionSignal() })
const fetchFixture = vi.fn<typeof fetch>()
const recover = vi.fn(async () => 'http://127.0.0.1:20204')
const respond = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
})
const instance = (controller = new AbortController()) => libraryApi('s1', 'open', base, controller.signal)

beforeEach(() => {
  setBaseUrl(base)
  setAuthToken('simulated')
  setActiveServerMode('local')
  window.desktopHost = { ...browserHost, isDesktop: true, kind: 'electron', runtime: {
    ...browserHost.runtime, getServerUrl: recover,
  } }
  vi.stubGlobal('fetch', fetchFixture)
})

afterEach(() => {
  Reflect.deleteProperty(window, 'desktopHost')
  setActiveServerMode('local')
  setBaseUrl(getDefaultBaseUrl())
  setAuthToken(null)
  vi.unstubAllGlobals()
  fetchFixture.mockReset()
  recover.mockClear()
})

describe('library desktop control and project binding', () => {
  it('does no discovery until activation and does not send any other research choice', async () => {
    const controller = new AbortController()
    const client = instance(controller)
    expect(localLibraryAvailable()).toBe(true)
    expect(fetchFixture).not.toHaveBeenCalled()
    fetchFixture.mockResolvedValueOnce(respond(disabled)).mockResolvedValueOnce(respond(active))
    expect(await openLibrary('s1', controller.signal)).toEqual({ state: grant(), base })
    expect(fetchFixture.mock.calls[0]![0]).toBe(path)
    const init = fetchFixture.mock.calls[1]![1]!
    expect(init).toMatchObject({ method: 'PATCH', headers: { Authorization: 'Bearer simulated' }, redirect: 'error' })
    expect(JSON.parse(String(init.body))).toEqual({
      requestId: expect.any(String), module: 'papers', value: true, expectedRevision: 'all-off',
    })
    fetchFixture.mockResolvedValueOnce(respond(active))
    expect(await client.state()).toEqual(enabled)
    expect(localStorage.getItem('papers')).toBeNull()
  })

  it('refuses malformed picks and selection data instead of activating from a foreign reply', async () => {
    for (const bad of [
      { ...enabled, sessionId: 'another' },
      { ...enabled, version: 2 },
      { ...enabled, selection: { version: 1, papers: true, insights: 'true' } },
      { ...enabled, selection: { version: 1, papers: 1 } },
      { ...enabled, available: [] },
      { ...enabled, picks: [{ id: 'paper', revision: 'current', sourceId: 'pdf' }] },
      { ...enabled, picks: [null] },
      { ...enabled, chatId: '../other' },
    ]) {
      fetchFixture.mockResolvedValueOnce(respond({ ...active, ...bad }))
      await expect(openLibrary('s1', new AbortController().signal)).rejects.toMatchObject({ status: 503 })
    }
    expect(fetchFixture.mock.calls.every(call => call[1]?.method === 'GET')).toBe(true)
  })

  it('never recovers a grant via a new host or reports a local revision to the diagnostic endpoint', async () => {
    fetchFixture.mockRejectedValueOnce(new TypeError('disconnected'))
    await expect(instance().get('paper')).rejects.toThrow('disconnected')
    expect(recover).not.toHaveBeenCalled()
    expect(fetchFixture).toHaveBeenCalledTimes(1)
    expect(fetchFixture.mock.calls[0]![0]).toBe(base + '/api/research/papers/paper?sessionId=s1&revision=open')
    expect(fetchFixture.mock.calls[0]![1]?.redirect).toBe('error')
  })

  it('refuses a changed profile before and after dispatch, including file and shutdown requests', async () => {
    const client = instance()
    for (const url of ['https://remote.invalid', 'http://me@127.0.0.1', 'file:///tmp', 'http://127.0.0.1?profile=old']) {
      setBaseUrl(url)
      expect(localLibraryAvailable()).toBe(false)
      await expect(openLibrary('s1', new AbortController().signal)).rejects.toMatchObject({ status: 403 })
    }
    setBaseUrl(base)
    setActiveServerMode('remote')
    await expect(client.file('pdf')).rejects.toMatchObject({ status: 403 })
    await expect(closeLibrary(grant(), base)).rejects.toMatchObject({ status: 403 })
    setActiveServerMode('local')
    expect(fetchFixture).not.toHaveBeenCalled()
    fetchFixture.mockImplementationOnce(async () => {
      setBaseUrl('http://127.0.0.1:20105')
      return respond({ text: 'opaque' })
    })
    await expect(client.post('catalog', {})).rejects.toMatchObject({ status: 403 })
    expect(fetchFixture).not.toHaveBeenCalled()
    await expect(instance().post('catalog', {})).rejects.toMatchObject({ status: 403 })
    await expect(client.remove('s1')).rejects.toMatchObject({ status: 403 })
    expect(fetchFixture).toHaveBeenCalledTimes(1)
  })

  it('revokes a successful but late activation with the exact returned revision', async () => {
    const controller = new AbortController()
    fetchFixture.mockResolvedValueOnce(respond(disabled)).mockImplementationOnce(async () => {
      controller.abort()
      return respond(active)
    }).mockResolvedValueOnce(respond(disabled))
    await expect(openLibrary('s1', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchFixture).toHaveBeenCalledTimes(3)
    const close = fetchFixture.mock.calls[2]![1]!
    expect(JSON.parse(String(close.body))).toMatchObject({ value: false, expectedRevision: 'all-open' })
    expect(close.keepalive).toBe(true)
    await expect(openLibrary('s1', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchFixture).toHaveBeenCalledTimes(3)
  })

  it('sends exact edition and source revisions on consent and never replays to a replacement revision', async () => {
    const picks = [{ id: 'paper', revision: 'v2', sourceId: 'pdf', sourceRevision: 'r3' }]
    fetchFixture.mockResolvedValueOnce(respond({ ...enabled, picks, chatId: 'target' }))
    const client = instance()
    const linked = await client.chat('target', picks)
    expect(linked.chatId).toBe('target')
    expect(JSON.parse(String(fetchFixture.mock.calls[0]![1]?.body))).toEqual({
      targetSessionId: 'target', expectedPicks: picks, shareWithModel: true, requestId: expect.any(String),
    })
    fetchFixture.mockResolvedValueOnce(respond({ ...enabled, revision: 'replacement' }))
    await expect(client.choose([])).rejects.toMatchObject({ status: 403 })
    fetchFixture.mockResolvedValueOnce(respond({}, 409)).mockResolvedValueOnce(respond({ ...active, revision: 'replacement', moduleRevisions: { ...moduleRevisions, papers: 'new' } }))
    await closeLibrary(grant(), base)
    expect(fetchFixture.mock.calls.filter(c => c[1]?.method === 'PATCH')).toHaveLength(1)
    fetchFixture.mockResolvedValueOnce(respond({}, 409)).mockResolvedValueOnce(respond(active))
    await expect(closeLibrary(grant(), base)).rejects.toMatchObject({ status: 409 })
  })

  it('rejects a second reader without replacing another window’s grant', async () => {
    fetchFixture.mockResolvedValueOnce(respond(active))
    await expect(openLibrary('s1', new AbortController().signal)).rejects.toMatchObject({ status: 409 })
    expect(fetchFixture).toHaveBeenCalledTimes(1)
  })

  it('requires the exact papers ready byte, then completes on disconnect', async () => {
    fetchFixture.mockResolvedValueOnce(new Response(new Uint8Array([0])))
    const controller = new AbortController()
    await expect(watchLibrary(grant(), base, controller.signal)).rejects.toMatchObject({ status: 503 })
    const cancel = vi.fn()
    fetchFixture.mockResolvedValueOnce(new Response(new ReadableStream({
      start(stream) { stream.enqueue(new Uint8Array([1])) }, cancel,
    })))
    const { closed } = await watchLibrary(grant(), base, controller.signal)
    expect(cancel).not.toHaveBeenCalled()
    controller.abort()
    await closed
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('aborts the local liveness stream and does not issue new calls once closed', async () => {
    const controller = new AbortController()
    const client = instance(controller)
    fetchFixture.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init?.signal?.reason), { once: true })
    }))
    const watching = watchLibrary(grant(), base, controller.signal)
    expect(fetchFixture.mock.calls[0]).toMatchObject([path + '/watch?module=papers&revision=open', {
      method: 'GET', cache: 'no-store', redirect: 'error',
    }])
    controller.abort()
    await expect(watching).rejects.toMatchObject({ name: 'AbortError' })
    await expect(client.post('rebuild', {})).rejects.toMatchObject({ name: 'AbortError' })
    await expect(client.get('paper')).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchFixture).toHaveBeenCalledTimes(1)
  })
})
