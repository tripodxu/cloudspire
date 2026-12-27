import { createHash } from 'node:crypto'
import { TASK_NOTIFICATION_TAG, TEAMMATE_MESSAGE_TAG, TERMINAL_OUTPUT_TAGS } from '../../../constants/xml.js'
import type { Attachment } from '../../../utils/attachments.js'
import { getCommandMetadataDisplayText, shouldHideCommandMetadataContent } from '../../../utils/commandMetadata.js'
import { NO_RESPONSE_REQUESTED } from '../../../utils/messages.js'
import { escapeRegExp } from '../../../utils/stringUtils.js'
import { PERSISTED_OUTPUT_CLOSING_TAG, PERSISTED_OUTPUT_TAG } from '../../../utils/toolResultStorage.js'
import { isTeamLeadNotice } from '../../../utils/swarm/teamLeadNotice.js'
import { isShutdownTeamPrompt } from '../../../utils/swarm/teamShutdownPrompt.js'
import {
  MAX_EVIDENCE_CHARS, MAX_RESEARCH_UNIT_CHARS, researchIdSchema,
  type EvidenceRef, type ResearchPage, type ResearchQuery, type ResearchUnit, type ResearchUnitKey,
} from '../../../shared/research.js'
import { createEvidenceRef } from '../evidence.js'
import { amendments, assignmentKeys, type Amendment } from './amendments.js'

// Keep only public text blocks. Thinking, tool inputs, media and internal
// attachments must never become retrievable by a search for surrounding text.
export type HistoryRow = {
  uuid: string
  requestId?: string
  type: string
  subtype?: string
  message?: { content: unknown }
  parentUuid?: string | null
  sourceToolAssistantUUID?: string
  toolUseResult?: unknown
  isMeta?: boolean
  isSynthetic?: boolean
  origin?: { kind?: string }
  attachment?: Attachment
  isCompactSummary?: boolean
  isApiErrorMessage?: boolean
  isSidechain?: boolean
  agentId?: string
  gitBranch?: string
  sessionId?: string
}

type Part = {
  type: string
  text?: string
  id?: string
  name?: string
  tool_use_id?: string
  content?: unknown
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function parts(row: HistoryRow): Part[] {
  const content = row.message?.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (!Array.isArray(content)) return []
  return content.map(item => item && typeof item === 'object' && typeof item.type === 'string'
    ? item as Part : { type: 'unknown' })
}

const internalTags = [TASK_NOTIFICATION_TAG, TEAMMATE_MESSAGE_TAG, ...TERMINAL_OUTPUT_TAGS].map(tag => '<' + tag + '>')

// Desktop notifications can be persisted as normal user messages. Follow
// the transcript and LocalIndex visibility rules. A formatted /command or
// Skill(name) label is not a verbatim citation of the underlying XML.
function internalText(row: HistoryRow) {
  const content = row.message?.content
  const blocks = parts(row)
  if (blocks.some(b => b.type === 'text' && typeof b.text !== 'string')) return true
  if (row.type === 'assistant') {
    return blocks.length > 0 && blocks.every(b => b.type === 'text' && b.text?.trim() === NO_RESPONSE_REQUESTED)
  }
  if (row.type !== 'user') return false
  if (isTeamLeadNotice(content) || isShutdownTeamPrompt(content)) return true
  if (!blocks.some(b => b.type === 'text' && b.text?.includes('<'))) return false
  return shouldHideCommandMetadataContent(content) || getCommandMetadataDisplayText(content) !== null ||
    blocks.some(b => b.type === 'text' && internalTags.some(tag => b.text?.includes(tag)))
}

export function isPrompt(row: HistoryRow) {
  return row.type === 'user' && !row.isMeta && !row.isSynthetic && (!row.origin || row.origin.kind === 'human') && !row.isCompactSummary &&
    !parts(row).some(part => part.type === 'tool_result') && !internalText(row)
}

function outputText(block: Part) {
  if (block.type === 'text') return block.text
  if (block.type !== 'tool_result') return
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content) && block.content.every(b => b?.type === 'text' && typeof b.text === 'string')) {
    return block.content.map(b => b.text as string).join('\n')
  }
}

