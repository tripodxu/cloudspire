import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod/v4'
import {
  BIBLIOGRAPHY_BYTES, CITATION_LIMIT, exportPaperBibliography, normalizeArxiv, normalizeDoi,
  BibliographyError, parseBibliography, parseBibliographyRows, type Citation,
} from './bibliography.js'
import { materialKind } from './bibliographyFormats.js'
import { comparableTitle, matchesArxivDoi } from './discoveryIdentity.js'
import { editionKind, fingerprint } from './model.js'
import {
  objectKey, openZotero, requireZotero, revision, ZoteroError, type ZoteroAccess, type ZoteroClient,
} from './zoteroTransport.js'

const tag = z.string().trim().min(1).max(255).regex(/^[^\p{Cc}]+$/u)
const envelope = z.object({
  key: objectKey, version: revision,
  data: z.looseObject({
    key: objectKey.optional(), version: revision.optional(), itemType: z.string(),
    collections: z.array(objectKey), tags: z.array(z.strictObject({ tag: z.string(), type: z.int().optional() })),
    deleted: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
  }),
})
const versions = z.record(objectKey, revision)
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const identity = z.object({ ids: z.array(digest).min(1).max(2), title: digest })
const cursor = z.object({
  format: z.literal('zotero-v1'), project: z.string(), library: z.string(), collection: objectKey,
  owner: z.int().positive(), version: revision, versions, identities: z.record(objectKey, identity), omitted: z.array(objectKey),
})

type Selection = ReturnType<typeof selection>

function decode(value: unknown, mode: 'strict' | 'pull' = 'strict') {
  const { data, key, version } = envelope.parse(value)
  requireZotero((data.key === undefined || data.key === key) && (data.version === undefined || data.version === version) &&
    !['note', 'attachment', 'annotation'].includes(data.itemType), 'invalid-item')
  let citation: Citation | undefined
  try {
    citation = parseBibliography(JSON.stringify([value]), 'zotero')[0]
  } catch (error) {
    // A top-level record can lack even a title. Retry that key on pull;
    // never ignore a broken catalog during write planning or readback.
    if (mode !== 'pull' || !(error instanceof BibliographyError) || error.code !== 'invalid') throw error
    citation = {}
  }
  requireZotero(citation, 'invalid-item')
  // Minimal journal entries may have a DOI and a draft link but no venue.
  // Zotero's explicit item type is stronger than inferring a draft from that omission.
  const edition = data.itemType === 'journalArticle' || data.itemType === 'conferencePaper' ? 'published'
    : data.itemType === 'preprint' ? 'preprint' : 'other'
  return { key, version, data, ...selection(citation, edition, data) }
}
type Item = ReturnType<typeof decode>

function identifiers(citation: Citation) {
  return [
    ...(citation.doi ? ['doi:' + citation.doi] : []),
    ...(citation.arxiv ? ['arxiv:' + citation.arxiv.replace(/v\d+$/u, '')] : []),
  ]
}

// The bibliography reader exports one identifier per kind. Inspect the other
// explicit claims too: a disputed alias can block a create, never authorize it.
function selection(citation: Citation, edition = editionKind(citation), data?: Record<string, unknown>) {
  if (!data && citation.source === 'zotero' && citation.raw) {
    const row = JSON.parse(citation.raw)
    data = row.data ?? row
  }
  const aliases = new Set(identifiers(citation))
  if (citation.title) aliases.add('title:' + comparableTitle(citation.title))
  let anchored = !!citation.title && !!(citation.doi || citation.arxiv) &&
    (!citation.arxiv || matchesArxivDoi(citation.arxiv, citation.doi))
  function checkDoi(doi: string) {
    aliases.add('doi:' + doi)
    if (doi !== citation.doi) anchored = false
    const draft = normalizeArxiv(doi)
    if (draft) aliases.add('arxiv:' + draft.replace(/v\d+$/u, ''))
  }
  function checkDraft(draft: string, resolver = false) {
    aliases.add('arxiv:' + draft.replace(/v\d+$/u, ''))
    if (draft !== citation.arxiv && (resolver || draft !== citation.arxiv?.replace(/v\d+$/u, ''))) anchored = false
  }
  for (const url of [citation.url, data?.URL, data?.url]) {
    if (typeof url !== 'string') continue
    const doi = normalizeDoi(url), draft = normalizeArxiv(url)
    if (doi) checkDoi(doi)
    if (draft) checkDraft(draft, true)
  }
  for (const field of [data?.DOI, data?.doi]) {
    const doi = typeof field === 'string' && normalizeDoi(field)
    if (doi) checkDoi(doi)
  }
  for (const field of [data?.arxiv, data?.arXiv, data?.archiveID, data?.archive_location]) {
    const draft = typeof field === 'string' && normalizeArxiv(field)
    if (draft) checkDraft(draft)
  }
  if (typeof data?.extra === 'string') {
    for (const match of data.extra.matchAll(/^[ \t]*(doi|arxiv):[ \t]*(\S+)/gimu)) {
      const doi = match[1]!.toLowerCase() === 'doi'
      const id = doi ? normalizeDoi(match[2]!) : normalizeArxiv(match[2]!)
      if (!id) anchored = false
      else if (doi) checkDoi(id)
      else checkDraft(id)
    }
  }
  return { citation, edition, anchored, aliases: [...aliases] }
}

