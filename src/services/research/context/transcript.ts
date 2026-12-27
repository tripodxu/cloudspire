import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { UUID } from 'node:crypto'
import type { TranscriptMessage } from '../../../types/logs.js'
import { z } from 'zod/v4'
import { researchIdSchema } from '../../../shared/research.js'
import { buildConversationChain, isLoggableMessage } from '../../../utils/sessionStorage.js'
import { HISTORY_FULL_ROWS, HISTORY_FULL_SCAN_BYTES, HISTORY_SCAN_BYTES, HISTORY_SEMANTIC_RECORD_BYTES, streamBoundedHistory } from '../../../server/services/boundedSessionHistory.js'
import { ContextHistory, fingerprint, rowIdentity, type Exchange, type HistoryRow } from './history.js'

async function identity(path: string) {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || resolve(await realpath(path)) !== resolve(path)) {
    throw Error('unavailable')
  }
  return {
    file: stat.dev + ':' + stat.ino,
    version: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
    size: Number(stat.size), modified: stat.mtime,
  }
}

// Guard the fast append path in the same way as a following history cursor.
// A quote still re-reads its exact records before leaving this process.
async function anchors(path: string, length: number) {
  const file = await open(path, 'r')
  try {
    const bytes = Math.min(length, 4096)
    const hashes: string[] = []
    for (const offset of new Set([0, length - bytes])) {
      const value = Buffer.alloc(bytes)
      if ((await file.read(value, 0, bytes, offset)).bytesRead !== bytes) throw Error('unavailable')
      hashes.push(fingerprint(value.toString('base64')))
    }
    return hashes.join('.')
  } finally {
    await file.close()
  }
}

type Location = { start: number; end: number; digest: string }
type Boundary = HistoryRow & { logicalParentUuid?: string | null; contextParallel?: unknown }

// This optional field only records membership, never messages or tool inputs.
// A legacy reader can ignore it. Bound the entire set rather than dropping
// individual records, which could split a call from its result.
const maxMembers = 256
const parallelProof = z.strictObject({
  version: z.literal(1),
  members: z.array(researchIdSchema).min(1).max(maxMembers),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
})

// One cache per authorized CLI. Resume follows the *selected* SDK leaf, never
// the last physical line. logicalParentUuid is only followed across an actual
// compact boundary, for readback, never to reconstruct the model's window.
export class VisibleTranscript {
  private rows = new Map<UUID, TranscriptMessage>()
  private leaf?: string
  private viewSize = 0
  private leafIndex = -1
  // Only these parallel members are visible by SDK selection rather than
  // ancestry. Checking them does not walk the full history on linear appends.
  private joined = new Map<number, string>()
  private retainedRows = new Map<number, string>()
  private stamp?: Awaited<ReturnType<typeof identity>>
  private offset = 0
  private base = 0
  private anchor = ''
  private locations = new WeakMap<object, Location>()
  // Tool files are session-wide and first-write wins, even after a rewind.
  // Keep only physical owner fingerprints, never hidden messages or paths.
  private readonly fileOwners = new Map<string, string>()
  private readonly ambiguousFiles = new Set<string>()
  private ownerLimit = false
  history: ContextHistory

  constructor(
    readonly path: string,
    readonly scopeId: string,
    readonly sessionId: string,
    readonly branch: string,
    private readonly retained?: (modified: Date) => boolean,
    private readonly project?: { cwd: string; detached: boolean },
  ) {
    this.history = new ContextHistory(scopeId, sessionId)
  }

  private belongsToProject(raw: Record<string, unknown>) {
    // HEAD is also emitted for non-repositories and every detached commit.
    // Only a scope stamped by the active writer distinguishes those commits.
    if (raw.contextScope !== undefined) return raw.contextScope === 'v1.' + this.scopeId
    return !this.project?.detached && (raw.gitBranch ?? 'HEAD') === this.branch
  }

  private memberDigest(boundary: string, parent: string, members: string[], before = Infinity) {
    const root = this.rows.get(parent as UUID)
    const edge = root && this.locations.get(root)
    if (!edge || edge.start >= before || new Set(members).size !== members.length) return
    const records = []
    for (const id of members) {
      const row = this.rows.get(id as UUID)
      if (!row || (row.type !== 'user' && row.type !== 'assistant') || !row.parentUuid) return
      const location = this.locations.get(row)
      const previous = this.rows.get(row.parentUuid)
      const source = previous && this.locations.get(previous)
      if (!location || !source || location.start >= before || source.start >= before) return
      records.push([id, location.digest, source.digest])
    }
    return fingerprint([1, this.scopeId, this.sessionId, this.branch, boundary, parent, edge.digest, records])
  }

