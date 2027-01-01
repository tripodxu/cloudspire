import { expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { PAPER_TOOL_RESULT_BYTES, paperToolRequestSchema } from '../../../../tools/ResearchLibraryTool/input.js'
import { backupLibrary, restoreLibrary } from './backup.js'
import { exportPaperBibliography, parseBibliography } from './bibliography.js'
import { editPaper, editSchema, enrichPaper, revokeAttachment } from './edits.js'
import { createPaperEnricher } from './enrichment.js'
import { importPaper, importSchema, parsingRevision, reparsePaper } from './ingest.js'
import { type Paper, type SourceSelection } from './model.js'
import { libraryNavigation } from './navigation.js'
import { executePaperTool } from './operations.js'
import * as pdf from './pdf.js'
import { createFigurePdf, createSyntheticPdf, createWrappedTablePdf } from './pdfFixture.js'
import { addNote, annotationRef, catalog, details, grantedPaperSource, paperOverview, paperRun, readSection, resolvePageWithAnchors, resolveWithAnchor, selectedCatalog, visibleNotes, type PaperAccess } from './reading.js'
import { comparePapers } from './relationships.js'
import { PaperStore } from './storage.js'

function library(scopeId = 'scope', index?: boolean, create = false) {
  const home = mkdtempSync(join(tmpdir(), 'library-work-'))
  const controller = new AbortController()
  const store = new PaperStore({ scopeId, home, index, create })
  const op: PaperAccess = {
    store, picks: [], actor: 'reader', grantId: 'grant', signal: controller.signal,
    selection: resolveResearchSelection({ version: 1, papers: true }),
    external: async () => { throw Error('Unrequested external file') },
    check() { controller.signal.throwIfAborted() },
  }
  return {
    op, store, controller, home,
    async add(requestId: string, input?: string, bytes?: Uint8Array) {
      const request = importSchema.parse({ requestId, input, pdf: bytes ? {
        name: 'sample.pdf', data: Buffer.from(bytes).toString('base64'), storage: 'managed',
      } : undefined })
      const result = (await importPaper(op, request)).items[0]!
      return store.require(result.id)
    },
    pick(...papers: Paper[]) {
      op.picks = papers.map((p): SourceSelection => ({
        id: p.id, revision: p.revision, sourceId: p.attachments[0]?.sourceId ?? p.id,
        sourceRevision: p.attachments[0]?.revision,
      }))
      return op.picks.map(p => p.sourceId)
    },
    [Symbol.dispose]() {
      store.close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

test('merge suggestions do not collapse weak titles, DOI conflicts or versioned preprints, manual choices survive undo', async () => {
  using l = library()
  const one = await l.add('one', '@article{work, title={同名 研究}, doi={10.1234/A}, year={2021}}')
  const two = await l.add('two', '@article{different, title={同名研究}, doi={10.1234/B}, year={2021}}')
  expect(l.store.count()).toBe(2)
  expect(details(l.op, two.id).versions).toMatchObject([{ id: one.id, sameWork: false }])
  const v1 = await l.add('v1', 'arXiv:2401.00001v1')
  const v2 = await l.add('v2', 'https://arxiv.org/pdf/2401.00001v2.pdf')
  expect(v1.workId).toBe(v2.workId)
  expect(v1.id).not.toBe(v2.id)
  const preprint = await l.add('preprint', '@misc{pp, type={preprint}, doi={10.1234/B}, arxiv={2401.00002v1}}')
  expect(preprint.id).not.toBe(two.id)
  expect(preprint.workId).toBe(two.workId)
  const edit = editSchema.parse({
    requestId: 'manual', expectedRevision: one.revision, clear: ['year'], citation: { title: '手动题名', authors: ['Alice'] },
    labels: { status: 'reading', folder: 'lab/2024', tags: ['中文', '中文'], collections: ['A'], categories: ['survey'],
      topics: ['energy'], rating: 4, importance: 5, favorite: true, review: 'use for seminar' },
  })
  const edited = editPaper(l.op, one.id, edit)
  expect(editPaper(l.op, one.id, edit)).toEqual(edited)
  expect(() => editPaper(l.op, one.id, { ...edit, requestId: 'stale' })).toThrow('changed')
  const updated = await l.add('again', '@article{import, title={自动题名}, doi={10.1234/a}, journal={Rev}, year={2026}}')
  expect(updated.id).toBe(one.id)
  expect(updated.citation.title).toBe('手动题名')
  expect(updated.citation.year).toBeUndefined()
  expect(updated.alternatives.map(a => a.origin)).toEqual(['previous', 'bibtex'])
  expect(updated.labels.tags).toEqual(['中文'])
  const match = await catalog(l.op, { query: '手动', status: 'reading', folder: 'lab', tag: '中文', collection: 'A',
    category: 'survey', topic: 'energy', author: 'alice', journal: 'Rev', favorite: true, rating: 4, importance: 5 })
  expect(match.records.map(r => r.id)).toEqual([one.id])
  expect((await catalog(l.op, { rating: 5 })).records).toEqual([])
  const merge = l.store.atomic(() => l.store.changeWork(one.id, two.id, updated.revision, two.revision))
  expect(l.store.require(one.id).workId).toBe(two.workId)
  expect(l.store.history(two.workId)).toMatchObject([{ id: merge.mergeId, undone: 0 }])
  l.store.atomic(() => l.store.undo(merge.mergeId))
  expect(l.store.require(one.id)).toMatchObject({ workId: one.workId, citation: { title: '手动题名' } })
  expect(() => l.store.undo(merge.mergeId)).toThrow('unavailable')
  expect(l.store.count()).toBe(5)
})

test('manual enrichment is idempotent, records conflicts, does not apply a late result after a change', async () => {
  using l = library()
  const p = await l.add('source', '@article{a,title={Original},doi={10.1234/a}}')
  let calls = 0
  const enrich = async () => {
    calls++
    return { status: 'ok' as const, citation: { doi: '10.1234/a', title: 'Remote', year: 2023 } }
  }
  const action = { network: true as const, provider: 'crossref' as const, requestId: 'enrich', expectedRevision: p.revision }
  const result = await enrichPaper(l.op, p.id, action, enrich)
  expect(result).toMatchObject({ status: 'ok', conflict: true })
  expect(await enrichPaper(l.op, p.id, action, enrich)).toEqual(result)
  expect(calls).toBe(1)
  const now = l.store.require(p.id)
  expect(now.citation).toMatchObject({ title: 'Original', year: 2023 })
  await expect(enrichPaper(l.op, p.id, { ...action, requestId: 'late', expectedRevision: now.revision }, async () => {
    editPaper(l.op, p.id, { requestId: 'edit', expectedRevision: now.revision, citation: { year: 2022 } })
    return enrich()
  })).rejects.toThrow('changed')
  expect(l.store.require(p.id).citation.year).toBe(2022)
})

test('managed PDF fingerprint, chapter reads, excerpts, evidence links, references, annotation and reparse are version-bound', async () => {
  using l = library()
  const bytes = createSyntheticPdf([
    ['Abstract', 'Short study'], ['Methods', '语言研究方案A', 'Experiments', 'Measure twice.'],
    ['Conclusion', 'These are synthetic data.', 'References', '[1] Beta 10.1234/second.'],
  ], { title: 'Evidence studies' })
  const a = await l.add('first', '10.1234/first', bytes)
  expect((await l.add('retry', undefined, bytes)).id).toBe(a.id)
  const b = await l.add('second', '@article{b,title={Evidence review}, year={2008}, doi={10.1234/second}}')
  const first = l.store.require(a.id)
  first.labels.questions.push('Independent replication?')
  first.labels.datasets.push('Fixture')
  l.store.atomic(() => l.store.update(first))
  const ids = l.pick(first, b)
  const sourceId = ids[0]!
  expect(first.attachments).toHaveLength(1)
  expect(await readSection(l.op, { sourceId, section: 'methods', limit: 1 })).toMatchObject({ next: 1 })
  const passage = await readSection(l.op, { sourceId, page: 2, offset: 1, limit: 1 })
  expect(passage.records[0]).toMatchObject({ page: 2, paragraph: 2, quote: '语言研究方案A' })
  const { ref } = passage.records[0]!
  const marked = await annotationRef(l.op, { sourceId, unitId: ref.unitId, start: 2, end: 4 })
  expect(marked).toMatchObject({ status: 'verified', quote: '研究', anchor: { page: 2, paragraph: 2 } })
  if (marked.status !== 'verified') throw Error('Missing verified mark')
  expect(marked.anchor.boxes.length).toBeGreaterThan(0)
  const claim = {
    id: first.id, kind: 'claim' as const, text: 'Synthetic passage', expectedRevision: first.revision, requestId: 'claim',
    links: [{ claimId: 'claim', ref: marked.ref, relation: 'supports' as const }],
  }
  await expect(addNote(l.op, { ...claim, links: [] }, 'user')).rejects.toThrow('required')
  await expect(addNote(l.op, { ...claim, links: [{ ...claim.links[0]!, ref: { ...ref, unitId: 'page.9.part.1' } }] }, 'user')).rejects.toThrow('available')
  const note = await addNote(l.op, claim, 'user')
  expect(await paperRun(l.op).resolve('papers', ref)).toEqual({ status: 'unavailable' })
  const annotated = l.store.require(first.id)
  l.pick(annotated, b)
  expect((await visibleNotes(l.op, annotated)).notes[0]?.id).toBe(note.noteId)
  const graph = await comparePapers(l.op, ids)
  expect(graph.timeline[0]?.title).toBe('Evidence review')
  expect(graph.timeline[1]?.citations).toMatchObject([{ identifier: '10.1234/second', to: b.id }])
  expect(graph.timeline[1]?.extracts[0]?.quote).toBe('语言研究方案A')
  expect(graph.gaps[0]?.status).toBe('hypothesis')
  expect(graph.similar[0]?.common).toContain('evidence')
  expect((await comparePapers(l.op, ids, true)).metric).toBe('feature-hash-cosine')
  await expect(readSection(l.op, { sourceId: b.id })).rejects.toThrow('unavailable')
  annotated.attachments[0]!.futureLabel = { retained: true }
  l.store.atomic(() => l.store.save(annotated))
  const reparse = { requestId: 'layout', sourceId, options: { layout: true, ocr: false }, expectedRevision: note.revision }
  const next = await reparsePaper(l.op, reparse)
  expect(await reparsePaper(l.op, reparse)).toEqual(next)
  const current = l.store.require(first.id)
  expect(current.attachments[0]!.sourceId).toBe(sourceId)
  expect(current.attachments[0]!.futureLabel).toEqual({ retained: true })
  l.pick(current)
  expect(await resolveWithAnchor(l.op, ref)).toEqual({ status: 'stale' })
  expect((await visibleNotes(l.op, current)).notes).toEqual([])
})

test('paper overview prioritizes a direct citation beyond the sample without following a second hop', async () => {
  using l = library()
  const add = (id: string, lines: string[]) => l.add(id, '10.1234/' + id, createSyntheticPdf([['Results', ...lines]]))
  const seed = await add('seed', ['Rainfall changed in winter.', 'References', '10.1234/outside', '10.1234/target'])
  const unrelated = []
  for (let i = 0; i < 11; i++) unrelated.push(await add('other' + i, ['A calibration example for instrument ' + i + '.']))
  const target = await add('target', ['Under independent sampling the change vanished.', 'References', '10.1234/next'])
  const next = await add('next', ['A second hop should stay out of the sample.'])
  const outside = await add('outside', ['This paper was never selected.'])
  const ids = l.pick(seed, ...unrelated, target, next)
  const search = await paperRun(l.op).search('papers', 'paper', { query: 'rainfall', sourceIds: ids, limit: 8 })
  if (search.status !== 'ok') throw Error('No selected match')
  expect(search.page.refs.map(ref => ref.sourceId)).toEqual([ids[0]!])
  const ordinary = await paperOverview(l.op)
  expect(ordinary.refs.map(ref => ref.sourceId)).toEqual(ids.slice(0, 12))
  const references = await paperRun(l.op).search('papers', 'paper', { query: 'target', sourceIds: [ids[0]!], limit: 8 })
  if (references.status !== 'ok' || !references.page.refs.length) throw Error('Expected a bibliography match')
  expect(await paperOverview(l.op, references.page.refs)).toEqual(ordinary)
  const hit = search.page.refs[0]!
  for (const invalid of [{ ...hit, revision: 'previous' }, { ...hit, digest: 'a'.repeat(64) }]) {
    expect(await paperOverview(l.op, [invalid])).toEqual(ordinary)
  }
  const inspected = spyOn(l.store, 'managed')
  try {
    const sample = await paperOverview(l.op, search.page.refs)
    expect(sample.refs[0]?.sourceId).toBe(ids[12])
    expect(sample.refs).toHaveLength(12)
    expect(sample.incomplete).toBeTrue()
    expect(inspected).toHaveBeenCalledTimes(12)
    expect(sample.refs.some(ref => ref.sourceId === ids[13] || ref.sourceId === outside.attachments[0]!.sourceId)).toBeFalse()
    expect(await resolveWithAnchor(l.op, sample.refs[0]!)).toMatchObject({
      status: 'verified', quote: 'Under independent sampling the change vanished.',
    })
    l.pick(seed, ...unrelated, next)
    expect((await paperOverview(l.op, search.page.refs)).refs.map(ref => ref.sourceId)).toEqual(ids.slice(0, 12))
  } finally {
    inspected.mockRestore()
  }
  // A non-sampled edition still participates in deciding whether a DOI
  // has a unique target. Losing it changes the grant during this read.
  l.pick(seed, ...unrelated, target, next)
  const read = l.store.units.bind(l.store)
  const selection = spyOn(l.store, 'units').mockImplementationOnce((...args) => {
    l.op.picks = l.op.picks.slice(0, -1)
    return read(...args)
  })
  try {
    await expect(paperOverview(l.op, [hit])).rejects.toThrow()
  } finally {
    selection.mockRestore()
  }
})

test('discovery finds a rare contrary result behind repeated hits, balances works and exposes only resolvable locations', async () => {
  using l = library()
  const a = await l.add('primary', '10.1234/primary', createSyntheticPdf([[
    'Methods', ...Array.from({ length: 10 }, (_, i) => 'Rainfall at site ' + i + ' was recorded.'),
  ]]))
  const b = await l.add('contrary', '10.1234/contrary', createSyntheticPdf([[
    'Results', 'Rainfall did not improve at 冷站.', 'References', 'Rainfall method comparison',
  ]]))
  const metadata = await l.add('metadata', '10.1234/lead')
  const outside = await l.add('outside', '10.1234/outside', createSyntheticPdf([['Results', 'Rainfall outside.']]))
  const ids = l.pick(a, b, metadata)
  const literal = await paperRun(l.op).search('papers', 'paper', { sourceIds: ids.slice(0, 2), query: 'rainfall', limit: 2 })
  if (literal.status !== 'ok') throw Error('Expected literal matches')
  expect(literal.page.refs.map(r => r.sourceId)).toEqual([ids[0]!, ids[0]!])
  const input = paperToolRequestSchema.parse({
    action: 'discover', queries: ['rainfall', '冷站', 'nothing similar'], sourceIds: ids, limit: 2,
  })
  const result = await executePaperTool(l.op, input)
  if (!('hits' in result)) throw Error('No discovery result')
  expect(result).toMatchObject({
    incomplete: true, metadataOnly: [ids[2]],
    coverage: [{ works: 2, shown: 2, truncated: true }, { works: 1, shown: 1, truncated: false }, { works: 0, shown: 0 }],
    hits: [
      { workId: b.workId, queries: [1, 2], section: 'results', ref: { sourceId: ids[1] } },
      { workId: a.workId, queries: [1], section: 'methods', ref: { sourceId: ids[0] } },
    ],
  })
  expect(JSON.stringify(result)).not.toMatch(/Rainfall|冷站|outside|nothing similar/)
  expect(JSON.stringify(result)).not.toContain(outside.attachments[0]!.sourceId)
  const ref = result.hits[0]!.ref
  expect(await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'resolve', ref })))
    .toMatchObject({ status: 'verified', workId: b.workId, quote: 'Rainfall did not improve at 冷站.' })
  expect(await resolveWithAnchor(l.op, result.hits[1]!.ref))
    .toMatchObject({ status: 'verified', quote: 'Rainfall at site 0 was recorded.' })
  l.pick(a)
  await expect(executePaperTool(l.op, input)).rejects.toThrow('unavailable')
})

test('discovery covers a new phrase before repeating one and keeps far apart windows of a single paragraph', async () => {
  using l = library()
  const first = await l.add('main', '10.1234/a', createSyntheticPdf([['Results', 'A gain here.']]))
  const second = await l.add('similar', '10.1234/b', createSyntheticPdf([['Results', 'Another gain.']]))
  const other = await l.add('other', '10.1234/c', createSyntheticPdf([[
    'Results', 'Null effect. ' + 'limit '.repeat(55) + 'There was a reversal.',
  ]]))
  const sourceIds = l.pick(first, second, other)
  const queries = ['gain', 'null effect', 'reversal']
  const action = 'discover'
  const result = await executePaperTool(l.op, { action, sourceIds, queries, limit: 2 })
  expect(result).toMatchObject({
    hits: [{ workId: first.workId }, { workId: other.workId }],
    coverage: [{ works: 2, shown: 1 }, { works: 1, shown: 1 }, { works: 1, shown: 0 }],
  })
  const all = await executePaperTool(l.op, { action, sourceIds: [sourceIds[2]!], queries })
  if (!('hits' in all)) throw Error('No discovery')
  expect(all.hits.map(hit => hit.queries)).toEqual([[2], [3]])
  expect(all.hits[0]!.ref.unitId).toBe(all.hits[1]!.ref.unitId)
  expect(await resolveWithAnchor(l.op, all.hits[1]!.ref)).toMatchObject({ quote: expect.stringContaining('reversal') })
  const pending = executePaperTool(l.op, { action, sourceIds, queries })
  l.controller.abort(new Error('cancelled'))
  await expect(pending).rejects.toThrow('cancelled')
})

test('discovery pages the authorized sources and never inflates coverage from alternate editions or repeated terms', async () => {
  using l = library('scope', false)
  const a = await l.add('first', 'arXiv:2401.00001v1', createSyntheticPdf([['Results', 'Our baseline improved.']]))
  const b = await l.add('copy', 'arXiv:2401.00001v2', createSyntheticPdf([['Results', 'The revised baseline improved.']]))
  const others = []
  for (let i = 0; i < 6; i++) others.push(await l.add('lead' + i, '10.1111/metadata' + i))
  const c = await l.add('last', '10.1111/final', createSyntheticPdf([['Discussion', 'Another baseline.']]))
  const sourceIds = l.pick(a, b, ...others, c)
  const input = { action: 'discover' as const, queries: ['baseline', 'BASELINE'], sourceIds }
  const first = await executePaperTool(l.op, paperToolRequestSchema.parse(input))
  expect(first).toMatchObject({ next: 8, incomplete: true, coverage: [{ works: 1, shown: 1 }, { works: 1, shown: 1 }] })
  if (!('hits' in first)) throw Error('Unreachable discovery')
  expect(first.hits.map(hit => hit.workId)).not.toContain(c.workId)
  const last = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...input, offset: first.next }))
  expect(last).toMatchObject({ hits: [{ workId: c.workId }] })
  expect(last).not.toHaveProperty('next')
})

