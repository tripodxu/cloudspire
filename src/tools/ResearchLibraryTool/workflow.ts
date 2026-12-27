import { MAX_EVIDENCE_CHARS, MAX_RESEARCH_UNIT_CHARS } from '../../shared/research.js'

/**
 * The VM only sees reference descriptors. The CLI obtains resolution statuses
 * from the authorized host separately. Calling the named workflow by itself
 * cannot certify a quote, reopen a library, or schedule a model.
 */
export const PAPER_REVIEW_SCRIPT = `export const meta = {
  name: 'paper-review',
  description: 'Organize up to 32 proposed paper EvidenceLinks by claim, flag conflicting relations and gaps. Pass {links, incomplete?}. No source access or agents.',
  phases: [
    { title: 'Inventory', detail: 'check revision and passage identifiers' },
    { title: 'Reconcile', detail: 'deduplicate repeated links and retain contrary evidence' },
    { title: 'Coverage', detail: 'surface conflicts and missing evidence' },
  ],
}

phase('Inventory')
if (!Array.isArray(args?.links) || !args.links.length || args.links.length > 32) {
  return { error: 'Provide 1–32 paper evidence links.' }
}
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value)
const rows = await pipeline(args.links, (link, original, index) => {
  const ref = link?.ref
  if (!validId(link?.claimId) || !['supports', 'contradicts', 'background'].includes(link.relation) ||
    ref?.kind !== 'paper' || ref.version !== 1 || !validId(ref.scopeId) || !validId(ref.sourceId) ||
    !validId(ref.unitId) || !validId(ref.revision) || !/^[a-f0-9]{64}$/.test(ref.digest) ||
    !Number.isInteger(ref.start) || !Number.isInteger(ref.end) || ref.start < 0 ||
    ref.start >= ref.end || ref.end > ${MAX_RESEARCH_UNIT_CHARS} || ref.end - ref.start > ${MAX_EVIDENCE_CHARS}) return null
  return { index, claimId: link.claimId, relation: link.relation, source: ref.sourceId, revision: ref.revision,
    scopeId: ref.scopeId, digest: ref.digest }
})
if (rows.some(row => !row) || new Set(rows.map(row => row.scopeId)).size !== 1) {
  return { error: 'Expected paper evidence from one scope.' }
}

phase('Reconcile')
const grouped = new Map()
const seen = new Set()
const unresolved = new Set(Array.isArray(args.unresolved) ? args.unresolved.slice(0, 32) : [])
let duplicates = 0
for (const row of rows) {
  const key = JSON.stringify([row.claimId, row.relation, row.digest])
  if (!grouped.has(row.claimId)) {
    grouped.set(row.claimId, { claimId: row.claimId, supports: [], contradicts: [], background: [], unresolved: [] })
  }
  const group = grouped.get(row.claimId)
  if (unresolved.has(row.index)) group.unresolved.push(row.index)
  else if (seen.has(key)) duplicates++
  else {
    seen.add(key)
    group[row.relation].push(row.index)
  }
}

phase('Coverage')
const claims = Array.from(grouped.values(), group => {
  const occurrences = [...group.supports, ...group.contradicts, ...group.background]
  const sources = new Set(occurrences.map(i => rows[i].source))
  const revisions = new Set(occurrences.map(i => JSON.stringify([rows[i].source, rows[i].revision])))
  return { ...group, sources: sources.size, mixedRevisions: revisions.size > sources.size,
    conflictingRelations: !!(group.supports.length && group.contradicts.length),
    missingSupport: !group.supports.length }
})
return { kind: 'proposed-relations', claims, duplicates, incomplete: args.incomplete === true || unresolved.size > 0 }
`
