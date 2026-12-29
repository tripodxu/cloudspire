import { createEvidenceRef } from '../../../../services/research/evidence.js'
import {
  MAX_EVIDENCE_CHARS, researchQuerySchema, researchUnitKeySchema,
  type EvidenceRef, type ResearchQuery, type ResearchSource, type ResearchUnit, type ResearchUnitKey,
} from '../../../../shared/research.js'
import { fingerprint, type Paper } from './model.js'
import { originalRange } from './textMatch.js'
import type { PaperStore, StoredSource } from './storage.js'
import type { PaperUnit } from './pdf.js'
import { uncertainPdfNotation, type NotationSpan } from './pdfLayout.js'

type Snapshot = { revision: string; count: number; incomplete: boolean }
export type PaperReader = {
  generation(): string
  // Optional short, synchronous snapshot. Readers with async inspection
  // (including the integration fixtures) can omit this completely.
  readBatch?<T>(operation: () => T): T
  inspect(sourceId: string, signal: AbortSignal): Snapshot | null | Promise<Snapshot | null>
  scan(sourceId: string, query: string, offset: number, limit: number, count: number): {
    rows: { ordinal: number; unitId: string; body: string }[]
    // First unexamined ordinal, or count if no further rows remain.
    scanned: number
  }
  read(sourceId: string, unitId: string): (Pick<PaperUnit, 'text' | 'unitId'> & Partial<Pick<PaperUnit, 'boxes' | 'method'>>) | null
}
export type PaperSourceOptions = {
  scopeId: string
  // Issued by the host. Rotate it on every selection or session change.
  grantId: string
  selected: readonly { sourceId: string; revision: string }[]
  canRead: (sourceId: string, revision: string) => boolean
  reader: PaperReader
}
export type ReadExternal = (relative: string, signal: AbortSignal) => Promise<Uint8Array>

function pendingInspection(value: ReturnType<PaperReader['inspect']>): value is Promise<Snapshot | null> {
  return !!value && 'then' in value
}

function matchesOriginal(source: StoredSource, bytes?: Uint8Array): bytes is Uint8Array {
  return !!bytes && bytes.length === source.attachment.size && fingerprint(bytes) === source.attachment.fingerprint
}

export async function originalBytes(store: PaperStore, source: StoredSource, external: ReadExternal, signal: AbortSignal) {
  signal.throwIfAborted()
  const bytes = source.external
    ? await external(source.external, signal)
    : store.managed(source.attachment.fingerprint)
  signal.throwIfAborted()
  if (!matchesOriginal(source, bytes) ||
      store.source(source.attachment.sourceId)?.attachment.revision !== source.attachment.revision) return null
  return bytes
}

// A portable restore only migrates a citation after reading its exact
// restored revision and validating its digest in the original scope.
export function rebindArchivedNotes(store: PaperStore, paper: Paper, from: string, sourceId?: string) {
  if (store.scopeId === from) return false
  let changed = false
  for (const note of paper.notes) for (const link of note.links) {
    const ref = link.ref
    if (ref.kind !== 'paper' || ref.scopeId !== from || sourceId && sourceId !== ref.sourceId ||
        store.source(ref.sourceId)?.attachment.revision !== ref.revision) continue
    const saved = store.unit(ref.sourceId, ref.unitId)
    if (!saved) continue
    const old = { scopeId: from, kind: ref.kind, sourceId: ref.sourceId, unitId: ref.unitId, revision: ref.revision, text: saved.text }
    try {
      if (createEvidenceRef(old, ref.start, ref.end).digest !== ref.digest) continue
      link.ref = createEvidenceRef({ ...old, scopeId: store.scopeId }, ref.start, ref.end)
      changed = true
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
    }
  }
  return changed
}