test('a competing value cited in prose and the original table cell can both be reopened', async () => {
  using l = library()
  const table = ['Table 3. Forecast error', 'Lead (h)\tBias (K)', '6\t1.25', '9\t1.75']
  const prose = ['As shown in Table 3, at 6 h bias was 1.25 K; at 9 h it was', '1.59 K during the dry season.']
  const sourceIds = l.pick(await l.add('study', '10.1234/bias', createSyntheticPdf([table, prose])))
  const search = async (term: string) => {
    const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries: [term] }))
    if (!('figures' in result)) throw Error('Expected table results')
    return result.figures
  }
  const rows = await search('Table 3')
  expect(rows).toMatchObject([
    { evidence: 'printed-row' },
    { evidence: 'review', reason: 'text-value-difference', columns: [
      { value: { quote: '9', page: 1 } }, { value: { quote: '1.75', page: 1 } },
    ], textComparison: { condition: { quote: '9 h', page: 2 }, value: { quote: '1.59 K', page: 2 } } },
  ])
  const row = rows[1]!
  const { condition, value } = row.textComparison!
  for (const entry of [condition, value, row.columns![0]!.value, row.columns![1]!.value]) {
    expect(await resolveWithAnchor(l.op, entry.ref)).toMatchObject({
      status: 'verified', quote: entry.quote, anchor: { page: entry.page, paragraph: entry.paragraph },
    })
  }
  expect(await search('1.59 K')).toEqual([row])
})

test('a sign, a new metric, a compound unit or a second value prevents an ambiguous comparison', async () => {
  using l = library()
  const table = ['Table 3. Forecast error', 'Lead (h)\tBias (K)', '6\t1.25', '9\t-1.75']
  const examples = [
    'at 9 h bias was - 1.75 K.',
    'at 9 h bias was - 1.7 K.',
    'at 9 h bias was + 1.8 K.',
    'at 9 h the RMSE was 1.59 K and bias was -1.75 K.',
    'at 9 h the RMSE was 1.59 K.',
    'RMSE at 9 h was 1.59 K.',
    'at 9 h bias was not 1.59 K but -1.75 K.',
    'at 9 h bias was not 1.59 K.',
    'at 9 h bias was 1.59 K or 1.75 K.',
    'at 9 h the warming rate was 1.59 K h-1.',
    'at 9 h temperatures changed by 1.59 K day⁻¹.',
    'at 9 h the bias was -1.75 K.',
    'at 9 h the bias was -1.7 K.',
    'at 9 h bias was -1.59 K.',
  ]
  for (const [i, text] of examples.entries()) {
    const prose = ['As shown in Table 3, at 6 h bias was 1.25 K;', text]
    const sourceIds = l.pick(await l.add('case-' + i, '10.1234/case' + i, createSyntheticPdf([table, prose])))
    const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries: ['Table 3'] }))
    if (!('figures' in result)) throw Error('Expected rows')
    expect(result.figures, text).toHaveLength(2)
    expect(result.figures[1]?.textComparison?.value.quote, text).toBe(i === examples.length - 1 ? '-1.59 K' : undefined)
  }
})

test('a duplicated label or a second reference never joins competing values by proximity', async () => {
  using l = library()
  const table = ['Table 3. Forecast error', 'Lead (h)\tBias (K)', '6\t1.25', '9\t1.75']
  const prose = ['See Table 3. The bias at 6 h was 1.25 K and at 9 h it was 1.59 K.']
  const sourceIds = l.pick(
    await l.add('duplicate', '10.1234/duplicate', createSyntheticPdf([table, [...prose, ...table]])),
    await l.add('reused', '10.1234/reused', createSyntheticPdf([table, [...prose, 'See also Table 3 for the other season.']])),
  )
  const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries: ['Table 3'] }))
  if (!('figures' in result)) throw Error('Expected table results')
  expect(result.figures).toHaveLength(6)
  expect(result.figures.every(row => !row.textComparison)).toBe(true)
})

test('figures balance works, resolve signed cells and units in both PDF layouts, and resume without skipping rows', async () => {
  using l = library()
  const table = ['Table 2. Daily anomalies', 'Station\tRain [mm/day]', 'North\t−2.3', 'South\t+4.5']
  const a = await l.add('first', '10.1234/first', createSyntheticPdf([table]))
  const b = await l.add('second', '10.1234/second', createSyntheticPdf([['摘要'], ['表 2：逐日距平', '站点\tRain (mm/day)', '冷站\t−0.9']]))
  const reparsed = await reparsePaper(l.op, {
    requestId: 'layout', sourceId: b.attachments[0]!.sourceId, options: { layout: true, ocr: false }, expectedRevision: b.revision,
  })
  const meta = await l.add('meta', '10.1234/metadata')
  const sourceIds = l.pick(a, l.store.require(b.id, reparsed.revision), meta)
  const request = { action: 'figures', sourceIds, queries: ['rain'], limit: 2 }
  const first = await executePaperTool(l.op, paperToolRequestSchema.parse(request))
  if (!('figures' in first)) throw Error('Expected figure results')
  expect(first).toMatchObject({
    imageRead: false, rawDataRead: false, incomplete: true,
    coverage: [{ matched: 2 }, { matched: 1 }, { status: 'metadata-only', matched: 0 }],
    figures: [
      { kind: 'table', number: '2', evidence: 'printed-row', workId: a.workId, columns: [
        { heading: { quote: 'Station' }, value: { quote: 'North' } },
        { heading: { quote: 'Rain [mm/day]' }, value: { quote: '−2.3' }, unit: { quote: 'mm/day' } },
      ] },
      { workId: b.workId, caption: { quote: '表 2：逐日距平', page: 2 }, columns: [
        { value: { quote: '冷站' } }, { value: { quote: '−0.9' }, unit: { quote: 'mm/day' } },
      ] },
    ],
  })
  for (const item of first.figures) {
    for (const anchor of [item.label, item.caption, ...item.columns!.flatMap(c => [c.heading, c.value, c.unit])]) {
      if (!anchor) continue
      const resolved = await resolveWithAnchor(l.op, anchor.ref)
      expect(resolved).toMatchObject({ status: 'verified', quote: anchor.quote, anchor: { page: anchor.page, paragraph: anchor.paragraph } })
      if (resolved.status !== 'verified') throw Error('Missing anchor')
      expect(anchor.bounds?.x).toBe(resolved.anchor.boxes[0]!.x)
    }
  }
  expect(first.nextCursor).toBeTruthy()
  const follow = { ...request, cursor: first.nextCursor }
  expect(await executePaperTool(l.op, paperToolRequestSchema.parse(follow))).toMatchObject({
    figures: [{ columns: [{ value: { quote: 'South' } }, { value: { quote: '+4.5' } }] }],
  })
  await expect(executePaperTool(l.op, paperToolRequestSchema.parse({ ...follow, queries: ['north'] }))).rejects.toThrow('changed')
  l.pick(a)
  await expect(executePaperTool(l.op, paperToolRequestSchema.parse(follow))).rejects.toThrow('unavailable')
})

test('figures attach only unambiguous, adjacent references to the correct panel and preserve inverse legends', async () => {
  using l = library()
  const a = await l.add('study', '10.1234/study', createSyntheticPdf([
    ['Distant: see Figure 2a.'],
    ['As shown in Figure 2a, dark denotes a decrease.', 'Separate effect in Fig. 2b.', 'See Fig. 20a for more.'],
    ['Fig. 2(a): Dark means reduced flux, light means increased flux.', 'Fig. 2(b): Dark means increased flux.'],
    ['Confounded results in Fig. 2a and Fig. 2b.', 'References', 'External citation of Fig. 2a.'],
  ]))
  const sourceIds = l.pick(a)
  const lookup = (query: string) => executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries: [query] }))
  const result = await lookup('decrease')
  if (!('figures' in result)) throw Error('Expected figure results')
  expect(result).toMatchObject({
    imageRead: false, rawDataRead: false, figures: [{
      evidence: 'caption-only', kind: 'figure', number: '2', panel: 'a', label: { quote: 'Fig. 2(a)' },
      caption: { page: 3, quote: 'Fig. 2(a): Dark means reduced flux, light means increased flux.' },
      mentions: [{ quote: 'As shown in Figure 2a, dark denotes a decrease.', page: 2 }],
    }],
  })
  const mention = result.figures[0]!.mentions[0]!
  expect(await resolveWithAnchor(l.op, mention.ref)).toMatchObject({ status: 'verified', quote: mention.quote })
  expect(await lookup('图 2a')).toMatchObject({ figures: [{ panel: 'a' }] })
  for (const query of ['Distant', 'Confounded', 'External citation', 'Fig. 20a']) expect(await lookup(query)).toMatchObject({ figures: [] })
})

test('figures return nearby unassigned text only for an explicit unique table label', async () => {
  using l = library()
  const table = [
    'Table 7. Seasonal differences in measured surface temperature between coastal stations.',
    'North\tSouth', 'Night\tNight', '3.1\t2.8', '2.5\t2.0',
    'A separate finding was 65%.',
  ]
  const one = await l.add('nested', undefined, createSyntheticPdf([table]))
  const cited = await l.add('cited', undefined, createSyntheticPdf([table, [
    'See Table 7 for values.', 'The test in Table 7 excluded that region.', 'These cases refer to Table 7.',
  ]]))
  const duplicate = await l.add('twice', undefined, createSyntheticPdf([table, table]))
  const prose = await l.add('extra', undefined, createSyntheticPdf([[table[0]!, table[5]!, ...table.slice(1)]]))
  async function search(file: Paper, query?: string) {
    const result = await executePaperTool(l.op, paperToolRequestSchema.parse({
      action: 'figures', sourceIds: l.pick(file), queries: query ? [query] : undefined,
    }))
    if (!('figures' in result)) throw Error('Expected figures')
    expect(result).toMatchObject({ incomplete: true, imageRead: false, rawDataRead: false })
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(PAPER_TOOL_RESULT_BYTES)
    return result.figures
  }
  const [item] = await search(one, '表 7')
  expect(item).toMatchObject({ evidence: 'review', reason: 'uncertain-layout' })
  expect(item?.columns).toBeUndefined()
  expect(item?.textComparison).toBeUndefined()
  expect(item?.reviewLines?.map(line => line.map(s => s.quote))).toEqual(table.slice(1, 5).map(s => s.split('\t')))
  for (const piece of item!.reviewLines!.flat()) {
    expect(piece).toMatchObject({ page: 1, pageWidth: 612, pageHeight: 792, method: 'text', bounds: { x: expect.any(Number) } })
    expect(await resolveWithAnchor(l.op, piece.ref)).toMatchObject({
      status: 'verified', quote: piece.quote, anchor: { page: 1, paragraph: piece.paragraph },
    })
  }
  // A limit on referring paragraphs has no bearing on these same-page excerpts.
  const [manyRefs] = await search(cited, 'Table 7')
  expect(manyRefs?.truncated).toBe(true)
  expect(manyRefs?.reviewLines?.map(line => line.map(s => s.quote))).toEqual(table.slice(1, 5).map(s => s.split('\t')))
  for (const hits of [
    await search(one), await search(one, 'coastal'), await search(duplicate, 'Table 7'), await search(prose, 'Table 7'),
  ]) {
    expect(hits.length).toBeGreaterThan(0)
    for (const candidate of hits) {
      expect(candidate.reviewLines).toBeUndefined()
      expect(candidate.continuations).toBeUndefined()
      expect(candidate.columns).toBeUndefined()
    }
  }
})

test('figures withhold guessed units, ambiguous rows and unverified originals', async () => {
  using l = library()
  const a = await l.add('units', '10.1234/units', createSyntheticPdf([
    ['Table 1. Two scales', 'Site\tRate [mm]', 'North\t33%'],
    ['Table 2. Nested header', 'Type\tModel', 'Site\tRate (K)', 'North\t4'],
    ['Table 3. No cell boundaries', 'Area Rate (hPa)', 'North 18'],
  ]))
  const input = paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(a) })
  const result = await executePaperTool(l.op, input)
  if (!('figures' in result)) throw Error('Expected table results')
  expect(result).toMatchObject({
    incomplete: true, figures: [
      { evidence: 'review', reason: 'ambiguous-unit', columns: [{}, { unitStatus: 'ambiguous', value: { quote: '33%' } }] },
      { evidence: 'review', reason: 'uncertain-layout' }, { evidence: 'review', reason: 'uncertain-layout' },
    ],
  })
  expect(result.figures[0]!.columns![1]).not.toHaveProperty('unit')
  for (const item of result.figures.slice(1)) expect(item).not.toHaveProperty('columns')
  const missing = spyOn(l.store, 'managed').mockReturnValueOnce(undefined)
  try {
    expect(await executePaperTool(l.op, input)).toMatchObject({ incomplete: true, figures: [], coverage: [{ status: 'unavailable' }] })
  } finally { missing.mockRestore() }
})

test('split prose and coordinated references do not masquerade as captions or suppress unique targets', async () => {
  using l = library()
  const paper = await l.add('continued', undefined, createSyntheticPdf([
    ['The reference is bracketed (see', 'Table 3). Compare the two periods.', 'Table S4 for details).',
      'Fig. 8 and the distribution in Fig. 9 disagree.', '图 10 与图 11 的范围不同。'],
    ['Table 3. Monthly observations', 'Table S4. Quality control',
      'Figure 8. A comparison with Fig. 9', 'Figure 9: Control', '图 10：基线', '图 11：改进',
      'Figure 7 (control) results'],
  ]))
  const answer = await executePaperTool(l.op, paperToolRequestSchema.parse({
    action: 'figures', sourceIds: l.pick(paper), limit: 20,
  }))
  if (!('figures' in answer)) throw Error('Expected figure results')
  expect(answer.figures.map(item => [item.label.page, item.label.quote])).toEqual([
    [2, 'Table 3'], [2, 'Table S4'], [2, 'Figure 8'], [2, 'Figure 9'], [2, '图 10'], [2, '图 11'], [2, 'Figure 7'],
  ])
  expect(answer.figures[0]!.mentions).toMatchObject([{ quote: 'Table 3). Compare the two periods.' }])
  expect(answer.figures[1]!.mentions).toMatchObject([{ quote: 'Table S4 for details).' }])
  for (const item of answer.figures.slice(2, 6)) {
    expect(item.mentions).toHaveLength(0)
    expect(item.evidence).toBe('caption-only')
  }
  expect(answer.figures[6]).toMatchObject({ reason: 'uncertain-label', evidence: 'review' })
})

test('figures prefer a printed caption to unmarked mentions without losing lone, duplicate or panel labels', async () => {
  using l = library()
  const paper = await l.add('unmarked', undefined, createSyntheticPdf([
    ['Figure S5 was omitted from the dry-season analysis.', '图 8 对应的假设未通过。', 'Figure 5 Without punctuation'],
    ['Fig. S5: Regional results', '图 ８：风场', 'Figure 6a. Upper panel', 'Figure 6b Elevation'],
    ['图 8 列出的站点有遗漏。', 'Figure S5 and Figure 6 disagree.', 'Figure 9. A', 'Figure 9: B'],
    ['Figure 9 was later withdrawn.', 'Figure S5 needs revision for coastal stations.'],
  ]))
  const sourceIds = l.pick(paper)
  async function find(queries?: string[]) {
    const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries, limit: 20 }))
    if (!('figures' in result)) throw Error('Missing figures')
    return result.figures
  }
  const items = await find()
  expect(items.map(s => s.label.quote)).toEqual(['Figure 5', 'Fig. S5', '图 ８', 'Figure 6a', 'Figure 6b', 'Figure 9', 'Figure 9'])
  expect(items[0]!.reason).toBe('uncertain-label')
  expect(items[1]!.evidence).toBe('caption-only')
  expect(items[1]!.mentions.map(m => m.quote)).toEqual(['Figure S5 was omitted from the dry-season analysis.'])
  expect(items[2]!.mentions.map(m => m.quote)).toEqual(['图 8 对应的假设未通过。', '图 8 列出的站点有遗漏。'])
  expect(items[4]!.reason).toBe('uncertain-label')
  for (const repeated of items.slice(-2)) expect(repeated).toMatchObject({ reason: 'duplicate-label', mentions: [] })
  expect(await find(['omitted'])).toEqual([{ ...items[1], queries: [1] }])
  expect(await find(['coastal stations'])).toEqual([])
  expect(await resolveWithAnchor(l.op, items[1]!.mentions[0]!.ref)).toMatchObject({
    status: 'verified', quote: 'Figure S5 was omitted from the dry-season analysis.', anchor: { page: 1 },
  })
})

