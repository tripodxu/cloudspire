import { z } from 'zod/v4'
import { researchIdSchema as id } from '../../../../shared/research.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { citationSchema, normalizeArxiv, normalizeDoi, type Citation } from './bibliography.js'
import { matchesArxivDoi } from './discoveryIdentity.js'
import {
  combineFields, compareIdentifiers, disputedDraft, disputedTitle, editionKind, labelPatch, recordAlternative, withoutRaw, type Paper,
} from './model.js'
import { createPaperEnricher } from './enrichment.js'
import { type Operation } from './ingest.js'
import { selectionSchema } from './operations.js'
import { reviewPicks, type PaperAccess } from './reading.js'

export const editBase = z.strictObject({ requestId: id, expectedRevision: id })
export const editSchema = editBase.extend({
  citation: citationSchema.omit({ source: true, raw: true }).optional(),
  // Explicitly clearing a field also locks it against provider refills.
  clear: z.array(citationSchema.keyof().exclude(['raw', 'source'])).max(32).optional(),
  labels: labelPatch.optional(),
  edition: z.enum(['preprint', 'published', 'other']).optional(),
})
export const enrichmentSchema = editBase.extend({
  network: z.literal(true), provider: z.enum(['crossref', 'arxiv']),
})

// These operations only append conflicts and never modify notes or files.
// A duplicate receipt must not stale the user's reviewed sources or chat.
function metadata(paper: Paper) {
  return JSON.stringify([paper.workId, paper.edition, paper.citation, paper.provenance, paper.labels, paper.alternatives.length])
}

function saveMetadata(op: Operation, paper: Paper, previous: string) {
  return previous === metadata(paper) ? { id: paper.id, revision: paper.revision } : op.store.update(paper)
}

// A provider lookup belongs to the identifier used for that lookup. Retire
// stale fields into the same 'previous' record as the corrected identifier.
// Clearing a field or writing a replacement in this edit takes precedence.
function retireLookup(paper: Paper, before: Citation) {
  const current = paper.citation
  const alias = normalizeArxiv(before.doi ?? '')
  // A resolver link can supply both identifiers on import. If one side
  // goes away, retire its implicit counterpart and the lookup it keyed.
  if (alias && before.doi !== current.doi && current.arxiv === alias && paper.provenance.arxiv !== 'user') {
    delete current.arxiv
    delete paper.provenance.arxiv
  }
  if (alias && before.arxiv !== current.arxiv && current.doi === before.doi && paper.provenance.doi !== 'user' &&
      (!current.arxiv || !matchesArxivDoi(current.arxiv, current.doi))) {
    delete current.doi
    delete paper.provenance.doi
  }
  const doiChanged = !!before.doi && before.doi !== current.doi
  const draftChanged = !!before.arxiv && before.arxiv !== current.arxiv
  if (!doiChanged && !draftChanged) return
  const url = before.url ?? ''
  for (const key of Object.keys(before)) {
    const origin = paper.provenance[key]
    if (origin === 'user' || key === 'source') continue
    const provider = origin === 'arxiv' && draftChanged || origin === 'crossref' && doiChanged
    const oldLink = key === 'url' && (doiChanged && normalizeDoi(url) === before.doi ||
      draftChanged && normalizeArxiv(url) === before.arxiv)
    if (provider || oldLink || key === 'abstract') {
      delete current[key]
      delete paper.provenance[key]
    }
  }
}

export function editPaper(op: Operation, paperId: string, input: z.output<typeof editSchema>) {
  op.check()
  return op.store.receipt(op.actor, input.requestId, ['edit', paperId, input], () => {
    const paper = op.store.require(paperId, input.expectedRevision)
    const snapshot = metadata(paper)
    const edition = paper.edition
    if (input.labels) paper.labels = { ...paper.labels, ...input.labels }
    if (input.edition) {
      paper.edition = input.edition
      paper.provenance.edition = 'user'
    }
    const previousIds = { doi: paper.citation.doi, arxiv: paper.citation.arxiv }
    const changes = input.citation ?? {}
    const clear = input.clear ?? []
    if (Object.keys(changes).length || clear.length) {
      const before = withoutRaw(paper.citation)
      for (const field of clear) {
        delete paper.citation[field]
        paper.provenance[field] = 'user'
      }
      for (const [field, value] of Object.entries(changes)) {
        if (value !== undefined) {
          paper.citation[field] = value
          paper.provenance[field] = 'user'
        }
      }
      retireLookup(paper, before)
      // A correction records only the replaced fields. A title correction
      // must not make another persisted copy of a long abstract.
      const previous = Object.fromEntries(Object.entries(before).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(paper.citation[key])))
      if (Object.keys(previous).length) recordAlternative(paper, previous, 'previous')
    }
    if (paper.edition === 'other' && !paper.provenance.edition) paper.edition = editionKind(paper.citation)
    if (edition !== paper.edition || previousIds.doi !== paper.citation.doi || previousIds.arxiv !== paper.citation.arxiv) {
      const { doi, arxiv } = paper.citation
      const candidates = op.store.candidates({ doi, arxiv })
      const collision = candidates.some(p => p.id !== paper.id && p.edition === paper.edition &&
        compareIdentifiers(p, paper.citation, paper.edition))
      if (collision || candidates.length > 64) throw new ApiError(409, 'Identifier already in library', 'AMBIGUOUS_EDITION')
      op.store.reconcileWork(paper, previousIds)
    }
    return saveMetadata(op, paper, snapshot)
  })
}

