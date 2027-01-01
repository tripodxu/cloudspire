import { afterEach, beforeEach, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../../../scripts/pr/test-environment.js'
import { type ResearchModule, type ResearchSelection, resolveResearchSelection } from '../../../shared/research.js'
import { handleApiRequest } from '../../router.js'
import { LOCAL_ACCESS_TOKEN_ENV } from '../../localAccessAuth.js'
import { researchLifecycle } from '../../services/research/lifecycle.js'

const original = { ...process.env }
const modules = ['memory', 'insights', 'papers', 'github', 'brainstorm'] as const
type Snapshot = {
  version: 1
  sessionId: string
  selection: ResearchSelection
  available: ResearchModule[]
  revision: string
  moduleRevisions: Record<ResearchModule, string>
  access?: { epoch: string; mode: string }
  recent?: unknown[]
  pending: boolean
}
let root: string
let sessionId: string
let file: string
let token: string
let endpoint: string
function fixture(id: string) {
  const folder = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'synthetic')
  mkdirSync(folder, { recursive: true })
  const target = join(folder, id + '.jsonl')
  writeFileSync(target, JSON.stringify({
    type: 'user', sessionId: id, uuid: randomUUID(), cwd: root, timestamp: '2026-01-01T00:00:00Z',
    parentUuid: null, message: { role: 'user', content: 'An ordinary message' },
  }) + '\n')
  return target
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selection-'))
  token = randomUUID()
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, createSandboxedTestEnvironment(root, { [LOCAL_ACCESS_TOKEN_ENV]: token }, original))
  sessionId = randomUUID()
  file = fixture(sessionId)
  endpoint = 'selection/' + sessionId
})
afterEach(() => {
  researchLifecycle.close?.()
  for (const k of Object.keys(process.env)) delete process.env[k]
  Object.assign(process.env, original)
  removeTestSandbox(root, 'selection')
})

function request(path: string, body?: unknown, options: { origin?: string; remote?: boolean; signal?: AbortSignal } = {}) {
  const url = new URL('http://127.0.0.1/api/research/' + path)
  return handleApiRequest(new Request(url, {
    method: body ? 'PATCH' : 'GET', body: body ? JSON.stringify(body) : undefined, signal: options.signal,
    headers: {
      Authorization: 'Bearer ' + token, Origin: options.origin ?? 'file://',
      'Sec-Fetch-Mode': 'cors', 'Content-Type': 'application/json',
    },
  }), url, { requestKind: 'local-trusted', localRenderer: true, remoteBrowser: options.remote })
}
async function select(body?: unknown) {
  const response = await request(endpoint, body)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  return await response.json() as Snapshot
}
function intent(state: Snapshot, module: ResearchModule, value: string | boolean) {
  return { requestId: randomUUID(), module, value, expectedRevision: state.revision }
}
async function watch(state: Snapshot, module: 'papers' | 'github' | 'brainstorm') {
  const result = await request(endpoint + '/watch?module=' + module + '&revision=' + state.moduleRevisions[module])
  expect(result.status).toBe(200)
  const reader = result.body!.getReader()
  const ready = (await reader.read()).value!
  if (module === 'papers') expect([...ready]).toEqual([1])
  else expect(new TextDecoder().decode(ready)).toContain('"ready"')
  return reader
}

test('one strict renderer intent, compare-and-swap, retries and request collisions', async () => {
  const initial = await select()
  expect(initial.selection).toEqual(resolveResearchSelection(undefined))
  expect(initial.available).toEqual([...modules])
  expect(Object.keys(initial.moduleRevisions)).toEqual([...modules])
  expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR!, 'cloudspire', 'research'))).toBeFalse()
  for (const options of [{ remote: true }, { origin: 'https://example.invalid' }, { origin: 'null' }]) {
    expect((await request(endpoint, undefined, options)).status).toBe(403)
  }
  const first = intent(initial, 'insights', true)
  for (const value of [{ ...first, papers: true }, { ...first, module: 'memory' },
    { ...first, module: 'other' }, { ...first, value: 'true' }, { ...first, expectedRevision: undefined }]) {
    expect((await request(endpoint, value)).status).toBe(400)
  }
  const race = await Promise.all([request(endpoint, first), request(endpoint, intent(initial, 'github', true))])
  expect(race.map(r => r.status).sort()).toEqual([200, 409])
  const winner = await race.find(r => r.ok)!.json() as Snapshot
  const originalIntent = winner.selection.insights ? first : undefined
  if (originalIntent) expect((await select(originalIntent)).revision).toBe(winner.revision)
  const update = intent(winner, 'papers', true)
  const state = await select(update)
  expect((await select(update)).revision).toBe(state.revision)
  expect((await request(endpoint, { ...update, module: 'github' })).status).toBe(409)
  expect((await request(endpoint, { ...update, requestId: randomUUID() })).status).toBe(409)
  expect((await request(endpoint + '/watch?module=github&revision=' + state.moduleRevisions.papers)).ok).toBeFalse()
  const closed = await select(intent(state, 'papers', false))
  expect(closed.selection.papers).toBeFalse()
  expect((await request(endpoint, update)).status).toBe(409)
  expect((await request('papers/selection/' + sessionId, first)).status).toBe(400)
  expect((await request('unknown/' + sessionId)).status).toBe(404)
  expect((await request('selection/' + randomUUID())).status).toBe(404)
})

