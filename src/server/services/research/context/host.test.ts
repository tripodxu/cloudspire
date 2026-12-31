import { expect, spyOn, test } from 'bun:test'
import { ContextHost, type HostRuntime } from './host.js'

const session = crypto.randomUUID()
const signal = new AbortController().signal

function fixture() {
  let instance: number | null = 1
  let model = 'model'
  let permit = true
  let scope: string | undefined = 'project'
  const requests: Record<string, unknown>[] = []
  let before: Parameters<HostRuntime['register']>[1]
  const runtime: HostRuntime = {
    scope: async () => scope,
    model: () => model,
    instance: () => instance,
    permit: () => permit,
    idle: () => true,
    async control(_, request, _timeout, abort, current) {
      requests.push(request)
      abort.throwIfAborted()
      expect(current()).toBe(true)
      const { generation, operation, payload } = request
      if (operation === 'turn') return { version: 1, status: 'ready', generation, uuid: (payload as { uuid: string }).uuid }
      return { version: 1, status: operation === 'select' ? 'selected' : 'disabled', generation }
    },
    register(_, handler) { before = handler },
  }
  const host = new ContextHost(runtime)
  async function select(value: 'billion-context' | 'standard' = 'billion-context') {
    const { revision } = await host.read(session)
    return host.change(session, { module: 'memory', value, expectedRevision: revision, requestId: crypto.randomUUID() }, signal)
  }
  async function grant() {
    const { revision } = await host.read(session)
    return host.change(session, { expectedRevision: revision, requestId: crypto.randomUUID() }, signal)
  }
  return {
    host, runtime, requests, select, grant,
    admit: (content = 'ordinary prompt') => before?.(content),
    turn: (current = true) => before?.('ordinary prompt')?.(crypto.randomUUID(), () => current),
    enabled: () => Boolean(before),
    switchModel: () => { model = 'new-model' },
    switchScope: (value?: string) => { scope = value },
    setInstance: (value: number | null) => { instance = value },
    revoke: () => { permit = false },
  }
}

test.each(['/compact', '  /clear', '/unknown foo', '/tool (MCP) args', '/', ''])(
  'an incoming command %j spends the grant without issuing a context turn',
  async content => {
    const f = fixture()
    await f.select()
    await f.grant()
    expect(f.admit(content)).toBeUndefined()
    expect((await f.host.read(session)).authorized).toBe(false)
    await f.turn()
    expect(f.requests.map(r => r.operation)).toEqual(['select', 'turn'])
    expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: false })
  },
)

test('the grant belongs only to the first queued message even if it is dropped or delivered late', async () => {
  const f = fixture()
  await f.select()
  await f.grant()
  const first = f.admit()
  expect((await f.host.read(session)).authorized).toBe(false)
  await f.turn()
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: false })
  const uuid = crypto.randomUUID()
  await first!(uuid, () => true)
  expect(f.requests.at(-1)?.payload).toEqual({ uuid, authorized: true })
  await first!(crypto.randomUUID(), () => true)
  expect(f.requests.filter(r => r.operation === 'turn')).toHaveLength(2)

  await f.grant()
  f.admit() // The queue is cancelled without calling prepare.
  await f.turn()
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: false })
})

test('reselection cannot revive a captured admission or consume the new grant', async () => {
  const f = fixture()
  await f.select()
  await f.grant()
  const stale = f.admit()
  await f.select('standard')
  await f.select()
  await f.grant()
  await stale!(crypto.randomUUID(), () => true)
  expect(f.requests.filter(r => r.operation === 'turn')).toBeEmpty()
  await f.turn()
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: true })
})

