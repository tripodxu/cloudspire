import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultBaseUrl, setBaseUrl } from '@/api/client'
import { changeContext, readContext, type ContextSnapshot } from './researchContextManagement'

const server = 'http://127.0.0.1:3456'
const sessionId = 'd2bbbf20-b112-452a-9175-e99060eee4ef'
const ref = {
  version: 1, scopeId: 'visible', kind: 'session', sourceId: sessionId,
  revision: 'exchange', unitId: 'source.0.0', start: 0, end: 7, digest: 'c'.repeat(64),
} as const
const toolRef = { ...ref, kind: 'tool-result', sourceId: 'tool-one', revision: 'utf8.log.file', digest: 'e'.repeat(64) }
const item = { ref, excerpt: 'private excerpt', tools: [], foldable: true, canPreview: true }
const state: ContextSnapshot = {
  version: 1, sessionId, revision: 'history-4', actions: ['pin', 'preview-compact', 'apply-compact'],
  recent: [item], plan: [], incomplete: false, lastRequest: null,
}
const receipt = { status: 'preview', revision: state.revision, previewId: 'draft', estimatedDeltaTokens: -240 }
const draft = {
  version: 1, sessionId, ...receipt, expiresAt: '2099-01-01T00:00:00.000Z',
  groups: [{ effect: 'summarize', refs: [ref], proposedText: 'private summary' }], incomplete: false,
}

beforeEach(() => setBaseUrl(server))
afterEach(() => {
  setBaseUrl(getDefaultBaseUrl())
  vi.restoreAllMocks()
})