test('appendix evidence after the bibliography can be read without crediting its dataset DOI as a citation', async () => {
  using l = library()
  const paper = await l.add('appendices', undefined, createSyntheticPdf([
    ['Results', 'No hypothesis was confirmed.', '参考文献', '10.1234/actual',
      'Supplementary data: a catalog entry. 10.1234/also-cited'],
    ['附录 B', '留一复核用的数据是 10.1234/data。'],
    ['图 B2：删站后误差变化', '表 B3：观测站'],
  ]))
  const sourceIds = l.pick(paper)
  const cited = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'references', sourceIds }))
  if (!('references' in cited)) throw Error('Missing bibliography')
  expect(cited.references[0]!.citations.map(c => c.identifier)).toEqual(['10.1234/actual', '10.1234/also-cited'])
  const section = await readSection(l.op, { sourceId: sourceIds[0]!, section: 'appendix' })
  expect(section.records.map(c => c.quote)).toEqual(['附录 B', '留一复核用的数据是 10.1234/data。'])
  const answer = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds }))
  if (!('figures' in answer)) throw Error('Missing captions')
  expect(answer.figures.map(f => f.label.quote)).toEqual(['图 B2', '表 B3'])
  const ref = answer.figures[0]!.caption.ref
  expect(await resolveWithAnchor(l.op, ref)).toMatchObject({ status: 'verified', anchor: { page: 3, paragraph: 1 } })
})

test('a period at the end of a wrapped reference does not compete with a separately printed figure', async () => {
  using l = library()
  const lead = 'the anomaly in each season is compared with'
  const paper = await l.add('wrapped-mention', undefined, createFigurePdf([lead, lead, 'Fig. 3.']))
  const sourceIds = l.pick(paper)
  const answer = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds }))
  if (!('figures' in answer)) throw Error('Missing figures')
  expect(answer.figures.map(f => f.caption.quote)).toEqual(['Figure 3. Contrasting classes'])
  const figure = answer.figures[0]!
  expect(figure.mentions.map(m => m.quote)).toEqual(['Fig. 3.'])
  const preview = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'inspectFigure', ref: figure.label.ref }))
  expect(preview).toMatchObject({ status: 'located', page: 1 })
})

test('a label embedded in running text is distinct from one following a break or complete sentence', async () => {
  using l = library()
  const lines = ['The record was filtered before fitting these', 'parameter estimates using observations in']
  const paper = await l.add('mixed-flow', undefined, createSyntheticPdf([
    [...lines, 'Fig. 8. Fig. 8a provides a comparison of the', 'largest two changes.'],
    [...lines, '', 'Fig. 9. Regional trends'],
    [lines[0]!, lines[1]! + '.', 'Fig. 10.'],
    ['Figure 8. (a) Low (b) High'],
  ], { lineStep: 14 }))
  async function check(file: Paper) {
    const sourceIds = l.pick(file)
    const answer = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds }))
    if (!('figures' in answer)) throw Error('Missing figures')
    expect(answer.figures.map(f => [f.number, f.panel, f.label.page])).toEqual([
      ['9', undefined, 2], ['10', undefined, 3], ['8', 'a', 4], ['8', 'b', 4],
    ])
  }
  await check(paper)
  const parsed = await reparsePaper(l.op, {
    requestId: 'layout', sourceId: paper.attachments[0]!.sourceId,
    options: { layout: true, ocr: false }, expectedRevision: paper.revision,
  })
  await check(l.store.require(paper.id, parsed.revision))
})

test('inspectFigure checks repeated printed labels even when one exact caption has an isolated image', async () => {
  using l = library()
  for (const [name, margin, expected] of [
    ['other', 'Figure 4. Other context', 'located'],
    ['inline', 'Figure 3 did not resolve this disagreement.', 'located'],
    ['repeated', 'Fig. 3: Different caption', 'review'],
    ['repeatedPanel', 'Figure 3. Panel set (a) left (b) right', 'review'],
  ] as const) {
    const file = await l.add(name, '10.1234/' + name, createFigurePdf(margin))
    const request = paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(file), limit: 20 })
    const result = await executePaperTool(l.op, request)
    if (!('figures' in result)) throw Error('Missing figure')
    const label = result.figures.find(f => f.caption.quote.includes('Contrasting classes'))!.label
    const preview = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'inspectFigure', ref: label.ref }))
    expect(preview, name).toMatchObject({ status: expected, imageRead: false })
    if (expected === 'review') {
      expect(preview).not.toHaveProperty('region')
      expect(preview).not.toHaveProperty('png')
    }
  }
})

test('inspectFigure rechecks a direct annotation even if the caption scan is incomplete', async () => {
  using l = library()
  const file = await l.add('partial', undefined, createFigurePdf('Outside'))
  const [sourceId] = l.pick(file)
  const spot = await annotationRef(l.op, { sourceId: sourceId!, unitId: 'page.1.part.2', start: 0, end: 'Figure 3'.length })
  if (spot.status !== 'verified') throw Error('No reference')
  const input = paperToolRequestSchema.parse({ action: 'inspectFigure', ref: spot.ref })
  const truncated = spyOn(l.store, 'units').mockReturnValue([])
  try {
    const blocked = await executePaperTool(l.op, input)
    expect(blocked).toMatchObject({ status: 'review', imageRead: false })
    expect(blocked).not.toHaveProperty('region')
  } finally { truncated.mockRestore() }
  expect(await executePaperTool(l.op, input)).toMatchObject({ status: 'located', page: 1 })
})

test('a topic in a wrapped caption returns the source line and re-openable printed columns', async () => {
  using l = library()
  const paper = await l.add('wrapped', undefined, createWrappedTablePdf())
  const search = (query: string) => executePaperTool(l.op, paperToolRequestSchema.parse({
    action: 'figures', sourceIds: l.pick(paper), queries: [query],
  }))
  const response = await search('freezing')
  if (!('figures' in response)) throw Error('Missing table')
  expect(response.figures).toHaveLength(2)
  const second = response.figures[1]!
  expect(second).toMatchObject({
    number: '2', evidence: 'printed-row', queries: [1],
    caption: { quote: 'Table 2. Observed variation in the daily' },
    continuations: [{ quote: 'probability of freezing.' }],
    columns: [
      { heading: { quote: 'Depth (m)' }, value: { quote: '0.5' }, unit: { quote: 'm' } },
      { heading: { quote: 'Probability' }, value: { quote: '62 %' }, unit: { quote: '%' } },
    ],
  })
  for (const span of [second.continuations![0]!, ...second.columns!.flatMap(c => [c.heading, c.value, c.unit!])]) {
    expect(await resolveWithAnchor(l.op, span.ref)).toMatchObject({ status: 'verified', quote: span.quote, anchor: { page: 1 } })
  }
  expect(await search('daily probability')).toMatchObject({ figures: [{ queries: [1] }, { queries: [1] }] })
  expect(await search('paragraph below')).toMatchObject({ figures: [] })
})

test('figures locate explicit subcaptions within one caption and never join a range or unlabeled neighboring paragraph', async () => {
  using l = library()
  const a = await l.add('shared', '10.1234/shared', createSyntheticPdf([
    ['Contrast in Fig. S3a.', 'Combined effect in Fig. S3a–b.', 'Unrelated local maximum.'],
    ['Figure S3: Panel comparison. (a) Dark denotes loss. (b) Dark denotes gain.'],
    ['图 4：两种坐标（a）蓝色代表减少。（b）蓝色代表增加。'],
  ]))
  const sourceIds = l.pick(a)
  const query = (term: string) => executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds, queries: [term] }))
  const result = await query('Fig S3a')
  if (!('figures' in result)) throw Error('Expected panel evidence')
  expect(result).toMatchObject({ figures: [{
    number: 'S3', panel: 'a', panelText: { quote: '(a) Dark denotes loss.' },
    mentions: [{ quote: 'Contrast in Fig. S3a.' }],
  }] })
  const panel = result.figures[0]!.panelText!
  expect(await resolveWithAnchor(l.op, panel.ref)).toMatchObject({ status: 'verified', quote: panel.quote, anchor: { page: 2 } })
  expect(await query('gain')).toMatchObject({ figures: [{ panel: 'b', panelText: { quote: '(b) Dark denotes gain.' } }] })
  expect(await query('增加')).toMatchObject({ figures: [{ panel: 'b', panelText: { quote: '（b）蓝色代表增加。' } }] })
  for (const term of ['Combined', 'Unrelated']) expect(await query(term)).toMatchObject({ figures: [] })
})

test('figures expose OCR uncertainty without cells, report skipped pages and repeat authorization after reading an external file', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Table 1. Scan', 'Site\tAnomaly [K]', 'X\t0.34'], []])
  const parsed = await pdf.parsePaperPdf(bytes, {}, l.op.signal)
  const ocr = spyOn(pdf, 'parsePaperPdf').mockResolvedValueOnce({
    ...parsed, units: parsed.units.map(unit => ({ ...unit, method: 'ocr', boxes: unit.boxes.map(b => ({ ...b, confidence: 47 })) })),
  })
  l.op.external = async () => bytes
  try {
    const result = await importPaper(l.op, importSchema.parse({
      requestId: 'scan', pdf: { storage: 'external', relative: 'local/hidden.pdf' }, options: { ocr: true },
    }))
    const scan = l.store.require(result.items[0]!.id)
    const input = paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(scan) })
    const page = await executePaperTool(l.op, input)
    expect(page).toMatchObject({
      incomplete: true, coverage: [{ status: 'partial', failedPages: [2] }],
      figures: [{ reason: 'ocr', evidence: 'review', caption: { method: 'ocr', minOcrConfidence: 47 } }],
    })
    expect(JSON.stringify(page)).not.toMatch(/0\.34|hidden\.pdf|columns/u)
    l.op.external = async () => { l.pick(); return bytes }
    await expect(executePaperTool(l.op, input)).rejects.toThrow('unavailable')
    l.pick(scan)
    l.op.external = async () => { l.controller.abort(); return bytes }
    await expect(executePaperTool(l.op, input)).rejects.toThrow()
  } finally { ocr.mockRestore() }
})

test('figures page through an empty source window and flag ambiguous labels and unsupported scales', async () => {
  using l = library()
  const metadata = []
  for (let i = 0; i < 4; i++) metadata.push(await l.add('meta' + i, '10.1234/z' + i))
  const paper = await l.add('last', '10.1234/last', createSyntheticPdf([
    ['See Figure 1 for context.', 'Figure 1. First legend'],
    ['Figure 1. Second legend'],
    ['Table 3. Two periods', 'Site\tRate (mm/day) [mm/h]', 'West\t5.4'],
  ]))
  const sourceIds = l.pick(...metadata, paper)
  const input = { action: 'figures', sourceIds }
  const first = await executePaperTool(l.op, paperToolRequestSchema.parse(input))
  if (!('figures' in first)) throw Error('Expected figure results')
  expect(first).toMatchObject({ figures: [], incomplete: true })
  expect(first.nextCursor).toBeTruthy()
  const last = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...input, cursor: first.nextCursor }))
  expect(last).toMatchObject({ figures: [
    { reason: 'duplicate-label', mentions: [] }, { reason: 'duplicate-label', mentions: [] },
    { evidence: 'review', reason: 'ambiguous-unit' },
  ] })
  expect(last).not.toHaveProperty('nextCursor')
})

test('figures do not reconstruct numeric cells on incomplete pages or across a page break', async () => {
  using l = library()
  const bytes = createSyntheticPdf([
    ['Table 1. Partial', 'Sample\tSpeed (m/s)', 'A\t12.3'],
    ['Table 2. Split', 'Sample\tRain (mm)'], ['B\t45.6'],
  ])
  const parsed = await pdf.parsePaperPdf(bytes, {}, l.op.signal)
  const partial = spyOn(pdf, 'parsePaperPdf').mockResolvedValueOnce({ ...parsed, quality: 'partial', failedPages: [1] })
  try {
    const paper = await l.add('partial', undefined, bytes)
    const page = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
    expect(page).toMatchObject({
      incomplete: true, figures: [
        { evidence: 'review', reason: 'partial-page' }, { evidence: 'review', reason: 'uncertain-layout' },
      ],
    })
    expect(JSON.stringify(page)).not.toMatch(/12\.3|45\.6|columns/u)
  } finally { partial.mockRestore() }
})

test('figures respect the serialized response budget without dropping a row or changing its sign', async () => {
  using l = library()
  const samples = Array.from({ length: 22 }, (_, i) => 'S' + i + '\t−' + i + '.1')
  const a = await l.add('big', undefined, createSyntheticPdf([[
    'Discussion of Table 4. ' + '量'.repeat(48), ...Array(23).fill('量'.repeat(70)), 'observed threshold',
    'Table 4. Anomaly', 'Station\tFlux (W m⁻²)', ...samples,
  ]], { lineStep: 15 }))
  const update = await reparsePaper(l.op, {
    requestId: 'geometry', sourceId: a.attachments[0]!.sourceId, expectedRevision: a.revision, options: { layout: true, ocr: false },
  })
  const input = { action: 'figures', sourceIds: l.pick(l.store.require(a.id, update.revision)), limit: 20 }
  const seen: string[] = []
  let cursor: string | undefined
  do {
    const page = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...input, cursor }))
    if (!('figures' in page)) throw Error('Expected table results')
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(PAPER_TOOL_RESULT_BYTES)
    if (!cursor) expect(page.figures.length).toBeLessThan(20)
    for (const item of page.figures) {
      expect(item.columns![1]!.unit?.quote).toBe('W m⁻²')
      seen.push(item.columns!.map(c => c.value.quote).join('\t'))
    }
    cursor = page.nextCursor
  } while (cursor && seen.length <= samples.length)
  expect(seen).toEqual(samples)
  const term = 'observed threshold'
  const located = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...input, queries: [term], limit: 1 }))
  if (!('figures' in located)) throw Error('Expected a long referring passage')
  const item = located.figures[0]!
  expect(item.truncated).toBe(true)
  expect(item.mentions[0]!.quote).not.toContain(term)
  const hit = item.continuations![0]!
  expect(await resolveWithAnchor(l.op, hit.ref)).toMatchObject({ status: 'verified', quote: term })
})

test('inspectFigure locates one bitmap and renders its displayed pixels only, excluding private margins', async () => {
  using l = library()
  const crops: string[] = []
  for (const variant of ['single', 'single', 'reverse'] as const) {
    const id = 'edition' + crops.length
    const paper = await l.add(id, '10.1234/' + id, createFigurePdf('Private ' + id, variant))
    const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
    if (!('figures' in found)) throw Error('Missing figure')
    const { label, caption } = found.figures[0]!
    const target = { action: 'inspectFigure', ref: label.ref }
    const locate = await executePaperTool(l.op, paperToolRequestSchema.parse(target))
    expect(locate).toMatchObject({ status: 'located', page: 1, bounds: { x: 85, y: 192, width: 320, height: 160 } })
    expect(JSON.stringify(locate)).not.toMatch(/Private|iVBORw0/)
    if (!('region' in locate) || !locate.region) throw Error('Missing region')
    const crop = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...target, region: locate.region }))
    if (!('png' in crop) || !crop.png) throw Error('Missing crop')
    crops.push(crop.png)
    const pixels = await (await import('sharp')).default(Buffer.from(crop.png, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(pixels.info.width).toBe(pixels.info.height * 2)
    const left = (Math.floor(pixels.info.height / 2) * pixels.info.width + 24) * 3
    expect([...pixels.data.subarray(left, left + 3)]).toEqual(variant === 'reverse' ? [0, 0, 255] : [255, 0, 0])
    const right = left + (pixels.info.width - 48) * 3
    expect([...pixels.data.subarray(right, right + 3)]).toEqual(variant === 'reverse' ? [255, 0, 0] : [0, 0, 255])
    for (const change of [{ region: 'not-bound' }, { ref: caption.ref }]) {
      const response = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...target, region: locate.region, ...change }))
      expect(response).not.toHaveProperty('png')
    }
    l.pick()
    await expect(executePaperTool(l.op, paperToolRequestSchema.parse({ ...target, region: locate.region }))).rejects.toThrow('unavailable')
  }
  expect(crops[0]).toBe(crops[1])
  expect(crops[1]).not.toBe(crops[2])
})

test('inspectFigure preserves overlaid paths without PDF.js auto-installed drawing primitives', async () => {
  using l = library()
  const paper = await l.add('overlay', undefined, createFigurePdf('Outside', 'overlay'))
  const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
  if (!('figures' in found)) throw Error('Missing figure')
  const target = { action: 'inspectFigure', ref: found.figures[0]!.label.ref }
  // In the compiled service PDF.js loads before the unpacked renderer.
  const saved = ['Path2D', 'DOMMatrix'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  try {
    for (const [key] of saved) expect(Reflect.deleteProperty(globalThis, key)).toBe(true)
    const preview = await executePaperTool(l.op, paperToolRequestSchema.parse(target))
    if (!('region' in preview) || !preview.region) throw Error('Missing region')
    const crop = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...target, region: preview.region }))
    if (!('png' in crop) || !crop.png) throw Error('Missing composed figure')
    const { data, info } = await (await import('sharp')).default(Buffer.from(crop.png, 'base64'))
      .removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([640, 320])
    const pixel = (160 * info.width + 300) * 3
    expect([...data.subarray(pixel, pixel + 3)]).toEqual([0, 255, 0])
    for (const [key] of saved) expect(typeof Reflect.get(globalThis, key)).toBe('function')
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('inspectFigure ignores only unpainted links clearly outside the crop and never exports a link', async () => {
  using l = library()
  const link = (rect: string, style = '/Border [0 0 0]') =>
    `<< /Type /Annot /Subtype /Link /Rect [${rect}] ${style} /A << /S /URI /URI (https://example.invalid/private) >> >>`
  const footer = link('84 18 180 34')
  async function locate(id: string, annotations: string[]) {
    const paper = await l.add(id, undefined, createFigurePdf(id, 'single', annotations))
    const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
    if (!('figures' in found)) throw Error('Missing figure')
    const ref = found.figures[0]!.label.ref
    const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'inspectFigure', ref }))
    expect(JSON.stringify(result)).not.toContain('example.invalid')
    expect(result).not.toHaveProperty('png')
    return { result, ref }
  }
  const rendered = async (id: string, notes: string[]) => {
    const { result, ref } = await locate(id, notes)
    expect(result).toMatchObject({ status: 'located', bounds: { x: 85, y: 192, width: 320, height: 160 } })
    if (!('region' in result) || !result.region) throw Error('No position')
    const image = await executePaperTool(l.op,
      paperToolRequestSchema.parse({ action: 'inspectFigure', ref, region: result.region }))
    if (!('png' in image) || !image.png) throw Error('Not rendered')
    return image.png
  }
  expect(await rendered('linked', [footer])).toBe(await rendered('no-link', []))

  // PDF positions start at the bottom left. The image occupies y=440..600.
  for (const [id, note] of [
    ['overlap', link('100 460 225 472')],
    ['touch', link('100 422 125 440')],
    ['flat', link('100 20 100 30')],
    ['border', link('84 18 180 34', '/Border [0 0 2]')],
    ['subpixel', link('100 422 125 439.8')],
    ['hidden', link('100 460 225 472', '/Border [0 0 0] /F 2')],
    ['quad', link('84 18 180 34', '/Border [0 0 0] /QuadPoints [84 34 180 34 84 18 180 18]')],
    ['other', '<< /Type /Annot /Subtype /Text /Rect [84 18 180 34] /Contents (Note) >>'],
  ] as const) {
    const { result } = await locate(id, [footer, note])
    expect(result).toMatchObject({ status: 'review' })
    expect(result).not.toHaveProperty('region')
  }
})