  // Called with the SDK view immediately before the new compact boundary is
  // persisted. Never substitute a different pivot for partial compaction.
  boundary(message: HistoryRow, messages: readonly HistoryRow[]): HistoryRow {
    const marker = message as Boundary
    if (marker.type !== 'system' || marker.subtype !== 'compact_boundary' || marker.parentUuid ||
        'contextParallel' in marker || !marker.logicalParentUuid || marker.logicalParentUuid !== messages.at(-1)?.uuid ||
        !this.leaf || messages[this.leafIndex]?.uuid !== this.leaf || messages.length !== this.viewSize ||
        !this.rows.has(this.leaf as UUID)) return message

    // The SDK leaf omits trailing system rows. Follow only a confirmed,
    // contiguous logged suffix, skipping notifications the writer filters.
    let parent = this.leaf
    for (let i = this.leafIndex + 1; i < messages.length; i++) {
      const item = messages[i]!
      const row = this.rows.get(item.uuid as UUID)
      if (item.type === 'attachment' && !item.attachment) return message
      if (!isLoggableMessage(item)) {
        if (row) return message
        continue
      }
      if (!row || row.parentUuid !== parent || row.type !== item.type || row.subtype !== item.subtype) return message
      parent = row.uuid
    }
    const fixed: Boundary = parent === marker.logicalParentUuid ? marker : { ...marker, logicalParentUuid: parent }
    if (!this.joined.size || this.joined.size > maxMembers) return fixed
    const members = []
    for (const [index, id] of this.joined) {
      const sdk = messages[index]
      const source = this.rows.get(id as UUID)
      if (!source || sdk?.uuid !== id || rowIdentity(source) !== rowIdentity(sdk) ||
          !researchIdSchema.safeParse(id).success) return fixed
      members.push(id)
    }
    const selected = new Set(members)
    for (const group of this.history.groups) {
      if (!group.paired && group.rows.some(row => selected.has(row.uuid))) return fixed
    }
    const digest = this.memberDigest(marker.uuid, parent, members)
    if (!digest) return fixed
    const annotated: Boundary = { ...fixed, contextParallel: { version: 1, members, digest } }
    return annotated
  }

  async current() {
    if (!this.stamp) return this.rows.size === 0
    const next = await identity(this.path)
    if (this.retained && !this.retained(next.modified)) return false
    return next.version === this.stamp.version || (this.stamp.file === next.file && next.size > this.stamp.size &&
      await anchors(this.path, this.offset) === this.anchor)
  }

  async verify(group: Exchange, signal: AbortSignal) {
    if (this.history.group(group.key) !== group || !this.stamp || !await this.current()) return false
    const records = new Map<number, string>()
    let start = Number.MAX_SAFE_INTEGER
    let end = 0
    // A rewrite can leave the quote intact while severing the edge to its
    // successor. Re-read that edge as well, still under the same byte cap.
    const successor = this.history.groups[group.position + 1]?.rows[0]
    for (const row of successor ? [...group.rows, successor] : group.rows) {
      const record = this.locations.get(row)
      if (!record) return false
      records.set(record.start, record.digest)
      start = Math.min(start, record.start)
      end = Math.max(end, record.end)
    }
    if (end <= start || end - start > HISTORY_SCAN_BYTES) return false
    await streamBoundedHistory(this.path, (raw, complete, at) => {
      if (complete && records.has(at) && fingerprint(raw) === records.get(at)) records.delete(at)
    }, signal, { startOffset: start, endOffset: end, maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES })
    return !signal.aborted && records.size === 0 && this.history.group(group.key) === group && await this.current()
  }

  refresh(messages: readonly HistoryRow[], signal: AbortSignal) {
    return this.scan(messages, signal, true)
  }