describe('context command transport', () => {
  it('uses separate request IDs, a bounded snapshot and exact references without copying text into URLs or commands', async () => {
    const send = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ ...state, events: [], gap: false, nextAfter: null }))
      .mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json(draft))
      .mockResolvedValueOnce(Response.json({ status: 'applied', revision: 'history-5' }))
    const signal = new AbortController().signal
    const current = await readContext(sessionId, server, signal)
    const preview = await changeContext(current, { action: 'preview-compact', ref }, server, signal)
    expect(preview?.groups[0]?.proposedText).toBe('private summary')
    await changeContext(current, { action: 'apply-compact', preview: preview! }, server, signal)
    const base = server + '/api/research/context/' + sessionId
    expect(send.mock.calls.map(([url, options]) => [options?.method, url])).toEqual([
      ['GET', base + '/state?after=0&limit=1'],
      ['POST', base + '/commands'],
      ['GET', base + '/previews/draft'],
      ['POST', base + '/commands'],
    ])
    const bodies = send.mock.calls.filter(([, opts]) => opts?.body).map(([, opts]) => JSON.parse(String(opts?.body)))
    expect(bodies).toEqual([
      { sessionId, expectedRevision: state.revision, requestId: expect.any(String), action: 'preview-compact', refs: [ref] },
      { sessionId, expectedRevision: state.revision, requestId: expect.any(String), action: 'apply-compact', previewId: 'draft' },
    ])
    expect(bodies[0].requestId).not.toBe(bodies[1].requestId)
  })

  it('only fetches an explicitly requested page, verifies the reply and rejects off-page actions', async () => {
    const older = { ...ref, digest: 'd'.repeat(64), revision: 'older' }
    const send = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ ...state, groupOffset: 0, nextGroupOffset: 32 }))
      .mockResolvedValueOnce(Response.json({
        ...state, groupOffset: 32, nextGroupOffset: null, recent: [], plan: [{ ref: older, kind: 'archived' }],
      }))
    const signal = new AbortController().signal
    const latest = await readContext(sessionId, server, signal)
    expect(send).toHaveBeenCalledTimes(1)
    const page = await readContext(sessionId, server, signal, latest.nextGroupOffset!)
    expect(page.plan[0]?.ref).toEqual(older)
    expect(send.mock.calls[1]?.[0]).toBe(server + '/api/research/context/' + sessionId + '/state?after=0&limit=1&groupOffset=32')
    await expect(changeContext(page, { action: 'pin', ref }, server, signal)).rejects.toThrow()
    await expect(changeContext(page, {
      action: 'apply-compact', preview: { ...draft, version: 1, groups: [{ effect: 'summarize', refs: [ref] }] },
    }, server, signal)).rejects.toMatchObject({ status: 409 })
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('keeps the original tool citation and accepts only the exact host-provided exchange for restoration', async () => {
    const send = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({
        ...state, actions: ['restore'], recent: [], plan: [{ kind: 'archived', ref: toolRef, groupRef: ref }],
      }))
      .mockResolvedValueOnce(Response.json({ status: 'applied', revision: 'history-5' }))
    const signal = new AbortController().signal
    const page = await readContext(sessionId, server, signal)
    expect(page.plan[0]).toMatchObject({ ref: toolRef, groupRef: ref })
    await expect(changeContext(page, { action: 'restore', ref: { ...ref, unitId: 'another.0.0' } }, server, signal))
      .rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
    await changeContext(page, { action: 'restore', ref }, server, signal)
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toMatchObject({ action: 'restore', refs: [ref] })
  })

  it('refuses invalid or non-aligned offsets before making requests', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected access'))
    for (const offset of [-32, 1, 32.5, 250016, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
      await expect(readContext(sessionId, server, new AbortController().signal, offset)).rejects.toThrow()
    }
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    [32, {}],
    [32, { groupOffset: 0, nextGroupOffset: 32 }],
    [0, { groupOffset: 32, nextGroupOffset: 64 }],
    [0, { groupOffset: 0, nextGroupOffset: 64 }],
    [0, { groupOffset: 0, nextGroupOffset: '32' }],
    [32, { groupOffset: 32, nextGroupOffset: 32 }],
    [32, { groupOffset: 32, nextGroupOffset: 0 }],
    [249984, { groupOffset: 249984, nextGroupOffset: 250016 }],
  ] as const)('rejects a mismatched or untrusted cursor %# without following it', async (offset, data) => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ ...state, ...data }))
    await expect(readContext(sessionId, server, new AbortController().signal, offset)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([
    { ...state, sessionId: 'other' },
    { ...state, plan: [{ kind: 'archived', ref: toolRef, groupRef: { ...ref, sourceId: 'other' } }] },
    { ...state, plan: [{ kind: 'archived', ref: toolRef, groupRef: { ...ref, scopeId: 'other' } }] },
    { ...state, plan: [{ kind: 'archived', ref: toolRef, groupRef: toolRef }] },
    { ...state, plan: [{ kind: 'archived', ref, groupRef: ref }] },
    { ...state, recent: [{ ...item, ref: { ...ref, sourceId: 'other' } }] },
    { ...state, plan: [{ kind: 'pinned', ref: { ...ref, scopeId: 'another' } }] },
    { ...state, plan: [{ kind: 'pinned', ref: { ...ref, kind: 'web' } }] },
    { ...state, plan: [{ kind: 'pinned', ref, memory: { ...ref, kind: 'memory', scopeId: 'other' } }] },
  ])('rejects a cross-session or out-of-scope snapshot %#', async data => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(data))
    await expect(readContext(sessionId, server, new AbortController().signal)).rejects.toThrow()
  })

  it.each([
    { ...draft, groups: [{ effect: 'archive', refs: [ref, { ...ref, sourceId: 'other' }] }] },
    { ...draft, groups: [{ effect: 'archive', refs: [{ ...ref, unitId: 'different' }] }] },
    { ...draft, groups: [{ effect: 'summarize', refs: [ref], proposedText: 'x'.repeat(65_536) }] },
  ])('rejects out-of-scope, mismatched or oversized previews %#', async data => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json(data))
    await expect(changeContext(state, { action: 'preview-compact', ref }, server, new AbortController().signal))
      .rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('sends nothing on missing capabilities, changed references, abort or server replacement', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network access'))
    const controller = new AbortController()
    await expect(changeContext(state, { action: 'restore', ref }, server, controller.signal)).rejects.toThrow()
    await expect(changeContext(state, { action: 'pin', ref: { ...ref, start: 1 } }, server, controller.signal)).rejects.toThrow()
    setBaseUrl('http://127.0.0.1:4567')
    await expect(changeContext(state, { action: 'pin', ref }, server, controller.signal)).rejects.toThrow()
    controller.abort()
    setBaseUrl(server)
    await expect(readContext(sessionId, server, controller.signal)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
})
