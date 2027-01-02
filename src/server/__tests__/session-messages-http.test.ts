/**
 * Route-level invariant: the HTTP surface never inlines linked subagent tool
 * messages.
 *
 * A real session merged its 44 linked subagent transcripts (527 MB of files)
 * into one 541,817,705-byte / 539,323,608-character response, past V8's
 * 536,870,888-character string limit — where Chromium silently turns the body
 * into an empty string and the app reports `Unexpected end of JSON input`.
 * The service still merges for its own consumers (rewind, teams, workspace),
 * so the only thing keeping the collapse away is the flag the two routes pass.
 * These tests fail if that flag is dropped.
 */

import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleApiRequest } from '../router.js'
import { sessionService } from '../services/sessionService.js'

const SUBAGENT_SENTINEL = 'SUBPAGENT_ONLY_SENTINEL_read_alpha'

let tmpDir: string
let previousConfig: string | undefined

async function api(method: string, pathname: string): Promise<Response> {
  const url = new URL(pathname, 'http://localhost:3456')
  return handleApiRequest(new Request(url.toString(), { method }), url)
}

async function writeJsonl(filePath: string, entries: unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(
    filePath,
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
    'utf-8',
  )
}

async function seedSessionWithSubagent(): Promise<string> {
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const projectDir = '-tmp-http-invariant'
  const agentId = 'httpinvariant1'

  await writeJsonl(path.join(tmpDir, 'projects', projectDir, `${sessionId}.jsonl`), [
    {
      type: 'file-history-snapshot',
      messageId: crypto.randomUUID(),
      snapshot: { messageId: crypto.randomUUID(), trackedFileBackups: {}, timestamp: '2026-01-01T00:00:00.000Z' },
      isSnapshotUpdate: false,
    },
    {
      parentUuid: null,
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: 'Dispatch an agent' },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:01:00.000Z',
      userType: 'external',
      cwd: '/tmp/test',
      sessionId,
    },
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'Agent:0', name: 'Agent', input: { description: 'Inspect alpha' } },
        ],
      },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:00:02.000Z',
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'Agent:0',
            content: [
              {
                type: 'text',
                text: `alpha summary\nagentId: ${agentId} (use SendMessage with to: '${agentId}' to continue this agent)`,
              },
            ],
          },
        ],
      },
      uuid: crypto.randomUUID(),
      timestamp: '2026-01-01T00:00:03.000Z',
    },
  ])

  await writeJsonl(
    path.join(tmpDir, 'projects', projectDir, sessionId, 'subagents', `agent-${agentId}.jsonl`),
    [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'Read:0', name: 'Read', input: { file_path: `/${SUBAGENT_SENTINEL}.txt` } },
          ],
        },
        uuid: crypto.randomUUID(),
        timestamp: '2026-01-01T00:00:04.000Z',
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'Read:0', content: SUBAGENT_SENTINEL },
          ],
        },
        uuid: crypto.randomUUID(),
        timestamp: '2026-01-01T00:00:05.000Z',
      },
    ],
  )

  return sessionId
}

beforeEach(async () => {
  previousConfig = process.env.CLAUDE_CONFIG_DIR
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-messages-http-'))
  process.env.CLAUDE_CONFIG_DIR = tmpDir
})