test('32 live router combinations preserve unrelated revisions and ordinary memory', async () => {
  const rows: { mask: number; memory: string; pending: boolean; controls: number }[] = []
  const { conversationService } = await import('../../services/conversationService.js')
  const { spyOn } = await import('bun:test')
  const control = spyOn(conversationService, 'requestControl')
  try {
    let state = await select()
    const readers = new Map<string, ReadableStreamDefaultReader<Uint8Array>>()
    // All standard combinations first, then enhanced. Each transition changes exactly one item.
    for (let i = 0; i < 32; i++) {
      const code = i ^ (i >>> 1)
      const mask = ((code & 15) << 1) | (code >>> 4)
      const expected = resolveResearchSelection({
        version: 1, memory: mask & 1 ? 'billion-context' : 'standard',
        insights: !!(mask & 2), papers: !!(mask & 4), github: !!(mask & 8), brainstorm: !!(mask & 16),
      })
      for (const module of modules) {
        if (state.selection[module] === expected[module]) continue
        const prev = state
        state = await select(intent(prev, module, expected[module]))
        for (const other of modules) if (other !== module) {
          expect(state.moduleRevisions[other]).toBe(prev.moduleRevisions[other])
        }
        if (module !== 'memory' && module !== 'insights') {
          if (expected[module]) readers.set(module, await watch(state, module))
          else {
            await readers.get(module)?.cancel()
            readers.delete(module)
          }
        }
      }
      expect(state.selection).toEqual(expected)
      expect((await select()).selection).toEqual(expected)
      expect(state.pending).toBe(!!(mask & 1))
      expect(conversationService.contextTurns?.has(sessionId) ?? false).toBe(!!(mask & 1))
      expect(control).not.toHaveBeenCalled()
      if (expected.github) expect(state.access?.mode).toBe('offline')
      rows.push({ mask, memory: state.selection.memory, pending: state.pending, controls: control.mock.calls.length })
    }
    expect(new Set(rows.map(r => r.mask)).size).toBe(32)
    expect(rows.filter(r => r.memory === 'standard')).toHaveLength(16)
    if (original.CLOUDSPIRE_RESEARCH_MATRIX === '1') console.log('research-selection-matrix', JSON.stringify(rows))
    for (const reader of readers.values()) await reader.cancel()
  } finally { control.mockRestore() }
}, 15_000)

test('only the affected watch expires, unrelated grants survive and old leases cannot revive', async () => {
  const papers = await select(intent(await select(), 'papers', true))
  const lease = await watch(papers, 'papers')
  const both = await select(intent(papers, 'github', true))
  const live = await watch(both, 'github')
  await lease.cancel()
  const current = await select()
  expect(current.selection.papers).toBeFalse()
  expect(current.selection.github).toBeTrue()
  expect(current.access?.epoch).toBe(both.access?.epoch)
  expect(current.revision).not.toBe(both.revision)
  expect((await request(endpoint + '/watch?module=papers&revision=' + papers.moduleRevisions.papers)).ok).toBeFalse()
  expect((await request(endpoint + '/watch?module=github&revision=' + both.revision)).ok).toBeFalse()
  await live.cancel()
  expect((await select()).selection.github).toBeFalse()
})

test('replacement, credential changes, restart and disabled ordinary memory never restore a grant', async () => {
  let snapshot = await select(intent(await select(), 'github', true))
  const old = await watch(snapshot, 'github')
  renameSync(file, file + '.old')
  fixture(sessionId)
  const replaced = await select()
  expect(replaced.selection.github).toBeFalse()
  expect(replaced.revision).not.toBe(snapshot.revision)
  await old.cancel()
  snapshot = await select(intent(replaced, 'insights', true))
  process.env[LOCAL_ACCESS_TOKEN_ENV] = randomUUID()
  expect((await request(endpoint)).status).toBe(403)
  token = process.env[LOCAL_ACCESS_TOKEN_ENV]!
  const next = await select()
  expect(next.selection.insights).toBeFalse()
  expect((await request(endpoint, intent(snapshot, 'papers', true))).status).toBe(409)
  const active = await select(intent(next, 'memory', 'billion-context'))
  researchLifecycle.close?.()
  expect((await select()).selection).toEqual(resolveResearchSelection(undefined))
  expect((await request(endpoint, intent(active, 'github', true))).status).toBe(409)
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
  const disabled = await select()
  expect(disabled.available).not.toContain('memory')
  expect((await request(endpoint, intent(disabled, 'memory', 'billion-context'))).status).toBe(403)
  expect((await select()).selection.memory).toBe('standard')
})