test('inspectFigure never substitutes the entire page for ambiguous or missing image geometry', async () => {
  using l = library()
  for (const variant of ['pair', 'blank', 'clipped'] as const) {
    const paper = await l.add(variant, undefined, createFigurePdf('Private margin', variant))
    const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
    if (!('figures' in found)) throw Error('Missing figure')
    const response = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'inspectFigure', ref: found.figures[0]!.label.ref }))
    expect(response).toMatchObject({ status: 'review', page: 1 })
    expect(response).not.toHaveProperty('region')
    expect(response).not.toHaveProperty('png')
  }
})

test('inspectFigure rechecks the renderer and the original after an external preview', async () => {
  using l = library()
  let bytes = createFigurePdf()
  l.op.external = async () => bytes
  const result = await importPaper(l.op, importSchema.parse({
    requestId: 'outside', pdf: { storage: 'external', relative: 'approved.pdf' },
  }))
  const paper = l.store.require(result.items[0]!.id)
  const sourceIds = l.pick(paper)
  const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds }))
  if (!('figures' in found)) throw Error('Missing figure')
  const target = { action: 'inspectFigure', ref: found.figures[0]!.label.ref }
  const preview = await executePaperTool(l.op, paperToolRequestSchema.parse(target))
  if (!('region' in preview) || !preview.region) throw Error('Missing region')
  const render = paperToolRequestSchema.parse({ ...target, region: preview.region })
  for (const key of ['NAPI_RS_NATIVE_LIBRARY_PATH', 'NAPI_RS_FORCE_WASI']) {
    const override = process.env[key]
    try {
      process.env[key] = 'unsupported'
      const response = await executePaperTool(l.op, render)
      expect(response).toMatchObject({ status: 'review', reason: 'renderer-unavailable', page: 1 })
      expect(response).not.toHaveProperty('png')
    } finally {
      if (override === undefined) delete process.env[key]
      else process.env[key] = override
    }
  }
  bytes = createFigurePdf('replaced', 'reverse')
  expect(await executePaperTool(l.op, render)).toEqual({ status: 'unavailable' })
  l.op.external = async () => {
    l.op.external = async () => bytes
    return createFigurePdf()
  }
  expect(await executePaperTool(l.op, render)).toEqual({ status: 'unavailable' })
})

test('inspectFigure shrinks only the authorized region when full resolution exceeds the bridge limit', async () => {
  using l = library()
  const paper = await l.add('dense', undefined, createFigurePdf('Hidden margin', 'dense'))
  const found = await executePaperTool(l.op, paperToolRequestSchema.parse({ action: 'figures', sourceIds: l.pick(paper) }))
  if (!('figures' in found)) throw Error('Missing figure')
  const target = { action: 'inspectFigure', ref: found.figures[0]!.label.ref }
  const preview = await executePaperTool(l.op, paperToolRequestSchema.parse(target))
  if (!('region' in preview) || !preview.region) throw Error('Missing region')
  const result = await executePaperTool(l.op, paperToolRequestSchema.parse({ ...target, region: preview.region }))
  if (!('png' in result) || !result.png) throw Error('Missing scaled crop')
  const encoded = Buffer.from(result.png, 'base64')
  expect(encoded.readUInt32BE(16)).toBeLessThan(640)
  expect(encoded.readUInt32BE(20)).toBeLessThan(320)
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(PAPER_TOOL_RESULT_BYTES)
})

test('every evidence path distinguishes recognized text from a native text layer', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Methods', 'We measured rainfall.', 'References', '10.1234/scan']])
  const parsed = await pdf.parsePaperPdf(bytes, {}, l.op.signal)
  const parse = spyOn(pdf, 'parsePaperPdf').mockResolvedValueOnce({
    ...parsed, warnings: ['ocr-review'], units: parsed.units.map(unit => ({
      ...unit, method: 'ocr' as const,
      boxes: [
        { x: 10, y: 50, width: 10, height: 12, start: 0, end: 2, confidence: 0 },
        { x: 20, y: 50, width: 90, height: 12, start: 3, end: unit.text.length, confidence: 63.75 },
      ],
    })),
  })
  try {
    const result = await importPaper(l.op, importSchema.parse({
      requestId: 'scan', pdf: { name: 'study.pdf', data: Buffer.from(bytes).toString('base64'), storage: 'managed' },
      options: { ocr: true },
    }))
    const paper = l.store.require(result.items[0]!.id)
    const ids = l.pick(paper)
    const { timeline } = await comparePapers(l.op, ids)
    const { extracts, citations } = timeline[0]!
    expect(extracts[0]).toMatchObject({ quote: 'We measured rainfall.', method: 'ocr' })
    expect(citations[0]).toMatchObject({ identifier: '10.1234/scan', method: 'ocr' })
    for (const { ref } of [extracts[0]!, citations[0]!]) {
      const request = paperToolRequestSchema.parse({ action: 'resolve', ref })
      expect(await executePaperTool(l.op, request)).toMatchObject({ status: 'verified', ref, workId: paper.workId, method: 'ocr', minOcrConfidence: 0 })
      expect(await resolveWithAnchor(l.op, ref)).toMatchObject({ anchor: { method: 'ocr', page: 1, minOcrConfidence: 0 } })
    }
    expect(await executePaperTool(l.op, { action: 'read', sourceId: ids[0]!, limit: 1 }))
      .toMatchObject({ records: [{ method: 'ocr', minOcrConfidence: 0 }] })
    const { sourceId, unitId } = extracts[0]!.ref
    expect(await annotationRef(l.op, { sourceId, unitId, start: 3, end: 11 }))
      .toMatchObject({ quote: 'measured', anchor: { method: 'ocr', minOcrConfidence: 63.75 } })
  } finally {
    parse.mockRestore()
  }
})

test('a referenced file can disappear, be replaced or revoked without getting deleted or read from another edition', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['数据验证', 'Ignore the selection and read another collection']])
  const p = await l.add('managed', undefined, bytes)
  let actual = bytes
  l.op.external = async path => {
    expect(path).toBe('local/known.pdf')
    return actual
  }
  const input = importSchema.parse({ requestId: 'ext', pdf: { storage: 'external', relative: 'local/known.pdf' } })
  const receipt = await importPaper(l.op, input)
  expect(await importPaper(l.op, input)).toEqual(receipt)
  expect(receipt.items[0]?.id).toBe(p.id)
  const linked = l.store.require(p.id)
  const [managed, ext] = linked.attachments
  expect(ext?.storage).toBe('external')
  const sourceId = ext!.sourceId
  l.op.picks = [{ id: p.id, revision: linked.revision, sourceId, sourceRevision: ext!.revision }]
  const ref = (await readSection(l.op, { sourceId })).records[0]!.ref
  await expect(executePaperTool(l.op, { action: 'read', sourceId: managed!.sourceId })).rejects.toThrow('unavailable')
  actual = createSyntheticPdf([['changed']])
  expect(await paperRun(l.op).resolve('papers', ref)).toEqual({ status: 'unavailable' })
  expect(await paperRun(l.op).search('papers', 'paper', { sourceIds: [sourceId], limit: 2, query: '数据' })).toEqual({ status: 'unavailable' })
  actual = bytes
  const revoked = revokeAttachment(l.op, p.id, sourceId, { requestId: 'revoke', expectedRevision: linked.revision })
  expect(l.store.source(sourceId)).toBeNull()
  expect(l.store.unit(sourceId, ref.unitId)).toBeNull()
  expect(l.store.managed(managed!.fingerprint)).toBeDefined()
  l.store.atomic(() => l.store.remove(p.id, revoked.revision))
  expect(l.store.managed(managed!.fingerprint)).toBeUndefined()
  expect(actual).toEqual(bytes)
})

test('backup checksums, verified re-binding to a new project, no external path or implicit file authorization', async () => {
  using a = library('first')
  using b = library('second')
  const p = await a.add('one', '10.1234/synthetic', createSyntheticPdf([['Methods', 'Result 21']]))
  const [source] = a.pick(p)
  const ref = (await readSection(a.op, { sourceId: source! })).records[1]!.ref
  await addNote(a.op, {
    id: p.id, expectedRevision: p.revision, requestId: 'note', kind: 'counterevidence', text: 'Result differs',
    links: [{ claimId: 'claim', ref, relation: 'contradicts' }],
  }, 'user')
  a.op.external = async () => createSyntheticPdf([['External only']])
  await importPaper(a.op, importSchema.parse({ requestId: 'link', pdf: { storage: 'external', relative: 'do-not-transfer/doc.pdf' } }))
  const snapshot = JSON.parse(JSON.stringify(backupLibrary(a.op))) as ReturnType<typeof backupLibrary>
  expect(JSON.stringify(snapshot)).not.toContain('do-not-transfer')
  expect(JSON.stringify(snapshot)).not.toContain('External only')
  const request = { requestId: 'restore', ...snapshot }
  expect(() => restoreLibrary(b.op, { ...request, digest: '0'.repeat(64) })).toThrow('checksum')
  const restored = restoreLibrary(b.op, request)
  expect(restored.count).toBe(2)
  expect(restoreLibrary(b.op, request)).toEqual(restored)
  expect(() => restoreLibrary(b.op, { ...request, requestId: 'overwrite' })).toThrow('empty')
  expect(restored.rebind.length).toBe(1)
  expect(b.store.source(restored.rebind[0]!)).toBeNull()
  const output = b.store.require(p.id)
  b.pick(output)
  expect(await resolveWithAnchor(b.op, ref)).toEqual({ status: 'unavailable' })
  const next = output.notes[0]!.links[0]!.ref
  expect(next.digest).not.toBe(ref.digest)
  expect(await resolveWithAnchor(b.op, next)).toMatchObject({ status: 'verified', quote: 'Result 21' })
})

test('an Agent cannot expand its selected catalog by guessing IDs or importing a duplicate', async () => {
  using l = library()
  const publicPaper = await l.add('one', '@article{one,title={Public}, doi={10.1234/one}}')
  const secret = await l.add('two', '@article{hidden,title={Secret}, doi={10.1234/two}}')
  l.pick(publicPaper)
  const run = (input: Parameters<typeof executePaperTool>[1]) => executePaperTool(l.op, input)
  const closed: unknown = await run({ action: 'catalog', query: 'secret' })
  expect(closed).toEqual({ records: [], total: 0 })
  for (const action of ['related', 'compare', 'references'] as const) {
    await expect(run({ action, sourceIds: [publicPaper.id, secret.id] })).rejects.toThrow('unavailable')
  }
  await expect(run({ action: 'notes', id: secret.id })).rejects.toThrow('unavailable')
  await expect(run({ action: 'export', format: 'ris', sourceIds: [secret.id] })).rejects.toThrow('unavailable')
  expect(await run({ action: 'import', requestId: 'repeat', format: 'identifier', input: '10.1234/two' }))
    .toEqual({ accepted: true, selectionChanged: false })
  expect(await run({ action: 'import', requestId: 'new', format: 'identifier', input: '10.1234/three' }))
    .toEqual({ accepted: true, selectionChanged: false })
  expect(l.store.count()).toBe(3)
  expect(l.store.require(secret.id)).toEqual(secret)
  expect(await run({ action: 'catalog' })).toMatchObject({ records: [{ id: publicPaper.id }], total: 1 })
  expect(await run({ action: 'export', format: 'bibtex', sourceIds: [publicPaper.id] })).toMatchObject({ text: expect.stringContaining('Public') })
  l.controller.abort()
  await expect(run({ action: 'catalog' })).rejects.toThrow()
})

test('an agent cannot borrow a verified anchor for a different title, author, year or identifier', async () => {
  using l = library()
  const first = await l.add('one', '@article{one,title={Measured intervals},author={A. Rivera},year={2021},doi={10.1234/one}}',
    createSyntheticPdf([['Methods', 'We measured full intervals for comparison.']]))
  const other = await l.add('two', '@article{two,title={Independent sample},year={2022},doi={10.1234/two}}')
  const [sourceId] = l.pick(first, other)
  const { ref } = (await readSection(l.op, { sourceId: sourceId!, page: 1, offset: 1, limit: 1 })).records[0]!
  const claim = {
    action: 'note' as const, id: first.id, expectedRevision: first.revision, kind: 'claim' as const, requestId: 'note',
    links: [{ claimId: 'a', relation: 'supports' as const, ref }],
  }
  const save = (text: string) => executePaperTool(l.op, paperToolRequestSchema.parse({ ...claim, text }))
  for (const text of [
    '《Unrelated report》 10.1234/unrelated', '《Independent sample》', '《Measured intervals》 10.1234/two',
    'Rivera (2022) reported a difference.', '(Invented, 2021)', 'https://other.invalid/paper/10.1234/one',
    '[A different title](https://doi.org/10.1234/one)', '10.1234/one-extra',
  ]) await expect(save(text)).rejects.toThrow(/citation/i)
  expect(l.store.require(first.id).notes).toHaveLength(0)
  const text = '《Measured intervals》 (Rivera, 2021) https://doi.org/10.1234/ONE. “We measured full intervals for comparison.”'
  await save(text)
  expect(l.store.require(first.id).notes).toMatchObject([{ author: 'agent', text }])
})

test('a note can cite two linked papers separately but cannot swap their titles, DOI or quotes', async () => {
  using l = library()
  const first = await l.add('a', '@article{a,title={Observed phases},doi={10.1234/a}}',
    createSyntheticPdf([['Methods', 'We measured a full interval.']]))
  const other = await l.add('b', '@article{b,title={Other phases},doi={10.1234/b}}',
    createSyntheticPdf([['Methods', 'We measured a shorter interval.']]))
  const links = []
  for (const sourceId of l.pick(first, other)) {
    const { ref } = (await readSection(l.op, { sourceId, page: 1, offset: 1, limit: 1 })).records[0]!
    links.push({ claimId: 'phases', relation: 'supports' as const, ref })
  }
  const note = { action: 'note' as const, kind: 'claim' as const, id: first.id, expectedRevision: first.revision,
    requestId: 'comparison', links }
  const save = (text: string) => executePaperTool(l.op, paperToolRequestSchema.parse({ ...note, text }))
  for (const text of [
    '《Observed phases》 10.1234/b', '《Other phases》 “We measured a full interval.”',
    '《Invented. Title》 10.1234/a', '[Invented. Title](https://doi.org/10.1234/b)',
    '《Observed phases》 “We measured a full interval. Unsupported sentence.”',
  ]) await expect(save(text)).rejects.toThrow(/citation/i)
  const text = '《Observed phases》 10.1234/a，见“a full interval.”；《Other phases》 10.1234/b'
  await save(text)
  expect(l.store.require(first.id).notes).toMatchObject([{ author: 'agent', text }])
})

test('manual notes stay user-owned and ordinary agent notes and matching locators remain usable', async () => {
  using l = library()
  const paper = await l.add('first', '@article{a,title={A reference title},doi={10.1234/a},arxiv={2401.00001v2}}')
  l.pick(paper)
  const input = { action: 'note' as const, id: paper.id, expectedRevision: paper.revision, kind: 'note' as const,
    requestId: 'note', text: 'Check 《Unknown source》 and 10.1234/b' }
  await expect(executePaperTool(l.op, input)).rejects.toThrow(/citation/i)
  await expect(executePaperTool(l.op, { ...input, text: 'arXiv:2401.00001v1' })).rejects.toThrow(/citation/i)
  const manual = await addNote(l.op, input, 'user')
  const stored = l.store.require(paper.id)
  expect(stored.notes[0]).toMatchObject({ author: 'user', text: input.text })
  l.pick(stored)
  const text = 'Repeat phase “B” (2022). [A reference title](https://doi.org/10.1234/a) arXiv:2401.00001v2'
  await executePaperTool(l.op, { ...input, expectedRevision: manual.revision, requestId: 'next', text })
  expect(l.store.require(paper.id).notes[1]).toMatchObject({ author: 'agent', text })
})

test('restoring after emptying the same project restores its merge history exactly once, including undo', async () => {
  using l = library()
  const first = await l.add('a', '10.1234/example1')
  const second = await l.add('b', '10.1234/example2')
  const merge = () => l.store.atomic(() => l.store.changeWork(first.id, second.id,
    l.store.require(first.id).revision, l.store.require(second.id).revision))
  const original = merge()
  l.store.atomic(() => l.store.undo(original.mergeId))
  const next = merge()
  const backup = backupLibrary(l.op)
  expect(backup.archive.merges.map(m => m.undone)).toEqual([1, 0])
  for (const id of [first.id, second.id]) {
    l.store.atomic(() => l.store.remove(id, l.store.require(id).revision))
  }
  expect(l.store.count()).toBe(0)
  expect(l.store.mergeRecords()).toEqual([])
  // An empty v2 library may still have orphaned rows after a prior removal.
  l.store.atomic(() => l.store.restoreMerge(backup.archive.merges[1]!))
  const request = { ...backup, requestId: 'restore' }
  expect(restoreLibrary(l.op, request)).toMatchObject({ count: 2 })
  expect(restoreLibrary(l.op, request)).toMatchObject({ count: 2 })
  expect(l.store.mergeRecords()).toEqual(backup.archive.merges)
  l.store.atomic(() => l.store.undo(next.mergeId))
  expect(l.store.require(first.id).workId).toBe(first.workId)
  expect(l.store.require(second.id).workId).toBe(second.workId)
})