test('an idle release keeps only the choice, expires admitted work and reconnects to a fresh CLI', async () => {
  const f = fixture()
  await f.select()
  await f.grant()
  const previous = f.admit()
  await f.grant()
  const original = f.requests[0]!.generation
  f.host.suspend(session, async () => true)
  f.host.detachRuntime(session)
  expect(await f.host.read(session)).toMatchObject({
    pending: true, authorized: false, authorizedUntil: null, selection: { memory: 'billion-context' },
  })
  await expect(f.grant()).rejects.toThrow()
  await expect(f.host.request(session, 'state', {}, signal)).rejects.toThrow()
  f.setInstance(2)
  await previous!(crypto.randomUUID(), () => true)
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'disable'])
  await f.turn()
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'disable', 'select', 'turn'])
  expect(f.requests.at(-1)?.generation).not.toBe(original)
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: false })
  expect((await f.host.read(session)).pending).toBe(false)
  f.host.detachRuntime(session)
  expect((await f.host.read(session)).selection.memory).toBe('standard')
})

test('an idle release cannot carry a choice across projects or ignore an unconfirmed disable', async () => {
  const f = fixture()
  await f.select()
  const initial = f.runtime.control
  f.runtime.control = async () => { throw Error('detached') }
  f.host.suspend(session, async () => true)
  await expect(f.host.read(session)).rejects.toThrow()
  f.runtime.control = initial
  expect(await f.host.read(session)).toMatchObject({ pending: true, authorized: false })
  expect(f.requests.at(-1)?.generation).toBe(f.requests[0]?.generation)
  f.switchScope('other')
  expect((await f.host.read(session)).selection.memory).toBe('standard')
  expect(f.enabled()).toBe(false)
})

test('a parked tab cannot start another CLI if its owner was replaced while idle', async () => {
  const f = fixture()
  await f.select()
  f.host.suspend(session, async () => false)
  f.setInstance(2)
  await f.turn()
  expect(f.requests.map(request => request.operation)).toEqual(['select', 'disable'])
  expect((await f.host.read(session)).selection.memory).toBe('standard')
  expect(f.enabled()).toBe(false)
})

test('queued grants are checked again for model and expiry when preparing the turn', async () => {
  const f = fixture()
  await f.select()
  await f.grant()
  const changed = f.admit()
  f.switchModel()
  await changed!(crypto.randomUUID(), () => true)
  await f.grant()
  const expired = f.admit()
  const clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 300_100)
  try { await expired!(crypto.randomUUID(), () => true) } finally { clock.mockRestore() }
  expect(f.requests.filter(r => r.operation === 'turn').map(r => r.payload)).toMatchObject([
    { authorized: false }, { authorized: false },
  ])
})

test('a previous admission or running turn cannot acquire a future grant', async () => {
  const f = fixture()
  await f.select()
  f.runtime.idle = () => false
  await expect(f.grant()).rejects.toThrow()
  expect((await f.host.read(session)).authorized).toBe(false)
  await f.turn()
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: false })
})

test('ordinary reads and rejected grants never start a CLI, register a turn or emit a control packet', async () => {
  const f = fixture()
  const baseline = await f.host.read(session)
  expect(baseline).toMatchObject({ authorized: false, authorizedUntil: null, pending: false,
    selection: { memory: 'standard', insights: false, papers: false, github: false, brainstorm: false } })
  await expect(f.grant()).rejects.toThrow()
  await expect(f.host.request(session, 'state', {}, signal)).rejects.toThrow()
  await expect(f.host.read('../other')).rejects.toThrow()
  expect(f.enabled()).toBe(false)
  expect(f.requests).toBeEmpty()
})