test('a temporary memory read failure cannot hide a real choice, acknowledge a disable, or replay a grant', async () => {
  const { spyOn } = await import('bun:test')
  const { contextHost } = await import('../../services/research/context/desktop.js')
  const { conversationService } = await import('../../services/conversationService.js')
  const active = await select(intent(await select(), 'memory', 'billion-context'))
  const read = spyOn(contextHost, 'read')
  try {
    read.mockRejectedValueOnce(new Error('temporarily unavailable'))
    const unavailable = await select()
    expect(unavailable.available).not.toContain('memory')
    expect(unavailable.selection.memory).toBe('standard')
    expect(unavailable.pending).toBeFalse()
    const restored = await select()
    expect(restored).toMatchObject({
      selection: { memory: 'billion-context' }, pending: true, authorized: false,
      moduleRevisions: { memory: active.moduleRevisions.memory },
    })
    expect(conversationService.contextTurns?.has(sessionId)).toBe(true)
    read.mockRejectedValueOnce(new Error('cannot verify'))
    const off = await request(endpoint, intent(restored, 'memory', 'standard'))
    expect(off.status).toBe(503)
    expect(conversationService.contextTurns?.has(sessionId) ?? false).toBe(false)
    read.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await select()
    expect((await select()).selection.memory).toBe('standard')
  } finally {
    read.mockRestore()
  }
})

test.each(['replacement', 'logout', 'disabled', 'disconnect'])(
  'a pending memory recheck cannot survive %s or attach to a different chat',
  async reason => {
    const { spyOn } = await import('bun:test')
    const { contextHost } = await import('../../services/research/context/desktop.js')
    const { conversationService } = await import('../../services/conversationService.js')
    const chosen = await select(intent(await select(), 'memory', 'billion-context'))
    const read = spyOn(contextHost, 'read')
    try {
      read.mockRejectedValueOnce(new Error('temporarily unavailable'))
      expect((await select()).available).not.toContain('memory')
      const next = randomUUID()
      fixture(next)
      const other = await request('selection/' + next)
      expect(await other.json()).toMatchObject({ selection: { memory: 'standard' }, authorized: false })
      expect(conversationService.contextTurns?.has(next) ?? false).toBeFalse()
      if (reason === 'replacement') {
        renameSync(file, file + '.old')
        fixture(sessionId)
      } else if (reason === 'logout') {
        token = process.env[LOCAL_ACCESS_TOKEN_ENV] = randomUUID()
      } else if (reason === 'disabled') process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
      else researchLifecycle.disconnect?.(sessionId)
      expect(await select()).toMatchObject({ selection: { memory: 'standard' }, pending: false, authorized: false })
      expect(conversationService.contextTurns?.has(sessionId) ?? false).toBeFalse()
      expect((await request(endpoint, intent(chosen, 'memory', 'billion-context'))).ok).toBeFalse()
    } finally {
      read.mockRestore()
    }
  },
)

test('first launch of an empty session keeps pending choices but never grants authorization', async () => {
  const { sessionService } = await import('../../services/sessionService.js')
  const { requireResearchModule } = await import('../../services/research/selection.js')
  const fresh = await sessionService.createSession(root)
  sessionId = fresh.sessionId
  endpoint = 'selection/' + sessionId
  const launch = (await sessionService.getSessionLaunchInfo(sessionId))!
  const picked = await select(intent(await select(), 'memory', 'billion-context'))
  const pending = await select(intent(picked, 'papers', true))
  expect(pending.pending).toBeTrue()
  const access = await requireResearchModule(sessionId, 'papers')
  await sessionService.clearSessionTranscript(sessionId, root, undefined, launch.customTitle, { filePath: launch.filePath })
  expect(access.aborted).toBeFalse()
  expect(await select()).toMatchObject({
    pending: true, authorized: false, selection: pending.selection, revision: pending.revision,
  })
  // Clearing the same still-empty session manually must revoke immediately.
  await sessionService.clearSessionTranscript(sessionId, root)
  expect(access.aborted).toBeTrue()
  expect((await select()).selection).toEqual(resolveResearchSelection(undefined))
})