// An edition distinguishes a draft from a publication, not a chapter
// from a journal paper. A DOI and a container title can belong to either.
function itemType({ citation, edition }: Selection) {
  const kind = materialKind(citation.kind)
  if (edition === 'published') {
    if (kind === 'article' && !citation.conference) return 'journalArticle'
    if (kind === 'inproceedings') return 'conferencePaper'
  }
  if (edition === 'preprint' && (kind === 'preprint' || kind === 'misc' || kind === 'unpublished')) return 'preprint'
}

function sameEdition(selection: Selection, existing: Item) {
  const { citation: a, edition } = selection
  const { citation: b, data } = existing
  return itemType(selection) === data.itemType && itemType(existing) === data.itemType && selection.anchored && existing.anchored &&
    a.doi === b.doi && a.arxiv === b.arxiv && edition === existing.edition &&
    comparableTitle(a.title!) === comparableTitle(b.title!)
}

const papers = 'itemType=-attachment&itemType=-note&itemType=-annotation'
const pageSize = 50

// A complete version map also exposes items that left the collection, unlike
// a since-only query. Fetch bibliographic bodies only for changes and retries.
export async function pullZotero(access: ZoteroAccess, after?: string) {
  const { project, library, collection } = access
  const prior = after === undefined ? undefined : cursor.parse(JSON.parse(after).cloudspire)
  if (prior) requireZotero(prior.project === project && prior.library === library && prior.collection === collection, 'scope-mismatch')
  const client = await openZotero(access, false)
  requireZotero(!prior || prior.owner === client.owner, 'scope-mismatch')
  const path = 'collections/' + collection + '/items/top?'
  const { version, data, total } = await client.read(path + papers + '&format=versions')
  const current = versions.parse(data)
  const keys = Object.keys(current).sort()
  requireZotero(version !== undefined && version >= (prior?.version ?? 0) && (total === undefined || total === keys.length) &&
    keys.every(key => current[key]! <= version && current[key]! >= (prior?.versions[key] ?? 0)), 'incomplete-index')
  const removed = Object.keys(prior?.versions ?? {}).filter(key => !Object.hasOwn(current, key))
  const retry = new Set(prior?.omitted)
  const changed = keys.filter(key => current[key] !== prior?.versions[key] || !prior?.identities[key] || retry.has(key))
  requireZotero(changed.length <= CITATION_LIMIT, 'select-a-smaller-collection')
  const incoming: Item[] = []
  for (let start = 0; start < changed.length; start += pageSize) {
    const batch = changed.slice(start, start + pageSize)
    const page = await client.read(path + papers + '&limit=' + pageSize + '&itemKey=' + batch.join(','))
    const rows = z.array(z.unknown()).max(pageSize).parse(page.data)
    const pending = new Set(batch)
    requireZotero(page.version === version && (page.total === undefined || page.total === batch.length), 'collection-changed')
    for (const row of rows) {
      const item = decode(row, 'pull')
      requireZotero(pending.delete(item.key) && item.version === current[item.key] && !item.data.deleted &&
        item.data.collections.includes(collection), 'collection-changed')
      incoming.push(item)
    }
    requireZotero(!pending.size, 'missing-items')
  }
  // Retain fingerprints, not the contents of unchanged items. A reused
  // remote key or a DOI collision must not silently replace a prior work.
  const identities: Record<string, z.infer<typeof identity>> = {}
  const seen = new Map<string, string>()
  const disputed = new Set<string>()
  function index(key: string, markers: string[]) {
    for (const value of markers) {
      const other = seen.get(value)
      if (other && other !== key) { disputed.add(other); disputed.add(key) }
      else seen.set(value, key)
    }
  }
  for (const key of keys) {
    const known = prior?.identities[key]
    if (known) { identities[key] = known; index(key, [...known.ids, known.title]) }
  }
  for (const { key, citation, aliases, anchored } of incoming) {
    index(key, aliases.map(id => fingerprint(id)))
    if (!anchored) { disputed.add(key); continue }
    const marker = { ids: identifiers(citation).map(id => fingerprint(id)), title: fingerprint('title:' + comparableTitle(citation.title!)) }
    // An existing DOI may gain a draft link (or vice versa). Keeping just
    // the draft link cannot vouch for a replaced DOI, or a different title.
    const known = identities[key]
    if (known && (known.title !== marker.title || !known.ids.every(id => marker.ids.includes(id)))) disputed.add(key)
    identities[key] = marker
  }
  const omitted = changed.filter(key => disputed.has(key))
  for (const key of omitted) {
    const known = prior?.identities[key]
    if (known) identities[key] = known
    else delete identities[key]
  }
  const accepted = incoming.filter(item => !disputed.has(item.key)).map(({ citation, edition }) => ({
    citation, edition, provenance: { edition: 'zotero' },
  }))
  const items: unknown[] = JSON.parse(exportPaperBibliography(accepted, 'zotero'))
  const status = omitted.length || removed.length ? 'partial' : items.length ? 'ready' : 'unchanged'
  const snapshot = { cloudspire: { format: 'zotero-v1', project, library, collection, owner: client.owner,
    version, versions: current, identities, removed, omitted, status }, items }
  const output = JSON.stringify(snapshot)
  requireZotero(!output.includes(access.token) && Buffer.byteLength(output) <= BIBLIOGRAPHY_BYTES, 'unsafe-or-oversized-exchange')
  return snapshot
}