test('first user turn handshakes once, then every one-shot grant is tied to its model and UUID', async () => {
  const f = fixture()
  f.setInstance(null)
  expect(await f.select()).toMatchObject({ pending: true, authorized: false })
  await expect(f.grant()).rejects.toThrow()
  expect(f.requests).toBeEmpty()
  f.setInstance(2)
  await f.turn()
  const after = await f.host.read(session)
  expect(after.pending).toBe(false)
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'turn'])
  const granted = await f.grant()
  expect(granted.authorizedUntil).toBeGreaterThan(Date.now())
  await f.turn()
  await f.turn()
  await f.grant()
  f.switchModel()
  await f.turn()
  await f.grant()
  const at = Date.now()
  const clock = spyOn(Date, 'now').mockReturnValue(at + 300_100)
  try { await f.turn() } finally { clock.mockRestore() }
  const turns = f.requests.slice(1).map(r => r.payload as { uuid: string; authorized: boolean })
  expect(turns.map(t => t.authorized)).toEqual([false, true, false, false, false])
  expect(new Set(turns.map(t => t.uuid)).size).toBe(5)
  expect((await f.host.read(session)).authorized).toBe(false)
  await f.select('standard')
  expect(f.requests.at(-1)?.operation).toBe('disable')
  expect(f.enabled()).toBe(false)
})

test('revision, request reuse and switching back never revive a previous authorization', async () => {
  const f = fixture()
  const input = { module: 'memory' as const, value: 'billion-context' as const, expectedRevision: (await f.host.read(session)).revision,
    requestId: 'choose' }
  const first = await f.host.change(session, input, signal)
  expect(await f.host.change(session, input, signal)).toEqual(first)
  await expect(f.host.change(session, { ...input, value: 'standard' }, signal)).rejects.toThrow()
  await expect(f.host.change(session, { ...input, requestId: 'stale' }, signal)).rejects.toThrow()
  expect(f.requests).toHaveLength(1)
  await f.grant()
  await f.select('standard')
  await expect(f.host.change(session, input, signal)).rejects.toThrow()
  expect((await f.select()).authorized).toBe(false)
  expect(f.requests.at(-1)?.generation).not.toBe(f.requests[0]!.generation)
})

test.each(['permission', 'reconnect', 'project', 'absent', 'cancel', 'revoke', 'error'])('invalidates on %s', async reason => {
  const f = fixture()
  await f.select()
  await f.grant()
  if (reason === 'permission') f.revoke()
  if (reason === 'reconnect') f.setInstance(2)
  if (reason === 'project') f.switchScope('other')
  if (reason === 'absent') f.switchScope()
  if (reason === 'revoke') f.host.revoke(session)
  if (reason === 'error') f.runtime.control = async () => { throw Error('closed') }
  await f.turn(reason !== 'cancel')
  if (reason === 'absent' || reason === 'error') await expect(f.host.read(session)).rejects.toThrow()
  else expect((await f.host.read(session)).selection.memory).toBe('standard')
  expect(f.enabled()).toBe(false)
  expect(f.requests.filter(item => item.operation === 'turn')).toBeEmpty()
})

test('an in-flight response cannot outlive disable, and its handler observes the aborted signal', async () => {
  const f = fixture()
  await f.select()
  const initial = f.runtime.control
  const start = Promise.withResolvers<AbortSignal>()
  const end = Promise.withResolvers<Record<string, unknown>>()
  f.runtime.control = async (...args) => {
    if (args[1].operation !== 'state') return initial(...args)
    start.resolve(args[3])
    return end.promise
  }
  const request = f.host.request(session, 'state', { after: 0, limit: 1 }, signal)
  const pending = await start.promise
  const off = await f.select('standard')
  expect(pending.aborted).toBe(true)
  end.resolve({ version: 1, sessionId: session, revision: 'stale', events: [] })
  await expect(request).rejects.toThrow()
  expect((await f.host.read(session)).revision).toBe(off.revision)
})

