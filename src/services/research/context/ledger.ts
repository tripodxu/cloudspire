import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod/v4'
import { evidenceRefSchema, researchIdSchema } from '../../../shared/research.js'
import { lockGuarded } from '../../../utils/lockfile.js'
import { fingerprint } from './history.js'

import { contextEvent, markKind } from './protocol.js'
const anchor = z.looseObject({ kind: markKind, ref: evidenceRefSchema })
const mark = anchor.extend({
  related: z.array(anchor).max(31).optional(),
  // Only live exchanges can grow after a save. Existing closed marks need
  // no migration and remain bound to the full original exchange.
  prefixRows: z.int().positive().optional(),
})
const segmentSize = 4096
const receipt = z.looseObject({ requestId: researchIdSchema, digest: researchIdSchema, revision: researchIdSchema })
// Older events have no proof of the physical call that owned an output.
// They keep their place in the sequence, but cannot re-issue that citation.
const event = z.looseObject({
  ...contextEvent.shape,
  pairBindings: z.array(z.string().regex(/^[a-f0-9]{64}$/).nullable()).max(32).optional(),
}).transform(value => {
  if (value.pairBindings || !value.refs.some(ref => ref.kind === 'tool-result')) return value
  return { ...value, pairBindings: value.refs.map(() => null) }
})
const persisted = z.looseObject({
  version: z.literal(1),
  revision: researchIdSchema,
  marks: z.record(z.string().regex(/^[a-f0-9]{64}$/), mark),
  receipts: z.array(receipt).max(segmentSize),
  events: z.array(event).max(128),
})
export type Ledger = z.infer<typeof persisted>
type Receipt = Ledger['receipts'][number]

// Keep the v1 payload intact, including unknown fields. Publish a v2 envelope
// only when a complete batch moves out of line. An older reader must reject
// it, or it could accept a previously applied request as a new mutation.
const manifest = z.looseObject({
  version: z.literal(2),
  active: persisted,
  segments: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1),
})
const segment = z.looseObject({ version: z.literal(1), receipts: z.array(receipt).length(segmentSize) })

export function anchors(mark: Ledger['marks'][string]) {
  return mark.related ? [...mark.related, { kind: mark.kind, ref: mark.ref }] : [{ kind: mark.kind, ref: mark.ref }]
}

export function pinned(kind: z.infer<typeof markKind>) {
  return kind !== 'summary' && kind !== 'archived' && kind !== 'restored'
}

// v0 is the pre-feature state (no record). Also accept an explicitly versioned
// empty scope from an older host. Reading never writes back or activates memory.
export function migrateLedger(raw: unknown): Ledger {
  if (raw === undefined || (raw && typeof raw === 'object' && 'version' in raw && raw.version === 0)) {
    const previous = raw as Record<string, unknown> | undefined
    return persisted.parse({ revision: 'initial', marks: {}, receipts: [], events: [], ...previous, version: 1 })
  }
  return persisted.parse(raw)
}

const maxBytes = 4 * 1024 * 1024

async function inspect(path: string) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (stat && (stat.isSymbolicLink() || resolve(await realpath(path)) !== resolve(path))) throw Error('unavailable')
  return stat
}

// Fast freshness check for a running session. The content digest is still
// compared under the write lock, and opening always validates the full schema.
async function versionOf(path: string) {
  const file = await inspect(path)
  if (!file) return
  if (!file.isFile() || file.nlink !== 1 || file.size > maxBytes) throw Error('unavailable')
  return [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs].join(':')
}

async function readJson(path: string): Promise<unknown> {
  const file = await inspect(path)
  if (!file) return
  if (!file.isFile() || file.nlink !== 1 || file.size > maxBytes) throw Error('unavailable')
  const handle = await open(path, 'r')
  try {
    const actual = await handle.stat()
    if (actual.dev !== file.dev || actual.ino !== file.ino || actual.size !== file.size ||
        !actual.isFile() || actual.nlink !== 1) throw Error('unavailable')
    return JSON.parse(await handle.readFile('utf8'))
  } finally {
    await handle.close()
  }
}

