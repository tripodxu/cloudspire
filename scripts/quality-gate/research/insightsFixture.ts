import { randomUUID } from 'node:crypto'
import { mkdir, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// The four-project workload and independent golden totals are specified in
// 03-insights.md. Keep the clock fixed across runs, including the DST boundary.
export const clock = new Date('2026-03-09T19:59:59Z')
export const west = 'America/Los_Angeles'
export const east = 'Asia/Shanghai'
const lines = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'

export async function createHistory(home: string, full: boolean) {
  const count = full ? 100 : 4
  const turns = full ? 100 : 4
  const sessions = []
  let bytes = 0
  let latest = ''
  let changed = ''
  let childBytes = 0
  const projects = join(home, '.claude', 'projects')
  for (let n = 0; n < count; n++) {
    const projectPath = 'synthetic-' + n % 4
    const directory = join(projects, projectPath)
    const workDir = join(home, projectPath)
    const id = randomUUID()
    const transcriptPath = join(directory, id + '.jsonl')
    await mkdir(directory, { recursive: true })
    await mkdir(workDir, { recursive: true })
    const model = n % 3 ? 'claude-opus-4' : 'claude-sonnet-4'
    const rows = []
    let parentUuid: string | null = null
    let timestamp = ''
    for (let i = 0; i < turns; i++) {
      timestamp = new Date(clock.getTime() - n * 3_600_000 - (turns - 1 - i) * 3000).toISOString()
      const common = { cwd: workDir, sessionId: id, timestamp }
      const prompt = { ...common, uuid: randomUUID(), parentUuid, type: 'user', message: { role: 'user', content: 'Check ' + i } }
      const answer = {
        ...common, uuid: randomUUID(), parentUuid: prompt.uuid, type: 'assistant', requestId: 'r-' + n + '-' + i,
        message: { id: 'm-' + n + '-' + i, role: 'assistant', model, stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Local evidence. '.repeat(full ? 30 : 1) }],
          usage: { input_tokens: 1000 + i, output_tokens: 30, cache_read_input_tokens: 12000, cache_creation_input_tokens: 500 } },
      }
      rows.push(prompt, answer)
      parentUuid = answer.uuid
      if (!n && !i) {
        const folder = join(directory, id, 'subagents')
        await mkdir(folder, { recursive: true })
        const child = lines([
          { ...answer, isSidechain: true },
          { ...answer, isSidechain: true, agentId: 'child', uuid: randomUUID(),
            requestId: 'child-request', message: { ...answer.message, id: 'child-message' } },
        ])
        await writeFile(join(folder, 'agent-child.jsonl'), child)
        await writeFile(join(folder, 'agent-child.meta.json'), JSON.stringify({ agentType: 'Explore' }))
        childBytes = Buffer.byteLength(child)
      }
    }
    const data = lines(rows)
    if (!n) latest = data
    if (n === 1) changed = data
    bytes += Buffer.byteLength(data)
    await writeFile(transcriptPath, data)
    sessions.push({ id, projectPath, transcriptPath, workDir, createdAt: timestamp, modifiedAt: timestamp,
      title: 'Session ' + n, messageCount: rows.length })
  }

  const target = sessions[1]!.transcriptPath
  const times = await stat(target)
  // Replace a single four-digit input with the same byte length. Alternate
  // preserved mtimes to test ctime and not just the common append path.
  async function rewrite(delta: number) {
    const update = changed.replace('"input_tokens":1000', '"input_tokens":' + (1000 + delta))
    if (update.length !== changed.length) throw Error('Invalid fixed-length edit')
    await writeFile(target, update)
    if (delta % 3 === 0) await utimes(target, times.atime, times.mtime)
  }

  async function anomalies() {
    const rows = latest.trimEnd().split('\n').map(line => JSON.parse(line))
    const first = rows[1]
    const retry = { ...first, attempt: 2, uuid: randomUUID() }
    const partial = { ...first, uuid: randomUUID(), message: { ...first.message, usage: { output_tokens: 1 } } }
    const unknown = { ...first, uuid: randomUUID(), requestId: 'missing',
      message: { id: 'unknown', role: 'assistant', model: first.message.model, content: [{ type: 'text', text: 'Unknown' }] } }
    const compact = { type: 'system', subtype: 'microcompact_boundary', uuid: randomUUID(), timestamp: first.timestamp,
      microcompactMetadata: { preTokens: 140, tokensSaved: 30 } }
    await writeFile(sessions[0]!.transcriptPath, lines([...rows, first, partial, retry, unknown, compact]))
  }

  const measured = count * turns + 1
  const input = count * turns * (1000 + (turns - 1) / 2) + 1000
  const breakdown = { input, output: measured * 30, read: measured * 12000, write: measured * 500 }
  const prompt = input + breakdown.read + breakdown.write
  return {
    sessions, turns, bytes: bytes + childBytes, rewrite, anomalies,
    restore: () => writeFile(sessions[0]!.transcriptPath, latest),
    expected: { measured, tokens: prompt + breakdown.output, prompt, breakdown, requests: measured, priced: measured },
    index: {
      getMode: () => 'on' as const, isSessionScopeReady: () => true,
      listSessions: () => ({ sessions, total: sessions.length }),
    },
  }
}