test.each(['state', 'preview'] as const)('cancelling a single %s read keeps its grant and parallel reader alive', async operation => {
  const f = fixture()
  await f.select()
  const grant = await f.grant()
  const initial = f.runtime.control
  const reading = Promise.withResolvers<AbortSignal>()
  const late = Promise.withResolvers<Record<string, unknown>>()
  const snapshot = {
    sessionId: session, version: 1 as const, revision: 'plan', actions: [], events: [], gap: false, nextAfter: null,
    recent: [], plan: [], lastRequest: null, incomplete: false,
  }
  let readingStarted = false
  f.runtime.control = async (...args) => {
    if (args[1].operation === operation && !readingStarted) {
      readingStarted = true
      reading.resolve(args[3])
      return late.promise
    }
    return args[1].operation === 'state' ? snapshot : initial(...args)
  }
  const controller = new AbortController()
  const page = { after: 0, limit: 1 }
  const pending = f.host.request(session, operation, operation === 'state' ? page : 'draft', controller.signal)
  const original = await reading.promise
  const parallel = f.host.request(session, 'state', page, signal)
  controller.abort()
  expect(original.aborted).toBe(true)
  late.resolve(snapshot)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(await parallel).toEqual(snapshot)
  expect(await f.host.read(session)).toEqual(grant)
  await f.turn()
  expect(f.requests.map(item => item.operation)).toEqual(['select', 'turn'])
  expect(f.requests.at(-1)?.payload).toMatchObject({ authorized: true })
})

test('a stale context read waiting for scope cannot borrow a new selection after revoke and re-enable', async () => {
  const f = fixture()
  await f.select()
  const oldScope = Promise.withResolvers<string>()
  const original = f.runtime.scope
  f.runtime.scope = async () => oldScope.promise
  const page = f.host.request(session, 'state', { after: 0, limit: 1 }, signal)
  f.runtime.scope = original
  f.host.revoke(session)
  const fresh = await f.select()
  oldScope.resolve('project')
  await expect(page).rejects.toThrow()
  expect(f.requests.map(item => item.operation)).toEqual(['select', 'disable', 'select'])
  expect(await f.host.read(session)).toEqual(fresh)
})

test('failed revocation can recover only when an explicit retry acknowledges the old generation', async () => {
  const f = fixture()
  await f.select()
  const control = f.runtime.control
  let fail = true
  let previous: unknown
  f.runtime.control = async (...args) => {
    if (args[1].operation === 'disable' && fail) {
      previous = args[1].generation
      fail = false
      throw Error('timeout')
    }
    return control(...args)
  }
  await expect(f.select('standard')).rejects.toThrow()
  expect(f.enabled()).toBe(false)
  await f.select()
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'disable', 'select'])
  expect(f.requests[1]?.generation).toBe(previous)
  expect(f.requests[2]?.generation).not.toBe(previous)
})

test('a broken acknowledgement cannot start the old CLI again or replay a stale request', async () => {
  const f = fixture()
  f.runtime.control = async () => ({ status: 'selected', version: 2 })
  await expect(f.select()).rejects.toThrow()
  expect(f.enabled()).toBe(false)
  await expect(f.host.read(session)).rejects.toThrow()
  await expect(f.select()).rejects.toThrow()
})

test.each(['observer', 'scope', 'eviction'])('an unconfirmed disable survives %s until the same CLI acknowledges it', async reason => {
  const f = fixture()
  await f.select()
  await f.grant()
  const generation = f.requests[0]!.generation
  const transport = f.runtime.control
  const attempts: unknown[] = []
  f.runtime.control = async (...args) => {
    if (args[1].operation === 'disable') {
      attempts.push(args[1].generation)
      throw Error('lost disable acknowledgement')
    }
    return transport(...args)
  }
  if (reason === 'scope') f.switchScope('moved')
  else f.host.revoke(session)
  await expect(f.host.read(session)).rejects.toThrow()
  if (reason === 'eviction') {
    for (let i = 0; i < 260; i++) await f.host.read(crypto.randomUUID())
  }
  await expect(f.select()).rejects.toThrow()
  expect(f.enabled()).toBe(false)
  expect(f.requests.map(r => r.operation)).toEqual(['select'])
  expect(attempts).toEqual([generation, generation])
  f.runtime.control = transport
  const enabled = await f.select()
  expect(enabled.authorized).toBe(false)
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'disable', 'select'])
  expect(f.requests[1]!.generation).toBe(generation)
  expect(f.requests[2]!.generation).not.toBe(generation)
})

