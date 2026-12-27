import { expect, spyOn, test } from 'bun:test'
import { createEvidenceRef } from '../../../services/research/evidence.js'
import { handleApiRequest } from '../../router.js'
import { ContextHost } from '../../services/research/context/host.js'
import { handleContextApi } from './context.js'

const sessionId = crypto.randomUUID()
const other = crypto.randomUUID()
const ref = createEvidenceRef({
  scopeId: 'owner', sourceId: sessionId, kind: 'session', revision: 'row', unitId: 'message.0', text: 'local fixture',
}, 0, 5)
const event = { sessionId, requestId: 'pin-request', revision: 'R1', sequence: 2, action: 'pin',
  deltaTokens: 0, measurement: 'estimated', refs: [ref] }
const state = { version: 1, sessionId, revision: 'R1', actions: ['pin', 'archive'], events: [event],
  nextAfter: 2, gap: false, incomplete: false, recent: [], plan: [{ ref, kind: 'pinned' }], lastRequest: null }
const preview = { version: 1, sessionId, revision: 'R1', previewId: 'P1', estimatedDeltaTokens: -30, incomplete: false,
  groups: [{ effect: 'summarize', refs: [ref], proposedText: 'short' }] }
const pin = { action: 'pin', expectedRevision: 'R1', sessionId, requestId: 'req', refs: [ref] }

function client() {
  const sent: unknown[] = []
  let response: Record<string, unknown> = {}
  const host = new ContextHost({
    scope: async id => id === sessionId ? 'owner' : undefined,
    model: () => 'local', permit: () => true, idle: () => true, instance: () => 1, register() {},
    control: async (_, command) => {
      if (command.operation === 'select') return { version: 1, generation: command.generation, status: 'selected' }
      sent.push(command.payload)
      return command.operation === 'disable' ? { generation: command.generation, ...response } : response
    },
  })
  const request = (name: string, method = 'GET', body?: unknown, signal?: AbortSignal, json = true) => {
    const path = name.startsWith('selection/') ? name : 'context/' + sessionId + '/' + name
    const url = new URL('http://127.0.0.1/api/research/' + path)
    const req = new Request(url, { method, headers: json ? { 'Content-Type': 'application/json' } : {},
      body: typeof body === 'string' ? body : JSON.stringify(body), signal })
    return handleContextApi(req, url, url.pathname.split('/').filter(Boolean), host)
  }
  async function enable() {
    const { revision } = await host.read(sessionId)
    const result = await request('selection/' + sessionId, 'PATCH',
      { expectedRevision: revision, requestId: 'choose', module: 'memory', value: 'billion-context' })
    expect(result.status).toBe(200)
    return result.json() as Promise<{ revision: string }>
  }
  return { request, enable, sent, respond: (value: Record<string, unknown>) => { response = value } }
}

test('local renderer only, not remote desktop, H5, local widget or unclassified traffic', async () => {
  const url = new URL('http://127.0.0.1/api/research/selection/' + sessionId)
  for (const context of [{}, { requestKind: 'local-trusted' as const }, { remoteBrowser: true },
    { requestKind: 'remote-desktop' as const }, { requestKind: 'h5-browser' as const, localRenderer: true }]) {
    const response = await handleApiRequest(new Request(url), url, context)
    expect(response.status).toBe(403)
  }
})

test('selection is strict and one-shot exposure requires a separate action', async () => {
  const { request, enable, sent } = client()
  const route = 'selection/' + sessionId
  const original = await request(route)
  const initial = await original.json() as { revision: string; selection: { memory: string } }
  expect(initial.selection.memory).toBe('standard')
  const base = { requestId: 'one', expectedRevision: initial.revision, module: 'memory', value: 'billion-context' }
  for (const input of [null, {}, { ...base, value: true }, { ...base, module: 'insights' }, { ...base, authorized: true },
    { ...base, permission: true }, { ...base, source: 'model' }, { ...base, version: 0 }]) {
    expect((await request(route, 'PATCH', input)).status).toBe(400)
  }
  expect((await request('selection/invalid')).status).toBe(400)
  expect((await request('selection/' + other)).status).toBe(404)
  expect((await request('state')).status).toBe(503)
  expect((await request(route, 'PATCH', { ...base, expectedRevision: 'old' })).status).toBe(409)
  expect(sent).toBeEmpty()
  const active = await enable()
  const grant = { requestId: 'grant', expectedRevision: active.revision }
  expect((await request('authorize', 'POST', { ...grant, model: 'other' })).status).toBe(400)
  const response = await request('authorize', 'POST', grant)
  expect(await response.json()).toMatchObject({ authorized: true, pending: false, selection: { memory: 'billion-context' } })
})