export function hasMedia(rows: readonly HistoryRow[]) {
  return rows.some(row => {
    const attachment = row.attachment
    // Match FileReadTool and queued messages before request normalization.
    // Notebook cells and split PDFs can carry images without a top-level image block.
    if (attachment?.type === 'edited_image_file' || attachment?.type === 'pdf_reference') return true
    if (attachment?.type === 'file' || attachment?.type === 'already_read_file') {
      if (attachment.content.type !== 'text' && attachment.content.type !== 'file_unchanged') return true
    }
    if (attachment?.type === 'queued_command' && (attachment.imagePasteIds?.length ||
        (Array.isArray(attachment.prompt) && attachment.prompt.some(p => p.type !== 'text')))) return true
    if (attachment?.type === 'mcp_resource' && attachment.content.contents.some(c => 'blob' in c)) return true
    return parts(row).some(b =>
      b.type === 'document' || b.type === 'image' ||
      (b.type === 'tool_result' && Array.isArray(b.content) && b.content.some(p => p?.type !== 'text')),
    )
  })
}

export function left(text: string, count: number) {
  if (text.length <= count) return text
  return text.slice(0, count - Number(/[\uD800-\uDBFF]/.test(text[count - 1]!)))
}

// Reserve a complete character for an otherwise blank last piece. An
// evidence reference cannot consist entirely of whitespace.
function pageText(text: string, size: number) {
  const chunk = left(text, size)
  if (text.length === chunk.length || text.length - chunk.length >= size || text.slice(chunk.length).trim()) return chunk
  const last = chunk.trimEnd().length - 1
  const keep = last - Number(last >= 0 && /[\uDC00-\uDFFF]/.test(chunk[last]!))
  return keep > 0 && text.length - keep <= size && chunk.slice(0, keep).trim() ? chunk.slice(0, keep) : chunk
}

// Include a call's arguments and every result in its identity. Equal outputs or
// reuse of tool_use_id on another fork are insufficient proof of equivalence.
export function rowIdentity(row: HistoryRow) {
  return fingerprint([row.uuid, row.type, row.message?.content, row.sourceToolAssistantUUID,
    Boolean(row.isMeta), Boolean(row.isCompactSummary), Boolean(row.isSynthetic), row.origin])
}

export function isOutputNotice(content: unknown): content is string {
  return typeof content === 'string' && content.startsWith(PERSISTED_OUTPUT_TAG + '\n') &&
    content.includes('\n\nPreview (first ') && content.endsWith(PERSISTED_OUTPUT_CLOSING_TAG)
}

type Pair = { name: string; uuid: string; binding: string; result?: unknown; notice?: string }
export type Exchange = {
  key: string
  position: number
  rows: HistoryRow[]
  signatures: string[]
  units: ResearchUnit[]
  pairs: Map<string, Pair>
  paired: boolean
  closed: boolean
  important: boolean
  incomplete: boolean
  bytes: number
}

// A request for a key is usually not the value. Keep it available on later
// pages, without letting repeated questions displace readings and corrections.
const lookup = /[?？]\s*$|^\s*(?:(?:please\s+)?(?:check|find|retrieve|search|show|recall|look up|what|where|which)\b|(?:请|請)?(?:查找|查詢|查询|核对|核對|搜索|搜尋|检索|檢索))|(?:教えて|調べて|確認して|찾아줘|알려줘|확인해)\s*[。.]?$/iu
const decision = /(?:\b(?:goal|must|never|constraint|decision|decided|failed|failure|next step|completed|todo|blocked|do not)\b|目标|务必|必须|不得|禁止|约束|决定|决策|失败|已完成|下一步|待办|阻塞|目標|必須|制約|決定|決策|失敗|完了|次の手順|必ず|목표|제약|결정|실패|완료|다음 단계|금지|반드시)/i