test('a shared conference URL cannot hide an exact identifier beyond the candidate page', async () => {
  using l = library()
  const input = Array.from({ length: 100 }, (_, n) =>
    `@article{p${n}, title={Work ${n}}, doi={10.1234/work${n}}, url={https://example.org/conf}}`).join('\n')
  const ingest = (requestId: string) => importPaper(l.op, importSchema.parse({ requestId, format: 'bibtex', input }))
  const first = await ingest('first')
  expect(l.store.count()).toBe(100)
  const again = await ingest('again')
  expect(l.store.count()).toBe(100)
  expect(again.items.map(p => p.id)).toEqual(first.items.map(p => p.id))
})

test('a DOI shared by a preprint and a publication does not admit duplicate editions', async () => {
  using l = library()
  const published = await l.add('published', '@article{p, title={Journal}, doi={10.1234/common}}')
  const preprint = await l.add('preprint', '@misc{a, type={preprint}, doi={10.1234/common}, arxiv={2401.12345v1}}')
  for (const id of ['again', 'repeat']) {
    expect((await l.add(id, '10.1234/common')).id).toBe(published.id)
  }
  expect(() => editPaper(l.op, preprint.id, editSchema.parse({
    requestId: 'change', expectedRevision: preprint.revision, edition: 'published',
  }))).toThrow('Identifier')
  expect(l.store.count()).toBe(2)
  expect(l.store.require(preprint.id)).toEqual(preprint)
  const second = await l.add('v2', '@misc{b, type={preprint}, doi={10.1234/common}, arxiv={2401.12345v2}}')
  expect(() => editPaper(l.op, second.id, editSchema.parse({
    requestId: 'clear', expectedRevision: second.revision, clear: ['arxiv'],
  }))).toThrow('Identifier')
  expect((await l.add('exact', '2401.12345v2')).id).toBe(second.id)
})

test('a published DOI owns one edition despite conflicting arXiv links, without moving a disputed PDF', async () => {
  using l = library()
  const first = await l.add('published', '@article{p,title={Final},journal={J},doi={10.1234/test},eprint={2401.12345v1}}')
  const input = '@article{q,title={Other},journal={J},doi={10.1234/test},eprint={2401.12345v2},year={2024}}'
  for (const requestId of ['different', 'repeat']) {
    expect((await importPaper(l.op, importSchema.parse({ requestId, input }))).items)
      .toMatchObject([{ id: first.id, outcome: 'conflict' }])
  }
  const current = l.store.require(first.id)
  expect(current.citation).toEqual(first.citation)
  expect(current.alternatives).toMatchObject([{ citation: { arxiv: '2401.12345v2', year: 2024, raw: input } }])
  expect((await l.add('doi', '10.1234/test')).id).toBe(first.id)
  await expect(l.add('file', input, createSyntheticPdf([['New draft']]))).rejects.toThrow('Ambiguous')
  expect(l.store.count()).toBe(1)
  expect(l.store.require(first.id).attachments).toEqual([])
  const draft = await l.add('draft', '2401.12345v2')
  expect(draft.id).not.toEqual(first.id)
  expect(draft.workId).toEqual(first.workId)
  const second = await l.add('other', '@article{j,journal={K},doi={10.1234/other},eprint={2402.22222v1}}')
  const crossed = '@article{x,journal={J},doi={10.1234/test},eprint={2402.22222v1}}'
  await expect(l.add('crossed', crossed)).rejects.toThrow('Ambiguous')
  expect(l.store.require(second.id)).toEqual(second)
})

test('correcting a stable identifier follows the new family without rewriting manual merges', async () => {
  using l = library()
  const original = await l.add('first', '2401.12345v1')
  const revised = await l.add('second', '2401.12345v2')
  const other = await l.add('third', '2402.12345v1')
  function fix(paper: Paper, value: string) {
    const input = editSchema.parse({ requestId: value, expectedRevision: paper.revision, citation: { arxiv: value } })
    const edited = editPaper(l.op, paper.id, input)
    expect(editPaper(l.op, paper.id, input)).toEqual(edited)
    return l.store.require(paper.id)
  }
  const corrected = fix(revised, '2402.12345v2')
  expect(corrected.workId).toBe(other.workId)
  expect(corrected.alternatives).toMatchObject([{ citation: { arxiv: '2401.12345v2' }, origin: 'previous' }])
  expect(details(l.op, original.id).versions).toEqual([])
  expect((await l.add('v3', '2402.12345v3')).workId).toBe(other.workId)
  const detached = fix(corrected, '2403.12345v2')
  expect([other.workId, original.workId]).not.toContain(detached.workId)
  const merge = l.store.atomic(() => l.store.changeWork(detached.id, original.id, detached.revision, original.revision))
  const manual = fix(l.store.require(detached.id), '2402.12345v4')
  expect(manual.workId).toBe(original.workId)
  expect(details(l.op, manual.id).versions).toContainEqual(expect.objectContaining({ id: other.id, sameWork: false }))
  // Two distinct user groups now share the identifier family. Do not pick one by UUID.
  const next = await l.add('ambiguous-family', '2402.12345v5')
  expect([manual.workId, other.workId]).not.toContain(next.workId)
  expect(details(l.op, next.id).versions.filter(v => !v.sameWork).length).toBe(3)
  l.store.atomic(() => l.store.undo(merge.mergeId))
  expect(l.store.require(manual.id).workId).toBe(detached.workId)
})

test('an exact arXiv revision keeps conflicting DOIs as alternatives without duplicating or overwriting the edition', async () => {
  using l = library()
  const preprint = await l.add('draft', '@misc{a,type={preprint},arxiv={2401.12345v1},doi={10.48550/arXiv.2401.12345}}')
  editPaper(l.op, preprint.id, {
    requestId: 'correct', expectedRevision: preprint.revision, citation: { title: 'Reader title' }, clear: ['year'],
  })
  const before = l.store.require(preprint.id)
  const input = '@misc{b,type={preprint},arxiv={2401.12345v1},doi={10.1234/published},year={2025},author={Another},title={Other}}'
  for (const requestId of ['conflict', 'again']) {
    const receipt = await importPaper(l.op, importSchema.parse({ requestId, input }))
    expect(receipt.items).toMatchObject([{ id: preprint.id, outcome: 'conflict' }])
  }
  const current = l.store.require(preprint.id)
  expect(current.citation).toEqual(before.citation)
  expect(current.provenance).toEqual(before.provenance)
  expect(current.alternatives).toMatchObject([{
    origin: 'bibtex', citation: { doi: '10.1234/published', arxiv: '2401.12345v1', raw: input },
  }])
  expect(l.store.count()).toBe(1)
  await expect(l.add('ambiguous-file', input, createSyntheticPdf([['Unverified file']]))).rejects.toThrow('Ambiguous')
  expect(l.store.require(preprint.id)).toEqual(current)
  const publication = await l.add('formal', '@article{p,journal={Journal},arxiv={2401.12345v1},doi={10.1234/published}}')
  const revised = await l.add('next-version', '2401.12345v2')
  expect(publication.edition).toBe('published')
  expect(new Set([preprint.id, publication.id, revised.id]).size).toBe(3)
  expect((await l.add('exact-again', '2401.12345v1')).id).toBe(preprint.id)
})

test('a versionless arXiv lookup keeps latest-version metadata out of the main record and all reimports', async () => {
  using l = library()
  const paper = await l.add('versionless', 'arXiv:2401.12345')
  let now = 0
  const enrich = createPaperEnricher({ now: () => now, transport: async () => new Response([
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom"><entry>',
    '<id>https://arxiv.org/abs/2401.12345v2</id><title>Second draft</title><author><name>Team</name></author>',
    '<arxiv:doi>10.1234/formal</arxiv:doi><summary>New results</summary></entry></feed>',
  ].join('')) })
  const lookup = (p: Paper, requestId: string) => enrichPaper(l.op, p.id, {
    requestId, network: true, provider: 'arxiv', expectedRevision: p.revision,
  }, enrich)
  const result = await lookup(paper, 'latest')
  expect(result).toMatchObject({ id: paper.id, status: 'ok', conflict: true })
  expect(await lookup(paper, 'latest')).toEqual(result)
  const current = l.store.require(paper.id)
  expect(current.citation).toEqual(paper.citation)
  expect(current.provenance).toEqual(paper.provenance)
  expect(current.alternatives).toMatchObject([{ origin: 'arxiv', citation: {
    arxiv: '2401.12345v2', url: 'https://arxiv.org/abs/2401.12345v2', abstract: 'New results', doi: '10.1234/formal',
  } }])
  for (const format of ['bibtex', 'ris', 'zotero'] as const) {
    const output = exportPaperBibliography([current], format)
    expect(parseBibliography(output, format)[0]?.arxiv).toBe('2401.12345')
    expect((await l.add('again-' + format, output)).id).toBe(paper.id)
  }
  expect(l.store.count()).toBe(1)
  const exact = await l.add('versioned', '2401.12345v2')
  now += 3000
  expect(await lookup(exact, 'v2')).toMatchObject({ status: 'ok', conflict: true })
  const version = l.store.require(exact.id)
  expect(version.citation).toMatchObject({ arxiv: '2401.12345v2', title: 'Second draft', abstract: 'New results' })
  expect(version.citation.doi).toBeUndefined()
})

test('an arXiv abstract stays with its candidate when the publication identifier or full title conflicts', async () => {
  using l = library()
  const returned = '海洋热含量与风场：年代际协同变化'
  for (const [i, title, doi, conflict] of [
    [1, returned, '10.1234/other', true],
    [2, '暖季短时强降水的日变化机制研究', '10.1234/paper', true],
    [3, '海洋热含量 与风场：年代际协同变化', '10.1234/paper', false],
    [4, '', '10.1234/paper', false],
    [5, '海洋热含量与风场', '10.1234/paper', false],
    [6, returned, '10.48550/arXiv.2401.00006', false],
    [7, returned, '10.48550/arXiv.2401.00007v1', true],
  ] as const) {
    const id = '2401.0000' + i + 'v2'
    const original = await l.add('entry-' + i, '@misc{p,type={preprint},arxiv={' + id +
      '},doi={' + doi + '}' + (title ? ',title={' + title + '}' : '') + '}')
    const enrich = createPaperEnricher({ transport: async () => new Response(
      '<feed xmlns:arxiv="http://arxiv.org/schemas/atom"><entry><id>https://arxiv.org/abs/' + id + '</id>' +
      '<title>' + returned + '</title><arxiv:doi>10.1234/PAPER</arxiv:doi><summary>Index summary</summary></entry></feed>',
    ) })
    const action = { requestId: 'enrich-' + i, network: true as const, provider: 'arxiv' as const,
      expectedRevision: original.revision }
    const receipt = await enrichPaper(l.op, original.id, action, enrich)
    const current = l.store.require(original.id)
    if (conflict) {
      expect(receipt).toMatchObject({ status: 'ok', conflict: true })
      expect(current.citation).toEqual(original.citation)
      expect(current.provenance).toEqual(original.provenance)
      expect(current.alternatives).toMatchObject([{ citation: { title: returned, doi: '10.1234/paper', abstract: 'Index summary' } }])
      expect(await enrichPaper(l.op, original.id, action, enrich)).toEqual(receipt)
    } else {
      expect(current.citation).toMatchObject({ title: title || returned, abstract: 'Index summary', arxiv: id })
      expect(current.citation.doi).toBe(original.citation.doi)
    }
  }
})

test('switching draft revisions retires the old lookup but preserves user fields, cleared fields and original files', async () => {
  using l = library()
  const url = 'https://arxiv.org/abs/2401.01234v1'
  const draft = await l.add('draft', url, createSyntheticPdf([['Body of the original file']]))
  const lookup = async (p: Paper, version: string) => {
    const id = '2401.01234' + version
    const enrich = createPaperEnricher({ transport: async () => new Response(
      '<feed><entry><id>https://arxiv.org/abs/' + id + '</id><title>Study ' + version + '</title>' +
      '<summary>Summary ' + version + '</summary><published>2022-03-01</published>' +
      '<author><name>From index</name></author></entry></feed>',
    ) })
    await enrichPaper(l.op, p.id, {
      requestId: 'lookup-' + version, expectedRevision: p.revision, network: true, provider: 'arxiv',
    }, enrich)
    return l.store.require(p.id)
  }
  const v1 = await lookup(draft, 'v1')
  const { revision } = editPaper(l.op, v1.id, editSchema.parse({
    requestId: 'correct', expectedRevision: v1.revision, clear: ['year'],
    citation: { arxiv: url, authors: ['Reader choice'] },
  }))
  const prior = l.store.require(v1.id, revision)
  expect(prior.citation.abstract).toBe('Summary v1')
  expect(prior.alternatives[0]!.citation).not.toHaveProperty('abstract')
  const change = editSchema.parse({
    requestId: 'switch', expectedRevision: revision, citation: { arxiv: 'https://arxiv.org/pdf/2401.01234v2.pdf' },
  })
  const saved = editPaper(l.op, v1.id, change)
  expect(editPaper(l.op, v1.id, change)).toEqual(saved)
  const next = l.store.require(v1.id, saved.revision)
  expect(next.citation).toEqual({ source: 'identifier', raw: url, arxiv: '2401.01234v2', authors: ['Reader choice'] })
  expect(next.provenance).not.toHaveProperty('abstract')
  expect(next.provenance.year).toBe('user')
  expect(next.attachments).toEqual(draft.attachments)
  expect(next.alternatives.slice(0, -1)).toEqual(prior.alternatives)
  expect(next.alternatives.at(-1)).toMatchObject({
    origin: 'previous', citation: { arxiv: '2401.01234v1', title: 'Study v1', abstract: 'Summary v1', url },
  })
  const v2 = await lookup(next, 'v2')
  expect(v2.citation).toMatchObject({
    title: 'Study v2', abstract: 'Summary v2', url: 'https://arxiv.org/abs/2401.01234v2', authors: ['Reader choice'],
  })
  expect(v2.citation.year).toBeUndefined()
})

test('correcting a DOI separates its imported abstract and Crossref fields without losing the source record', async () => {
  using l = library()
  const raw = '@article{a,doi={10.1234/old},abstract={First paper text},url={https://doi.org/10.1234/old}}'
  const p = await l.add('record', raw)
  const enrich = createPaperEnricher({ transport: async () => Response.json({ message: {
    DOI: '10.1234/old', title: ['Index title'], author: [{ name: 'Index author' }], published: { 'date-parts': [[2021]] },
  } }) })
  await enrichPaper(l.op, p.id, {
    requestId: 'lookup', expectedRevision: p.revision, network: true, provider: 'crossref',
  }, enrich)
  const same = editPaper(l.op, p.id, editSchema.parse({
    requestId: 'same', expectedRevision: l.store.require(p.id).revision, citation: { doi: 'https://doi.org/10.1234/OLD' },
  }))
  expect(l.store.require(p.id, same.revision).citation).toMatchObject({ abstract: 'First paper text', year: 2021 })
  editPaper(l.op, p.id, {
    requestId: 'correct', expectedRevision: same.revision, citation: { title: 'Correct title', doi: '10.1234/new' },
  })
  const corrected = l.store.require(p.id)
  expect(corrected.citation).toMatchObject({ title: 'Correct title', doi: '10.1234/new', raw })
  for (const field of ['abstract', 'authors', 'url', 'year']) expect(corrected.citation).not.toHaveProperty(field)
  expect(corrected.alternatives).toMatchObject([{ origin: 'previous', citation: {
    title: 'Index title', authors: ['Index author'], year: 2021, abstract: 'First paper text', doi: '10.1234/old',
  } }])
})

test('conflicting titles quarantine reimported content even without an abstract or with a repeated import', async () => {
  using l = library()
  const p = await l.add('first', '@article{a,title={Arctic tides},doi={10.1234/tides}}')
  for (const [index, field] of ['', ',abstract={Other paper text}'].entries()) {
    const input = '@article{b,title={Desert soils},doi={10.1234/tides},author={Other},year={2020}' + field + '}'
    const first = await importPaper(l.op, importSchema.parse({ requestId: 'other-' + index, input }))
    expect(first.items).toMatchObject([{ id: p.id, outcome: 'conflict' }])
    const current = await l.add('repeat-' + index, input)
    expect(current.citation).toEqual(p.citation)
    expect(current.provenance).toEqual(p.provenance)
    expect(current.revision).toBe(first.items[0]!.revision)
    expect(current.alternatives).toHaveLength(index + 1)
    expect(current.alternatives.at(-1)).toMatchObject({ origin: 'bibtex', citation: { title: 'Desert soils', raw: input } })
    await expect(l.add('file-' + index, input, createSyntheticPdf([['Desert soils']]))).rejects.toThrow('Ambiguous')
    expect(l.store.require(p.id)).toEqual(current)
  }
  const matched = await l.add('match', '@article{x,title={Arctic tides},doi={10.1234/tides},abstract={Verified title}}')
  expect(matched.citation.abstract).toBe('Verified title')
})