test('concurrent retries share one disable and reject another generation without dispatching a grant', async () => {
  const f = fixture()
  const selected = await f.select()
  const generation = f.requests[0]!.generation
  const retry = Promise.withResolvers<Record<string, unknown>>()
  const attempts: unknown[] = []
  f.runtime.control = async (_, packet) => {
    expect(packet.operation).toBe('disable')
    attempts.push(packet.generation)
    if (attempts.length === 1) return { status: 'disabled', version: 1, generation: 'wrong' }
    return retry.promise
  }
  await expect(f.select('standard')).rejects.toThrow()
  const first = f.host.read(session)
  const second = f.host.read(session)
  await expect(f.host.change(session, { expectedRevision: selected.revision, requestId: 'later' }, signal)).rejects.toThrow()
  expect(attempts).toEqual([generation, generation])
  retry.resolve({ version: 1, generation, status: 'disabled' })
  const confirmed = await Promise.all([first, second])
  expect(confirmed[0]).toMatchObject({ authorized: false, selection: { memory: 'standard' } })
  expect(confirmed[1]).toEqual(confirmed[0])
  expect(f.enabled()).toBe(false)
})

test('capacity reclaims departed CLIs without dropping live grants, pending starts or unconfirmed disables', async () => {
  const f = fixture()
  const pending = crypto.randomUUID()
  const disabling = crypto.randomUUID()
  const departed = Array.from({ length: 253 }, () => crypto.randomUUID())
  const instances = new Map<string, number>([session, disabling, ...departed].map(id => [id, 1]))
  const claims = new Map<string, NonNullable<Parameters<HostRuntime['register']>[1]>>()
  f.runtime.instance = id => instances.get(id) ?? null
  f.runtime.register = (id, claim) => {
    if (claim) claims.set(id, claim)
    else claims.delete(id)
  }
  const choose = async (id: string, value: 'standard' | 'billion-context' = 'billion-context') =>
    f.host.change(id, {
      module: 'memory', value, expectedRevision: (await f.host.read(id)).revision, requestId: crypto.randomUUID(),
    }, signal)

  const cold = await choose(pending)
  await choose(session)
  const grant = await f.grant()
  await choose(disabling)
  for (const id of departed) await choose(id)

  const sent = Promise.withResolvers<unknown>()
  const ack = Promise.withResolvers<Record<string, unknown>>()
  const transport = f.runtime.control
  f.runtime.control = async (...args) => {
    if (args[0] !== disabling || args[1].operation !== 'disable') return transport(...args)
    sent.resolve(args[1].generation)
    return ack.promise
  }
  const off = choose(disabling, 'standard')
  const generation = await sent.promise
  const next = crypto.randomUUID()
  try {
    await expect(f.host.read(next)).rejects.toThrow()
    // A stopped process can leave the registry before its SDK disconnect.
    for (const id of departed) instances.delete(id)
    instances.set(departed[0]!, 2)
    const requestCount = f.requests.length
    expect((await f.host.read(next)).selection.memory).toBe('standard')
    expect([...claims.keys()]).toEqual([pending, session])
    expect(await f.host.read(pending)).toEqual(cold)
    expect(await f.host.read(session)).toEqual(grant)
    expect(f.requests).toHaveLength(requestCount)
  } finally {
    ack.resolve({ status: 'disabled', version: 1, generation })
  }
  expect((await off).selection.memory).toBe('standard')
})

test('lost acknowledgement on a departed process does not block a new user choice in a fresh process', async () => {
  const f = fixture()
  await f.select()
  const transport = f.runtime.control
  f.runtime.control = async () => { throw Error('socket gone') }
  f.host.revoke(session)
  f.setInstance(2)
  f.runtime.control = transport
  const fresh = await f.select()
  expect(fresh.authorized).toBe(false)
  expect(f.requests.map(r => r.operation)).toEqual(['select', 'select'])
})