const groups = ['collections', 'tags', 'categories', 'topics'] as const
export const organizeSchema = z.strictObject({
  requestId: id,
  expectedPicks: selectionSchema.min(1),
  mode: z.enum(['add', 'remove']),
  changes: labelPatch.pick({ status: true, collections: true, tags: true, categories: true, topics: true })
    .extend({ folder: z.string().trim().min(1).max(512).optional() })
    .refine(c => Object.keys(c).length > 0 && groups.every(key => c[key]?.length !== 0)),
})

/** Only user-maintained classifications are editable as a batch. Validate
 * every reviewed source first, then update each distinct edition once. */
export function organizePapers(op: PaperAccess, input: z.output<typeof organizeSchema>) {
  op.check()
  return op.store.receipt(op.actor, input.requestId, ['organize', input], () => {
    reviewPicks(op, input.expectedPicks)
    const editions = new Map(input.expectedPicks.map(pick => [pick.id, pick.revision]))
    const changedIds: string[] = []
    const { changes } = input
    for (const [id, revision] of editions) {
      op.check()
      const paper = op.store.require(id, revision)
      const labels = paper.labels
      let modified = false
      for (const key of groups) {
        const names = changes[key]
        if (!names) continue
        const values = new Set(labels[key])
        for (const name of names) {
          if (input.mode === 'add') values.add(name)
          else values.delete(name)
        }
        if (values.size === labels[key].length) continue
        labels[key] = [...values]
        modified = true
      }
      if (changes.status && changes.status !== labels.status) {
        labels.status = changes.status
        modified = true
      }
      if (changes.folder && changes.folder !== labels.folder) {
        labels.folder = changes.folder
        modified = true
      }
      if (modified) changedIds.push(op.store.update(paper).id)
    }
    return { total: editions.size, changedIds }
  })
}

const remote = createPaperEnricher()

function disputedIdentifiers(current: Citation, candidate: Citation) {
  if (disputedDraft(current, candidate)) return true
  // The repository DOI of a preprint and its publication DOI can coexist.
  // Two different publication DOIs must not share a new abstract or authors.
  return !!(current.doi && candidate.doi && current.doi !== candidate.doi &&
    !normalizeArxiv(current.doi) && !normalizeArxiv(candidate.doi))
}

export async function enrichPaper(op: Operation, paperId: string, input: z.infer<typeof enrichmentSchema>, enrich = remote) {
  op.check()
  const replay = op.store.replay<{ status: 'ok'; id: string; revision: string; conflict: boolean }>(
    op.actor, input.requestId, ['enrich', paperId, input],
  )
  if (replay) return replay
  const paper = op.store.require(paperId, input.expectedRevision)
  const canRead = () => {
    op.check()
    return op.store.get(paperId)?.revision === input.expectedRevision
  }
  const result = await enrich(paper.citation, { ...input, canRead, signal: op.signal })
  op.check()
  if (result.status !== 'ok') return result
  return op.store.receipt(op.actor, input.requestId, ['enrich', paperId, input], () => {
    const current = op.store.require(paperId, input.expectedRevision)
    const snapshot = metadata(current)
    const candidate: Citation = { ...result.citation }
    // A latest-version URL would pin a versionless ID on reimport. Keep
    // the entire response separate when its revision or publication differs.
    const incoming = editionKind(candidate)
    if (disputedIdentifiers(current.citation, candidate) ||
        incoming !== 'other' && current.edition !== 'other' && incoming !== current.edition) {
      recordAlternative(current, candidate, input.provider)
      return { status: 'ok' as const, conflict: true, ...saveMetadata(op, current, snapshot) }
    }
    const linkedPublication = current.edition === 'preprint' && candidate.doi && !current.citation.doi
    if (linkedPublication && !disputedTitle(current.citation, candidate)) {
      recordAlternative(current, candidate, input.provider)
      delete candidate.doi
    }
    const before = current.citation
    const conflict = combineFields(current, candidate, input.provider)
    op.store.reconcileWork(current, before)
    return { status: 'ok' as const, conflict: !!linkedPublication || conflict, ...saveMetadata(op, current, snapshot) }
  })
}

export function revokeAttachment(op: Operation, paperId: string, sourceId: string, input: z.infer<typeof editBase>) {
  op.check()
  return op.store.receipt(op.actor, input.requestId, ['revoke', paperId, sourceId, input], () =>
    op.store.revoke(paperId, sourceId, input.expectedRevision))
}