// Scan all top-level records including trash before proposing creation. Never
// treat a search hit in a note or the first page of a result as an exact match.
async function catalog(client: ZoteroClient, selected: string[][]) {
  const wanted = new Set(selected.flat())
  const seen = new Set<string>()
  const records = new Map<string, Item>()
  let version: number | undefined, total: number | undefined
  do {
    const page = await client.read('items/top?' + papers + '&includeTrashed=1&limit=' + pageSize + '&start=' + seen.size)
    version ??= page.version
    total ??= page.total
    const rows = z.array(z.unknown()).max(pageSize).parse(page.data)
    requireZotero(version !== undefined && total !== undefined && version === page.version && total === page.total &&
      (rows.length || !total) && seen.size + rows.length <= total, 'incomplete-index')
    for (const row of rows) {
      const item = decode(row)
      requireZotero(item.version <= version && !seen.has(item.key), 'incomplete-index')
      seen.add(item.key)
      if (item.aliases.some(term => wanted.has(term))) records.set(item.key, item)
    }
  } while (seen.size < total)
  return { version, records, seen }
}

type Action = {
  row: number; title?: string; kind: 'review' | 'unchanged' | 'add' | 'create'
  reason?: string; key?: string; version?: number; observedVersion?: number; body?: Record<string, unknown>
  outcome?: 'verified' | 'failed' | 'conflict' | 'unverified' | 'skipped'
}

function action(selection: Selection, row: number, matches: Item[], duplicate: boolean, collection: string, tags: string[]): Action {
  const { citation } = selection
  const { title, doi, arxiv } = citation
  const review = (reason: string): Action => ({ row, title, kind: 'review', reason })
  if (!selection.anchored) return review('check-title-and-identifier')
  if (duplicate || matches.length > 1) return review('ambiguous')
  const existing = matches[0]
  const additions = tags.map(tag => ({ tag }))
  if (!existing) {
    // Create a minimal bibliographic stub. Never upload a source file, abstract,
    // author list, saved link, notes, or implicit tags from the selected export.
    const type = itemType(selection)
    if (!(type === 'preprint' && arxiv || type === 'journalArticle' && doi)) return review('unsupported-edition')
    return { row, title, kind: 'create', body: {
      itemType: type, title, ...(doi && { DOI: doi }), ...(arxiv && { extra: 'arXiv: ' + arxiv }),
      tags: additions, collections: [collection], relations: {},
    } }
  }
  if (existing.data.deleted || !sameEdition(selection, existing)) return review('different-or-deleted-edition')
  const { key, version, data } = existing
  const extra = additions.filter(t => !data.tags.some(old => old.tag === t.tag))
  const body = {
    ...(!data.collections.includes(collection) && { collections: [...data.collections, collection] }),
    ...(extra.length && { tags: [...data.tags, ...extra] }),
  }
  return Object.keys(body).length ? { row, title, key, version, kind: 'add', body }
    : { row, title, key, version, kind: 'unchanged' }
}

const written = z.object({
  successful: z.record(z.string(), z.object({ key: objectKey })).optional(),
  success: z.record(z.string(), objectKey).optional(),
  failed: z.record(z.string(), z.unknown()),
})

// Compare the remote fields themselves. Citation parsing shortens dates to
// years and may discard creator roles or other publication metadata. The
// envelope, collection memberships and tags are checked separately.
const nonBibliographic = new Set(['key', 'version', 'dateModified', 'deleted', 'collections', 'tags'])
function preservedMetadata(before: Item, after: Item) {
  return Object.entries(before.data).every(([field, value]) =>
    nonBibliographic.has(field) || isDeepStrictEqual(value, after.data[field]))
}