export function storageReader(store: PaperStore, external: ReadExternal, review?: string): PaperReader {
  // Only one evidence review may reuse a verified managed file. Never
  // retain its bytes, cache external access or skip reading a quoted unit.
  const checked = review ? new Map<string, StoredSource>() : undefined
  function lookup(sourceId: string) {
    if (review && store.readStamp() !== review) return null
    return checked?.get(sourceId) ?? store.source(sourceId)
  }
  function verified(sourceId: string) {
    const source = lookup(sourceId)
    if (!source) return false
    if (source.external || checked?.has(sourceId)) return true
    if (!matchesOriginal(source, store.managed(source.attachment.fingerprint))) return false
    checked?.set(sourceId, source)
    return true
  }

  return {
    generation: () => store.generation(),
    readBatch: operation => store.readBatch(operation),
    inspect(sourceId, signal) {
      signal.throwIfAborted()
      const source = lookup(sourceId)
      if (!source) return null
      const { revision, count, quality, failedPages, fingerprint, size } = source.attachment
      const info = { revision, count, incomplete: quality !== 'text' || !!failedPages.length || !count }
      if (!source.external) return store.hasManaged(fingerprint, size) ? info : null
      // Open the external file only after releasing the SQLite read lock.
      return Promise.resolve().then(async () => await originalBytes(store, source, external, signal) ? info : null)
    },
    scan(sourceId, ...args) {
      const batch = store.matches(sourceId, ...args)
      if (batch.rows.length && !verified(sourceId)) throw new Error('Original changed')
      return batch
    },
    read: (source, unit) => verified(source) ? store.unit(source, unit) : null,
  }
}

export function paperRef(unit: ResearchUnit, range?: [number, number]): EvidenceRef {
  const [from, to] = range ?? [0, 1]
  const width = range ? Math.max(320, to - from) : MAX_EVIDENCE_CHARS
  let start = Math.max(0, from - Math.floor((width - (to - from)) / 2))
  let end = Math.min(unit.text.length, start + width)
  if (start && /[\uDC00-\uDFFF]/u.test(unit.text[start]!)) start++
  if (end < unit.text.length && /[\uDC00-\uDFFF]/u.test(unit.text[end]!)) end--
  if (start > from || end < to) { start = from; end = to }
  return createEvidenceRef(unit, start, end)
}

function cursorPosition(cursor: string | undefined, binding: string, sources: number) {
  if (!cursor) return { index: 0, ordinal: 0 }
  const match = /^(\d{1,3})\.(\d{1,9})\.([a-f0-9]{64})$/.exec(cursor)
  if (!match || Number(match[1]) >= sources ||
      fingerprint(binding + ':' + match[1] + '.' + match[2]) !== match[3]) throw new Error('Expired cursor')
  return { index: Number(match[1]), ordinal: Number(match[2]) }
}

// Only a requesting model projection collects offsets during its existing
// authorized read. The shared ResearchUnit and its digest stay unchanged.
export type ReadPaperUnit = (key: ResearchUnitKey, signal: AbortSignal, notation?: NotationSpan[]) => Promise<ResearchUnit | null>

