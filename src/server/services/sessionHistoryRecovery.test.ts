import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, mkdir, writeFile, appendFile, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionService } from './sessionService.js'
import { recoverBoundedSessionHistory } from './sessionHistoryRecovery.js'
import * as history from './boundedSessionHistory.js'
import { HISTORY_SCAN_BYTES, HISTORY_SEMANTIC_RECORD_BYTES, withHistoryReadBudget } from './boundedSessionHistory.js'

let directory: string
let configBefore: string | undefined
let file: string
let service: SessionService
const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const entry = (type: string, uuid: string, content: unknown, extra: object = {}) => ({ type, uuid, message: { role: type, content }, timestamp: '2026-01-01T00:00:00.000Z', ...extra })
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'recovery-history-test-'))
  configBefore = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = directory
  const project = join(directory, 'projects', '-tmp-history')
  await mkdir(project, { recursive: true })
  file = join(project, `${id}.jsonl`)
  service = new SessionService({ getMode: () => 'off' } as any)
})
afterEach(async () => {
  if (configBefore === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = configBefore
  await rm(directory, { recursive: true, force: true })
})

test('one workspace projection retains every edit and its out-of-order result without serializing the group again', async () => {
  let serializations = 0
  const names = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']
  const calls = names.map((name, i) => ({ type: 'tool_use', name, id: 'use-' + i, input: { file_path: '/tmp/' + i } }))
  const results = calls.map(({ id }) => ({ type: 'tool_result', tool_use_id: id, content: 'saved ' + id })).reverse()
  await writeFile(file, [
    entry('assistant', 'edits', calls),
    entry('user', 'edited', [...results, { type: 'tool_result', tool_use_id: 'unknown', content: 'ignore' }]),
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const recovered = await recoverBoundedSessionHistory({
    filePath: file,
    notifications: () => [],
    toMessage(raw) {
      const { uuid: id, type, timestamp, message } = raw as ReturnType<typeof entry>
      if (id === 'edits') {
        const first = (message.content as typeof calls)[0]!
        Object.defineProperty(first, 'toJSON', {
          value() {
            serializations++
            return { ...first }
          },
        })
      }
      return { id, type: type === 'assistant' ? 'assistant' : 'user', timestamp, content: message.content }
    },
  })
  expect(recovered.status).toBe('ready')
  expect(recovered.omittedRecords).toBe(0)
  expect(recovered.messages.map(row => row.content)).toEqual([calls, results])
  expect(serializations).toBe(1)
})

test('an oversized workspace group does not recover orphaned results or suppress a later valid edit', async () => {
  await writeFile(file, [
    entry('assistant', 'too-big', ['old-a', 'old-b'].map(key => ({
      type: 'tool_use', id: key, name: 'Write', input: { file_path: key, content: 'x'.repeat(34 * 1024) },
    }))),
    entry('assistant', 'ok', [{ type: 'tool_use', id: 'good', name: 'Edit', input: { file_path: 'new' } }]),
    entry('user', 'results', ['old-a', 'good', 'old-b'].map(key => ({ type: 'tool_result', tool_use_id: key, content: 'ok' }))),
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const recovered = await service.getSessionHistoryRecovery(id)
  expect(recovered.completeness).toMatchObject({ workspace: false, activity: true })
  expect(recovered.omittedRecords).toBe(1)
  expect(recovered.messages.map(row => row.id)).toEqual(['ok', 'results'])
  expect(recovered.messages[1]?.content).toEqual([{ type: 'tool_result', tool_use_id: 'good', content: 'ok' }])
})

test('concurrent windows share one recovery scan per source version without exhausting the recovery queue', async () => {
  const rows = Array.from({ length: 128 }, (_, i) => entry('user', 'id-' + i, 'a'.repeat(4096)))
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const copies = await Promise.all(Array.from({ length: 12 }, () => service.getSessionHistoryRecovery(id)))
  for (const copy of copies) expect(copy).toBe(copies[0])
  await appendFile(file, JSON.stringify(entry('assistant', 'new', 'new response')) + '\n')
  const changed = await service.getSessionHistoryRecovery(id)
  expect(changed.sourceVersion).not.toBe(copies[0]!.sourceVersion)
  expect(changed).not.toBe(copies[0])
})

function subscribedToAbort(controller: AbortController, count = 1) {
  const original = controller.signal.addEventListener.bind(controller.signal)
  const subscribed = Promise.withResolvers<void>()
  controller.signal.addEventListener = (type, listener, options) => {
    original(type, listener, options)
    if (type === 'abort' && --count === 0) subscribed.resolve()
  }
  return subscribed.promise
}

test('a cancelled recovery waiter cannot cancel another window or poison the next read', async () => {
  await writeFile(file, JSON.stringify(entry('user', 'id', 'real content')) + '\n')
  const one = new AbortController()
  const two = new AbortController()
  const cancelled = new AbortController()
  let remaining!: Promise<Awaited<ReturnType<SessionService['getSessionHistoryRecovery']>>>
  // Hold the only SQLite scan slot until both callers are subscribed.
  await withHistoryReadBudget(undefined, async () => {
    const listeners = [subscribedToAbort(one), subscribedToAbort(two)]
    const first = service.getSessionHistoryRecovery(id, { signal: one.signal })
    remaining = service.getSessionHistoryRecovery(id, { signal: two.signal })
    await Promise.all(listeners)
    one.abort(new Error('first closed'))
    await expect(first).rejects.toThrow('first closed')
  }, 'recovery')
  const result = await remaining
  expect(await service.getSessionHistoryRecovery(id)).toBe(result)
  service.releaseSessionReadCaches(id)
  await withHistoryReadBudget(undefined, async () => {
    const subscribed = subscribedToAbort(cancelled)
    const gone = service.getSessionHistoryRecovery(id, { signal: cancelled.signal })
    await subscribed
    cancelled.abort(new Error('last closed'))
    await expect(gone).rejects.toThrow('last closed')
  }, 'recovery')
  expect(await service.getSessionHistoryRecovery(id)).toEqual(result)
})

test('disconnect cleanup releases only the closed session’s regenerable projections', async () => {
  const other = '00000000-bbbb-cccc-dddd-eeeeeeeeeeee'
  const data = JSON.stringify(entry('assistant', 'one', [{ type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'here' } }])) + '\n'
  await writeFile(file, data)
  await writeFile(file.replace(id, other), data)
  const recovered = await service.getSessionHistoryRecovery(id)
  const kept = await service.getSessionHistoryRecovery(other)
  const card = await service.getSubagentRunLookup(id, 't1')
  const otherCard = await service.getSubagentRunLookup(other, 't1')
  service.releaseSessionReadCaches(id)
  expect(await service.getSessionHistoryRecovery(other)).toBe(kept)
  expect(await service.getSubagentRunLookup(other, 't1')).toBe(otherCard)
  const fresh = await service.getSessionHistoryRecovery(id)
  const freshCard = await service.getSubagentRunLookup(id, 't1')
  expect(fresh).not.toBe(recovered)
  expect(fresh).toEqual(recovered)
  expect(freshCard).not.toBe(card)
  expect(freshCard).toEqual(card)
})

test('cleanup while reading returns the result to the open request without repopulating a retired cache', async () => {
  await writeFile(file, JSON.stringify(entry('assistant', 'task', [
    { type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'work' } },
  ])) + '\n')
  for (const cleanup of [() => service.releaseSessionReadCaches(id), () => service.trimIdleCaches()]) {
    service.releaseSessionReadCaches(id)
    const read = service.getSessionHistoryRecovery(id)
    const lookup = service.getSubagentRunLookup(id, 't1')
    cleanup()
    const [first, card] = await Promise.all([read, lookup])
    expect(card.messages.length).toBeGreaterThan(0)
    const fresh = await service.getSessionHistoryRecovery(id)
    const freshCard = await service.getSubagentRunLookup(id, 't1')
    expect(fresh).toEqual(first)
    expect(fresh).not.toBe(first)
    expect(freshCard).toEqual(card)
    expect(freshCard).not.toBe(card)
  }
})

test('parallel subagent lookups share a scan for one reference and refresh after an append', async () => {
  await writeFile(file, JSON.stringify(entry('assistant', 'task', [
    { type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'work' } },
    { type: 'tool_use', id: 't2', name: 'Agent', input: { prompt: 'other' } },
  ])) + '\n')
  const cards = await Promise.all(Array.from({ length: 16 }, () => service.getSubagentRunLookup(id, 't1')))
  for (const card of cards) expect(card).toBe(cards[0])
  const other = await service.getSubagentRunLookup(id, 't2')
  expect(other).not.toEqual(cards[0])
  await appendFile(file, JSON.stringify(entry('user', 'response', [
    { type: 'tool_result', tool_use_id: 't1', content: 'done' },
  ])) + '\n')
  const updated = await service.getSubagentRunLookup(id, 't1')
  expect(updated.messages.length).toBeGreaterThan(cards[0]!.messages.length)
})

test('a replacement between subagent lookup and scan cannot populate the original file’s cache', async () => {
  const record = (uuid: string) => JSON.stringify(entry('assistant', uuid, [
    { type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: uuid } },
  ])) + '\n'
  await writeFile(file, record('original'))
  const original = await stat(file, { bigint: true })
  const internals = service as unknown as { scanSubagentRun: (...args: unknown[]) => Promise<unknown> }
  const scan = internals.scanSubagentRun.bind(service)
  // The lookup has selected a cache key, but the queued scan has not opened the file.
  internals.scanSubagentRun = async (...args) => {
    internals.scanSubagentRun = scan
    await rename(file, file + '.saved')
    await writeFile(file, record('replacement'))
    return scan(...args)
  }
  const replacement = await service.getSubagentRunLookup(id, 't1')
  expect(replacement.messages.map(message => message.id)).toEqual(['replacement'])

  await rename(file, file + '.temporary')
  await rename(file + '.saved', file)
  const restored = await stat(file, { bigint: true })
  expect([restored.dev, restored.ino, restored.size, restored.mtimeNs])
    .toEqual([original.dev, original.ino, original.size, original.mtimeNs])
  const fresh = await service.getSubagentRunLookup(id, 't1')
  expect(fresh.messages.map(message => message.id)).toEqual(['original'])
  expect(await service.getSubagentRunLookup(id, 't1')).toBe(fresh)
})

for (const mode of ['recovery', 'subagent', 'page'] as const) {
  test(mode + ' waiters arriving after a restore never inherit a transient replacement', async () => {
    const record = (uuid: string) => JSON.stringify(entry('assistant', uuid, [
      { type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: uuid } },
    ])) + '\n'
    await writeFile(file, record('original'))
    const restored = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    // A was probed, B is opened, then A is put back before a second window
    // even begins its request. Only the first reader could have observed B.
    const replace = async <T>(scan: () => Promise<T>) => {
      await rename(file, file + '.saved')
      await writeFile(file, record('replacement'))
      const value = await scan()
      await rename(file, file + '.temporary')
      await rename(file + '.saved', file)
      restored.resolve()
      await release.promise
      return value
    }
    const page = history.readBoundedHistoryPage
    const stream = history.streamBoundedHistory
    const spy = mode === 'page'
      ? spyOn(history, 'readBoundedHistoryPage').mockImplementationOnce((...args) => replace(() => page(...args)))
      : spyOn(history, 'streamBoundedHistory').mockImplementationOnce((...args) => replace(() => stream(...args)))
    const read = (signal?: AbortSignal) => {
      if (mode === 'recovery') return service.getSessionHistoryRecovery(id, { signal })
      if (mode === 'subagent') return service.getSubagentRunLookup(id, 't1', undefined, signal)
      return service.getSessionHistoryPage(id, { signal, projectContext: false })
    }
    const pending: Promise<unknown>[] = []
    try {
      const first = read()
      pending.push(first)
      await Promise.race([restored.promise, first])
      const controller = new AbortController()
      // The page reader subscribes once for discovery and again for the scan.
      const joined = subscribedToAbort(controller, mode === 'page' ? 2 : 1)
      const later = read(controller.signal)
      pending.push(later)
      await Promise.race([joined, later])
      const cancelled = new AbortController()
      const waiting = subscribedToAbort(cancelled, mode === 'page' ? 2 : 1)
      const leaving = read(cancelled.signal)
      pending.push(leaving)
      await Promise.race([waiting, leaving])
      const retry = subscribedToAbort(cancelled)
      release.resolve()
      await Promise.race([retry, leaving])
      cancelled.abort(new Error('closed during refresh'))
      await expect(leaving).rejects.toThrow('closed during refresh')
      expect((await first).messages.map(row => row.id)).toEqual(['replacement'])
      expect((await later).messages.map(row => row.id)).toEqual(['original'])
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      release.resolve()
      await Promise.allSettled(pending)
      spy.mockRestore()
    }
  })
}