test('selection GET confirms the old generation before reporting standard after a lost acknowledgement', async () => {
  const { request, enable, sent, respond } = client()
  const route = 'selection/' + sessionId
  const { revision } = await enable()
  const off = await request(route, 'PATCH', { expectedRevision: revision, requestId: 'off', module: 'memory', value: 'standard' })
  expect(off.status).toBe(503)
  const retry = await request(route)
  expect(retry.status).toBe(503)
  expect(await retry.json()).toMatchObject({ error: 'CONTEXT_UNAVAILABLE' })
  expect((await request('authorize', 'POST', { expectedRevision: revision, requestId: 'grant' })).status).toBe(503)
  expect(sent).toEqual([null, null])
  respond({ status: 'disabled', version: 1 })
  const confirmed = await request(route)
  expect(confirmed.status).toBe(200)
  expect(await confirmed.json()).toMatchObject({ selection: { memory: 'standard' }, authorized: false, pending: false })
  expect((await request(route)).status).toBe(200)
  expect(sent).toEqual([null, null, null])
})

test('v1 pagination, order, scope, cache policy and unknown fields are checked at the CLI boundary', async () => {
  const { request, enable, respond, sent } = client()
  await enable()
  respond({ ...state, debug: 'private', events: [{ ...event, hidden: 'private' }] })
  const response = await request('state?after=1&limit=1')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual(state)
  expect(sent).toEqual([{ after: 1, limit: 1 }])
  for (const query of ['after=0&after=1', 'limit=001', 'limit=101', 'limit=0', 'after=-1', 'limit=1.5', 'path=other']) {
    expect((await request('state?' + query)).status).toBe(400)
  }
  expect(sent).toHaveLength(1)
  const tool = { ...ref, kind: 'tool-result', sourceId: 'file-1' }
  const paired = { ...state, plan: [{ kind: 'fact', ref: tool, groupRef: ref }] }
  respond(paired)
  expect(await (await request('state')).json()).toEqual(paired)
  for (const input of [
    { plan: [{ kind: 'pinned', ref, groupRef: ref }] },
    { plan: [{ kind: 'fact', ref: tool, groupRef: tool }] },
    { plan: [{ kind: 'fact', ref: tool, groupRef: { ...ref, sourceId: other } }] },
    { plan: [{ kind: 'fact', ref: tool, groupRef: { ...ref, scopeId: 'rebound' } }] },
    { version: 2 }, { sessionId: other }, { nextAfter: 4 }, { gap: 0 },
    { events: [{ ...event, sessionId: other }] }, { events: [event, event] },
    { events: [{ ...event, refs: [{ ...ref, sourceId: other }] }] },
    { plan: [{ kind: 'pinned', ref: { ...ref, scopeId: 'rebound' } }] },
  ]) {
    respond({ ...state, ...input })
    expect((await request('state')).status).toBe(503)
  }
})

test('management pages cannot skip the requested range or change the event cursor', async () => {
  const { request, enable, respond, sent } = client()
  await enable()
  for (const offset of ['1', '-32', '032', '32.0', '250016', 'NaN']) {
    expect((await request('state?groupOffset=' + offset)).status).toBe(400)
  }
  expect(sent).toBeEmpty()
  const next = { ...state, groupOffset: 32, nextGroupOffset: 64 }
  respond(next)
  const url = 'state?after=1&limit=1&groupOffset=32'
  expect(await (await request(url)).json()).toEqual(next)
  expect(sent).toEqual([{ after: 1, limit: 1, groupOffset: 32 }])
  for (const reply of [state, { ...next, nextGroupOffset: 96 }, { ...next, groupOffset: 0 }]) {
    respond(reply)
    expect((await request(url)).status).toBe(503)
  }
})

test('previews are bound to the command, session, expiry and response cap', async () => {
  const { request, enable, respond } = client()
  await enable()
  const draft = { ...preview, expiresAt: new Date(Date.now() + 60_000).toISOString() }
  respond(draft)
  expect(await (await request('previews/P1')).json()).toEqual(draft)
  expect((await request('previews/invalid%20id')).status).toBe(400)
  expect((await request('previews/P2')).status).toBe(503)
  respond({ ...draft, extra: 'x'.repeat(65536) })
  expect((await request('previews/P1')).status).toBe(503)
  respond({ ...draft, expiresAt: new Date(0).toISOString() })
  expect((await request('previews/P1')).status).toBe(409)
  respond({ status: 'preview', previewId: 'P1', revision: 'R1', estimatedDeltaTokens: -30 })
  expect((await request('commands', 'POST', { ...pin, action: 'preview-compact' })).status).toBe(200)
  expect((await request('commands', 'POST', pin)).status).toBe(503)
})