test('launch cannot overwrite a placeholder that now has a conversation or an unreadable record', async () => {
  const { sessionService } = await import('../../services/sessionService.js')
  const { requireResearchModule } = await import('../../services/research/selection.js')
  for (const record of [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'New turn' } }),
    '{"type":"user",',
  ]) {
    const fresh = await sessionService.createSession(root)
    sessionId = fresh.sessionId
    endpoint = 'selection/' + sessionId
    const launch = (await sessionService.getSessionLaunchInfo(sessionId))!
    await select(intent(await select(), 'papers', true))
    const access = await requireResearchModule(sessionId, 'papers')
    appendFileSync(launch.filePath, record + '\n')
    const original = readFileSync(launch.filePath)
    await expect(sessionService.clearSessionTranscript(sessionId, root, undefined, null, {
      filePath: launch.filePath,
    })).rejects.toThrow(/placeholder/i)
    expect(access.aborted).toBeTrue()
    expect(readFileSync(launch.filePath)).toEqual(original)
  }
})

test('archive, clear and deletion immediately end active readers without a later GET', async () => {
  const { sessionService } = await import('../../services/sessionService.js')
  const { requireResearchModule } = await import('../../services/research/selection.js')
  for (const operation of ['archive', 'clear', 'delete']) {
    sessionId = randomUUID()
    fixture(sessionId)
    endpoint = 'selection/' + sessionId
    const state = await select(intent(await select(), 'papers', true))
    const reader = await watch(state, 'papers')
    const access = await requireResearchModule(sessionId, 'papers')
    if (operation === 'archive') await sessionService.setSessionArchived(sessionId, true)
    if (operation === 'clear') await sessionService.clearSessionTranscript(sessionId, root)
    if (operation === 'delete') await sessionService.deleteSession(sessionId)
    expect(access.aborted).toBeTrue()
    await reader.cancel()
    if (operation === 'archive') {
      await sessionService.setSessionArchived(sessionId, false)
      expect((await select()).selection.papers).toBeFalse()
    }
  }
})

test('a queued read cannot create a fresh selection after shutdown', async () => {
  const { selectResearch } = await import('../../services/research/selection.js')
  const req = new Request('http://localhost/api/research/' + endpoint, {
    headers: { Authorization: 'Bearer ' + token },
  })
  const read = selectResearch(req, sessionId)
  researchLifecycle.close!()
  await expect(read).rejects.toThrow()
  expect((await select()).selection).toEqual(resolveResearchSelection(undefined))
})

test('a module grant cannot survive a disable and re-enable while another stays current', async () => {
  const { requireResearchModule } = await import('../../services/research/selection.js')
  const first = await select(intent(await select(), 'insights', true))
  const seen = await requireResearchModule(sessionId, 'insights')
  const second = await select(intent(first, 'papers', true))
  const reader = await watch(second, 'papers')
  const kept = await requireResearchModule(sessionId, 'papers')
  const third = await select(intent(second, 'insights', false))
  expect(seen.aborted).toBeTrue()
  expect(kept.aborted).toBeFalse()
  await select(intent(third, 'insights', true))
  expect(seen.aborted).toBeTrue()
  expect((await requireResearchModule(sessionId, 'insights')).aborted).toBeFalse()
  researchLifecycle.disconnect!(sessionId)
  await expect(requireResearchModule(sessionId, 'insights')).rejects.toThrow()
  expect(kept.aborted).toBeFalse()
  await reader.cancel()
})

test('public discovery leases are stable only while the owner and enabled module remain current', async () => {
  const { requireResearchModule } = await import('../../services/research/selection.js')
  const selected = await select(intent(await select(), 'papers', true))
  const first = await watch(selected, 'papers')
  const papers = await requireResearchModule(sessionId, 'papers')
  const both = await select(intent(selected, 'github', true))
  const second = await watch(both, 'github')
  const github = await requireResearchModule(sessionId, 'github')
  expect(await requireResearchModule(sessionId, 'papers')).toBe(papers)
  expect(await requireResearchModule(sessionId, 'github')).toBe(github)
  expect(papers).not.toBe(github)
  const disabled = await select(intent(both, 'papers', false))
  expect(papers.aborted).toBeTrue()
  await expect(requireResearchModule(sessionId, 'papers')).rejects.toThrow()
  await first.cancel()
  const enabled = await select(intent(disabled, 'papers', true))
  const third = await watch(enabled, 'papers')
  const fresh = await requireResearchModule(sessionId, 'papers')
  expect(fresh).not.toBe(papers)
  expect(fresh.aborted).toBeFalse()
  expect(await requireResearchModule(sessionId, 'github')).toBe(github)
  process.env[LOCAL_ACCESS_TOKEN_ENV] = randomUUID()
  await expect(requireResearchModule(sessionId, 'papers')).rejects.toThrow()
  expect(fresh.aborted).toBeTrue()
  expect(github.aborted).toBeTrue()
  await second.cancel()
  await third.cancel()
})
