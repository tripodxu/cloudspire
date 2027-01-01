import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { partialReportTitles } from '../../../src/tools/ResearchStudyTool/reportNotes'
import { createSandboxedTestEnvironment } from '../../pr/test-environment'
import { createStudyTools, digest, type StudySource } from './studySessionTools'

// The SDK drops sourceToolAssistantUUID. Recover that edge only from one
// unambiguous main-session call and one result with the exact same tool id.
// The review engine will recompute every referenced receipt from the original
// UUIDs. A rendered answer, stream delta or model-supplied id is never a result.
export function deadlineRows(home: string, raw: string, prompt: string, promptId: string,
  sources: StudySource[], tools: unknown[]) {
  const rows: object[] = []
  const ids = new Set<string>()
  const calls = new Map<string, { uuid: string, name: string, input: { name?: string, offset?: number } }>()
  const paired = new Set<string>()
  const receipts = tools.slice()
  // list() and input reads project only the approved in-memory snapshots.
  // No model-supplied path may reach an output read or a write operation.
  const originals = createStudyTools(sources, join(home, 'generated'))
  let session: string | undefined
  let read = false
  for (const line of raw.trim().split('\n')) {
    if (!line.trim()) continue
    const frame = JSON.parse(line)
    if (frame.type === 'system' && frame.subtype === 'init' && !session) {
      session = frame.session_id
      continue
    }
    const { type, uuid, message } = frame
    if (typeof session !== 'string' || !session || frame.session_id !== session || frame.parent_tool_use_id !== null) return
    if (type === 'stream_event') {
      if (!['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop',
        'message_delta', 'message_stop'].includes(frame.event?.type)) return
      continue
    }
    if (frame.error || frame.isSynthetic || typeof uuid !== 'string' || !uuid || ids.has(uuid) ||
        (type !== 'user' && type !== 'assistant') || message?.role !== type) return
    ids.add(uuid)
    if (!rows.length) {
      if (type !== 'user' || frame.isReplay !== true || uuid !== promptId || message.content !== prompt) return
      rows.push({ type, uuid, message })
      continue
    }
    if (frame.isReplay || !Array.isArray(message.content)) return
    if (type === 'assistant') {
      if (message.model === '<synthetic>') return
      const content = []
      for (const block of message.content) {
        if (['text', 'thinking', 'redacted_thinking'].includes(block.type)) continue
        const { id, name, input } = block
        if (block.type !== 'tool_use' || typeof id !== 'string' || !id || calls.has(id) ||
            !input || typeof input !== 'object' || Array.isArray(input) ||
            !(name === 'ResearchStudy' ? ['plan', 'inspect', 'review'].includes(input.action)
              : name === 'mcp__study__list' || name === 'mcp__study__read')) return
        calls.set(id, { uuid, name, input })
        content.push(block)
      }
      if (content.length) rows.push({ type, uuid, message: { role: type, content } })
      continue
    }
    const [block] = message.content
    const id = block?.tool_use_id
    const call = calls.get(id)
    if (!call || paired.has(id) || message.content.length !== 1 || block.type !== 'tool_result' || block.is_error) return
    paired.add(id)
    if (call.name === 'ResearchStudy') {
      if (typeof block.content !== 'string' || !frame.tool_use_result ||
          !isDeepStrictEqual(frame.tool_use_result, JSON.parse(block.content))) return
    } else {
      const { name, offset = 0 } = call.input
      const tool = call.name === 'mcp__study__list' ? 'list' : 'read'
      if (tool === 'read' && (typeof name !== 'string' || !name.startsWith('input/'))) return
      const result = tool === 'list' ? originals.list() : originals.read(name!, offset)
      const text = JSON.stringify(result)
      if (!Array.isArray(block.content) || block.content.length !== 1 ||
          block.content[0]?.type !== 'text' || block.content[0].text !== text) return
      const expected = { tool, status: 'ok', digest: digest(text), ...(!Array.isArray(result) && {
        result: { kind: result.kind, name, sha256: result.sha256, offset, next: result.next },
      }) }
      const match = receipts.findIndex(row => isDeepStrictEqual(row, expected))
      if (match === -1) return
      receipts.splice(match, 1)
      if (tool === 'read') read = true
    }
    rows.push({ type, uuid, message, sourceToolAssistantUUID: call.uuid, toolUseResult: frame.tool_use_result })
  }
  if (read && !receipts.length && paired.size === calls.size) return rows
}

// The verifier imports CLI dependencies. Keep those imports away from the
// caller's home and provider settings, even after the live gateway has closed.
export function deadlineReport(home: string, raw: string, prompt: string, promptId: string,
  sources: StudySource[], tools: unknown[]) {
  try {
    const rows = deadlineRows(home, raw, prompt, promptId, sources, tools)
    if (!rows) return
    const cwd = join(home, 'verification')
    const env = createSandboxedTestEnvironment(cwd, {
      CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_MANAGED_SETTINGS_PATH: join(cwd, 'managed'),
      BUN_CONFIG_AUTO_INSTALL: 'disable', BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(cwd, 'transpiler'),
    })
    // The provider and CLI are already closed. This independent limit includes
    // a fresh Bun module cache and the full review imports on a cold host.
    const result = Bun.spawnSync({
      cmd: [process.execPath, '--no-env-file', '--no-install', import.meta.path],
      cwd, env, stdin: new TextEncoder().encode(JSON.stringify(rows)), stdout: 'pipe', stderr: 'ignore', timeout: 10_000,
    })
    if (!result.success) return
    const report = JSON.parse(result.stdout.toString())
    if (typeof report === 'string' && report.length <= 32768 &&
        Object.values(partialReportTitles).some(title => report.startsWith('**' + title + '**\n\n'))) return report
  } catch {
    // A corrupt or unavailable transcript must not obscure the timeout.
  }
}

if (import.meta.main) {
  const { interruptedStudyReport } = await import('../../../src/tools/ResearchStudyTool/reviewBrief')
  const rows = await Bun.stdin.json()
  process.stdout.write(JSON.stringify(interruptedStudyReport(rows) ?? null))
}