afterEach(async () => {
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfig
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('session messages HTTP surface', () => {
  it('anchors simultaneous requests at separate encoded IDs and lets both cursors resume the same snapshot', async () => {
    const id = crypto.randomUUID()
    const ids = Array.from({ length: 16 }, (_, i) => `段落 /?# +${i}`)
    await writeJsonl(path.join(tmpDir, 'projects', '-tmp-http-invariant', `${id}.jsonl`),
      ids.map(uuid => ({ uuid, type: 'user', message: { role: 'user', content: uuid }, sessionId: id })))
    const url = `/api/sessions/${id}/messages?mode=page&media=ref&`
    const fetch = async (query: string) => {
      const response = await api('GET', url + query)
      expect(response.status).toBe(200)
      const { messages, page } = await response.json() as {
        messages: { id: string }[]
        page: { previousCursor: string; nextCursor: string; sourceVersion: string; anchorScanBytes?: number }
      }
      return { ids: messages.map(message => message.id), page }
    }
    const [middle, first] = await Promise.all([7, 0].map(i =>
      fetch('limit=6&aroundMessageId=' + encodeURIComponent(ids[i]!))))
    expect(middle!.ids).toEqual(ids.slice(5, 11))
    expect(first!.ids).toEqual(ids.slice(0, 6))
    expect(middle!.page.anchorScanBytes).toBeGreaterThan(0)
    const older = await fetch('cursor=' + encodeURIComponent(middle!.page.nextCursor))
    const newer = await fetch('cursor=' + encodeURIComponent(middle!.page.previousCursor))
    expect([...older.ids, ...middle!.ids, ...newer.ids]).toEqual(ids)
    expect(older.page.sourceVersion).toBe(newer.page.sourceVersion)
    expect(newer.page.anchorScanBytes).toBeUndefined()
  })

  it('rejects ambiguous anchors and never resolves a linked child transcript or nested tool ID', async () => {
    const id = await seedSessionWithSubagent()
    const url = `/api/sessions/${id}/messages?aroundMessageId=`
    for (const query of ['', '%20', 'x&mode=full', 'x&cursor=', 'x&cursor=bogus', 'x&aroundMessageId=y']) {
      expect((await api('GET', url + query)).status).toBe(400)
    }
    const childPath = path.join(tmpDir, 'projects', '-tmp-http-invariant', id, 'subagents', 'agent-httpinvariant1.jsonl')
    const child = JSON.parse((await fs.readFile(childPath, 'utf8')).split('\n')[0]!) as { uuid: string }
    for (const target of [child.uuid, 'Agent:0', 'Read:0', 'missing']) {
      const response = await api('GET', url + encodeURIComponent(target))
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: 'MESSAGE_NOT_FOUND' })
    }
  })

  it('sends the exact JSON checked against the page budget without serializing each HTTP waiter again', async () => {
    const id = await seedSessionWithSubagent()
    const url = '/api/sessions/' + id + '/messages?mode=page'
    const payload = { id: 'one', content: '中文 🧪 \r\n \\" \u0000 \ud800' }
    let encodes = 0
    const project = spyOn(sessionService as unknown as { entriesToMessages: () => unknown[] }, 'entriesToMessages')
      .mockImplementation(() => [{ toJSON: () => { encodes++; return payload } }])
    try {
      const responses = await Promise.all(Array.from({ length: 4 }, () => api('GET', url)))
      const bodies = await Promise.all(responses.map(response => response.text()))
      expect(encodes).toBe(project.mock.calls.length)
      expect(new Set(bodies).size).toBe(1)
      const page = JSON.parse(bodies[0]!)
      expect(page.messages).toEqual([payload])
      expect(Object.keys(page).sort()).toEqual(['messages', 'page', 'taskNotifications'])
      expect(bodies[0]).toBe(await Response.json(page).text())
      expect(responses[0]!.headers.get('content-type')).toBe(Response.json(page).headers.get('content-type'))
      expect(responses.every(r => r.status === 200)).toBe(true)
    } finally { project.mockRestore() }
  })

  it('checks the projected UTF-8 byte budget even when the message string fits by character count', async () => {
    const id = await seedSessionWithSubagent()
    const project = spyOn(sessionService as unknown as { entriesToMessages: () => unknown[] }, 'entriesToMessages')
      .mockImplementation(() => [{ id: 'expanded', content: '汉'.repeat(6 * 1024 * 1024) }])
    try {
      const result = await api('GET', '/api/sessions/' + id + '/messages?mode=page')
      expect(result.status).toBe(413)
      expect(await result.json()).toMatchObject({ error: 'HISTORY_PAGE_TOO_LARGE' })
    } finally { project.mockRestore() }
  })

  it('keeps a transcript readable when checkpoint previews exceed their budget (#1373)', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(8 * 1024)
    const count = 2700
    // Unlike tool output, checkpoints retain every other record while parsing.
    await fs.appendFile(filePath, Array.from({ length: 400 }, () => JSON.stringify({
      type: 'progress', padding: content,
    })).join('\n') + '\n')
    await fs.appendFile(filePath, Array.from({ length: count }, (_, n) => JSON.stringify({
      type: 'assistant', uuid: `issue-1373-${n}`, timestamp: '2026-01-02T00:00:00Z',
      message: { role: 'assistant', content },
    })).join('\n') + '\n')
    expect((await fs.stat(filePath)).size).toBeGreaterThan(24 * 1024 * 1024)

    const checkpoint = await api('GET', `/api/sessions/${sessionId}/turn-checkpoints`)
    expect(checkpoint.status).toBe(413)
    expect((await checkpoint.json() as { error: string }).error).toBe('HISTORY_CHECKPOINT_PREVIEW_LIMIT')

    for (const suffix of ['', '/messages', '/messages?mode=full']) {
      const response = await api('GET', `/api/sessions/${sessionId}${suffix}`)
      expect(response.status).toBe(200)
      const body = await response.json() as {
        messages: Array<{ id: string; content: unknown }>
        page: { historyComplete: boolean; hasMore: boolean }
      }
      expect(body.messages.at(-1)?.id).toBe(`issue-1373-${count - 1}`)
      if (suffix.endsWith('mode=full')) {
        expect(body.messages.filter(message => message.id.startsWith('issue-1373-'))).toHaveLength(count)
        expect(body.page.historyComplete).toBe(true)
      } else {
        expect(body.page.hasMore).toBe(true)
      }
    }
  })

  it('bounds both public history endpoints and returns a continuation without canonical hydration', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(256 * 1024)
    for (let n = 0; n < 20; n++) await fs.appendFile(filePath, JSON.stringify({ type: 'assistant', uuid: `large-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content } }) + '\n')
    const full = spyOn(sessionService, 'getSession').mockImplementation(() => { throw new Error('canonical hydration is forbidden on UI routes') })
    try {
      for (const suffix of ['/messages', '']) {
        const response = await api('GET', `/api/sessions/${sessionId}${suffix}`)
        expect(response.status).toBe(200)
        const raw = await response.text()
        expect(Buffer.byteLength(raw)).toBeLessThan(2 * 1024 * 1024)
        const body = JSON.parse(raw)
        expect(body.page.hasMore).toBe(true)
        expect(body.page.nextCursor).toBeString()
        expect(body.messages.at(-1).id).toBe('large-19')
      }
      expect(full).not.toHaveBeenCalled()
    } finally { full.mockRestore() }
  })

  it('batches explicit continuations with or without media refs while retaining page and limit bounds', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(256 * 1024)
    const rows = Array.from({ length: 16 }, (_, n) => JSON.stringify({
      type: 'assistant', uuid: `batch-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content },
    }))
    await fs.appendFile(filePath, rows.join('\n') + '\n')
    const read = async (params: Record<string, string>) => {
      const response = await api('GET', `/api/sessions/${sessionId}/messages?${new URLSearchParams(params)}`)
      expect(response.status).toBe(200)
      return await response.json() as { messages: { id: string }[]; page: { nextCursor: string } }
    }
    const { page: { nextCursor: cursor } } = await read({ batch: 'large' })
    expect((await read({ cursor })).messages.map(m => m.id)).toEqual(['batch-14'])
    expect((await read({ batch: 'large', media: 'ref' })).messages.map(m => m.id)).toEqual(['batch-15'])
    expect((await read({ cursor, media: 'ref' })).messages.map(m => m.id)).toEqual(['batch-14'])
    const older = await read({ cursor, batch: 'large' })
    expect(older.messages.map(m => m.id)).toEqual(['batch-8', 'batch-9', 'batch-10', 'batch-11', 'batch-12', 'batch-13', 'batch-14'])
    const referenced = await read({ cursor, batch: 'large', media: 'ref' })
    expect(referenced.messages.map(m => m.id)).toEqual(older.messages.map(m => m.id))
    const limited = await read({ cursor: referenced.page.nextCursor, batch: 'large', media: 'ref', limit: '2' })
    expect(limited.messages.map(m => m.id)).toEqual(['batch-6', 'batch-7'])
    const next = await read({ cursor: older.page.nextCursor, batch: 'large' })
    expect(next.messages.at(-1)?.id).toBe('batch-7')
  })

  it('rejects oversized automatic checkpoint previews before canonical history loading', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    // Sparse and newline-free: reading it would build one 256 MiB line.
    await fs.truncate(filePath, 256 * 1024 * 1024 + 1)
    const hydrate = spyOn(sessionService as unknown as { entriesToMessages: () => unknown }, 'entriesToMessages')
      .mockImplementation(() => { throw new Error('full history must not be hydrated') })
    try {
      const response = await api('GET', `/api/sessions/${sessionId}/turn-checkpoints`)
      expect(response.status).toBe(413)
      expect((await response.json() as { error: string }).error).toBe('HISTORY_CHECKPOINT_PREVIEW_LIMIT')
      expect(hydrate).not.toHaveBeenCalled()
    } finally { hydrate.mockRestore() }
  })

  it('returns the whole bounded transcript in one response for mode=full', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const content = 'x'.repeat(16 * 1024)
    for (let n = 0; n < 60; n++) await fs.appendFile(filePath, JSON.stringify({ type: 'assistant', uuid: `full-${n}`, timestamp: '2026-01-02T00:00:00Z', message: { role: 'assistant', content } }) + '\n')
    const response = await api('GET', `/api/sessions/${sessionId}/messages?mode=full`)
    expect(response.status).toBe(200)
    const body = await response.json() as { messages: Array<{ id?: string }>; page: { historyComplete: boolean; nextCursor: string | null } }
    // Every appended record arrives without a cursor walk, oldest first.
    const ids = body.messages.map(message => message.id ?? '').filter(id => id.startsWith('full-'))
    expect(ids).toEqual(Array.from({ length: 60 }, (_, n) => `full-${n}`))
    expect(body.page.historyComplete).toBe(true)
    expect(body.page.nextCursor).toBeNull()
  })

  it('adds only a tail cursor to the paged response, and nothing to mode=full', async () => {
    const sessionId = await seedSessionWithSubagent()
    const paged = await (await api('GET', `/api/sessions/${sessionId}/messages`)).json() as { page: Record<string, unknown> }
    expect(Object.keys(paged).sort()).toEqual(['messages', 'page', 'taskNotifications'])
    expect(Object.keys(paged.page).sort()).toEqual([
      'contextScanBytes', 'hasMore', 'historyComplete', 'nextCursor', 'omittedOversizedEntries',
      'previousCursor', 'scannedBytes', 'sourceVersion', 'tailComplete', 'tailCursor',
    ])
    const full = await (await api('GET', `/api/sessions/${sessionId}/messages?mode=full`)).json() as { page: Record<string, unknown> }
    expect(full.page.tailCursor).toBeUndefined()
    expect(full.page.tailComplete).toBeUndefined()
  })

  for (const hidden of [{ isMeta: true }, { isSidechain: true }]) {
    it(`filters ${Object.keys(hidden)[0]} in page, follow and direct expansion when flags follow a huge string`, async () => {
      const id = await seedSessionWithSubagent()
      const file = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${id}.jsonl`)
      const url = `/api/sessions/${id}/messages`
      const first = await (await api('GET', url + '?media=ref')).json() as { page: { tailCursor: string } }
      const start = (await fs.stat(file)).size
      const line = JSON.stringify({ type: 'user', message: { role: 'user', content: 'INTERNAL' + 'm'.repeat(9 * 1024 * 1024) }, uuid: 'internal', ...hidden })
      await fs.appendFile(file, line + '\n')
      for (const query of ['?mode=page', '?media=ref&cursor=' + encodeURIComponent(first.page.tailCursor)]) {
        const response = await api('GET', url + query)
        expect(response.status).toBe(200)
        const body = await response.json() as { page: { oversizedRecords?: unknown[] } }
        expect(body.page.oversizedRecords ?? []).toEqual([])
      }
      expect((await api('GET', url + '?aroundMessageId=internal')).status).toBe(404)
      expect((await api('GET', url + `/oversized?start=${start}&end=${start + line.length}`)).status).toBe(404)
    })
  }

  it('separates tool summaries, previews and chunks independently of duplicate output key order', async () => {
    const id = await seedSessionWithSubagent()
    const file = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${id}.jsonl`)
    const url = `/api/sessions/${id}/messages`
    const payload = 'A'.repeat(9 * 1024 * 1024) + 'END'
    const message = { role: 'user', content: [
      { type: 'tool_result', content: [{ type: 'text', text: 'FIRST' }, { type: 'text', text: payload }], tool_use_id: 'one' },
      { type: 'tool_result', tool_use_id: 'two', content: 'SECOND' },
    ] }
    await fs.appendFile(file, JSON.stringify({ type: 'user', toolUseResult: { stdout: 'MIRROR' }, message, uuid: 'huge' }) + '\r\n')
    type Summary = { toolUseId: string; headPreview: string; tailPreview: string; initialCursor: string }
    const body = await (await api('GET', url + '?mode=page')).json() as { page: { oversizedRecords: Summary[] } }
    const records = body.page.oversizedRecords
    expect(records.map(record => record.toolUseId)).toEqual(['one', 'two'])
    const anchored = await api('GET', url + '?aroundMessageId=huge')
    expect(anchored.status).toBe(200)
    expect(await anchored.json()).toMatchObject({ page: { oversizedRecords: records } })
    expect(records[0]!.headPreview.startsWith('FIRSTA')).toBe(true)
    expect(records[0]!.tailPreview.endsWith('END')).toBe(true)
    expect(records[1]!.headPreview).toBe('SECOND')
    const altered = JSON.parse(Buffer.from(records[1]!.initialCursor, 'base64url').toString('utf8'))
    altered.group = 0
    const invalid = Buffer.from(JSON.stringify(altered)).toString('base64url')
    expect((await api('GET', url + '/oversized?cursor=' + invalid)).status).toBe(400)
    await fs.appendFile(file, '{}\n')
    for (const record of records) {
      let cursor: string | null = record.initialCursor
      let text = ''
      do {
        const response = await api('GET', url + '/oversized?length=1048576&cursor=' + encodeURIComponent(cursor))
        expect(response.status).toBe(200)
        const part = await response.json() as { toolUseId: string; chunk: string; nextCursor: string | null }
        expect(part.toolUseId).toBe(record.toolUseId)
        text += part.chunk
        cursor = part.nextCursor
      } while (cursor)
      expect(text === (record.toolUseId === 'one' ? 'FIRST' + payload : 'SECOND')).toBe(true)
    }
  })

  it('keeps ordinary messages readable after an incomplete oversized line without exposing it', async () => {
    const id = await seedSessionWithSubagent()
    const file = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${id}.jsonl`)
    const following = { type: 'assistant', uuid: 'after-corrupt', message: { role: 'assistant', content: 'Still visible' } }
    await fs.appendFile(file, '{"message":{"content":"' + 'x'.repeat(9 * 1024 * 1024) + '\n' + JSON.stringify(following) + '\n')
    const response = await api('GET', `/api/sessions/${id}/messages?mode=page`)
    expect(response.status).toBe(200)
    const body = await response.json() as {
      page: { oversizedRecords?: unknown[]; omittedOversizedEntries: number }
      messages: Array<{ id: string }>
    }
    expect(body.page.oversizedRecords).toBeUndefined()
    expect(body.page.omittedOversizedEntries).toBe(1)
    expect(body.messages.at(-1)?.id).toBe('after-corrupt')
  })

  it('a reconnecting client downloads only what was appended since its tail cursor', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    const first = await (await api('GET', `/api/sessions/${sessionId}/messages?media=ref`)).json() as {
      messages: Array<{ id: string }>
      page: { tailCursor: string }
    }
    expect(first.messages.length).toBeGreaterThan(0)
    await fs.appendFile(filePath, [
      { type: 'user', uuid: 'follow-user', timestamp: '2026-01-03T00:00:00Z', message: { role: 'user', content: 'next question' } },
      { type: 'assistant', uuid: 'follow-answer', timestamp: '2026-01-03T00:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text: 'next answer' }] } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const response = await api('GET', `/api/sessions/${sessionId}/messages?media=ref&cursor=${encodeURIComponent(first.page.tailCursor)}`)
    expect(response.status).toBe(200)
    const delta = await response.json() as { messages: Array<{ id: string }>; page: { tailCursor: string; tailComplete: boolean } }
    expect(delta.messages.map(message => message.id)).toEqual(['follow-user', 'follow-answer'])
    expect(delta.page.tailComplete).toBe(true)
    const idle = await (await api('GET', `/api/sessions/${sessionId}/messages?media=ref&cursor=${encodeURIComponent(delta.page.tailCursor)}`)).json() as { messages: unknown[] }
    expect(idle.messages).toEqual([])
  })

  it('rejects an unknown history mode', async () => {
    const sessionId = await seedSessionWithSubagent()
    const response = await api('GET', `/api/sessions/${sessionId}/messages?mode=sideways`)
    expect(response.status).toBe(400)
  })

  it('returns messages and task notifications without a second transcript scan', async () => {
    const sessionId = await seedSessionWithSubagent()
    await fs.appendFile(path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`),
      JSON.stringify({
        type: 'cloudspire-task-notification',
        taskNotification: { taskId: 'task-1', toolUseId: 'Agent:0', status: 'completed', summary: 'Done' },
        timestamp: '2026-01-01T00:02:00.000Z',
      }) + '\n')
    const separateNotifications = spyOn(sessionService, 'getSessionTaskNotifications')
    try {
      const response = await api('GET', `/api/sessions/${sessionId}/messages`)
      expect(response.status).toBe(200)
      const body = await response.json() as { messages: unknown[]; taskNotifications: unknown[] }
      expect(body.messages.length).toBeGreaterThan(0)
      expect(body.taskNotifications).toEqual([{
        taskId: 'task-1', toolUseId: 'Agent:0', status: 'completed', summary: 'Done',
        timestamp: '2026-01-01T00:02:00.000Z',
      }])
      expect(separateNotifications).not.toHaveBeenCalled()
    } finally {
      separateNotifications.mockRestore()
    }
  })

  it('never inlines linked subagent tool messages in /messages', async () => {
    const sessionId = await seedSessionWithSubagent()

    const response = await api('GET', `/api/sessions/${sessionId}/messages`)
    expect(response.status).toBe(200)

    const body = await response.json() as {
      messages: Array<{ parentToolUseId?: string }>
    }
    // The root Agent call is still there — only its child tool stream moved to
    // `/subagents/by-tool`. (Sidechain entries written into the root file
    // itself are not covered by this flag; they are part of root-size, not the
    // link-and-merge path this guards.)
    expect(body.messages.length).toBeGreaterThan(0)
    expect(JSON.stringify(body)).not.toContain(SUBAGENT_SENTINEL)
    expect(body.messages.some((message) => message.parentToolUseId === 'Agent:0')).toBe(false)
  })

  it('never inlines linked subagent tool messages in the session detail', async () => {
    const sessionId = await seedSessionWithSubagent()

    const response = await api('GET', `/api/sessions/${sessionId}`)
    expect(response.status).toBe(200)

    const body = await response.json() as {
      messages: Array<{ parentToolUseId?: string }>
    }
    expect(body.messages.length).toBeGreaterThan(0)
    expect(JSON.stringify(body)).not.toContain(SUBAGENT_SENTINEL)
    expect(body.messages.some((message) => message.parentToolUseId === 'Agent:0')).toBe(false)
  })

  it('honors the limit query parameter on paged history and rejects invalid limits', async () => {
    const sessionId = await seedSessionWithSubagent()
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)
    for (let i = 0; i < 5; i++) {
      await fs.appendFile(
        filePath,
        JSON.stringify({
          type: 'assistant',
          uuid: `limit-msg-${i}`,
          timestamp: `2026-01-03T00:00:0${i}Z`,
          message: { role: 'assistant', content: `reply ${i}` },
        }) + '\n',
      )
    }

    const limited = await api('GET', `/api/sessions/${sessionId}/messages?mode=page&limit=2`)
    expect(limited.status).toBe(200)
    const limitedBody = await limited.json() as { messages: Array<{ id: string }>; page: { hasMore: boolean } }
    expect(limitedBody.messages.map((m) => m.id)).toEqual(['limit-msg-3', 'limit-msg-4'])
    expect(limitedBody.page.hasMore).toBe(true)

    expect((await api('GET', `/api/sessions/${sessionId}/messages?mode=page&limit=0`)).status).toBe(400)
    expect((await api('GET', `/api/sessions/${sessionId}/messages?mode=page&limit=abc`)).status).toBe(400)
  })

  it('surfaces oversized record summaries and streams exact UTF-8 chunks with session isolation', async () => {
    const { createHash } = await import('node:crypto')
    const sessionId = await seedSessionWithSubagent()
    const otherSessionId = 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee'
    await writeJsonl(path.join(tmpDir, 'projects', '-tmp-http-invariant', `${otherSessionId}.jsonl`), [
      {
        type: 'user',
        uuid: 'other-session-msg',
        timestamp: '2026-01-04T00:00:00.000Z',
        message: { role: 'user', content: 'other session only' },
      },
    ])
    const filePath = path.join(tmpDir, 'projects', '-tmp-http-invariant', `${sessionId}.jsonl`)

    // Build an >18 MiB tool_result record (exceeds both 8 MiB semantic cap and 16 MiB page scan cap)
    // with CJK, 4-byte emoji, JSON escapes, and a 256 KiB single line.
    const prefix = 'OVERSIZED_START|中文摘要🙂\t\\"escaped\\"\n'
    const longLine = `${'L'.repeat(256 * 1024)}\n`
    const chunkUnit = '0123456789abcdef🙂中文\n'.repeat(256)
    const targetBytes = 18 * 1024 * 1024
    const filler = chunkUnit.repeat(Math.ceil(targetBytes / Buffer.byteLength(chunkUnit)))
    const suffix = '|OVERSIZED_END'
    const payload = `${prefix}${longLine}${filler}${suffix}`
    const expectedSha = createHash('sha256').update(payload).digest('hex')

    await fs.appendFile(
      filePath,
      JSON.stringify({
        type: 'user',
        uuid: 'oversized-tool-result',
        timestamp: '2026-01-04T00:00:00.000Z',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-oversized-18m', content: [{ type: 'text', text: payload }] }],
        },
      }) + '\n' +
      JSON.stringify({
        type: 'assistant',
        uuid: 'after-oversized',
        timestamp: '2026-01-04T00:00:01.000Z',
        message: { role: 'assistant', content: 'after oversized ok' },
      }) + '\n',
    )

    // Walk paged history backward until we discover the oversized record locator.
    let cursor: string | null = null
    const summaries: Array<{
      byteStart: number
      byteEnd: number
      lineBytes: number
      uuid?: string
      toolUseId?: string
      headPreview: string
      tailPreview: string
    }> = []
    let sourceVersion = ''
    for (let pages = 0; pages < 12; pages++) {
      const qs = new URLSearchParams({ mode: 'page' })
      if (cursor) qs.set('cursor', cursor)
      const res = await api('GET', `/api/sessions/${sessionId}/messages?${qs}`)
      expect(res.status).toBe(200)
      const body = await res.json() as {
        page: { nextCursor: string | null; sourceVersion: string; oversizedRecords?: typeof summaries }
      }
      sourceVersion = body.page.sourceVersion
      if (body.page.oversizedRecords?.length) summaries.push(...body.page.oversizedRecords)
      cursor = body.page.nextCursor
      if (!cursor) break
    }

    expect(summaries).toHaveLength(1)
    const locator = summaries[0]!
    expect(locator.uuid).toBe('oversized-tool-result')
    expect(locator.toolUseId).toBe('tool-oversized-18m')
    expect(locator.headPreview).toContain('OVERSIZED_START|中文摘要🙂')
    expect(locator.tailPreview).toContain('|OVERSIZED_END')
    expect(locator.headPreview).not.toContain('\uFFFD')
    expect(locator.tailPreview).not.toContain('\uFFFD')

    // Cross-session isolation must reject reading sessionId's locator from otherSessionId.
    const crossSession = await api(
      'GET',
      `/api/sessions/${otherSessionId}/messages/oversized?start=${locator.byteStart}&end=${locator.byteEnd}&length=4096`,
    )
    expect(crossSession.status).toBe(404)

    // Stream the entire >18 MiB payload in bounded 1 MiB chunks using nextCursor and verify exact SHA-256.
    const hasher = createHash('sha256')
    let totalBytes = 0
    let chunkCursor: string | null = null
    let chunkCount = 0
    let sawReplacement = false
    while (true) {
      const qs = chunkCursor
        ? new URLSearchParams({ cursor: chunkCursor, length: String(1024 * 1024) })
        : new URLSearchParams({
            start: String(locator.byteStart),
            end: String(locator.byteEnd),
            offset: '0',
            length: String(1024 * 1024),
            sourceVersion,
          })
      const chunkRes = await api('GET', `/api/sessions/${sessionId}/messages/oversized?${qs}`)
      expect(chunkRes.status).toBe(200)
      const body = await chunkRes.json() as {
        chunk: string
        chunkBytes: number
        hasMore: boolean
        nextCursor: string | null
      }
      if (body.chunk.includes('\uFFFD')) sawReplacement = true
      expect(Buffer.byteLength(body.chunk)).toBe(body.chunkBytes)
      expect(body.chunkBytes).toBeLessThanOrEqual(1024 * 1024)
      hasher.update(body.chunk)
      totalBytes += body.chunkBytes
      chunkCount++
      if (!body.hasMore) {
        expect(body.nextCursor).toBeNull()
        break
      }
      expect(body.nextCursor).toBeTruthy()
      chunkCursor = body.nextCursor
      expect(chunkCount).toBeLessThan(40)
    }

    expect(sawReplacement).toBe(false)
    expect(totalBytes).toBe(Buffer.byteLength(payload))
    expect(hasher.digest('hex')).toBe(expectedSha)
  }, 30_000)
})