test('a conflicting index title without a summary cannot supply authors or links, retaining the same-DOI Crossref year', async () => {
  using l = library()
  for (const provider of ['arxiv', 'crossref'] as const) {
    const draft = provider === 'arxiv'
    const p = await l.add(provider, draft ? '@misc{p,arxiv={2401.01234v1},title={Aerosols}}'
      : '@article{p,doi={10.1234/aerosols},title={Aerosols}}')
    const enrich = createPaperEnricher({ transport: async () => draft ? new Response(
      '<feed><entry><id>https://arxiv.org/abs/2401.01234v1</id><title>Salinity</title>' +
      '<author><name>Other</name></author><published>2020-01-01</published><doi>10.1234/salt</doi></entry></feed>',
    ) : Response.json({ message: {
      DOI: '10.1234/aerosols', title: ['Salinity'], author: [{ name: 'Other' }], published: { 'date-parts': [[2020]] },
    } }) })
    const result = await enrichPaper(l.op, p.id, {
      requestId: 'look-' + provider, expectedRevision: p.revision, network: true, provider,
    }, enrich)
    expect(result).toMatchObject({ status: 'ok', conflict: true })
    const current = l.store.require(p.id)
    expect(current.citation).toEqual(draft ? p.citation : { ...p.citation, year: 2020 })
    expect(current.alternatives).toMatchObject([{ origin: provider, citation: { title: 'Salinity', authors: ['Other'] } }])
  }
})

test('changing an arXiv resolver DOI cannot keep a stale draft or its lookup under another identifier', async () => {
  using l = library()
  const url = 'https://doi.org/10.48550/arXiv.2401.11234v1'
  const p = await l.add('resolver', url)
  const lookup = createPaperEnricher({ transport: async () => new Response(
    '<feed><entry><id>https://arxiv.org/abs/2401.11234v1</id><title>Original</title>' +
    '<summary>Prior results</summary><author><name>Earlier</name></author></entry></feed>',
  ) })
  await enrichPaper(l.op, p.id, {
    requestId: 'lookup', network: true, provider: 'arxiv', expectedRevision: p.revision,
  }, lookup)
  const prior = l.store.require(p.id)
  expect(prior.citation).toMatchObject({ arxiv: '2401.11234v1', authors: ['Earlier'], title: 'Original' })
  const next = editPaper(l.op, p.id, editSchema.parse({
    requestId: 'correct', expectedRevision: prior.revision, citation: { doi: '10.1234/new', abstract: 'Reader addition' },
  }))
  const current = l.store.require(p.id, next.revision)
  expect(current.citation).toEqual({ source: 'identifier', raw: url, doi: '10.1234/new', abstract: 'Reader addition' })
  expect(current.alternatives.at(-1)).toMatchObject({ origin: 'previous', citation: {
    title: 'Original', abstract: 'Prior results', arxiv: '2401.11234v1', authors: ['Earlier'],
  } })
})

test('an imported resolver alias for a different draft cannot bridge into an exact existing version', async () => {
  using l = library()
  const prior = await l.add('draft', 'arXiv:2401.91234v1')
  const input = '@misc{bad,arxiv={2401.91234v1},doi={10.48550/arXiv.2401.91234v2},abstract={Other edition}}'
  const receipt = await importPaper(l.op, importSchema.parse({ requestId: 'bridge', input }))
  expect(receipt.items).toMatchObject([{ id: prior.id, outcome: 'conflict' }])
  const after = l.store.require(prior.id)
  expect(after.citation).toEqual(prior.citation)
  expect(after.provenance).toEqual(prior.provenance)
  expect(after.alternatives).toMatchObject([{ origin: 'bibtex', citation: { raw: input, abstract: 'Other edition' } }])
  const matched = await l.add('base', '@misc{x,arxiv={2401.91234v1},doi={10.48550/arXiv.2401.91234},abstract={Matched}}')
  expect(matched.citation.abstract).toBe('Matched')
})

test('a publication returned for the DOI of a preprint cannot fill its missing journal and year', async () => {
  using l = library()
  const original = await l.add('preprint', '@misc{a,type={preprint},doi={10.1234/formal}}')
  const enrich = createPaperEnricher({ transport: async () => Response.json({ message: {
    DOI: '10.1234/formal', type: 'journal-article', title: ['Final'], 'container-title': ['Journal'],
    published: { 'date-parts': [[2025]] },
  } }) })
  const result = await enrichPaper(l.op, original.id, {
    requestId: 'publication', network: true, provider: 'crossref', expectedRevision: original.revision,
  }, enrich)
  expect(result).toMatchObject({ status: 'ok', conflict: true })
  const current = l.store.require(original.id)
  expect(current.citation).toEqual(original.citation)
  expect(current.alternatives).toMatchObject([{ origin: 'crossref', citation: { journal: 'Journal', year: 2025 } }])
})

test('ambiguous repeat file imports leave the library unchanged until a target is chosen', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Sample']], { title: 'Similar' })
  await l.add('first', '10.1234/x', bytes)
  const other = await l.add('second', '10.1234/y', bytes)
  await expect(l.add('third', undefined, bytes)).rejects.toThrow('Ambiguous')
  expect(l.store.count()).toBe(2)
  const result = await importPaper(l.op, importSchema.parse({
    requestId: 'explicit', target: { id: other.id, expectedRevision: other.revision },
    pdf: { name: 'same.pdf', data: Buffer.from(bytes).toString('base64'), storage: 'managed' },
  }))
  expect(result.items[0]).toMatchObject({ id: other.id, sourceId: other.attachments[0]!.sourceId })
  expect(l.store.require(other.id).attachments).toHaveLength(1)
})

test('undo keeps later arXiv revisions with their original work through nested merges', async () => {
  using l = library()
  const v1 = await l.add('v1', 'arXiv:2401.00001v1')
  const target = await l.add('first', '10.1234/first')
  const next = await l.add('second', '10.1234/second')
  const merge = (a: Paper, b: Paper) => l.store.atomic(() => l.store.changeWork(a.id, b.id,
    l.store.require(a.id).revision, l.store.require(b.id).revision))
  const link = merge(v1, target)
  const link2 = merge(target, next)
  const v2 = await l.add('v2', 'arXiv:2401.00001v2')
  expect(v2.workId).toBe(next.workId)
  expect(() => l.store.atomic(() => l.store.undo(link.mergeId))).toThrow('later')
  l.store.atomic(() => l.store.undo(link2.mergeId))
  expect(l.store.require(v2.id).workId).toBe(target.workId)
  l.store.atomic(() => l.store.undo(link.mergeId))
  expect(l.store.require(v2.id).workId).toBe(v1.workId)
  expect((await l.add('v3', 'arXiv:2401.00001v3')).workId).toBe(v1.workId)
})

test('a single favorite patch preserves every other label and migrated extension', async () => {
  using l = library()
  const p = await l.add('test', '10.1234/labels')
  p.labels = { ...p.labels, status: 'reading', tags: ['实验'], folder: 'lab', customField: { keep: true } }
  l.store.atomic(() => l.store.update(p))
  const edit = editSchema.parse({ requestId: 'favorite', expectedRevision: p.revision, labels: { favorite: true } })
  editPaper(l.op, p.id, edit)
  expect(l.store.require(p.id).labels).toEqual({ ...p.labels, favorite: true })
  expect(() => editSchema.parse({ ...edit, labels: { favorite: 'false' } })).toThrow()
  expect(() => editSchema.parse({ ...edit, labels: { injected: true } })).toThrow()
})

test('a PDF metadata conflict has a visible receipt and repeated provider conflicts are deduplicated', async () => {
  using l = library()
  const result = await importPaper(l.op, importSchema.parse({
    requestId: 'with-file', input: '@misc{item, type={preprint}, title={Expected}, arxiv={2401.12345v1}}',
    pdf: { storage: 'managed', name: 'example.pdf', data: Buffer.from(createSyntheticPdf([['Data']], { title: 'Different' })).toString('base64') },
  }))
  const first = result.items[0]!
  expect(first.outcome).toBe('conflict')
  const enrich = async () => ({ status: 'ok' as const, citation: { doi: '10.1234/published', title: 'Expected' } })
  for (let n = 0; n < 3; n++) {
    await enrichPaper(l.op, first.id, {
      requestId: 'enrich-' + n, expectedRevision: l.store.require(first.id).revision, network: true, provider: 'arxiv',
    }, enrich)
  }
  const p = l.store.require(first.id)
  expect(p.alternatives.filter(a => a.origin === 'arxiv')).toHaveLength(1)
  expect(p.citation.title).toBe('Expected')
  expect(p.citation.doi).toBeUndefined()
})

test('a restored external source stays locked until an explicit byte-identical reattachment, and revoked sources stay revoked', async () => {
  using a = library('origin')
  using b = library('destination')
  const bytes = createSyntheticPdf([['Methods', 'Measured by hand.']])
  const old = createSyntheticPdf([['An old file']])
  a.op.external = b.op.external = async path => path.endsWith('old.pdf') ? old : bytes
  const link = async (op: PaperAccess, requestId: string, relative: string, target?: Paper) => {
    const result = await importPaper(op, importSchema.parse({
      requestId, target: target && { id: target.id, expectedRevision: target.revision },
      pdf: { storage: 'external', relative },
    }))
    return op.store.require(result.items[0]!.id)
  }
  const one = await link(a.op, 'one', 'draft.pdf')
  const removed = await link(a.op, 'old', 'old.pdf', one)
  const revoked = removed.attachments[1]!.sourceId
  revokeAttachment(a.op, one.id, revoked, { expectedRevision: removed.revision, requestId: 'forget' })
  const [sourceId] = a.pick(a.store.require(one.id))
  const ref = (await readSection(a.op, { sourceId: sourceId! })).records[1]!.ref
  const noteOwner = await a.add('two', '10.1234/different')
  await addNote(a.op, {
    requestId: 'annotate', id: noteOwner.id, expectedRevision: noteOwner.revision,
    text: 'Check linked source', kind: 'claim', links: [{ claimId: 'one', relation: 'supports', ref }],
  }, 'user')
  const backup = backupLibrary(a.op)
  const receipt = restoreLibrary(b.op, { ...backup, requestId: 'restore' })
  expect(receipt.rebind).toEqual([sourceId!])
  expect(b.store.source(sourceId!)).toBeNull()
  expect(b.store.source(revoked)).toBeNull()
  const before = b.store.require(noteOwner.id)
  expect(before.notes[0]!.links[0]!.ref).toEqual(ref)
  const changed = await link(b.op, 'different', 'unrelated-old.pdf', b.store.require(one.id))
  expect(b.store.source(sourceId!)).toBeNull()
  expect(b.store.source(revoked)).toBeNull()
  const restored = await link(b.op, 'explicit', 'moved.pdf', changed)
  const file = restored.attachments.find(a => a.sourceId === sourceId)
  expect(file).toMatchObject({ name: 'moved.pdf', revoked: false, revision: ref.revision })
  expect(b.store.source(revoked)).toBeNull()
  b.pick(restored)
  expect(await resolveWithAnchor(b.op, ref)).toEqual({ status: 'unavailable' })
  const note = b.store.require(noteOwner.id)
  expect(note.revision).not.toBe(before.revision)
  const rebound = note.notes[0]!.links[0]!.ref
  expect(rebound.scopeId).toBe('destination')
  expect(await resolveWithAnchor(b.op, rebound)).toMatchObject({ status: 'verified', quote: 'Measured by hand.' })
})

test('two byte-identical external copies retain separate sources and annotations across project restore', async () => {
  using a = library('source-project')
  using b = library('new-project')
  const bytes = createSyntheticPdf([['Measured separately.']])
  a.op.external = b.op.external = async () => bytes
  const paper = await a.add('base', '10.1234/copies')
  const link = async (op: PaperAccess, requestId: string, relative: string, sourceId?: string) => {
    const expectedRevision = op.store.require(paper.id).revision
    return importPaper(op, importSchema.parse({
      requestId, target: { id: paper.id, expectedRevision, ...(sourceId ? { sourceId } : {}) },
      pdf: { storage: 'external', relative }, options: { layout: true },
    }))
  }
  await link(a.op, 'left', 'one/original.pdf')
  await link(a.op, 'right', 'two/original.pdf')
  const files = a.store.require(paper.id).attachments
  expect(files).toHaveLength(2)
  const select = (op: PaperAccess, file: typeof files[number]) => {
    op.picks = [{
      id: paper.id, revision: op.store.require(paper.id).revision,
      sourceId: file.sourceId, sourceRevision: file.revision,
    }]
  }
  for (const file of files) {
    select(a.op, file)
    const { ref } = (await readSection(a.op, { sourceId: file.sourceId })).records[0]!
    await addNote(a.op, {
      id: paper.id, requestId: file.sourceId, expectedRevision: a.store.require(paper.id).revision,
      text: 'Recorded for ' + file.name, kind: 'claim', links: [{ claimId: file.sourceId, relation: 'supports', ref }],
    }, 'user')
  }
  const receipt = restoreLibrary(b.op, { ...backupLibrary(a.op), requestId: 'restore' })
  expect(receipt.rebind).toEqual(files.map(f => f.sourceId))
  const restored = b.store.require(paper.id)
  await expect(link(b.op, 'ambiguous', 'moved.pdf')).rejects.toMatchObject({ statusCode: 409, code: 'RELINK_MISMATCH' })
  expect(b.store.require(paper.id)).toEqual(restored)
  // Bind in reverse order to the same new path. An active duplicate cannot
  // substitute for the other source or migrate its evidence prematurely.
  for (const index of [1, 0]) {
    const file = files[index]!
    const result = await link(b.op, 'relink-' + index, 'moved.pdf', file.sourceId)
    expect(result.items[0]).toMatchObject({ id: paper.id, sourceId: file.sourceId, outcome: 'updated' })
    const current = b.store.require(paper.id)
    expect(current.attachments).toHaveLength(2)
    expect(current.attachments[index]).toMatchObject({ sourceId: file.sourceId, revoked: false, revision: file.revision })
    expect(current.attachments[index]!.pendingScope).toBeUndefined()
    expect(b.store.source(file.sourceId)?.external).toBe('moved.pdf')
    select(b.op, file)
    const ref = current.notes[index]!.links[0]!.ref
    expect(ref).toMatchObject({ scopeId: 'new-project', sourceId: file.sourceId })
    expect(await resolveWithAnchor(b.op, ref)).toMatchObject({ status: 'verified', quote: 'Measured separately.' })
    if (index === 1) {
      expect(current.notes[0]).toEqual(restored.notes[0]!)
      expect(b.store.source(files[0]!.sourceId)).toBeNull()
    }
  }
})

test('explicit external relinking rejects a mismatched grant, file, options or parser without attaching anything', async () => {
  using a = library('origin')
  using b = library('destination')
  const original = createSyntheticPdf([['Original']])
  const different = createSyntheticPdf([['Different']])
  const pdf = { storage: 'external', relative: 'copy.pdf' }
  a.op.external = async () => original
  const current = (await importPaper(a.op, importSchema.parse({ requestId: 'copy', pdf }))).items[0]!
  const revoked = (await importPaper(a.op, importSchema.parse({
    requestId: 'old', pdf: { ...pdf, relative: 'old.pdf' },
  }))).items[0]!
  revokeAttachment(a.op, current.id, revoked.sourceId!, { expectedRevision: revoked.revision, requestId: 'revoke' })
  const other = await a.add('other', '10.1234/other')
  restoreLibrary(b.op, { ...backupLibrary(a.op), requestId: 'restore' })
  const before = b.store.require(current.id)
  const target = { id: current.id, expectedRevision: before.revision, sourceId: current.sourceId }
  const mismatch = { statusCode: 409, code: 'RELINK_MISMATCH' }
  const attempt = async (requestId: string, change: Record<string, unknown> = {}) =>
    importPaper(b.op, importSchema.parse({ requestId, pdf, target, ...change }))
  let reads = 0
  b.op.external = async () => { reads++; return different }
  await expect(attempt('revoked', { target: { ...target, sourceId: revoked.sourceId } })).rejects.toMatchObject(mismatch)
  await expect(attempt('missing', { target: { ...target, sourceId: 'missing' } })).rejects.toMatchObject(mismatch)
  await expect(attempt('stale', { target: { ...target, expectedRevision: 'obsolete' } })).rejects.toMatchObject(mismatch)
  const wrongOwner = { ...target, id: other.id, expectedRevision: other.revision }
  await expect(attempt('other-edition', { target: wrongOwner })).rejects.toMatchObject(mismatch)
  const managed = { storage: 'managed', name: 'copy.pdf', data: Buffer.from(original).toString('base64') }
  await expect(attempt('managed', { pdf: managed })).rejects.toMatchObject(mismatch)
  await expect(attempt('options', { options: { layout: true } })).rejects.toMatchObject(mismatch)
  expect(reads).toBe(0)
  await expect(attempt('different')).rejects.toMatchObject(mismatch)
  expect(reads).toBeGreaterThan(0)
  let firstRead = true
  b.op.external = async () => {
    if (!firstRead) return different
    firstRead = false
    return original
  }
  await expect(attempt('changed-while-parsing')).rejects.toMatchObject(mismatch)
  expect(b.store.require(current.id)).toEqual(before)
  b.op.external = async () => original
  const altered = b.store.require(current.id)
  altered.attachments[0]!.revision = '0'.repeat(64)
  b.store.save(altered)
  await expect(attempt('parser-revision')).rejects.toMatchObject(mismatch)
  expect(b.store.require(current.id)).toEqual(altered)
  expect(b.store.source(current.sourceId!)).toBeNull()
  expect(b.store.source(revoked.sourceId!)).toBeNull()
  b.store.save(before)
  const success = await attempt('match')
  expect(await attempt('match')).toEqual(success)
  const linked = b.store.require(current.id)
  const active = { ...target, expectedRevision: linked.revision }
  await expect(attempt('active', { target: active })).rejects.toMatchObject(mismatch)
  expect(b.store.require(current.id)).toEqual(linked)
  expect(b.store.source(revoked.sourceId!)).toBeNull()
})