test('deletion frees both cached projections even before the last client closes', async () => {
  await writeFile(file, JSON.stringify(entry('assistant', 'task', [
    { type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'work' } },
  ])) + '\n')
  await service.getSessionHistoryRecovery(id)
  await service.getSubagentRunLookup(id, 't1')
  const cache = service as unknown as {
    historyRecoveryCache: Map<string, unknown>
    subagentLookupCache: Map<string, unknown>
  }
  expect(cache.historyRecoveryCache.size).toBe(1)
  expect(cache.subagentLookupCache.size).toBe(1)
  const result = await service.deleteSessions([id])
  expect(result.successes).toEqual([id])
  expect(cache.historyRecoveryCache.size).toBe(0)
  expect(cache.subagentLookupCache.size).toBe(0)
})

test('history pages recover after clearing a cached transcript in place', async () => {
  await writeFile(file, [
    { type: 'session-meta', workDir: directory },
    entry('user', 'old-user', 'x'.repeat(2048)),
    entry('assistant', 'old-reply', 'old history'),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const before = await stat(file, { bigint: true })
  expect((await service.getSessionHistoryPage(id)).messages.map(message => message.id)).toEqual(['old-user', 'old-reply'])

  await service.clearSessionTranscript(id, directory)
  await service.appendAiTitle(id, 'cleared session')
  const after = await stat(file, { bigint: true })
  expect(after.ino).toBe(before.ino)
  expect(after.size < before.size).toBe(true)
  expect((await service.getSessionHistoryPage(id)).messages).toEqual([])
  expect((await service.getSessionHistoryPage(id)).page.contextScanBytes).toBe(0)

  await appendFile(file, JSON.stringify(entry('user', 'new-user', '继续新会话')) + '\n')
  expect((await service.getSessionHistoryPage(id)).messages.map(message => message.id)).toEqual(['new-user'])
})

test('recovery retains goal and todo evidence outside the visible tail, including dismissal boundary and exact usage deduplication', async () => {
  const entries = [
    { type: 'system', subtype: 'local_command', uuid: 'goal', content: '<local-command-stdout>Goal set: finish project</local-command-stdout>', timestamp: '2026-01-01T00:00:00.000Z' },
    entry('assistant', 'todo', [{ type: 'tool_use', id: 'todo-use', name: 'TodoWrite', input: { todos: [{ content: 'finish project', status: 'completed' }] } }]),
    entry('user', 'after-todo', 'next task'),
    ...Array.from({ length: 24 }, (_, index) => entry('assistant', `body-${index}`, [{ type: 'text', text: 'x'.repeat(256 * 1024) }], {
      version: '1.0.0', sessionId: id, requestId: 'one-request',
      message: { role: 'assistant', id: 'one-reply', content: [{ type: 'text', text: 'x'.repeat(256 * 1024) }], usage: { input_tokens: 10, output_tokens: 20 } },
    })),
  ]
  await writeFile(file, entries.map(value => JSON.stringify(value)).join('\n') + '\n')
  const page = await service.getSessionHistoryPage(id)
  expect(page.page.hasMore).toBe(true)
  expect(page.page.scannedBytes).toBeLessThanOrEqual(HISTORY_SCAN_BYTES)
  const referenced = await service.getSessionHistoryPage(id, { projectContext: false })
  expect(referenced.page.contextScanBytes).toBe(0)
  expect(referenced.messages.map(message => message.id)).toEqual(page.messages.map(message => message.id))
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(2 * 1024 * 1024)
  expect(page.messages.every(message => message.id.startsWith('body-'))).toBe(true)
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.status).toBe('ready')
  expect(recovery.messages.map(message => message.id)).toEqual(['goal', 'todo', 'after-todo'])
  expect(recovery.tokenUsage).toMatchObject({ input_tokens: 10, output_tokens: 20 })
  expect(Buffer.byteLength(JSON.stringify(recovery))).toBeLessThan(16 * 1024)
})

test('recovery counts the final usage of a reply whose first content-block line carried zero output', async () => {
  const line = (uuid: string, requestId: string, messageId: string, usage: object) => entry('assistant', uuid, [{ type: 'text', text: uuid }], {
    version: '1.0.0', sessionId: id, requestId,
    message: { role: 'assistant', id: messageId, content: [{ type: 'text', text: uuid }], usage },
  })
  await writeFile(file, [
    line('a1', 'req-1', 'msg-1', { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 500 }),
    line('a2', 'req-1', 'msg-1', { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 500 }),
    line('a3', 'req-1', 'msg-1', { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 500 }),
    line('b1', 'req-2', 'msg-2', { input_tokens: 4, output_tokens: 6 }),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.tokenUsage).toEqual({ input_tokens: 14, output_tokens: 26, cache_read_tokens: 500, cache_creation_tokens: 0 })
})

test('ordinary root history does not write a temporary row for every message', async () => {
  const rows = Array.from({ length: 512 }, (_, i) =>
    entry('user', String(i), 'root', { parentUuid: i ? String(i - 1) : null }))
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  // Count actual changes on the recovery connection, independent of its schema.
  const changes: number[] = []
  const close = Database.prototype.close
  const closing = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args: Parameters<Database['close']>) {
    try {
      if (this.filename.includes('claude-history-recovery-')) {
        const row = this.query('SELECT total_changes() AS count').get() as { count: number }
        changes.push(row.count)
      }
    } finally {
      close.apply(this, args)
    }
  })
  try {
    const recovered = await service.getSessionHistoryRecovery(id)
    expect(recovered.messages.map(message => message.id)).toEqual(['511'])
    expect(changes).toEqual([0])
  } finally {
    closing.mockRestore()
  }
})