/** A capability, not a database. Bind once per user-selected collection. */
export function createPaperSource(options: PaperSourceOptions): {
  kind: 'paper'; readUnit: ReadPaperUnit; search: NonNullable<ResearchSource['search']>
} {
  const { scopeId, grantId, reader, canRead } = options
  const selected = new Map(options.selected.map(s => [s.sourceId, s.revision]))
  const permitted = (source: string, signal: AbortSignal) => {
    const revision = selected.get(source)
    return !signal.aborted && !!revision && canRead(source, revision)
  }
  return {
    kind: 'paper',
    async readUnit(input, signal, notation) {
      const parsed = researchUnitKeySchema.safeParse(input)
      if (!parsed.success || input.scopeId !== scopeId || input.kind !== 'paper' || !permitted(input.sourceId, signal)) return null
      const { sourceId, unitId } = parsed.data
      const before = reader.generation()
      const current = await reader.inspect(sourceId, signal)
      if (!current || current.revision !== selected.get(sourceId) || !permitted(sourceId, signal) || reader.generation() !== before) return null
      const unit = reader.read(sourceId, unitId)
      if (!unit || unit.unitId !== unitId || !permitted(sourceId, signal) || reader.generation() !== before) return null
      if (notation) notation.push(...uncertainPdfNotation(unit))
      // Returning the currently authorized revision lets resolveEvidence
      // reject an old ref as stale without disclosing the replacement quote.
      return { kind: 'paper', scopeId, sourceId, revision: current.revision, unitId, text: unit.text }
    },
    async search(input: ResearchQuery, signal: AbortSignal) {
      const { query, sourceIds, limit, cursor } = researchQuerySchema.parse(input)
      const ids = [...new Set(sourceIds)]
      const check = () => {
        if (!ids.every(s => permitted(s, signal))) throw new Error('Unavailable selection')
      }
      const read = <T>(run: () => T) => reader.readBatch ? reader.readBatch(run) : run()
      const generation = read(() => { check(); return reader.generation() })
      const binding = JSON.stringify([scopeId, grantId, generation, query, limit, ids, [...selected]])
      const position = cursorPosition(cursor, binding, ids.length)
      const refs: EvidenceRef[] = []
      let incomplete = false
      let nextCursor: string | undefined
      function collect(i: number, current: Snapshot | null) {
        const sourceId = ids[i]!
        if (!permitted(sourceId, signal)) throw new Error('Selection changed')
        if (!current || current.revision !== selected.get(sourceId) || reader.generation() !== generation) throw new Error('Source changed')
        const offset = i === position.index ? position.ordinal : 0
        incomplete ||= current.incomplete
        const window = limit - refs.length + 1
        const batch = reader.scan(sourceId, query, offset, window, current.count)
        for (const row of batch.rows) {
          if (refs.length === limit) {
            nextCursor = i + '.' + row.ordinal
            break
          }
          const range = originalRange(row.body, query, MAX_EVIDENCE_CHARS)
          if (!range) { incomplete = true; continue }
          refs.push(paperRef({
            kind: 'paper', scopeId, sourceId, revision: current.revision, unitId: row.unitId, text: row.body,
          }, range))
        }
        if (nextCursor) return
        // A capped scan may have spent its lookahead on a passage too
        // long to quote. Resume after the last consumed row even with
        // readers that report the whole indexed source as scanned.
        const last = batch.rows.at(-1)
        const scanned = last && batch.rows.length >= window ? Math.min(batch.scanned, last.ordinal + 1) : batch.scanned
        if (scanned < current.count) {
          incomplete = true
          if (scanned > offset) {
            nextCursor = i + '.' + scanned
          }
        }
      }

      // Group the common managed-file path, preserving all authorization
      // checks. Never keep a transaction open while awaiting another reader.
      let index = position.index
      while (index < ids.length && !nextCursor) {
        const pending = read(() => {
          const end = Math.min(index + 16, ids.length)
          while (index < end && !nextCursor) {
            const sourceId = ids[index]!
            if (!permitted(sourceId, signal)) throw new Error('Selection changed')
            const current = reader.inspect(sourceId, signal)
            if (pendingInspection(current)) return { inspection: current }
            collect(index++, current)
          }
        })
        if (pending) {
          const current = await pending.inspection
          read(() => collect(index++, current))
        } else if (!nextCursor && index < ids.length) {
          await new Promise<void>(resolve => setImmediate(resolve))
        }
      }
      // A caller may cancel immediately after starting a synchronous search.
      await Promise.resolve()
      read(() => {
        check()
        if (reader.generation() !== generation) throw new Error('Selection changed')
      })
      return { refs, incomplete, ...(nextCursor ? { nextCursor: nextCursor + '.' + fingerprint(binding + ':' + nextCursor) } : {}) }
    },
  }
}