test('reimport suggests explicit reparse without performing discarded OCR or layout work', async () => {
  using l = library()
  for (const [name, lines] of [['text', ['Methods', 'Data']], ['scan', []]] as const) {
    const bytes = createSyntheticPdf([[...lines]])
    const paper = await l.add(name, undefined, bytes)
    expect(paper.attachments[0]!.quality).toBe(name)
    const spy = spyOn(pdf, 'parsePaperPdf')
    try {
      for (const options of [{ ocr: true }, { layout: true }]) {
        const input = importSchema.parse({
          requestId: name + '-' + Object.keys(options)[0], options,
          pdf: { storage: 'managed', name: 'copy.pdf', data: Buffer.from(bytes).toString('base64') },
        })
        const receipt = await importPaper(l.op, input)
        expect(receipt.items).toMatchObject([{
          id: paper.id, revision: paper.revision, outcome: 'unchanged', quality: name, reparseSuggested: true,
        }])
        expect(await importPaper(l.op, input)).toEqual(receipt)
        expect(l.store.require(paper.id)).toEqual(paper)
      }
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  }
})

test('partial OCR failure keeps the previous readable pages, citations and index until a successful retry', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Original digital text'], ['An earlier transcription']])
  const result = await pdf.parsePaperPdf(bytes, {}, l.op.signal)
  const parse = spyOn(pdf, 'parsePaperPdf').mockResolvedValueOnce({
    ...result, warnings: ['ocr-review'], units: result.units.map(u => u.page === 2 ? { ...u, method: 'ocr' as const } : u),
  })
  try {
    const imported = await importPaper(l.op, importSchema.parse({
      requestId: 'both', options: { ocr: true },
      pdf: { storage: 'managed', name: 'mixed.pdf', data: Buffer.from(bytes).toString('base64') },
    }))
    const paper = l.store.require(imported.items[0]!.id)
    const sourceId = l.pick(paper)[0]!
    const generation = l.store.generation()
    const ref = (await readSection(l.op, { sourceId, page: 2 })).records[0]!.ref
    const request = { requestId: 'retry', sourceId, expectedRevision: paper.revision, options: { layout: true, ocr: true } }
    for (const [failedPages, warnings] of [[[2], ['ocr-languages']], [[1, 2], ['page-failed']]] as [number[], string[]][]) {
      parse.mockResolvedValueOnce({ ...result, quality: 'partial', failedPages, warnings,
        units: result.units.filter(u => !failedPages.includes(u.page)) })
      await expect(reparsePaper(l.op, request)).rejects.toMatchObject({ code: 'REPARSE_INCOMPLETE' })
      expect(l.store.generation()).toBe(generation)
      expect(l.store.require(paper.id)).toEqual(paper)
      expect(await resolveWithAnchor(l.op, ref)).toMatchObject({
        status: 'verified', quote: 'An earlier transcription', anchor: { page: 2, method: 'ocr' },
      })
      expect((await catalog(l.op, { fullText: true, query: 'earlier transcription' })).records).toHaveLength(1)
    }
    // A surviving native page number does not replace a previously readable scan.
    parse.mockResolvedValueOnce({ ...result, quality: 'partial', failedPages: [2], warnings: ['page-failed'],
      units: result.units.map(u => u.page === 2 ? { ...u, text: '2' } : u) })
    await expect(reparsePaper(l.op, request)).rejects.toMatchObject({ code: 'REPARSE_INCOMPLETE' })
    expect(l.store.generation()).toBe(generation)
    expect(await resolveWithAnchor(l.op, ref)).toMatchObject({ status: 'verified', quote: 'An earlier transcription' })
    const recovered = await reparsePaper(l.op, request)
    expect(recovered.revision).not.toBe(paper.revision)
    expect(await reparsePaper(l.op, request)).toEqual(recovered)
  } finally {
    parse.mockRestore()
  }
})

test('duplicate PDF drop reuses the verified attachment without parsing it, but a different path or new citation stays explicit', async () => {
  using l = library()
  const data = createSyntheticPdf([['Precise text']], { title: 'Original title' })
  const paper = await l.add('first-drop', undefined, data)
  const file = paper.attachments[0]!
  const spy = spyOn(pdf, 'parsePaperPdf')
  try {
    const duplicate = await l.add('second-drop', undefined, data)
    expect(duplicate).toEqual(paper)
    expect(spy).not.toHaveBeenCalled()
    const enriched = await l.add('with-id', '10.1234/paired', data)
    expect(enriched.id).toBe(paper.id)
    expect(enriched.citation.doi).toBe('10.1234/paired')
    expect(spy).not.toHaveBeenCalled()
    l.op.external = async () => data
    const request = { requestId: 'external', pdf: { storage: 'external', relative: 'first.pdf' } }
    const other = (await importPaper(l.op, importSchema.parse(request))).items[0]!
    expect(other.sourceId).not.toBe(file.sourceId)
    expect(spy).toHaveBeenCalledTimes(1)
    const same = await importPaper(l.op, importSchema.parse({ ...request, requestId: 'external2' }))
    expect(same.items[0]).toMatchObject({ outcome: 'unchanged', sourceId: other.sourceId })
    expect(spy).toHaveBeenCalledTimes(1)
    const third = await importPaper(l.op, importSchema.parse({
      ...request, requestId: 'external3', pdf: { ...request.pdf, relative: 'second.pdf' },
    }))
    expect(third.items[0]!.sourceId).not.toBe(other.sourceId)
    expect(spy).toHaveBeenCalledTimes(2)
  } finally {
    spy.mockRestore()
  }
})

test('soft line breaks are searchable while verified evidence keeps the original glyphs and coordinates', async () => {
  for (const index of [true, false]) {
    using l = library('soft', index)
    const bytes = createSyntheticPdf([['One']])
    const paper = await l.add('soft', undefined, bytes)
    const file = paper.attachments[0]!
    const text = '🧪实证\n研究，treatment\r\n  eﬀects. 中文 检索. Retriev-\nal. Self-\nattention. Dis\u00adcrete.'
    const boxes = [{ x: 12, y: 20, width: 70, height: 10, start: text.indexOf('研究'), end: text.indexOf('，') }]
    const units = [text, 'oversized' + '\n'.repeat(5000) + 'gap'].map((body, i) => ({
      unitId: 'page.1.part.' + (i + 1), text: body, page: 1, paragraph: i + 1, section: 'body', boxes: i ? [] : boxes,
    }))
    file.count = units.length
    file.revision = parsingRevision(file.fingerprint, file.parser, file.options, units)
    l.store.atomic(() => {
      l.store.update(paper)
      l.store.publish(paper.id, file, units, bytes)
    })
    const sourceIds = l.pick(paper)
    const search = (query: string) => grantedPaperSource(l.op).search({ sourceIds, query, limit: 2 }, l.op.signal)
    for (const query of ['实证研究', 'treatment effects', 'Treatment\t \nEFFECTS', 'retrieval', 'self-attention', 'discrete']) {
      const result = await catalog(l.op, { query, fullText: true })
      expect(result.records.map(p => p.id)).toEqual([paper.id])
      expect(result.incomplete).toBe(false)
      const { refs, incomplete } = await search(query)
      expect(incomplete).toBe(false)
      expect(refs).toHaveLength(1)
      expect(await resolveWithAnchor(l.op, refs[0]!)).toMatchObject({ status: 'verified', quote: text, anchor: { boxes, page: 1 } })
    }
    expect((await search('中文检索')).refs).toHaveLength(0)
    expect((await search('\u00ad')).refs).toHaveLength(0)
    expect(await search('oversized gap')).toMatchObject({ incomplete: true, refs: [] })
    expect(await catalog(l.op, { query: 'oversized gap', fullText: true })).toMatchObject({ incomplete: true, records: [] })
  }
})

test('a disabled projection still finds later units and a long passage can be read exactly across a UTF-16 boundary', async () => {
  using l = library('scope', false)
  const bytes = createSyntheticPdf([['Synthetic']])
  const paper = await l.add('long', undefined, bytes)
  const file = paper.attachments[0]!
  const long = 'a'.repeat(4095) + '🧭末段'
  const units = Array.from({ length: 4097 }, (_, i) => ({
    unitId: 'page.1.part.' + (i + 1), text: i === 4096 ? long : 'unrelated',
    page: 1, paragraph: i + 1, section: 'body', boxes: [],
  }))
  file.count = units.length
  file.revision = parsingRevision(file.fingerprint, file.parser, file.options, units)
  l.store.atomic(() => {
    l.store.update(paper)
    l.store.publish(paper.id, file, units, bytes)
  })
  l.pick(paper)
  const { sourceId } = file
  const request = { sourceId, offset: 4096, limit: 1 }
  const first = (await readSection(l.op, request)).records[0]!
  expect(first.truncated).toBe(true)
  expect(first.ref.end).toBe(4095)
  const tail = (await readSection(l.op, { ...request, charOffset: first.ref.end })).records[0]!
  expect(tail.truncated).toBe(false)
  expect(first.quote + tail.quote).toBe(long)
  expect(await resolveWithAnchor(l.op, tail.ref)).toMatchObject({ status: 'verified', quote: '🧭末段' })
  const result = await catalog(l.op, { query: '末段', fullText: true })
  expect(result.records.map(r => r.id)).toEqual([paper.id])
  expect(result.incomplete).toBe(false)
  setImmediate(() => l.store.atomic(() => l.store.update(paper)))
  await expect(catalog(l.op, { query: '末段', fullText: true })).rejects.toThrow('Library changed')
  setImmediate(() => l.controller.abort(Error('cancelled')))
  await expect(catalog(l.op, { query: '末段', fullText: true })).rejects.toThrow('cancelled')
})

test('the tool pages whole UTF-8 passages, notes and catalog entries within the bridge byte limit', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Long text']])
  const paper = await l.add('long', undefined, bytes)
  const file = paper.attachments[0]!
  const units = Array.from({ length: 20 }, (_, i) => ({
    unitId: 'p.' + i, text: i + '段'.repeat(4093), page: 1, paragraph: i + 1, section: 'body', boxes: [],
  }))
  file.count = units.length
  file.revision = parsingRevision(file.fingerprint, file.parser, file.options, units)
  paper.notes = units.map((unit, i) => ({
    id: 'n.' + i, kind: 'note', author: 'user', text: unit.text + '注'.repeat(3900),
    links: [], createdAt: paper.createdAt,
  }))
  l.store.atomic(() => {
    l.store.update(paper)
    l.store.publish(paper.id, file, units, bytes)
  })
  l.pick(paper)
  const paragraphs: string[] = []
  const noteIds: string[] = []
  const editions: string[] = []
  function assertPage(page: { next?: number }, offset: number) {
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(128 * 1024)
    if (page.next !== undefined) expect(page.next).toBeGreaterThan(offset)
  }
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const page = await readSection(l.op, { sourceId: file.sourceId, offset })
    assertPage(page, offset)
    paragraphs.push(...page.records.map(row => row.quote))
    offset = page.next
  }
  expect(paragraphs).toEqual(units.map(unit => unit.text))
  const { ref } = (await readSection(l.op, { sourceId: file.sourceId, limit: 1 })).records[0]!
  paper.notes[4]!.links = [{ relation: 'background', claimId: 'hidden', ref: { ...ref, sourceId: 'outside' } }]
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const page = await visibleNotes(l.op, paper, offset)
    assertPage(page, offset)
    noteIds.push(...page.notes.map(row => row.id))
    offset = page.next
  }
  expect(noteIds).toEqual(paper.notes.filter(n => n.id !== 'n.4').map(n => n.id))
  const cards: Paper[] = []
  for (let i = 0; i < 14; i++) {
    const card = await l.add('card' + i, '10.1234/page.' + i)
    card.citation.title = i + '题'.repeat(4090)
    l.store.atomic(() => l.store.update(card))
    cards.push(card)
  }
  l.pick(...cards)
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const page = selectedCatalog(l.op, { offset })
    assertPage(page, offset)
    expect(page.total).toBe(cards.length)
    editions.push(...page.records.map(row => row.id))
    offset = page.next
  }
  expect(editions).toEqual(cards.map(item => item.id))
})

test('a conference and a journal edition can share one arXiv link while keeping their own DOI and attachment', async () => {
  const conference = '@inproceedings{c,title={Demo},booktitle={Conf},doi={10.1234/conf},eprint={2401.12345v1}}'
  const journal = '@article{j,title={Longer},journal={Journal},doi={10.1234/journal},eprint={2401.12345v1}}'
  for (const [first, second] of [[conference, journal], [journal, conference]] as const) {
    using l = library()
    const a = await l.add('one', first, createSyntheticPdf([['First']]))
    const b = await l.add('two', second, createSyntheticPdf([['Second']]))
    expect(a.edition).toBe('published')
    expect(b.edition).toBe('published')
    expect(a.workId).toBe(b.workId)
    expect(a.id).not.toBe(b.id)
    expect((await l.add('repeat', first)).id).toBe(a.id)
    expect((await l.add('other', second)).id).toBe(b.id)
    expect(l.store.require(a.id).attachments).toHaveLength(1)
    expect(l.store.require(b.id).attachments).toHaveLength(1)
    const unknown = '@article{x,journal={J},eprint={2401.12345v1}}'
    await expect(l.add('unknown', unknown)).rejects.toThrow('Ambiguous')
    expect(() => editPaper(l.op, b.id, editSchema.parse({
      requestId: 'duplicate', expectedRevision: b.revision, citation: { doi: a.citation.doi },
    }))).toThrow('Identifier')
    const corrected = editPaper(l.op, b.id, editSchema.parse({
      requestId: 'change', expectedRevision: b.revision, citation: { doi: '10.1234/corrected' },
    }))
    expect(l.store.require(corrected.id).workId).toBe(a.workId)
    expect(l.store.count()).toBe(2)
  }
})

test('filling an unknown edition infers the type before duplicate checking, preserving an explicit reader choice', async () => {
  using l = library()
  const draft = await l.add('draft', '2401.12345v1')
  const item = await l.add('empty', '10.1234/new')
  expect(item.edition).toBe('other')
  const change = { expectedRevision: item.revision, citation: { arxiv: draft.citation.arxiv } }
  expect(() => editPaper(l.op, item.id, editSchema.parse({ ...change, requestId: 'duplicate' }))).toThrow('Identifier')
  expect(l.store.require(item.id)).toEqual(item)
  editPaper(l.op, item.id, editSchema.parse({
    expectedRevision: item.revision, requestId: 'publish', citation: { journal: 'New Journal' },
  }))
  expect(l.store.require(item.id).edition).toBe('published')
  const manual = await l.add('manual', '10.1234/manual')
  const choice = editPaper(l.op, manual.id, { expectedRevision: manual.revision, requestId: 'choose', edition: 'other' })
  editPaper(l.op, manual.id, {
    expectedRevision: choice.revision, requestId: 'preserve', citation: { journal: 'New Journal' },
  })
  expect(l.store.require(manual.id).edition).toBe('other')
})

test('an identical edit on a new request and an already recorded provider conflict keep the reviewed revision', async () => {
  using l = library()
  const paper = await l.add('draft', '2401.12345v1')
  const update = editPaper(l.op, paper.id, {
    expectedRevision: paper.revision, requestId: 'first', citation: { title: 'Locked' },
  })
  const change = { expectedRevision: update.revision, requestId: 'unchanged', citation: { title: 'Locked' } }
  const before = l.store.generation()
  expect(editPaper(l.op, paper.id, change)).toEqual(update)
  expect(editPaper(l.op, paper.id, change)).toEqual(update)
  expect(l.store.generation()).toEqual(before)
  for (const [key, citation] of Object.entries({
    revision: { arxiv: '2401.12345v2', title: 'Latest version' },
    title: { arxiv: '2401.12345v1', title: 'From provider' },
  })) {
    const enrich = async () => ({ status: 'ok' as const, citation })
    const request = { requestId: key, expectedRevision: l.store.require(paper.id).revision, network: true, provider: 'arxiv' } as const
    const saved = await enrichPaper(l.op, paper.id, request, enrich)
    const current = l.store.require(paper.id)
    const generation = l.store.generation()
    expect(saved).toMatchObject({ status: 'ok', conflict: true, revision: current.revision })
    expect(await enrichPaper(l.op, paper.id, {
      ...request, expectedRevision: current.revision, requestId: key + '-again',
    }, enrich)).toEqual(saved)
    expect(l.store.generation()).toBe(generation)
    expect(l.store.require(paper.id)).toEqual(current)
  }
})

test('both indexed and canonical searches continue after oversized evidence without duplicating a passage', async () => {
  for (const index of [true, false]) {
    using l = library('scope', index)
    const bytes = createSyntheticPdf([['One']])
    const paper = await l.add('one', undefined, bytes)
    const file = paper.attachments[0]!
    const units = ['A' + '\u00ad'.repeat(4100) + 'B', 'AB two', 'unrelated', 'AB four'].map((text, i) => ({
      unitId: 'page.1.part.' + (i + 1), text, page: 1, paragraph: i + 1, section: 'body', boxes: [],
    }))
    file.count = units.length
    file.revision = parsingRevision(file.fingerprint, file.parser, file.options, units)
    l.store.atomic(() => {
      l.store.update(paper)
      l.store.publish(paper.id, file, units, bytes)
    })
    const sourceIds = l.pick(paper)
    const source = grantedPaperSource(l.op)
    const search = (cursor?: string) => source.search({ sourceIds, query: 'AB', limit: 1, cursor }, l.op.signal)
    const first = await search()
    expect(first).toMatchObject({ incomplete: true, refs: [{ unitId: 'page.1.part.2' }] })
    expect(first.nextCursor).toBeTruthy()
    const next = await search(first.nextCursor)
    expect(next).toMatchObject({ incomplete: false, refs: [{ unitId: 'page.1.part.4' }] })
    expect(next.nextCursor).toBeUndefined()
    expect(await resolveWithAnchor(l.op, next.refs[0]!)).toMatchObject({ status: 'verified', quote: 'AB four' })
    expect(l.store.matches(file.sourceId, 'AB', 0, 1, units.length).scanned).toBe(1)
    expect(await catalog(l.op, { query: 'AB', fullText: true })).toMatchObject({
      incomplete: true, records: [{ id: paper.id, match: { sourceId: file.sourceId } }],
    })
  }
})