  private async scan(messages: readonly HistoryRow[], signal: AbortSignal, retry: boolean): Promise<ContextHistory> {
    signal.throwIfAborted()
    const leafIndex = messages.findLastIndex(m => m.type === 'user' || m.type === 'assistant' || m.subtype === 'compact_boundary')
    const leaf = messages[leafIndex]?.uuid
    const stamp = await identity(this.path).catch(error => {
      if (!leaf && error.code === 'ENOENT') return undefined
      throw error
    })
    if (stamp && this.retained && !this.retained(stamp.modified)) throw Error('unavailable')
    let sameMembers = true
    for (const [index, uuid] of this.joined) {
      if (messages[index]?.uuid !== uuid) { sameMembers = false; break }
    }
    for (const [index, signature] of this.retainedRows) {
      const row = messages[index]
      if (!row || rowIdentity(row) !== signature) { sameMembers = false; break }
    }
    const sameView = sameMembers && leaf === this.leaf && messages.length === this.viewSize
    if (stamp?.version === this.stamp?.version && sameView) return this.history
    // A changed SDK prefix is a rewind even if the physical file grew.
    // Leaf-only readers supply the cursor without the older message array.
    const stablePrefix = sameMembers && (!this.leaf || messages.length === 1 || messages[this.leafIndex]?.uuid === this.leaf)
    const extend = stablePrefix && stamp && this.stamp && stamp.file === this.stamp.file &&
      stamp.size > this.stamp.size && stamp.size - this.base <= HISTORY_FULL_SCAN_BYTES + HISTORY_SCAN_BYTES &&
      await anchors(this.path, this.offset) === this.anchor
    const start = extend ? this.offset : Math.max(0, (stamp?.size ?? 0) - HISTORY_FULL_SCAN_BYTES)
    const added: TranscriptMessage[] = []
    // Stage ownership until the same file snapshot is confirmed below.
    const owners = new Map<string, string>()
    const conflicts = new Set<string>()
    let ownerLimit = this.ownerLimit
    let last: Location | undefined
    let incomplete = start > 0 && !extend
    const read = stamp && await streamBoundedHistory(this.path, (raw, complete, at) => {
      if (last) {
        last.end = at
        last = undefined
      }
      if (!complete || (!extend && start && at === start)) { incomplete = true; return }
      if (!['user', 'assistant', 'system', 'attachment'].includes(String(raw.type))) return
      if (raw.sessionId !== this.sessionId) { incomplete = true; return }
      const excluded = raw.isSidechain !== false || raw.agentId || typeof raw.uuid !== 'string' ||
        (this.project && raw.cwd !== undefined &&
          (typeof raw.cwd !== 'string' || !isAbsolute(raw.cwd) || resolve(raw.cwd) !== this.project.cwd))
      if ((raw.type === 'user' || raw.type === 'assistant') &&
          (!raw.message || typeof raw.message !== 'object' || !('content' in raw.message))) {
        if (excluded) { incomplete = true; return }
        throw Error('unavailable')
      }
      if (added.length + (extend ? this.rows.size : 0) >= HISTORY_FULL_ROWS) throw Error('unavailable')
      // A sidechain line in this same session can share its output directory.
      // Its ID can veto a match, never grant one or contribute a quotation.
      const digest = excluded ? '' : fingerprint(raw)
      if (!ownerLimit && (raw.type === 'assistant' || raw.type === 'user')) {
        const blocks = (raw.message as { content: unknown }).content
        const call = raw.type === 'assistant'
        let count = 0
        if (Array.isArray(blocks)) for (const block of blocks) {
          if (block?.type !== (call ? 'tool_use' : 'tool_result')) continue
          if (++count > maxMembers) { ownerLimit = true; break }
          const id = call ? block.id : block.tool_use_id
          if (!researchIdSchema.safeParse(id).success) continue
          const key = (call ? 'call.' : 'result.') + id
          const previous = owners.get(key) ?? this.fileOwners.get(key)
          if (previous !== undefined) {
            if (previous !== digest) conflicts.add(id)
          } else {
            if (owners.size + this.fileOwners.size >= HISTORY_FULL_ROWS) { ownerLimit = true; break }
            owners.set(key, digest)
          }
        }
      }
      if (excluded) { incomplete = true; return }
      let record: Record<string, unknown> = raw
      if (!this.belongsToProject(raw)) {
        incomplete = true
        // Returning to the same revision after an ordinary turn may require
        // traversing an unscoped HEAD entry. Keep only the physical edge.
        // Never recover sibling calls or logical compact ancestry through it.
        if (!this.project || !raw.cwd || typeof raw.gitBranch !== 'string' || !raw.gitBranch ||
            (raw.contextScope !== undefined && (typeof raw.contextScope !== 'string' ||
              !/^v1\.[a-f0-9]{64}$/.test(raw.contextScope))) ||
            !researchIdSchema.safeParse(raw.parentUuid).success) return
        record = { type: 'scope-gap', uuid: raw.uuid, parentUuid: raw.parentUuid }
      }
      last = { start: at, end: at, digest }
      this.locations.set(record, last)
      const row = record as unknown as TranscriptMessage
      if (!row.parentUuid && raw.type === 'system' && raw.subtype === 'compact_boundary' && row.logicalParentUuid) {
        row.parentUuid = row.logicalParentUuid
      }
      added.push(row)
    }, signal, {
      // The semantic history path already supports inline media over 1 MiB.
      // Keep its parent edge even though the binary body is never indexed.
      startOffset: start, endOffset: stamp?.size, maxRecordBytes: HISTORY_SEMANTIC_RECORD_BYTES,
      onSkipped: () => { incomplete = true },
    })
    if (last && read) last.end = read.nextOffset
    const anchor = read ? await anchors(this.path, read.nextOffset) : ''
    if (stamp) {
      const current = await identity(this.path)
      if (current.version !== stamp.version) {
        // The CLI appends turn metadata after sending message_complete. Only
        // retry growth of the same file, before publishing any partial rows.
        if (retry && stamp.file === current.file && current.size > stamp.size) {
          return this.scan(messages, signal, false)
        }
        throw Error('history changed')
      }
    }
    signal.throwIfAborted()
    if (!extend) {
      this.base = start
      this.rows.clear()
    }
    let parent = this.leaf
    let linear = Boolean(extend && (sameView || leaf !== this.leaf))
    for (const row of added) {
      if (this.rows.has(row.uuid) || row.parentUuid !== parent || row.subtype === 'compact_boundary') linear = false
      this.rows.set(row.uuid, row)
      parent = row.uuid
    }
    const tail = leaf ? this.rows.get(leaf as UUID) : undefined
    const append = linear && tail && parent === leaf
    if (append) {
      this.history.append(added as HistoryRow[])
    } else {
      const history = new ContextHistory(this.scopeId, this.sessionId)
      const joined = new Map<number, string>()
      if (tail) {
        // The stock repair also recovers parallel siblings by provider message
        // ID. After a rewind those siblings may be on another, hidden fork.
        // Allow only the active SDK view plus the actual parent chain, including
        // the logical ancestors of an existing compaction boundary.
        const selected = new Map(messages.map((m, index) => [m.uuid, index]))
        const visited = new Set<UUID>()
        let cursor: TranscriptMessage | undefined = tail
        while (cursor && !visited.has(cursor.uuid)) {
          visited.add(cursor.uuid)
          cursor = cursor.parentUuid ? this.rows.get(cursor.parentUuid) : undefined
        }
        // Only a traversed boundary can attest to a previously selected SDK
        // sibling. A changed, unknown or incomplete proof contributes nothing.
        const restored = new Set<string>()
        for (const id of visited) {
          const row = this.rows.get(id)!
          if (row.type !== 'system' || row.subtype !== 'compact_boundary' || !('contextParallel' in row)) continue
          const proof = parallelProof.safeParse(row.contextParallel)
          const location = this.locations.get(row)
          if (!proof.success || !location || !row.logicalParentUuid || row.logicalParentUuid !== row.parentUuid ||
              this.memberDigest(id, row.logicalParentUuid, proof.data.members, location.start) !== proof.data.digest) {
            incomplete = true
            continue
          }
          for (const member of proof.data.members) restored.add(member)
        }
        const candidates = new Map<UUID, TranscriptMessage>()
        for (const [id, row] of this.rows) {
          if (selected.has(id) || visited.has(id) || restored.has(id)) candidates.set(id, row)
        }
        const chain = buildConversationChain(candidates, tail)
        for (const { uuid } of chain) {
          if (!visited.has(uuid) && selected.has(uuid)) joined.set(selected.get(uuid)!, uuid)
        }
        if (chain[0]?.parentUuid) incomplete = true
        history.append(chain as HistoryRow[])
        this.retainedRows = history.bindWorkingSet(messages, selected)
      } else {
        this.retainedRows.clear()
        if (leaf) incomplete = true
      }
      this.joined = joined
      this.history = history
    }
    this.ownerLimit = ownerLimit
    if (ownerLimit) {
      this.history.blockExternal()
    } else {
      for (const [key, digest] of owners) this.fileOwners.set(key, digest)
      for (const id of conflicts) this.ambiguousFiles.add(id)
      for (const id of append ? conflicts : this.ambiguousFiles) this.history.blockExternal(id)
    }
    this.history.incomplete ||= incomplete || ownerLimit || this.ambiguousFiles.size > 0
    this.leaf = leaf
    this.leafIndex = leafIndex
    this.viewSize = messages.length
    this.stamp = stamp
    this.anchor = anchor
    this.offset = read?.nextOffset ?? 0
    return this.history
  }
}