function exchange(rows: HistoryRow[], scopeId: string, sessionId: string, position: number, assistantText: WeakSet<ResearchUnit>): Exchange {
  const signatures = rows.map(rowIdentity)
  const key = fingerprint([scopeId, sessionId, signatures])
  const pairs = new Map<string, Pair>()
  const units: ResearchUnit[] = []
  const open = new Set<string>()
  const final = rows.at(-1)!
  let closed = isPrompt(rows[0]!) && final.type === 'assistant' && parts(final).some(b => b.type === 'text')
  let important = false
  let incomplete = false
  const hidden = rows[0]!.type === 'scope-gap'
  let paired = !hidden
  let bytes = 0
  for (const [index, row] of rows.entries()) {
    // No fragments or pairs are visible across a gap until a new prompt.
    if (hidden) break
    if (row.type !== 'assistant' && row.type !== 'user' || row.isMeta || row.isCompactSummary ||
        row.isSynthetic || row.isApiErrorMessage || (row.origin && row.origin.kind !== 'human') || row.isSidechain || row.agentId || internalText(row)) {
      closed = false
      continue
    }
    const blocks = parts(row)
    if (!blocks.length) closed = false
    for (const [i, block] of blocks.entries()) {
      if (block.type === 'tool_use' && row.type === 'assistant' && block.id && block.name) {
        if (!researchIdSchema.safeParse(block.id).success || pairs.has(block.id)) {
          paired = closed = false
          continue
        }
        pairs.set(block.id, { name: block.name, uuid: row.uuid, binding: signatures[index]! })
        open.add(block.id)
        continue
      }
      const text = outputText(block)
      if (block.type === 'tool_result' && row.type === 'user') {
        const id = block.tool_use_id ?? ''
        const pair = pairs.get(id)
        if (!pair || !open.delete(id) || (row.sourceToolAssistantUUID && row.sourceToolAssistantUUID !== pair.uuid)) {
          paired = closed = false
          continue
        }
        // A final answer can be appended after requesting a log. Tie the
        // file version to this prompt, call and result, not that future answer.
        pair.binding = fingerprint([scopeId, sessionId, signatures[0], pair.binding, signatures[index]])
        if (row.sourceToolAssistantUUID === pair.uuid && blocks.length === 1) {
          pair.result = row.toolUseResult
          if (isOutputNotice(block.content)) pair.notice = block.content
        }
      } else if (block.type !== 'text' || row.type === 'user' && row !== rows[0]) {
        if (block.type === 'tool_use' || block.type === 'tool_result') paired = false
        closed = false
        continue
      }
      if (typeof text !== 'string' || !text.isWellFormed()) {
        closed = false
        continue
      }
      if (block.type === 'text' && decision.test(text)) important = true
      bytes += Buffer.byteLength(text)
      // Chunk at Unicode boundaries without normalizing the original offsets.
      for (let offset = 0; offset < text.length;) {
        const chunk = pageText(text.slice(offset), MAX_RESEARCH_UNIT_CHARS)
        const unitId = row.uuid + '.' + i + '.' + offset
        if (chunk.trim() && researchIdSchema.safeParse(unitId).success) {
          const unit: ResearchUnit = { scopeId, kind: 'session', sourceId: sessionId, revision: key, unitId, text: chunk }
          if (row.type === 'assistant') assistantText.add(unit)
          units.push(unit)
        } else if (text.length > MAX_RESEARCH_UNIT_CHARS || chunk.trim()) incomplete = true
        offset += chunk.length
      }
    }
  }
  return { key, rows, signatures, pairs, position, units, important, incomplete, bytes, paired: paired && !open.size, closed: closed && paired && !open.size }
}

export function unitOffset(unitId: string) {
  return Number(unitId.slice(unitId.lastIndexOf('.') + 1))
}

export function excerpt(unit: ResearchUnit, match = 0, length = 240) {
  let start = Math.max(0, match - Math.floor(length / 4))
  if (/[\uDC00-\uDFFF]/.test(unit.text[start]!)) start--
  const body = left(unit.text.slice(start), length)
  if (!body.trim()) {
    const first = unit.text.search(/\S/u)
    return createEvidenceRef(unit, first, first + left(unit.text.slice(first), length).length)
  }
  return createEvidenceRef(unit, start, start + body.length)
}

function terms(text: string) {
  const result = new Set<string>()
  for (const [term] of text.toLowerCase().matchAll(/[a-z0-9_]+(?:-[a-z0-9_]+)*|[\p{Script=Han}]+|[\p{L}\p{M}]+/gu)) {
    if (/^\p{Script=Han}/u.test(term)) {
      const chars = [...term]
      for (let i = 1; i < chars.length && result.size < 256; i++) result.add(chars[i - 1]! + chars[i]!)
    } else if (term.includes('-') && !(/[a-z]/.test(term) && /\d/.test(term))) {
      // Plain hyphenated prose and dates keep their independent search terms.
      for (const part of term.split('-')) {
        if (part.length >= 2) result.add(part)
        if (result.size >= 256) break
      }
    } else if (term.length >= 2) {
      result.add(term)
    }
    if (result.size >= 256) break
  }
  return result
}

// Some transcript boundaries cannot supply human text. Use the same row
// for choosing a query and appending its readback without regrouping history.
export function isRecallPrompt(row: HistoryRow) {
  return !row.isSidechain && !row.agentId && !row.isApiErrorMessage && isPrompt(row)
}