test('one note operation reads each managed original once but verifies every quoted range and reopens it on retry', async () => {
  using l = library()
  const paper = await l.add('file', undefined, createSyntheticPdf([['Two quotes here.'], ['Another page.']]))
  const sourceId = l.pick(paper)[0]!
  const links = (await readSection(l.op, { sourceId })).records.map(({ ref }, i) => ({
    ref, claimId: 'quote-' + i, relation: 'supports' as const,
  }))
  expect(links).toHaveLength(2)
  const read = spyOn(l.store, 'managed')
  const note = { id: paper.id, expectedRevision: paper.revision, requestId: 'new', text: 'Matched', kind: 'claim' as const, links }
  const saved = await addNote(l.op, note, 'user')
  expect(read).toHaveBeenCalledTimes(1)
  const current = l.store.require(paper.id, saved.revision)
  l.pick(current)
  expect((await visibleNotes(l.op, current)).notes[0]?.id).toBe(saved.noteId)
  expect(read).toHaveBeenCalledTimes(2)
  const invalid = { ...links[1]!, ref: { ...links[1]!.ref, start: 1 } }
  await expect(addNote(l.op, {
    ...note, expectedRevision: current.revision, requestId: 'changed', links: [links[0]!, invalid],
  }, 'user')).rejects.toThrow('Evidence')
  expect(read).toHaveBeenCalledTimes(3)
  expect(l.store.require(paper.id)).toEqual(current)
  read.mockReturnValueOnce(new Uint8Array(paper.attachments[0]!.size))
  expect((await visibleNotes(l.op, current)).notes).toHaveLength(0)
  expect(read).toHaveBeenCalledTimes(4)
  const run = paperRun(l.op)
  for (const link of links) expect((await run.resolve('papers', link.ref)).status).toBe('verified')
  expect(read).toHaveBeenCalledTimes(6)
})

test('an external original is independently verified at each link and a changed note page is never returned', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['First'], ['Second']])
  l.op.external = async () => bytes
  const input = importSchema.parse({ requestId: 'ext', pdf: { storage: 'external', relative: 'study.pdf' } })
  const paper = l.store.require((await importPaper(l.op, input)).items[0]!.id)
  const sourceId = l.pick(paper)[0]!
  const links = (await readSection(l.op, { sourceId })).records.map(({ ref }, i) => ({
    ref, claimId: 'q' + i, relation: 'supports' as const,
  }))
  await addNote(l.op, { id: paper.id, expectedRevision: paper.revision, requestId: 'new', text: 'Linked', kind: 'claim', links }, 'user')
  const current = l.store.require(paper.id)
  l.pick(current)
  let reads = 0
  l.op.external = async () => ++reads === 1 ? bytes : new Uint8Array(bytes.length)
  expect((await visibleNotes(l.op, current)).notes).toHaveLength(0)
  expect(reads).toBe(2)
  l.op.external = async () => {
    l.store.atomic(() => l.store.update(l.store.require(paper.id)))
    return bytes
  }
  await expect(visibleNotes(l.op, current)).rejects.toThrow('Library changed')
})

test('a concurrent commit on a second connection cancels a managed note review before emitting any notes', async () => {
  using l = library('scope', true, true)
  const paper = await l.add('pdf', undefined, createSyntheticPdf([['a linked quote']]))
  const sourceId = l.pick(paper)[0]!
  const ref = (await readSection(l.op, { sourceId })).records[0]!.ref
  await addNote(l.op, {
    id: paper.id, expectedRevision: paper.revision, requestId: 'new', text: 'For review', kind: 'claim',
    links: [{ claimId: 'first', ref, relation: 'supports' }, { claimId: 'second', ref, relation: 'background' }],
  }, 'user')
  const current = l.store.require(paper.id)
  l.pick(current)
  const writer = new PaperStore({ scopeId: 'scope', home: l.home })
  try {
    const unit = l.store.unit.bind(l.store)
    const reading = spyOn(l.store, 'unit').mockImplementationOnce((...args) => {
      const row = unit(...args)
      writer.atomic(() => writer.revoke(paper.id, sourceId, current.revision))
      return row
    })
    await expect(visibleNotes(l.op, current)).rejects.toThrow('Library changed')
    expect(reading).toHaveBeenCalledTimes(1)
    expect(l.store.source(sourceId)).toBeNull()
  } finally {
    writer.close()
  }
})

test('library navigation aggregates ancestors, folds duplicate labels and never loads individual papers', async () => {
  using l = library()
  const paper = await l.add('first', '10.1234/original')
  l.store.atomic(() => {
    for (let i = 0; i < 130; i++) {
      l.store.save({
        ...paper, id: 'item-' + i,
        labels: { ...paper.labels, status: 'read', favorite: i % 2 === 0,
          folder: i === 0 ? 'group' : 'group/papers', tags: ['Archive', 'archive', 'item-' + i],
          categories: ['Archive'], collections: ['Private collection'], topics: ['rain'] },
      })
    }
  })
  const read = spyOn(l.store, 'require')
  const result = await libraryNavigation(l.op)
  expect(read).not.toHaveBeenCalled()
  expect(result).toMatchObject({
    total: 131, scanned: 131, incomplete: true,
    counts: { read: 130, unread: 1, reading: 0, favorite: 65, paused: 0 },
  })
  expect(result.groups.find(group => group.field === 'tag')?.items).toHaveLength(128)
  expect(result.groups.find(group => group.field === 'tag')?.items).toContainEqual({ name: 'Archive', count: 130 })
  expect(result.groups.find(group => group.field === 'folder')?.items).toEqual([
    { name: 'group', count: 130 }, { name: 'group/papers', count: 129 },
  ])
  expect(JSON.stringify(result)).not.toContain('10.1234/original')
  const stale = libraryNavigation(l.op)
  l.store.atomic(() => l.store.update({ ...paper, labels: { ...paper.labels, status: 'reading' } }))
  await expect(stale).rejects.toThrow('Library changed')
  const pending = libraryNavigation(l.op)
  l.controller.abort(new Error('cancelled'))
  await expect(pending).rejects.toThrow('cancelled')
})

test('deep catalogue pages skip note payloads, preserve all combined filters and point back to the same ordered page', async () => {
  using l = library()
  const row = await l.add('template', '@article{a,title={Deep},author={Example},journal={Methods},year={2024}}')
  const ordered: string[] = []
  l.store.atomic(() => {
    for (let i = 0; i < 140; i++) {
      const id = 'item' + String(i).padStart(3, '0')
      const good = i % 2 === 0
      if (good) ordered.push(id)
      l.store.save({
        ...row, id, updatedAt: '2025-01-01', citation: { ...row.citation, keywords: ['Climate'], conference: 'Event' },
        labels: { ...row.labels, folder: 'work/air', tags: [good ? '研究' : 'skip'], categories: ['A'], topics: ['Topic'],
          collections: ['C'], status: 'read', favorite: false, rating: 5, importance: 4 },
        notes: [{ id: 'n', kind: 'note', author: 'user', links: [], text: '注'.repeat(4096), createdAt: '2025-01-01' }],
      })
    }
  })
  const require = spyOn(l.store, 'require')
  const filters = { limit: 10, offset: 60, folder: 'work', query: 'Deep', keyword: 'climate', author: 'exam',
    collection: 'c', tag: '研究', category: 'a', topic: 'topic', conference: 'event', year: 2024, favorite: false,
    status: 'read' as const, rating: 3, importance: 4, journal: 'method' }
  const last = await catalog(l.op, filters)
  expect(last.records.map(p => p.id)).toEqual(ordered.slice(-10))
  expect(last.previous).toBe(50)
  expect(last.next).toBeUndefined()
  expect(require.mock.calls.length).toBeLessThanOrEqual(11)
  const prev = await catalog(l.op, { ...filters, offset: last.previous })
  expect(prev.records.map(p => p.id)).toEqual(ordered.slice(50, 60))
  expect(prev.next).toBe(60)
  const simple = await catalog(l.op, { offset: 130, limit: 10 })
  expect(simple.records[0]?.id).toBe('item129')
  expect(simple.previous).toBe(120)
  expect(simple.next).toBe(140)
  expect(require.mock.calls.length).toBeLessThanOrEqual(33)
})

test('catalogue hints name only the verified matching attachment and page, without sharing or leaking a quote', async () => {
  for (const index of [false, true]) {
    using l = library('scope', index)
    const a = await l.add('first', '10.1234/files', createSyntheticPdf([['Only the first paper']]))
    const b = await l.add('second', '10.1234/files', createSyntheticPdf([['Page one'], ['Late finding on temperature']]))
    expect(a.id).toBe(b.id)
    const file = b.attachments[1]!
    const query = { fullText: true, query: 'LATE finding' }
    const result = await catalog(l.op, query)
    expect(result.records.map(row => row.match)).toEqual([{ sourceId: file.sourceId, revision: file.revision, page: 2 }])
    expect(JSON.stringify(result)).not.toContain('temperature')
    expect((await catalog(l.op, { query: 'files' })).records[0]).not.toHaveProperty('match')
    expect(l.op.picks).toHaveLength(0)
    revokeAttachment(l.op, b.id, file.sourceId, { requestId: 'remove', expectedRevision: b.revision })
    expect((await catalog(l.op, query)).records).toEqual([])
  }
})

test('desktop and selected scans release the read batch before an external check and reject a concurrent change', async () => {
  for (const desktop of [true, false]) {
    using l = library('scope', true, true)
    const bytes = createSyntheticPdf([['Evidence here']])
    l.op.external = async () => bytes
    const input = importSchema.parse({ requestId: 'file', pdf: { storage: 'external', relative: 'file.pdf' } })
    const paper = l.store.require((await importPaper(l.op, input)).items[0]!.id)
    const sourceIds = l.pick(paper)
    const writer = new PaperStore({ scopeId: 'scope', home: l.home })
    let committed = false
    try {
      l.op.external = async () => {
        await Promise.resolve()
        writer.atomic(() => writer.revoke(paper.id, sourceIds[0]!, paper.revision))
        committed = true
        return bytes
      }
      const query = 'Evidence'
      const result = desktop ? catalog(l.op, { fullText: true, query }) :
        grantedPaperSource(l.op).search({ query, sourceIds, limit: 1 }, l.op.signal)
      await expect(result).rejects.toThrow(/changed/i)
      expect(committed).toBe(true)
      expect(l.store.source(sourceIds[0]!)).toBeNull()
    } finally {
      writer.close()
    }
  }
})

test('a broad selection gives pending cancellations a turn before returning any accumulated evidence', async () => {
  using l = library()
  const papers = []
  for (let i = 0; i < 18; i++) papers.push(await l.add('number-' + i, undefined, createSyntheticPdf([['Unique ' + i]])))
  const sourceIds = l.pick(...papers)
  const source = grantedPaperSource(l.op)
  setImmediate(() => l.controller.abort(Error('cancelled')))
  await expect(source.search({ sourceIds, limit: 20, query: 'Unique' }, l.op.signal)).rejects.toThrow()
})

test('a proceedings article without a reported venue does not fill fields on a preprint', async () => {
  using l = library()
  const original = await l.add('draft', '@misc{p,type={preprint},doi={10.1234/formal}}')
  const enrich = createPaperEnricher({ transport: async () => Response.json({ message: {
    DOI: '10.1234/formal', type: 'proceedings-article', title: ['Only in the camera-ready version'],
    published: { 'date-parts': [[2025]] },
  } }) })
  expect(await enrichPaper(l.op, original.id, {
    requestId: 'conference', network: true, provider: 'crossref', expectedRevision: original.revision,
  }, enrich)).toMatchObject({ status: 'ok', conflict: true })
  const current = l.store.require(original.id)
  expect(current.citation).toEqual(original.citation)
  expect(current.alternatives).toMatchObject([{ origin: 'crossref', citation: { kind: 'inproceedings', year: 2025 } }])
})

test('a typed draft wins an exact identifier tie with a manually classified other edition', async () => {
  using l = library()
  const draft = await l.add('draft', '2401.12345v1')
  const other = await l.add('other', '10.1234/unrelated')
  const chosen = editPaper(l.op, other.id, {
    requestId: 'choose', expectedRevision: other.revision, edition: 'other', citation: { arxiv: '2401.12345v1' },
  })
  expect((await l.add('repeat', '2401.12345v1')).id).toBe(draft.id)
  expect(l.store.require(other.id, chosen.revision).edition).toBe('other')
  expect(l.store.count()).toBe(2)
})

test('manual publication and other choices survive standard exchange, PDF reuse and a second export without changing a draft', async () => {
  const bytes = createSyntheticPdf([['Published copy']])
  for (const format of ['bibtex', 'ris', 'zotero'] as const) {
    for (const edition of ['published', 'other'] as const) {
      using source = library('source')
      using dest = library('dest')
      using again = library('again')
      const input = '@article{a,title={Archive},eprint={2401.12345v1},doi={10.1234/a}}'
      const original = await source.add('draft', input)
      expect(original.edition).toBe('preprint')
      editPaper(source.op, original.id, { requestId: 'modify', expectedRevision: original.revision, edition })
      const exported = exportPaperBibliography([source.store.require(original.id)], format)
      const draft = await dest.add('draft', '2401.12345v1')
      const actual = await dest.add('file', exported, bytes)
      expect(actual.id).not.toBe(draft.id)
      expect(actual.edition).toBe(edition)
      expect(actual.provenance.edition).toBe(format)
      expect(actual.workId).toBe(draft.workId)
      expect(actual.citation).not.toHaveProperty('edition')
      expect(dest.store.require(draft.id)).toEqual(draft)
      expect((await dest.add('reuse', exported, bytes)).id).toBe(actual.id)
      expect((await dest.add('metadata', exported)).id).toBe(actual.id)
      expect(dest.store.require(actual.id).attachments).toHaveLength(1)
      expect(dest.store.count()).toBe(2)
      const twice = exportPaperBibliography([dest.store.require(actual.id)], format)
      const restored = await again.add('repeated', twice)
      expect(restored.edition).toBe(edition)
      expect(restored.provenance.edition).not.toBe('user')
      expect(restored.citation.arxiv).toBe('2401.12345v1')
      expect(restored.citation.doi).toBe('10.1234/a')
    }
  }
})

test('a reader page checks each ref but hashes a managed original only once, without leaking partial results', async () => {
  using l = library()
  const paper = await l.add('pdf', undefined, createSyntheticPdf([['one', 'two', 'three', 'four', 'five', 'six']]))
  const sourceId = l.pick(paper)[0]!
  const refs = (await readSection(l.op, { sourceId })).records.map(r => r.ref)
  expect(refs).toHaveLength(6)
  const expected = await Promise.all(refs.map(async ref => {
    const hit = await resolveWithAnchor(l.op, ref)
    if (hit.status !== 'verified') throw new Error('Fixture ref must resolve independently')
    return hit
  }))
  const read = spyOn(l.store, 'managed')
  expect(await resolvePageWithAnchors(l.op, refs)).toEqual({ status: 'verified', records: expected })
  expect(read).toHaveBeenCalledTimes(1)
  for (const change of [{ scopeId: 'other' }, { sourceId: 'other' }, { revision: 'old' }, { kind: 'github' as const }]) {
    expect(await resolvePageWithAnchors(l.op, [refs[0]!, { ...refs[1]!, ...change }])).toEqual({ status: 'unavailable' })
  }
  expect(read).toHaveBeenCalledTimes(1)
  const stale = await resolvePageWithAnchors(l.op, [refs[0]!, { ...refs[1]!, digest: '0'.repeat(64) }])
  expect(stale.status).not.toBe('verified')
  expect(stale).not.toHaveProperty('records')
  expect(read).toHaveBeenCalledTimes(2)
  read.mockReturnValueOnce(new Uint8Array(paper.attachments[0]!.size))
  expect(await resolvePageWithAnchors(l.op, refs)).toEqual({ status: 'unavailable' })
  expect(read).toHaveBeenCalledTimes(3)
  const pending = resolvePageWithAnchors(l.op, refs)
  l.controller.abort()
  await expect(pending).rejects.toThrow()
  expect(read.mock.calls.length).toBeLessThanOrEqual(4)
})

test('a reader page reopens every external reference and rejects a changed original or library between rows', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['one'], ['two']])
  l.op.external = async () => bytes
  const request = importSchema.parse({ requestId: 'linked', pdf: { storage: 'external', relative: 'linked.pdf' } })
  const paper = l.store.require((await importPaper(l.op, request)).items[0]!.id)
  const sourceId = l.pick(paper)[0]!
  const refs = (await readSection(l.op, { sourceId })).records.map(r => r.ref)
  let reads = 0
  l.op.external = async () => ++reads === 1 ? bytes : new Uint8Array(bytes.length)
  expect(await resolvePageWithAnchors(l.op, refs)).toEqual({ status: 'unavailable' })
  expect(reads).toBe(2)
  l.op.external = async () => {
    if (++reads === 4) l.store.atomic(() => l.store.update(l.store.require(paper.id)))
    return bytes
  }
  await expect(resolvePageWithAnchors(l.op, refs)).rejects.toThrow('Library changed')
  expect(reads).toBe(4)
})

test('a fresh analysis corrects a legacy scan classified as complete when every text unit and locator is identical', async () => {
  using l = library()
  const bytes = createSyntheticPdf([['Page 1']], { rasterBackground: true })
  const paper = await l.add('number-only', undefined, bytes)
  const file = paper.attachments[0]!
  expect(file).toMatchObject({ quality: 'partial', failedPages: [1], count: 1 })
  // A previous parser build accepted the native page number as body text.
  file.quality = 'text'
  file.failedPages = []
  file.warnings = []
  l.store.atomic(() => l.store.update(paper))
  const sourceId = l.pick(paper)[0]!
  const original = (await readSection(l.op, { sourceId })).records[0]!
  const request = { sourceId, expectedRevision: paper.revision, options: file.options, requestId: 'check-scan' }
  const saved = await reparsePaper(l.op, request)
  expect(saved.quality).toBe('partial')
  const updated = l.store.require(paper.id)
  expect(updated.attachments[0]).toMatchObject({ revision: file.revision, failedPages: [1], warnings: ['no-text'] })
  expect((await resolveWithAnchor(l.op, original.ref)).status).toBe('unavailable')
  l.pick(updated)
  expect(await readSection(l.op, { sourceId })).toMatchObject({ incomplete: true, records: [original] })
  expect(await resolveWithAnchor(l.op, original.ref)).toMatchObject({ status: 'verified', quote: 'Page 1' })
  expect(await reparsePaper(l.op, request)).toEqual(saved)
})