async function publish(path: string, value: unknown, guard: () => Promise<void>) {
  const data = JSON.stringify(value)
  if (Buffer.byteLength(data) > maxBytes) throw Error('unavailable')
  const tmp = join(dirname(path), randomUUID() + '.tmp')
  const handle = await open(tmp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await guard()
    await rename(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

function checkIds(active: Receipt[], archived: ReadonlyMap<string, Receipt>) {
  const seen = new Set<string>()
  for (const { requestId } of active) {
    if (archived.has(requestId) || seen.has(requestId)) throw Error('conflict')
    seen.add(requestId)
  }
}

// No user text, transcript copies or selection flags. Immutable keys point back
// to an exact exchange in the current branch. Future versions fail closed.
export class ContextLedger {
  readonly path: string
  private digest = fingerprint(null)
  private version?: string
  private archived = new Map<string, Receipt>()
  constructor(private root: string, scopeId: string, sessionId: string) {
    this.path = join(root, 'research', 'v1', fingerprint(scopeId), 'context', fingerprint(sessionId) + '.json')
  }

  private async read() {
    const raw = await readJson(this.path)
    const digest = fingerprint(raw ?? null)
    if (raw && typeof raw === 'object' && 'version' in raw && raw.version === 2) {
      const index = manifest.parse(raw)
      return { value: index.active, index, digest }
    }
    return { value: migrateLedger(raw), index: undefined, digest }
  }

  private segmentPath(digest: string) {
    return this.path + '.' + digest + '.receipts'
  }

  // Verify each immutable batch once when opening the session. The hot path
  // reads and rewrites only the current manifest and its bounded active tail.
  async load(signal?: AbortSignal) {
    signal?.throwIfAborted()
    const version = await versionOf(this.path)
    const { value, index, digest } = await this.read()
    const archived = new Map<string, Receipt>()
    for (const id of index?.segments ?? []) {
      signal?.throwIfAborted()
      const raw = await readJson(this.segmentPath(id))
      if (!raw || fingerprint(raw) !== id) throw Error('unavailable')
      const batch = segment.parse(raw)
      checkIds(batch.receipts, archived)
      for (const item of batch.receipts) archived.set(item.requestId, item)
    }
    signal?.throwIfAborted()
    checkIds(value.receipts, archived)
    if (version !== await versionOf(this.path)) throw Error('conflict')
    this.archived = archived
    this.version = version
    this.digest = digest
    return value
  }

  async current() {
    try {
      return await versionOf(this.path) === this.version
    } catch {
      return false
    }
  }

  archivedReceipt(requestId: string) {
    return this.archived.get(requestId)
  }

  async save(value: Ledger, permitted: () => Promise<boolean>): Promise<Ledger> {
    if (!await permitted()) throw Error('unavailable')
    const batch = value.receipts.length > segmentSize
      ? segment.parse({ version: 1, receipts: value.receipts.slice(0, segmentSize) }) : undefined
    const active = persisted.parse(batch ? { ...value, receipts: value.receipts.slice(segmentSize) } : value)
    checkIds(value.receipts, this.archived)
    const directory = dirname(this.path)
    let current = this.root
    await mkdir(current, { recursive: true, mode: 0o700 })
    if (!(await inspect(current))?.isDirectory()) throw Error('unavailable')
    for (const part of ['research', 'v1', basename(dirname(directory)), 'context']) {
      current = join(current, part)
      await mkdir(current, { mode: 0o700 }).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
      if (!(await inspect(current))?.isDirectory()) throw Error('unavailable')
    }
    const release = await lockGuarded(this.path, { realpath: false })
    const guard = async () => {
      if (!await permitted()) throw Error('cancelled')
      release.assertHeld()
    }
    try {
      const { digest, index } = await this.read()
      if (digest !== this.digest) throw Error('conflict')
      const segments = index?.segments.slice() ?? []
      if (batch) {
        const id = fingerprint(batch)
        const path = this.segmentPath(id)
        // A crash after the first rename can leave a complete but unreferenced
        // segment. Only reuse it after verifying its contents under this lock.
        const existing = await readJson(path)
        if (existing === undefined) await publish(path, batch, guard)
        else if (fingerprint(existing) !== id) throw Error('unavailable')
        segments.push(id)
      }
      const next = segments.length ? { ...index, version: 2, segments, active } : active
      await publish(this.path, next, guard)
      const version = await versionOf(this.path)
      if (!version) throw Error('unavailable')
      this.version = version
      this.digest = fingerprint(next)
      if (batch) for (const item of batch.receipts) this.archived.set(item.requestId, item)
      return active
    } finally {
      await release()
    }
  }
}