function boundedQuestion(text: string) {
  if (text.length <= 512) return text
  // Keep the topic and final constraints within the query limit.
  // A cut through an identifier must not manufacture a different lookup key.
  let head = left(text, 192)
  const start = text.length - (511 - head.length)
  let tail = text.slice(start)
  if (/[a-z0-9_-]/i.test(text[head.length]!)) head = head.replace(/[a-z0-9_-]+$/i, '')
  if (/[a-z0-9_-]/i.test(text[start - 1]!)) tail = tail.replace(/^[a-z0-9_-]+/i, '')
  return (head + '\n' + tail.replace(/^[\uDC00-\uDFFF]/, '')).trim()
}

const identifier = /[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g

export function promptText(messages: readonly HistoryRow[]) {
  const prompt = messages.findLast(isRecallPrompt)
  if (!prompt) return
  const text = boundedQuestion(parts(prompt).filter(b => b.type === 'text').map(b => b.text).join('\n').trim())
  // Dense prose can exhaust the term index even inside a single query.
  // Preserve complete identifiers from both sides of that cutoff.
  if (text.length > 256 && terms(text).size === 256) {
    const ids = text.match(identifier)?.join(' ')
    if (ids && lookupKeys(terms(ids)).size) return ids
  }
  return text
}

export function containsLookupKey(text: string, keys: ReadonlySet<string>) {
  for (const [word] of text.matchAll(identifier)) if (keys.has(word.toLowerCase())) return true
  return false
}

function lookupKeys(words: Set<string>) {
  return new Set([...words].filter(word => /[a-z]/.test(word) && (
    word.includes('-') && /\d/.test(word) ||
    word.length >= 5 && (/\d\d/.test(word) || word.includes('_') && (words.size > 1 || /\d/.test(word)))
  )))
}

function questionPattern(text: string) {
  return text.trim().toLowerCase().replace(/(?<![\p{L}\p{N}_.-])\d+(?![\p{L}\p{N}_.-])/gu, '#')
}

// Small per-session accelerator over the already authorized chain. The server
// FTS corpus also contains other branches; never import it into the CLI or use
// an unscoped search as a fallback.
export class ContextHistory {
  readonly groups: Exchange[] = []
  private readonly byKey = new Map<string, Exchange>()
  private readonly units = new Map<string, { unit: ResearchUnit; order: number }>()
  private readonly assistantText = new WeakSet<ResearchUnit>()
  private readonly tools = new Map<string, Exchange | null>()
  private ambiguous: Set<string> | undefined = new Set()
  private ambiguityKey?: string
  private readonly postings = new Map<string, ResearchUnit[]>()
  private readonly chain: string[] = []
  private readonly partialUnits: ResearchUnit[] = []
  private words = 0
  private compactIndex = -1
  private preserved = new Set<string>()
  private viewKey?: string
  incomplete = false
  revision = ''
  constructor(readonly scopeId: string, readonly sessionId: string) {}

  append(rows: HistoryRow[]) {
    if (!rows.length) return
    let exchangeRows: HistoryRow[] = []
    // The last exchange may still be in flight. Reindex just this suffix.
    if (this.groups.length && !isPrompt(rows[0]!)) {
      const last = this.groups.pop()!
      this.chain.pop()
      exchangeRows = last.rows.slice()
      this.byKey.delete(last.key)
      for (const id of last.pairs.keys()) if (this.tools.get(id) === last) this.tools.delete(id)
      for (const unit of last.units.toReversed()) {
        this.units.delete(unit.unitId)
        if (this.partialUnits.at(-1) === unit) this.partialUnits.pop()
        for (const term of terms(unit.text)) {
          const bucket = this.postings.get(term)
          if (bucket?.at(-1) === unit) {
            bucket.pop()
            this.words--
          }
          if (!bucket?.length) this.postings.delete(term)
        }
      }
    }
    for (const row of rows) {
      if (exchangeRows.length && (isPrompt(row) || row.subtype === 'compact_boundary' ||
          (row.type === 'scope-gap' && exchangeRows[0]!.type !== 'scope-gap'))) {
        this.add(exchangeRows)
        exchangeRows = []
      }
      exchangeRows.push(row)
    }
    if (exchangeRows.length) this.add(exchangeRows)
    this.updateRevision()
  }

  private updateRevision() {
    const tip = this.chain.at(-1) ?? ''
    const view = this.viewKey ? fingerprint([tip, this.viewKey]) : tip
    this.revision = this.ambiguityKey ? fingerprint([view, this.ambiguityKey]) : view
  }

  private add(rows: HistoryRow[]) {
    if (rows[0]?.type === 'system' && rows[0].subtype === 'compact_boundary') {
      this.compactIndex = this.groups.length
      this.preserved.clear()
      this.viewKey = undefined
    }
    const group = exchange(rows, this.scopeId, this.sessionId, this.groups.length, this.assistantText)
    this.chain.push(fingerprint([this.chain.at(-1), group.key]))
    this.groups.push(group)
    this.incomplete ||= group.incomplete
    this.byKey.set(group.key, group)
    for (const id of group.pairs.keys()) this.tools.set(id, this.tools.has(id) ? null : group)
    for (const unit of group.units) {
      // Candidate collection can interleave posting and fallback hits from
      // the same exchange. Rank ties by the actual source order.
      this.units.set(unit.unitId, { unit, order: this.units.size })
      const indexed = terms(unit.text)
      if (indexed.size >= 256 || this.words + indexed.size > 300_000) {
        this.incomplete = true
        this.partialUnits.push(unit)
      }
      for (const term of indexed) {
        if (this.words >= 300_000) break
        let bucket = this.postings.get(term)
        if (!bucket) this.postings.set(term, bucket = [])
        bucket.push(unit)
        this.words++
      }
    }
  }

  get hasText() { return this.units.size > 0 }

  // The persisted ancestry is broader than the model's working set. Partial
  // compaction can retain original UUIDs without rewriting their parent edges.
  // On chain rebuild, admit only whole groups matching the SDK after its cut.
  bindWorkingSet(messages: readonly HistoryRow[], selected: ReadonlyMap<string, number>) {
    const indices = new Map<number, string>()
    const cut = messages.findLastIndex(m => m.type === 'system' && m.subtype === 'compact_boundary')
    if (cut < 0) return indices
    const marker = messages[cut]!.uuid
    indices.set(cut, rowIdentity(messages[cut]!))
    const linked = this.groups[this.compactIndex]?.rows[0]?.uuid === marker
    // A preserved tail can still point directly into the old on-disk chain.
    if (!linked) this.compactIndex = this.groups.length - 1
    for (let i = 0; i <= this.compactIndex; i++) {
      const group = this.groups[i]!
      if (!group.closed) continue
      const start = selected.get(group.rows[0]!.uuid)
      if (start === undefined || start <= cut) continue
      const complete = group.signatures.every((signature, j) => {
        const sdk = messages[start + j]
        if (!sdk) return false
        const actual = rowIdentity(sdk)
        indices.set(start + j, actual)
        return actual === signature
      })
      if (complete) this.preserved.add(group.key)
    }
    if (!linked || this.preserved.size) {
      this.viewKey = fingerprint([marker, ...this.preserved])
      this.updateRevision()
    }
    return indices
  }

  canFold(group: Exchange) {
    return (group.position > this.compactIndex || this.preserved.has(group.key)) &&
      group.closed && !group.incomplete && !group.important && group.position > 0 &&
      group.position < this.groups.length - 2 &&
      [...group.pairs.keys()].every(id => this.toolGroup(id) === group)
  }

  // The shared output store keys files by call ID and keeps the first
  // write. A second physical owner makes that file ambiguous across rewinds.
  blockExternal(id?: string) {
    if (!this.ambiguous || id !== undefined && this.ambiguous.has(id)) return
    if (id === undefined) {
      this.ambiguous = undefined
      this.incomplete = true
    } else {
      this.ambiguous.add(id)
    }
    this.ambiguityKey = fingerprint([this.ambiguityKey, id])
    this.updateRevision()
  }

  private toolGroup(id: string) {
    if (!this.ambiguous || this.ambiguous.has(id)) return
    const group = this.tools.get(id)
    return group?.paired ? group : undefined
  }

  tool(id: string) {
    const group = this.toolGroup(id)
    if (group) return { ...group.pairs.get(id)!, key: group.key }
  }

  group(key: string) { return this.byKey.get(key) }

  extension(key: string, length: number, ref: EvidenceRef) {
    const group = ref.kind === 'tool-result' ? this.tools.get(ref.sourceId)
      : this.byKey.get(this.units.get(ref.unitId)?.unit.revision ?? '')
    if (!group?.paired || length >= group.signatures.length) return
    const prefix = fingerprint([this.scopeId, this.sessionId, group.signatures.slice(0, length)])
    if (prefix === key) return group
  }

  owner(ref: EvidenceRef) {
    if (ref.scopeId !== this.scopeId) return
    if (ref.kind === 'tool-result') return this.toolGroup(ref.sourceId)
    if (ref.sourceId === this.sessionId && ref.kind === 'session') return this.group(ref.revision)
  }

  readUnit(key: ResearchUnitKey) {
    if (key.scopeId !== this.scopeId || key.sourceId !== this.sessionId || key.kind !== 'session') return null
    return this.units.get(key.unitId)?.unit ?? null
  }

  // A per-request check over the active chain only. The index nominates
  // replacements, never authorizes a quote. A caller must resolve a changed
  // locator again. Null means withdrawn or too little evidence to use it.
  reviewAmendments(prompt?: HistoryRow) {
    let remaining = 32_768
    let visits = 64
    const parsed = new Map<HistoryRow, Map<string, Amendment>>()
    const inspect = (row: HistoryRow, current = false) => {
      const cached = parsed.get(row)
      if (cached) return cached
      const content = row.message?.content
      if (Array.isArray(content) && content.length > 64) return
      const texts = parts(row).map(b => b.type === 'text' ? b.text : undefined)
      for (const text of texts) remaining -= text?.length ?? 0
      if (remaining < 0) return
      const changes = isRecallPrompt(row) ? amendments(texts, current) : new Map<string, Amendment>()
      parsed.set(row, changes)
      return changes
    }
    type Change = { position: number; change: Amendment; row: HistoryRow }
    const reviewed = new Map<string, { after: number; latest?: Change }>()
    const latestChange = (key: string, after: number) => {
      const prior = reviewed.get(key)
      if (prior && (prior.latest || prior.after <= after)) return prior.latest
      let latest: Change | undefined
      // Hyphenated words without digits are split by terms(). A partial
      // posting may miss the key. Single-letter variables have no posting
      // at all, so check the same bounded number of recent exchanges.
      const term = terms(key).values().next().value
      const buckets = term ? [this.postings.get(term), this.partialUnits] : [this.groups]
      for (const bucket of buckets) {
        if (!bucket) continue
        for (let i = bucket.length - 1; i >= 0; i--) {
          const item = bucket[i]!
          const group = 'revision' in item ? this.group(item.revision)! : item
          if (group.position < after || latest && group.position <= latest.position) break
          if (prior && group.position >= prior.after) continue
          if (--visits < 0) return null
          const row = group.rows[0]!
          if (row.type !== 'user' || 'unitId' in item && !item.unitId.startsWith(row.uuid + '.')) continue
          const changes = inspect(row)
          if (!changes) return null
          const change = changes.get(key)
          if (change) {
            latest = { position: group.position, change, row }
            break
          }
        }
      }
      reviewed.set(key, { after, latest })
      return latest
    }
    const later = (key: string, after: number, ref: EvidenceRef) => {
      const latest = latestChange(key, after)
      if (!latest) return latest
      if (latest.position < after) return
      const { change, row } = latest
      if (change.withdrawn) return null
      const unit = this.units.get(row.uuid + '.' + change.block + '.0')?.unit
      if (!unit || unit.revision !== this.groups[latest.position]?.key) return null
      if (latest.position === after && ref.unitId === unit.unitId &&
          ref.start === change.start && ref.end === change.end) return
      return createEvidenceRef(unit, change.start, change.end)
    }
    let requested: Set<string> | undefined
    return (ref: EvidenceRef, quote: string) => {
      const keys: string[] = []
      for (const key of assignmentKeys(quote)) {
        if (keys.length === 8 || prompt && inspect(prompt, true)?.has(key) !== false) return null
        keys.push(key)
      }
      if (!keys.length) return ref
      const owner = this.owner(ref)
      if (!owner) return null
      // An assistant restating a value cannot reset the user's decision.
      // Original user readings and raw tool output retain their own date.
      const unit = ref.kind === 'session' && this.units.get(ref.unitId)?.unit
      const after = unit && this.assistantText.has(unit) ? 0 : owner.position
      let replacement: EvidenceRef | null | undefined
      let direct: EvidenceRef | undefined
      for (const key of keys) {
        const update = later(key, after, ref)
        if (update === undefined) continue
        // A list with one current declaration per key is itself valid. If a
        // sibling was withdrawn, only the requested, still-current span can
        // stand on its own. Duplicate keys must use the last declaration.
        if (keys.length > 1 && unit && update && update.unitId === ref.unitId &&
            update.start >= ref.start && update.end <= ref.end && keys.indexOf(key) === keys.lastIndexOf(key)) {
          if (prompt) requested ??= lookupKeys(terms(promptText([prompt]) ?? ''))
          if (requested?.has(key)) direct ??= update
          continue
        }
        if (replacement === undefined) replacement = update
        else if (replacement?.digest !== update?.digest) replacement = null
      }
      return replacement === undefined ? ref : direct ?? replacement
    }
  }

  // Search chunks are an implementation detail. Walk a single message block
  // in original UTF-16 coordinates, even when its first match is in chunk two.
  page(ref: EvidenceRef, offset = unitOffset(ref.unitId)) {
    const group = this.owner(ref)
    if (!group || ref.kind !== 'session' || !Number.isSafeInteger(offset) || offset < 0) return
    const prefix = ref.unitId.slice(0, ref.unitId.lastIndexOf('.') + 1)
    const unit = group.units.find(item => {
      if (item.unitId.slice(0, item.unitId.lastIndexOf('.') + 1) !== prefix) return false
      const base = unitOffset(item.unitId)
      return offset >= base && offset < base + item.text.length
    })
    if (!unit || unit.revision !== ref.revision) return
    const base = unitOffset(unit.unitId)
    const start = offset - base
    const text = pageText(unit.text.slice(start), MAX_EVIDENCE_CHARS)
    if (!text.trim() || !text.isWellFormed()) return
    const end = start + text.length
    const next = base + end
    const more = end < unit.text.length || this.units.get(prefix + next)?.unit.revision === ref.revision ||
      (group.incomplete && group.units.some(item =>
        item.unitId.slice(0, item.unitId.lastIndexOf('.') + 1) === prefix && unitOffset(item.unitId) > next))
    return { ref: createEvidenceRef(unit, start, end), nextOffset: more ? next : null }
  }

  // Postings only nominate rows that are still in this request. No source
  // reads, text restoration or extra permissions are involved in fold order.
  requestedAnswers(messages: HistoryRow[], visible: ReadonlyMap<string, number>) {
    const matches = new Set<string>()
    const query = promptText(messages)
    if (!query || query.length > 512) return matches
    let remaining = 1024
    for (const key of lookupKeys(terms(query))) {
      const bucket = this.postings.get(key)
      if (!bucket) continue
      for (let i = bucket.length - 1; i >= 0; i--) {
        if (remaining-- <= 0) return matches
        const unit = bucket[i]!
        const row = unit.unitId.replace(/\.\d+\.\d+$/, '')
        if (visible.has(row) && this.group(unit.revision)?.rows[0]?.uuid !== row) matches.add(unit.revision)
      }
    }
    return matches
  }

  // Use only index membership to identify the failed key. Never reopen an
  // unavailable source. A partial index cannot safely disambiguate the keys.
  unavailableKeys(ref: EvidenceRef, query: string) {
    const keys = lookupKeys(terms(query))
    const unit = this.units.get(ref.unitId)?.unit
    if (keys.size <= 1 || !unit || unit.revision !== ref.revision || this.partialUnits.includes(unit)) return keys
    return [...keys].filter(key => this.postings.get(key)?.includes(unit))
  }

  // A repeated lookup with a new counter is still available to explicit
  // search. Don't spend the automatic budget on copies of the same question
  // once a reading is available. Preserve keyed values and task instructions.
  repeatsLookup(ref: EvidenceRef, query: string) {
    const entry = this.units.get(ref.unitId)?.unit
    if (!entry || entry.text.length > 512 || !lookup.test(entry.text) || /[=:：<>]/.test(entry.text)) return false
    const group = this.group(ref.revision)
    const prompt = group?.rows[0]
    return Boolean(prompt && isPrompt(prompt) && !group?.important &&
      ref.unitId.startsWith(prompt.uuid + '.') && questionPattern(entry.text) === questionPattern(query) &&
      lookupKeys(terms(query)).size)
  }

  search(input: ResearchQuery, priority: ReadonlySet<string> = new Set()): ResearchPage {
    const { query, limit, cursor } = input
    if (input.sourceIds.length !== 1 || input.sourceIds[0] !== this.sessionId) throw Error('unavailable')
    const key = fingerprint([this.scopeId, this.sessionId, this.revision, query, [...priority]])
    const offset = cursor ? Number(cursor.slice(65)) : 0
    if (cursor && (cursor !== key + '.' + offset || !Number.isSafeInteger(offset) || offset < 0 || offset > 1024)) {
      throw Error('stale cursor')
    }
    const words = terms(query)
    // Retain the key when the rest of a question is common prose. Matching
    // DEVICE_421 against DEVICE_4210 could silently recall the wrong value.
    const keys = lookupKeys(words)
    // Search the original string so a case fold that expands a Unicode scalar
    // cannot move the citation. A bare key still selects the latest occurrence.
    let literal: RegExp | undefined
    if (keys.size && !keys.has(query.toLowerCase())) {
      // Do not boost a prefix of another identifier or numeric reading.
      const start = /^[a-z0-9_]/i.test(query) ? '(?<![a-z0-9_-])' : ''
      const end = /[a-z0-9_]$/i.test(query) ? '(?![a-z0-9_-])' : ''
      const decimal = /[0-9]$/.test(query) ? '(?![.][0-9])' : ''
      literal = new RegExp(start + escapeRegExp(query) + end + decimal, 'gi')
    }
    const candidates = new Set<ResearchUnit>()
    const buckets = [...(keys.size ? keys : words)].map(w => this.postings.get(w))
      .filter(b => b !== undefined).sort((a, b) => a.length - b.length)
    let incomplete = this.incomplete
    // Reserve the first slot for the rarest posting. Interleave recent
    // truncated units before either budget is spent on older readings.
    const partial = this.partialUnits.slice(-128)
    let chars = 0
    const take = (unit: ResearchUnit) => {
      if (candidates.has(unit)) return true
      if (candidates.size >= 1024 || chars + unit.text.length > 2_000_000) {
        incomplete = true
        return false
      }
      chars += unit.text.length
      candidates.add(unit)
      return true
    }
    outer: for (const bucket of buckets) {
      for (let i = bucket.length - 1; i >= 0; i--) {
        if (!take(bucket[i]!)) break outer
        if (partial.length) take(partial.pop()!)
      }
    }
    if (!candidates.size) {
      const first = Math.max(0, this.groups.length - 128)
      tail: for (let i = this.groups.length - 1; i >= first; i--) {
        for (const unit of this.groups[i]!.units) {
          if (!take(unit) || candidates.size >= 128) break tail
        }
      }
      if (this.units.size > candidates.size) incomplete = true
    }
    while (partial.length) {
      if (!take(partial.pop()!)) break
    }
    const hits: { unit: ResearchUnit; match: number; score: number; order: number }[] = []
    for (const unit of candidates) {
      const exact = unit.text.indexOf(query)
      const group = this.group(unit.revision)!
      let score = 0
      let match = exact
      if (keys.size) {
        match = -1
        const matched = new Set<string>()
        for (const token of unit.text.matchAll(identifier)) {
          const key = token[0].toLowerCase()
          if (!keys.has(key)) continue
          matched.add(key)
          match = token.index
        }
        if (match < 0) continue
        score = matched.size * 10
        if (literal) {
          let position = -1
          for (const found of unit.text.matchAll(literal)) position = found.index
          if (position >= 0) {
            match = position
            score++
          }
        }
        const prompt = group.rows[0]!
        if (unit.unitId.startsWith(prompt.uuid + '.') && isPrompt(prompt) &&
            (keys.has(unit.text.trim().toLowerCase()) || lookup.test(unit.text))) score -= 2
      } else if (exact >= 0) score = 100
      else {
        const folded = unit.text.toLowerCase()
        // Never reuse offsets from a transformation which changed the text length.
        for (const word of words) {
          const found = folded.indexOf(word)
          if (found < 0) continue
          if (match < 0) match = folded.length === unit.text.length ? found : 0
          score += 1
        }
        if (!score || score < Math.ceil(words.size / 2)) continue
        score = Math.min(80, score)
      }
      // A pin protects the exchange, not every earlier measurement inside
      // it. For the same precise key, the latest matching reading comes first.
      if (!keys.size) {
        if (priority.has(group.key)) score += 8
        if (group.important) score += 2
      }
      hits.push({ unit, match, score, order: this.units.get(unit.unitId)!.order })
    }
    hits.sort((a, b) => b.score - a.score || b.order - a.order)
    return {
      refs: hits.slice(offset, offset + limit).map(hit => excerpt(hit.unit, hit.match, Math.max(240, query.length * 2))),
      incomplete,
      ...(hits.length > offset + limit ? { nextCursor: key + '.' + (offset + limit) } : {}),
    }
  }
}