test('recovery follows agent ancestry through root messages and retires reused UUIDs without losing sidechain usage', async () => {
  const call = (name: string, id: string) => [{ type: 'tool_use', name, id, input: {} }]
  const side = (uuid: string, parentUuid: string, extra: object = {}) =>
    entry('assistant', uuid, '', {
      parentUuid, isSidechain: true,
      message: { role: 'assistant', content: uuid, usage: { input_tokens: 2, output_tokens: 1 } },
      ...extra,
    })
  await writeFile(file, [
    entry('assistant', 'first', call('Agent', '')),
    side('first-child', 'first'),
    entry('assistant', 'owner', call('Agent', 'agent-1')),
    entry('assistant', 'bridge', 'ordinary root', { parentUuid: 'owner' }),
    side('child', 'bridge'),
    side('explicit', 'child', { parent_tool_use_id: 'explicit-owner' }),
    side('after-explicit', 'explicit'),
    entry('assistant', 'bridge', 'replacement root'),
    side('after-reuse', 'bridge'),
    side('missing', 'unseen'),
    entry('assistant', 'nested', call('Task', ''), { parentUuid: 'owner' }),
    side('empty', 'nested'),
    side('after-empty', 'empty'),
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const owners: Array<[unknown, string | undefined]> = []
  await recoverBoundedSessionHistory({
    filePath: file,
    notifications: () => [],
    toMessage(raw, owner) {
      if (raw.isSidechain) owners.push([raw.uuid, owner ?? undefined])
      return null
    },
  })
  expect(owners).toEqual([
    ['first-child', ''],
    ['child', 'agent-1'], ['explicit', 'explicit-owner'], ['after-explicit', 'agent-1'],
    ['after-reuse', undefined], ['missing', undefined], ['empty', ''], ['after-empty', ''],
  ])
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.messages.map(message => message.id)).toEqual(['first', 'owner', 'nested'])
  expect(recovery.tokenUsage).toMatchObject({ input_tokens: 16, output_tokens: 8 })
})

test('recovery retains tool lifecycle ownership and does not revive child tools as root work', async () => {
  await writeFile(file, [
    entry('assistant', 'root-call', [{ type: 'tool_use', id: 'agent-1', name: 'Agent', input: { description: 'inspect' } }]),
    entry('assistant', 'child-call', [{ type: 'tool_use', id: 'child-bash', name: 'Bash', input: { command: 'sleep 1', run_in_background: true } }], { parent_tool_use_id: 'agent-1' }),
    entry('user', 'child-result', [{ type: 'tool_result', tool_use_id: 'child-bash', content: 'background task' }], { parentUuid: 'child-call', isSidechain: true }),
    entry('user', 'root-result', [{ type: 'tool_result', tool_use_id: 'agent-1', content: 'done' }]),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.status).toBe('ready')
  expect(recovery.messages.map(message => message.id)).toEqual(['root-call'])
})

test('oversized evidence is explicitly incomplete and cancellation never returns an authoritative snapshot', async () => {
  await writeFile(file, JSON.stringify(entry('assistant', 'huge', [{ type: 'text', text: 'x'.repeat(9 * 1024 * 1024) }])) + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.status).toBe('incomplete')
  expect(recovery.omittedRecords).toBe(1)
  const controller = new AbortController()
  controller.abort()
  await expect(service.getSessionHistoryRecovery(id, { signal: controller.signal })).rejects.toThrow()
})


test('large foreground shell output and old Todo writes do not poison scalar recovery; workspace limits are independent', async () => {
  await writeFile(file, [
    ...Array.from({ length: 80 }, (_, index) => entry('assistant', `todo-${index}`, [{ type: 'tool_use', id: `todo-${index}`, name: 'TodoWrite', input: { todos: [{ content: `todo ${index}`, status: 'pending' }] } }])),
    entry('assistant', 'shell', [{ type: 'tool_use', id: 'shell', name: 'Bash', input: { command: 'cat file' } }]),
    entry('user', 'shell-result', [{ type: 'tool_result', tool_use_id: 'shell', content: 'x'.repeat(256 * 1024) }]),
    entry('assistant', 'write', [{ type: 'tool_use', id: 'write', name: 'Write', input: { file_path: '/tmp/file', content: 'x'.repeat(128 * 1024) } }]),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.completeness).toEqual({ goal: true, todos: true, usage: true, activity: true, workspace: false })
  expect(recovery.messages.filter(message => message.id.startsWith('todo-')).map(message => message.id)).toEqual(['todo-79'])
  expect(Buffer.byteLength(JSON.stringify(recovery))).toBeLessThan(16 * 1024)
})

test('launch metadata, title, work directory and metadata appends never materialize transcript history', async () => {
  await writeFile(file, [
    { type: 'session-meta', workDir: '/tmp/history' },
    { type: 'custom-title', customTitle: 'large history' },
    ...Array.from({ length: 24 }, (_, index) => entry('assistant', `body-${index}`, 'x'.repeat(256 * 1024))),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  ;(service as any).readJsonlFile = () => { throw new Error('unbounded transcript read') }
  const [launch, workDir, title] = await Promise.all([service.getSessionLaunchInfo(id), service.getSessionWorkDir(id), service.getCustomTitle(id)])
  expect(launch?.transcriptMessageCount).toBe(24)
  expect(workDir).toBe('/tmp/history')
  expect(title).toBe('large history')
  await service.appendSessionMetadata(id, { workDir: '/tmp/history', customTitle: 'updated title' })
  expect(await service.getCustomTitle(id)).toBe('updated title')
})


test('complete full history matches indexed visibility, inherited owners, media and notices without a second scan', async () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
  const notification = '<task-notification><task-id>task</task-id><tool-use-id>agent</tool-use-id><status>completed</status></task-notification>'
  await writeFile(file, [
    entry('assistant', 'owner', [{ type: 'tool_use', id: 'agent', name: 'Task', input: {} }]),
    entry('assistant', 'bridge', 'root response', { parentUuid: 'owner' }),
    entry('assistant', 'child', 'child response', { isSidechain: true, parentUuid: 'bridge' }),
    entry('assistant', 'explicit', 'explicit owner', { isSidechain: true, parentUuid: 'child', parent_tool_use_id: 'other' }),
    entry('assistant', 'bridge', 'new root'),
    entry('assistant', 'hidden', 'unowned', { isSidechain: true, parentUuid: 'bridge' }),
    entry('user', 'notice', notification),
    entry('user', 'media', [image]),
  ].map(value => JSON.stringify(value)).join('\r\n'))
  const full = await service.getSessionHistoryPage(id, { full: true })
  expect(full.page.historyComplete).toBe(true)
  expect(full.page.contextScanBytes).toBe(0)
  expect(full.messages.map(message => message.id)).toEqual(['owner', 'child', 'explicit', 'bridge', 'notice', 'media'])
  expect(full.messages[1]?.parentToolUseId).toBe('agent')
  expect(full.messages[2]?.parentToolUseId).toBe('other')
  expect(full.messages.at(-1)?.content).toEqual([image])
  const indexed = await service.getSessionHistoryPage(id)
  expect(indexed.page.contextScanBytes).toBeGreaterThan(0)
  expect(full.messages).toEqual(indexed.messages)
  expect(full.taskNotifications).toEqual(indexed.taskNotifications)
})

test('large root pages avoid a transcript scan, even across cursors, and defer unseen Agent ancestry until needed', async () => {
  const prefix = [
    entry('assistant', 'owner', [{ type: 'tool_use', id: 'agent', name: 'Agent', input: {} }]),
    entry('assistant', 'hidden', 'private', { isSidechain: true, parentUuid: 'unknown' }),
    entry('assistant', 'child', 'child response', { isSidechain: true, parentUuid: 'owner' }),
    entry('user', 'large', 'x'.repeat(300 * 1024)),
  ]
  const tail = [
    entry('user', 'ordinary', 'continue', { parentUuid: 'child' }),
    entry('assistant', 'latest', 'answer', { parent_tool_use_id: 'explicit' }),
  ]
  await writeFile(file, [...prefix, ...tail].map(value => JSON.stringify(value)).join('\r\n') + '\r\n')
  const latest = await service.getSessionHistoryPage(id, { limit: 1 })
  expect(latest.messages).toMatchObject([{ id: 'latest', parentToolUseId: 'explicit' }])
  expect(latest.page.contextScanBytes).toBeLessThan(1024)
  const older = await service.getSessionHistoryPage(id, { cursor: latest.page.nextCursor!, limit: 1 })
  expect(older.messages.map(m => m.id)).toEqual(['ordinary'])
  expect(older.messages[0]?.parentToolUseId).toBeUndefined()
  expect(older.page.contextScanBytes).toBeLessThan(1024)
  const large = await service.getSessionHistoryPage(id, { cursor: older.page.nextCursor! })
  expect(large.messages).toMatchObject([{ id: 'large', content: 'x'.repeat(300 * 1024) }])
  const side = await service.getSessionHistoryPage(id, { cursor: large.page.nextCursor! })
  expect(side.page.contextScanBytes).toBeGreaterThan(300 * 1024)
  expect(side.messages.map(m => m.id)).toEqual(['owner', 'child'])
  expect(side.messages[1]?.parentToolUseId).toBe('agent')
  const suffix = JSON.stringify(entry('assistant', 'followed', 'next', { parentUuid: 'child', isSidechain: true })) + '\n'
  await appendFile(file, suffix)
  const followed = await service.getSessionHistoryPage(id, { cursor: latest.page.tailCursor! })
  expect(followed.messages).toMatchObject([{ id: 'followed', parentToolUseId: 'agent' }])
  expect(followed.page.contextScanBytes).toBe(Buffer.byteLength(suffix))
})

test('root pages spanning several record budgets validate line gaps and retain a later append', async () => {
  // Offset each 16 KiB line by 8 KiB so the first small probe falls inside
  // a normal record. The wider retry can still prove the line-size bound.
  const line = (bytes: number) => JSON.stringify(entry('user', 'earlier', 'previous')).padEnd(bytes - 1) + '\n'
  const prefix = line(8192) + line(16384).repeat(2 * HISTORY_SEMANTIC_RECORD_BYTES / 16384)
  const latest = entry('assistant', 'latest', 'still here')
  await writeFile(file, prefix + JSON.stringify(latest) + '\n')
  const page = await service.getSessionHistoryPage(id, { limit: 1 })
  expect(page.messages).toMatchObject([{ id: 'latest', content: 'still here' }])
  expect(page.page.contextScanBytes).toBeGreaterThan(0)
  expect(page.page.contextScanBytes).toBeLessThan(256 * 1024)
  const older = await service.getSessionHistoryPage(id, { limit: 1, cursor: page.page.nextCursor! })
  expect(older.messages).toMatchObject([{ id: 'earlier', content: 'previous' }])
  expect(older.page.contextScanBytes).toBeLessThanOrEqual(2)
  await appendFile(file, JSON.stringify(entry('user', 'followed', 'follow-up')) + '\n')
  const follow = await service.getSessionHistoryPage(id, { cursor: page.page.tailCursor! })
  expect(follow.messages).toMatchObject([{ id: 'followed', content: 'follow-up' }])
  expect(follow.page.contextScanBytes).toBeGreaterThan(4096)
  expect(follow.page.contextScanBytes).toBeLessThan(256 * 1024)
  await appendFile(file, JSON.stringify({ unused: 'x'.repeat(9 * 1024 * 1024), workDir: 'a'.repeat(129 * 1024) }) +
    '\n' + JSON.stringify(entry('user', 'after-error', 'visible')) + '\n')
  await expect(service.getSessionHistoryPage(id, { limit: 1 })).rejects.toMatchObject({ code: 'SESSION_METADATA_TOO_LARGE' })
})

test('a root page still rejects oversized metadata outside its visible messages', async () => {
  const excessive = JSON.stringify({ unused: 'x'.repeat(9 * 1024 * 1024), workDir: 'a'.repeat(129 * 1024) })
  const tail = [entry('user', 'before', 'question'), entry('assistant', 'last', 'ok')]
  await writeFile(file, excessive + '\n' + tail.map(value => JSON.stringify(value)).join('\n'))
  await expect(service.getSessionHistoryPage(id, { limit: 1 })).rejects.toMatchObject({ code: 'SESSION_METADATA_TOO_LARGE' })
})

test('partial full history still resolves owners outside the returned page using the disk index', async () => {
  await writeFile(file, [
    entry('assistant', 'owner', [{ type: 'tool_use', id: 'agent', name: 'Agent', input: {} }]),
    entry('assistant', 'child', 'child response', { isSidechain: true, parentUuid: 'owner' }),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const page = await service.getSessionHistoryPage(id, { full: true, limit: 1 })
  expect(page.page.historyComplete).toBe(false)
  expect(page.page.contextScanBytes).toBeGreaterThan(0)
  expect(page.messages).toMatchObject([{ id: 'child', parentToolUseId: 'agent' }])
  const previous = await service.getSessionHistoryPage(id, { cursor: page.page.nextCursor! })
  expect(previous.messages.map(message => message.id)).toEqual(['owner'])
})

test('history pages project the notification turn as a status and keep its reply, preserve sidechain ownership, and index only appended bytes', async () => {
  const notification = '<task-notification><task-id>task</task-id><tool-use-id>agent</tool-use-id><status>completed</status></task-notification>'
  await writeFile(file, [
    entry('assistant', 'owner', [{ type: 'tool_use', id: 'agent', name: 'Agent', input: {} }]),
    entry('assistant', 'child', 'child response', { isSidechain: true, parentUuid: 'owner' }),
    entry('user', 'notice', notification),
    entry('assistant', 'reply', 'the agent finished, here is the result'),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const latest = await service.getSessionHistoryPage(id, { limit: 1 })
  expect(latest.messages).toMatchObject([{ id: 'reply' }])
  expect(latest.page.contextScanBytes).toBeGreaterThan(0)
  const noticePage = await service.getSessionHistoryPage(id, { limit: 1, cursor: latest.page.nextCursor! })
  expect(noticePage.messages).toEqual([{
    id: 'notice',
    type: 'system',
    content: { subtype: 'background_continue', notifications: [{ taskId: 'task', status: 'completed' }] },
    timestamp: '2026-01-01T00:00:00.000Z',
  }])
  const childPage = await service.getSessionHistoryPage(id, { limit: 1, cursor: noticePage.page.nextCursor! })
  expect(childPage.messages).toMatchObject([{ id: 'child', parentToolUseId: 'agent' }])
  expect(childPage.page.contextScanBytes).toBe(0)
  const suffix = JSON.stringify(entry('user', 'real-user', 'continue', { parentUuid: 'child' })) + '\n'
  await appendFile(file, suffix)
  const appended = await service.getSessionHistoryPage(id, { limit: 1 })
  expect(appended.messages).toMatchObject([{ id: 'real-user' }])
  expect(appended.messages[0]!.parentToolUseId).toBeUndefined()
  expect(appended.page.contextScanBytes).toBe(Buffer.byteLength(suffix))
})

test('recovery resolves sidechain ancestry through Agent calls without attaching ordinary root descendants', async () => {
  await writeFile(file, [
    entry('assistant', 'owner', [{ type: 'tool_use', id: 'agent', name: 'Agent', input: {} }]),
    entry('assistant', 'child', [{ type: 'tool_use', id: 'child-todo', name: 'TodoWrite', input: { todos: [{ content: 'child work', status: 'pending' }] } }], { isSidechain: true, parentUuid: 'owner' }),
    entry('assistant', 'root', [{ type: 'tool_use', id: 'root-todo', name: 'TodoWrite', input: { todos: [{ content: 'root work', status: 'pending' }] } }], { parentUuid: 'child' }),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovered = await service.getSessionHistoryRecovery(id)
  expect(recovered.messages.map(message => message.id)).toEqual(['owner', 'root'])
})


test('a multi-megabyte foreground tool output preserves complete paged messages and does not degrade recovery', async () => {
  await writeFile(file, [
    entry('assistant', 'call', [{ type: 'tool_use', id: 'bash', name: 'Bash', input: { command: 'cat large-log' } }]),
    entry('user', 'result', [{ type: 'tool_result', tool_use_id: 'bash', content: 'x'.repeat(4 * 1024 * 1024) }]),
    ...Array.from({ length: 158 }, (_, index) => entry('assistant', `reply-${index}`, 'ok')),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const latest = await service.getSessionHistoryPage(id)
  expect(latest.messages).toHaveLength(158)
  const large = await service.getSessionHistoryPage(id, { cursor: latest.page.nextCursor! })
  expect(large.messages).toHaveLength(1)
  expect(large.messages[0]).toMatchObject({ id: 'result', content: [{ type: 'tool_result', tool_use_id: 'bash', content: 'x'.repeat(4 * 1024 * 1024) }] })
  expect(large.messages[0]?.bodyTruncated).toBeUndefined()
  expect(large.page.omittedOversizedEntries).toBe(0)
  const oldest = await service.getSessionHistoryPage(id, { cursor: large.page.nextCursor! })
  expect(oldest.messages.map(message => message.id)).toEqual(['call'])
  expect(oldest.page.nextCursor).toBeNull()
  expect([...oldest.messages, ...large.messages, ...latest.messages]).toHaveLength(160)
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.status).toBe('ready')
  expect(recovery.omittedRecords).toBe(0)
  expect((await service.getSessionLaunchInfo(id))?.transcriptMessageCount).toBe(160)
})

test('activity overflow does not invalidate complete workspace evidence', async () => {
  const activity = Array.from({ length: 2050 }, (_, index) => entry('assistant', `agent-${index}`, [
    { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: { description: 'activity only', prompt: 'inspect' } },
  ]))
  await writeFile(file, [...activity,
    entry('assistant', 'write', [{ type: 'tool_use', id: 'write', name: 'Write', input: { file_path: '/tmp/file', content: 'complete workspace evidence' } }]),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.status).toBe('incomplete')
  expect(recovery.completeness?.activity).toBe(false)
  expect(recovery.completeness?.workspace).toBe(true)
  expect(recovery.messages).toHaveLength(2048)
  expect(recovery.messages.some(message => message.id === 'write')).toBe(true)
})

test('workspace evidence discarded by the shared record budget remains incomplete', async () => {
  const activity = Array.from({ length: 2050 }, (_, index) => entry('assistant', `agent-${index}`, [
    { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: {} },
  ]))
  await writeFile(file, [
    entry('assistant', 'write', [{ type: 'tool_use', id: 'write', name: 'Write', input: { file_path: '/tmp/file', content: 'must not be silently lost' } }]),
    ...activity,
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.completeness?.activity).toBe(false)
  expect(recovery.completeness?.workspace).toBe(false)
  expect(recovery.messages).toHaveLength(2048)
  expect(recovery.messages.some(message => message.id === 'write')).toBe(false)
})

test('the byte budget marks only discarded activity incomplete', async () => {
  await writeFile(file, Array.from({ length: 800 }, (_, index) => JSON.stringify(entry('assistant', `agent-${index}`, [
    { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: { description: 'x'.repeat(4096) } },
  ]))).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.completeness?.activity).toBe(false)
  expect(recovery.completeness?.workspace).toBe(true)
  expect(recovery.messages.length).toBeLessThan(800)
  expect(recovery.messages.reduce((bytes, message) => bytes + Buffer.byteLength(JSON.stringify(message)), 0)).toBeLessThanOrEqual(3 * 1024 * 1024)
})

test('workspace-only overflow does not mark activity incomplete', async () => {
  await writeFile(file, Array.from({ length: 2050 }, (_, index) => JSON.stringify(entry('assistant', `write-${index}`, [
    { type: 'tool_use', id: `write-${index}`, name: 'Write', input: { file_path: '/tmp/file', content: 'bounded' } },
  ]))).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.completeness?.workspace).toBe(false)
  expect(recovery.completeness?.activity).toBe(true)
  expect(recovery.messages).toHaveLength(2048)
})

for (const order of ['write-agent', 'agent-write'] as const) {
  for (const overflow of [false, true]) {
    test(`mixed ${order} replacement stays incomplete (overflow=${overflow})`, async () => {
      const write = { type: 'tool_use', id: 'mixed-write', name: 'Write', input: { file_path: '/tmp/file', content: 'must not disappear' } }
      const agent = { type: 'tool_use', id: 'mixed-agent', name: 'Agent', input: { description: 'inspect' } }
      const tail = overflow ? Array.from({ length: 2050 }, (_, index) => entry('assistant', `agent-${index}`, [
        { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: {} },
      ])) : []
      await writeFile(file, [
        entry('assistant', 'mixed', order === 'write-agent' ? [write, agent] : [agent, write]),
        ...tail,
      ].map(value => JSON.stringify(value)).join('\n') + '\n')
      const recovery = await service.getSessionHistoryRecovery(id)
      expect(recovery.status).toBe('incomplete')
      expect(recovery.completeness?.workspace).toBe(false)
      expect(recovery.omittedRecords).toBeGreaterThan(0)
    })
  }
}

test('activity-only discarded rows do not reset an earlier oversized workspace failure', async () => {
  await writeFile(file, [
    entry('assistant', 'large-write', [{ type: 'tool_use', id: 'large-write', name: 'Write', input: { file_path: '/tmp/file', content: 'x'.repeat(128 * 1024) } }]),
    ...Array.from({ length: 2050 }, (_, index) => entry('assistant', `agent-${index}`, [
      { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: {} },
    ])),
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  const recovery = await service.getSessionHistoryRecovery(id)
  expect(recovery.completeness?.workspace).toBe(false)
  expect(recovery.completeness?.activity).toBe(false)
})

for (const tailCount of [2045, 2046]) {
  test(`equal-ordinal workspace and background evidence is conservative at the cap (${tailCount})`, async () => {
    await writeFile(file, [
      entry('assistant', 'mixed', [
        { type: 'tool_use', id: 'write', name: 'Write', input: { file_path: '/tmp/file', content: 'retained' } },
        { type: 'tool_use', id: 'shell', name: 'Bash', input: { command: 'sleep 1', run_in_background: true } },
      ]),
      entry('user', 'result', [{ type: 'tool_result', tool_use_id: 'shell', content: 'background' }], { toolUseResult: { backgroundTaskId: 'task' } }),
      ...Array.from({ length: tailCount }, (_, index) => entry('assistant', `agent-${index}`, [
        { type: 'tool_use', id: `agent-${index}`, name: 'Agent', input: {} },
      ])),
    ].map(value => JSON.stringify(value)).join('\n') + '\n')
    const recovery = await service.getSessionHistoryRecovery(id)
    expect(recovery.completeness?.workspace).toBe(tailCount === 2045)
    expect(recovery.messages).toHaveLength(2048)
    if (tailCount === 2045) {
      expect(recovery.messages.some(message => message.id === 'mixed')).toBe(true)
      expect(recovery.messages.some(message => message.id === 'mixed:background:shell')).toBe(true)
    }
  })
}

for (const order of ['shell-write', 'write-shell'] as const) {
  test(`mixed tool results preserve lost activity across workspace overflow (${order})`, async () => {
    const shellResult = { type: 'tool_result', tool_use_id: 'shell', content: 'background' }
    const writeResult = { type: 'tool_result', tool_use_id: 'write', content: 'written' }
    await writeFile(file, [
      ...Array.from({ length: 2050 }, (_, index) => entry('assistant', `old-write-${index}`, [
        { type: 'tool_use', id: `old-write-${index}`, name: 'Write', input: { file_path: '/tmp/file', content: 'old' } },
      ])),
      entry('assistant', 'calls', [
        { type: 'tool_use', id: 'shell', name: 'Bash', input: { command: 'sleep 1', run_in_background: true } },
        { type: 'tool_use', id: 'write', name: 'Write', input: { file_path: '/tmp/file', content: 'latest' } },
      ]),
      entry('user', 'results', order === 'shell-write' ? [shellResult, writeResult] : [writeResult, shellResult], { toolUseResult: { backgroundTaskId: 'task' } }),
    ].map(value => JSON.stringify(value)).join('\n') + '\n')
    const recovery = await service.getSessionHistoryRecovery(id)
    expect(recovery.completeness?.workspace).toBe(false)
    expect(recovery.completeness?.activity).toBe(false)
    expect(recovery.messages.some(message => message.id === 'results')).toBe(true)
    expect(recovery.messages).toHaveLength(2048)
  })
}
