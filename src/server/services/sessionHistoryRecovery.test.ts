import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, mkdir, writeFile, appendFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionService } from './sessionService.js'
import { HISTORY_SCAN_BYTES, HISTORY_SEMANTIC_RECORD_BYTES } from './boundedSessionHistory.js'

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
