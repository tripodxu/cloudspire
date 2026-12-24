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

  it('batches full-history continuations without changing ordinary or media pages', async () => {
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
    expect((await read({ cursor, batch: 'large', media: 'ref' })).messages).toHaveLength(1)
    const older = await read({ cursor, batch: 'large' })
    expect(older.messages.map(m => m.id)).toEqual(['batch-8', 'batch-9', 'batch-10', 'batch-11', 'batch-12', 'batch-13', 'batch-14'])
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