// A lost response is not evidence of failure. Never replay an uncertain
// create. A fresh preview will match items already present on the next run.
async function apply(client: ZoteroClient, actions: Action[], input: Selection[], remote: Awaited<ReturnType<typeof catalog>>,
  collection: string, tags: string[]) {
  const creates = actions.filter(a => a.kind === 'create')
  const updates = actions.filter(a => a.kind === 'add')
  const inspect = async (a: Action) => {
    const response = await client.read('items/' + objectKey.parse(a.key))
    const item = decode(response.data)
    requireZotero(item.key === a.key && response.version === item.version, 'inconsistent-item')
    a.observedVersion = item.version
    return item
  }
  const verify = async (a: Action, assigned?: number) => {
    const item = await inspect(a)
    const prior = remote.records.get(a.key!)
    if (prior && !preservedMetadata(prior, item)) {
      a.reason = 'metadata-changed'
      return false
    }
    return !item.data.deleted && item.version === assigned && item.version > (a.version ?? remote.version) &&
      sameEdition(input[a.row - 1]!, item) && item.data.collections.includes(collection) &&
      tags.every(tag => item.data.tags.some(t => t.tag === tag)) &&
      (!prior || prior.data.collections.every(key => item.data.collections.includes(key)) &&
        prior.data.tags.every(t => item.data.tags.some(u => u.tag === t.tag && (u.type ?? 0) === (t.type ?? 0))))
  }
  for (const a of [...creates, ...updates]) a.outcome = 'skipped'
  if (creates.length) {
    for (const a of creates) a.outcome = 'unverified'
    try {
      const receipt = await client.create(remote.version, creates.map(a => a.body))
      const result = written.parse(receipt.data)
      const keys = new Set<string>()
      for (const [i, a] of creates.entries()) {
        if (Object.hasOwn(result.failed, i)) { a.outcome = 'failed'; continue }
        const key = result.successful?.[i]?.key ?? result.success?.[i]
        if (!key || keys.has(key) || remote.seen.has(key)) continue
        keys.add(key)
        a.key = key
        try {
          if (await verify(a, receipt.version)) a.outcome = 'verified'
        } catch {
          a.reason = 'readback-failed'
        }
      }
    } catch (error) {
      const conflict = error instanceof ZoteroError && error.message === 'version-conflict'
      if (conflict) await client.read('items/top?format=versions').catch(() => {})
      for (const a of creates) {
        if (conflict) a.outcome = 'conflict'
        a.reason = error instanceof ZoteroError ? error.message : 'invalid-receipt'
      }
    }
    if (creates.some(a => a.outcome !== 'verified')) return
  }
  for (const a of updates) {
    a.outcome = 'unverified'
    try {
      const receipt = await client.update(a.key!, a.version!, a.body)
      if (await verify(a, receipt.version)) a.outcome = 'verified'
    } catch (error) {
      a.reason = error instanceof ZoteroError ? error.message : 'invalid-receipt'
      if (a.reason === 'version-conflict') {
        a.outcome = 'conflict'
        await inspect(a).catch(() => {})
      }
    }
    if (a.outcome !== 'verified') return
  }
}

export async function syncZotero(access: ZoteroAccess, source: string, labels: string[], approve?: string) {
  const input = parseBibliographyRows(source).map(({ citation, edition }) => selection(citation, edition))
  requireZotero(input.length <= 50 && !source.includes(access.token), 'invalid-selection')
  const tags = [...new Set(z.array(tag).max(32).parse(labels))]
  const { project, library, collection } = access
  const client = await openZotero(access, approve !== undefined)
  const selected = input.map(row => row.aliases)
  const remote = await catalog(client, selected)
  const actions = input.map((paper, i) => {
    const wanted = new Set(paper.aliases)
    const overlaps = (terms: string[]) => terms.some(term => wanted.has(term))
    return action(paper, i + 1, [...remote.records.values()].filter(item => overlaps(item.aliases)),
      selected.some((other, j) => j !== i && overlaps(other)), collection, tags)
  })
  const report = { library, collection, collectionVersion: client.collectionVersion, version: remote.version, actions }
  const expected = fingerprint(JSON.stringify([project, client.owner, fingerprint(source), tags, report]))
  requireZotero(!JSON.stringify(report).includes(access.token), 'credential-in-data')
  if (approve === undefined) return { status: 'preview', ...report, approve: expected }
  requireZotero(approve === expected, 'stale-preview')
  await apply(client, actions, input, remote, collection, tags)
  const partial = actions.some(a => a.kind === 'review' || a.outcome && a.outcome !== 'verified')
  return { status: partial ? 'partial' : 'applied', ...report, approve: undefined }
}