test('commands reject malformed input before IPC, classify conflicts and never expose backend details', async () => {
  const { request, enable, respond, sent } = client()
  await enable()
  for (const item of ['{', { ...pin, refs: [] }, { ...pin, path: 'secret' }, { ...pin, sessionId: other },
    { ...pin, action: 'apply-compact' }, { ...pin, requestId: '../untrusted' }]) {
    expect((await request('commands', 'POST', item)).status).toBe(400)
  }
  expect((await request('commands', 'POST', pin, undefined, false)).status).toBe(400)
  expect((await request('commands', 'POST', 'x'.repeat(65_537))).status).toBe(413)
  expect((await request('commands', 'POST', pin, AbortSignal.abort())).status).toBe(499)
  expect((await request('state', 'POST', {})).status).toBe(404)
  expect(sent).toBeEmpty()
  respond({ status: 'applied', revision: 'R2', extra: 'private' })
  expect(await (await request('commands', 'POST', pin)).json()).toEqual({ status: 'applied', revision: 'R2' })
  expect(sent).toEqual([pin])
  respond({ status: 'conflict' })
  expect((await request('commands', 'POST', pin)).status).toBe(409)
  respond({ status: 'unavailable', message: 'secret' })
  const response = await request('commands', 'POST', pin)
  expect(response.status).toBe(503)
  expect(await response.text()).not.toContain('secret')
})

test('live turns validate the session path and cwd without rescanning launch metadata after each append', async () => {
  const { conversationService } = await import('../../services/conversationService.js')
  const { sessionService } = await import('../../services/sessionService.js')
  const key = crypto.randomUUID()
  const url = new URL('http://127.0.0.1/api/research/selection/' + key)
  const invoke = (body?: unknown) => handleContextApi(new Request(url, body ? {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : {}), url, url.pathname.split('/').filter(Boolean))
  const file = { filePath: 'fixture/session.jsonl', projectDir: 'fixture' }
  const metadata = spyOn(sessionService, 'getSessionLaunchInfo').mockResolvedValue({
    ...file, workDir: 'fixture', transcriptMessageCount: 2, customTitle: null,
  })
  const match = spyOn(sessionService, 'findSessionFile').mockResolvedValue(file)
  const directory = spyOn(conversationService, 'getSessionWorkDir').mockReturnValue('fixture')
  const spies = [
    metadata, match, directory,
    spyOn(sessionService, 'shouldPersistSession').mockReturnValue(true),
    spyOn(sessionService, 'isSessionArchived').mockReturnValue(false),
    spyOn(conversationService, 'getSessionInstanceId').mockReturnValue(1),
    spyOn(conversationService, 'requestControl').mockImplementation(async (_, message) => ({
      version: 1, generation: message.generation, uuid: (message.payload as { uuid?: string } | null)?.uuid,
      status: message.operation === 'turn' ? 'ready' : message.operation === 'select' ? 'selected' : 'disabled',
    })),
  ]
  try {
    const state = await (await invoke()).json() as { revision: string }
    const change = await invoke({ module: 'memory', value: 'billion-context', requestId: 'choose', expectedRevision: state.revision })
    expect(change.status).toBe(200)
    metadata.mockClear()
    const claim = conversationService.contextTurns?.get(key)?.claim
    expect(claim).toBeDefined()
    expect(claim!('/compact')).toBeUndefined()
    await claim!('first prompt')!(crypto.randomUUID(), () => true)
    expect((await invoke()).status).toBe(200)
    expect(conversationService.contextTurns?.has(key)).toBe(true)
    expect(metadata).not.toHaveBeenCalled()
    expect(match).toHaveBeenCalledTimes(2)
    directory.mockReturnValue('other')
    await claim!('second prompt')!(crypto.randomUUID(), () => true)
    expect(conversationService.contextTurns?.has(key)).toBeFalsy()
  } finally {
    conversationService.contextTurns?.get(key)?.revoke()
    for (const spy of spies) spy.mockRestore()
  }
})
