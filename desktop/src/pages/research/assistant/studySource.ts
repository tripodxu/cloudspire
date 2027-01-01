import { z } from 'zod/v4'
import type { UIMessage } from '@/types/chat'
import type { StudyLink } from './studyPath'

type Use = Extract<UIMessage, { type: 'tool_use' }>
type Result = Extract<UIMessage, { type: 'tool_result' }>
export type StudyLocation = NonNullable<StudyLink['locations']>[number]
export type VisibleSource = { text: string; version: string }
type Current = { key: string; text: string; tool: string; file?: string; fragment?: string }
const page = z.object({
  name: z.string().min(1).max(512), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  offset: z.int().nonnegative(), next: z.int().positive().nullable(), text: z.string().min(1),
})
const limit = 128 * 1024

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}

export function visibleText(content: unknown) {
  if (typeof content === 'string') return content.length <= limit ? content : ''
  if (!Array.isArray(content) || content.length > 256) return ''
  let size = 0
  const lines: string[] = []
  for (const item of content) {
    if (item?.type !== 'text' || typeof item.text !== 'string' || (size += item.text.length + 1) > limit) return ''
    lines.push(item.text)
  }
  return lines.join('\n')
}

// Mirror the CLI's visible read. Tool metadata, prompts, reminders and
// persisted output paths must never supply bytes missing from this turn.
function readText(raw: string) {
  const lines: string[] = []
  let start = 0
  for (const line of raw.split(/\r?\n/)) {
    const match = /^ *(\d+)[\u2192\t](.*)$/.exec(line)
    if (!match) continue
    if (!lines.length) start = Number(match[1])
    if (Number(match[1]) !== start + lines.length) return ''
    lines.push(match[2]!)
  }
  return lines.length ? lines.join('\n') : raw.includes('<system-reminder>') ? '' : raw
}

function fileKey(input: unknown) {
  const path = (input as { file_path?: unknown } | null)?.file_path
  if (typeof path !== 'string' || !path) return
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path
}

export function turnPairs(messages: readonly UIMessage[], turn: string) {
  const first = messages.findLastIndex(m => m.type === 'user_text' && !m.pending && !m.optimisticQueued)
  if (first < 0 || messages[first]?.id !== turn) return []
  const calls = new Map<string, Use>(), invalid = new Set<string>(), seen = new Set<string>()
  const ordered: { call: Use; reply: Result }[] = []
  for (let i = first + 1; i < messages.length; i++) {
    const m = messages[i]!
    if ((m.type !== 'tool_use' && m.type !== 'tool_result') || m.parentToolUseId) continue
    const id = m.toolUseId
    if (!id.trim() || id.length > 512) continue
    if (m.type === 'tool_use') {
      if (calls.has(id) || seen.has(id) || m.isPending || m.status === 'stopped') invalid.add(id)
      else calls.set(id, m)
    } else {
      const call = calls.get(id)
      if (!call || seen.has(id) || m.originalToolUseId !== call.originalToolUseId) invalid.add(id)
      else ordered.push({ call, reply: m })
      seen.add(id)
    }
    if (calls.size > 256 || seen.size > 256 || invalid.size > 256) return []
  }
  return ordered.filter(({ call }) => !invalid.has(call.toolUseId))
}

type Pages = { version: string; next: number; parts: string[] }
function connector(raw: string, tool: string, pages: Map<string, Pages>) {
  let data
  try { data = page.safeParse(JSON.parse(raw)).data } catch { /* Partial result. */ }
  if (!data) {
    pages.clear()
    return
  }
  const { name, sha256, offset, next, text } = data
  const file = JSON.stringify([tool, name])
  const prior = pages.get(file)
  pages.delete(file)
  if (offset && (!prior || prior.version !== sha256 || prior.next !== offset)) return
  const parts = offset ? prior!.parts : []
  if (offset + text.length > limit) return
  parts.push(text)
  if (next !== null) {
    if (next === offset + text.length) pages.set(file, { version: sha256, parts, next })
    return
  }
  return { text: parts.join(''), version: sha256, file }
}

// Invoked only by the evidence viewer. The anchor is scoped to a paired
// invocation and the exact visible content. Never fall back to a path, a
// similar title, array order, or a fresh read of a possibly changed file.
export async function reopenStudySource(messages: readonly UIMessage[], turn: string, location: StudyLocation) {
  const pages = new Map<string, Pages>()
  const candidates: (Current & { version?: string })[] = []
  const changed = new Set<string>()
  let remaining = 2 * 1024 * 1024
  for (const { call, reply } of turnPairs(messages, turn)) {
    const tool = call.toolName
    if (reply.isError) continue
    const file = fileKey(call.input)
    if (file && (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit')) {
      for (const prior of candidates) if (prior.file === file) changed.add(prior.key)
    }
    const output = tool === 'Bash' || tool === 'PowerShell' || tool === 'TaskOutput'
    const mcp = tool.startsWith('mcp__')
    if (location.role === 'output' ? !output : tool !== 'Read' && !mcp) continue
    const raw = visibleText(reply.content)
    if ((remaining -= raw.length) < 0) return
    const key = call.originalToolUseId || call.toolUseId
    if (mcp) {
      const result = connector(raw, tool, pages)
      if (!result) continue
      for (const prior of candidates) {
        if (prior.file === result.file && prior.version !== result.version) changed.add(prior.key)
      }
      candidates.push({ key, tool, ...result })
    } else if (output) {
      const text = tool === 'TaskOutput' ? /(?:^|\n)<output>\n([\s\S]*)\n<\/output>$/.exec(raw)?.[1] : raw
      if (text) candidates.push({ key, tool, text })
    } else {
      const text = readText(raw)
      const input = call.input as { offset?: unknown; limit?: unknown } | null
      const fragment = JSON.stringify([input?.offset ?? 1, input?.limit])
      for (const prior of candidates) {
        if (file && prior.file === file && prior.fragment === fragment && text && text !== prior.text) changed.add(prior.key)
      }
      if (text) candidates.push({ key, tool, text, file, fragment })
    }
  }
  const digest = (v: unknown) => sha256(JSON.stringify(v))
  let match: VisibleSource | undefined
  for (const { key, tool, text, version } of candidates) {
    if (changed.has(key)) continue
    const tokens = await Promise.all([digest(['research-anchor-v1', tool, key]), digest(text)])
    if ((await digest(location.rows ? [...tokens, location.rows] : tokens)).slice(0, 24) !== location.anchor) continue
    if (location.rows && location.rows.at(-1)! >= text.replace(/\r?\n$/, '').split(/\r?\n/).length) return
    const actual = await sha256(text)
    if (match || (version && actual !== version) || (location.hash && actual !== location.hash)) return
    match = { text, version: actual }
  }
  return match
}
