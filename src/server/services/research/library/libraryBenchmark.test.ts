import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { cpSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { importPaper, importSchema } from './ingest.js'
import type { Attachment, SourceSelection } from './model.js'
import { createSyntheticPdf } from './pdfFixture.js'
import { catalog, paperRun, resolveWithAnchor, type PaperAccess } from './reading.js'
import { PaperStore } from './storage.js'

const scopeId = 'paperBench'
const sqliteFile = (home: string) => join(home, 'cloudspire', 'research', 'v1', scopeId, 'papers', 'library.sqlite')

type Open = (home: string, index: boolean) => PaperAccess & { close(): void }

async function withLibrary(experiment: (home: string, open: Open) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-paper-bench-'))
  const stores = new Set<PaperStore>()
  const fetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = new Proxy(fetch, {
    apply() {
      requests++
      throw new Error('Unexpected outbound request')
    },
  })
  try {
    await experiment(home, (dir, index) => {
      const store = new PaperStore({ scopeId, home: dir, create: true, index })
      stores.add(store)
      const { signal } = new AbortController()
      return {
        close() { if (stores.delete(store)) store.close() },
        store, actor: 'reader', signal, check: () => signal.throwIfAborted(),
        external: async () => { throw new Error('Unexpected external file read') },
        selection: resolveResearchSelection({ version: 1, papers: true }),
        grantId: 'lab', picks: [],
      }
    })
    expect(requests).toBe(0)
  } finally {
    globalThis.fetch = fetch
    for (const store of stores) store.close()
    rmSync(home, { force: true, recursive: true })
  }
}

// Optional binary weight models original-file I/O without changing the
// labelled text or page layout. Keep the default CI fixtures small.
const weight = process.env.CLOUDSPIRE_PAPER_LIBRARY_BENCH === '1'
  ? Number(process.env.CLOUDSPIRE_PAPER_LIBRARY_MIB) : 0
const paddingBytes = weight === 1 || weight === 4 ? weight * 1024 * 1024 : 0

// The gold labels come from page construction, before parsing or indexing.
// Each of the 100 target phrases occurs once, with its component terms also
// occurring separately in distractors. Vary column, language, page and offset.
function fixture(id: number) {
  const chinese = id % 2 === 0
  const subject = (chinese ? '遥感 影像 径流 气温 降雨 波形 频谱 信号 土壤 海冰'
    : 'rainfall spectral signal image audio seismic glacier runoff radar optical').split(' ')[Math.floor(id / 10)]!
  const method = (chinese ? '分类 预测 分割 重建 检测'
    : 'mapping prediction analysis reconstruction detection').split(' ')[Math.floor(id % 10 / 2)]!
  const phrase = subject + (chinese ? '' : ' ') + method
  const quote = chinese ? '采用' + phrase + '方法。' : 'Study of ' + phrase + '.'
  const ordinal = (id * 37 + 7) % 100
  const layout = id % 4 < 2
  const pages = Array.from({ length: 4 }, (_, page) => {
    const cells = Array.from({ length: 25 }, (_, line) => {
      const index = page * 25 + line
      return index === ordinal ? quote : subject + ' 样本 ' + (100 * id + index) + ' ' + method
    })
    if (!layout) return cells
    return [cells[0]!, ...cells.slice(1, 13).map((left, i) => left + '\t' + cells[13 + i])]
  })
  const right = layout && ordinal % 25 >= 13
  const x = right ? 332 : 32
  const y = 30 + 20 * (ordinal % 25 - (right ? 12 : 0))
  const title = '实验 ' + Math.max(1, id)
  const input = id < 2 ? '2401.12345v' + (id + 1) : '10.1234/paper.' + id
  const bytes = createSyntheticPdf(pages, { title, author: 'Team A; 王明', paddingBytes })
  const request = importSchema.parse({
    requestId: 'pdf' + id, input, options: { layout },
    pdf: { storage: 'managed', name: 'study.pdf', data: Buffer.from(bytes).toString('base64') },
  })
  return {
    request, title, quote, x, y, page: Math.floor(ordinal / 25) + 1, paragraph: ordinal % 25 + 1,
    query: phrase.toUpperCase(), size: bytes.length,
  }
}

async function addPdf(op: PaperAccess, id: number) {
  const { request, title, ...label } = fixture(id)
  const start = performance.now()
  const result = await importPaper(op, request)
  const ms = performance.now() - start
  const item = result.items[0]!
  expect(item.outcome).toBe('created')
  const paper = op.store.require(item.id)
  expect(paper.citation).toMatchObject({ title, authors: ['Team A', '王明'] })
  const file = paper.attachments[0]!
  expect(file).toMatchObject({ quality: 'text', pageCount: 4, count: 100, failedPages: [] })
  const pick: SourceSelection = {
    id: paper.id, revision: paper.revision, sourceId: file.sourceId, sourceRevision: file.revision,
  }
  return { ...label, pick, workId: paper.workId, ms }
}

type Gold = Awaited<ReturnType<typeof addPdf>>

async function search(op: PaperAccess, query: string) {
  const result = await paperRun(op).search('papers', 'paper', {
    query, sourceIds: op.picks.map(p => p.sourceId), limit: 10,
  })
  if (result.status !== 'ok') throw new Error('Search failed: ' + result.status)
  return result.page
}

const fullText = (op: PaperAccess, query: string) => catalog(op, { query, fullText: true, limit: 10 })

function snapshot(home: string) {
  const db = new Database(sqliteFile(home), { readonly: true })
  try {
    const count = (sql: string) => db.query<{ n: number }, []>(sql).get()!.n
    return {
      papers: count('SELECT count(*) n FROM papers'),
      units: count('SELECT count(*) n FROM units WHERE length(body) > 0'),
      projected: count('SELECT count(*) n FROM projection'),
      indexBytes: count("SELECT sum(pgsize) n FROM dbstat WHERE name IN ('projection','sqlite_autoindex_projection_1')"),
      dbBytes: statSync(sqliteFile(home)).size,
    }
  } finally {
    db.close()
  }
}

const round = (n: number) => Math.round(n * 100) / 100
function summary(samples: number[]) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const rank = (p: number) => round(sorted[Math.ceil(sorted.length * p) - 1]!)
  return { n: sorted.length, p50: rank(0.50), p95: rank(0.95), max: rank(1) }
}

async function measure(op: PaperAccess, gold: Gold) {
  const { query, pick, quote, page, paragraph } = gold
  const start = performance.now()
  const catalogResult = await fullText(op, query)
  const middle = performance.now()
  const selectedResult = await search(op, query)
  const found = performance.now()
  const ref = selectedResult.refs.slice(0, 10).find(r =>
    r.sourceId === pick.sourceId && r.unitId === 'page.' + page + '.part.' + paragraph)
  const resolveStart = performance.now()
  const resolved = ref && await resolveWithAnchor(op, ref)
  const end = performance.now()
  const box = resolved?.status === 'verified' ? resolved.anchor.boxes[0] : undefined
  return {
    catalogMs: middle - start, searchMs: found - middle, resolveMs: end - resolveStart,
    catalogHit: catalogResult.records.slice(0, 10).some(p => p.id === pick.id),
    selectedHit: !!ref, incomplete: !!(catalogResult.incomplete || selectedResult.incomplete),
    extraHits: catalogResult.records.length > 1 || selectedResult.refs.length > 1,
    exact: resolved?.status === 'verified' && resolved.quote === quote &&
      resolved.anchor.page === page && resolved.anchor.paragraph === paragraph &&
      !!box && box.start === 0 && box.end === quote.length &&
      Math.abs(box.x - gold.x) < 1 && Math.abs(box.y - gold.y) < 1,
  }
}

type Sample = Awaited<ReturnType<typeof measure>>
function report(samples: Sample[]) {
  const hits = (field: 'catalogHit' | 'selectedHit' | 'exact' | 'incomplete' | 'extraHits') => samples.filter(s => s[field]).length
  return {
    catalogMs: summary(samples.map(s => s.catalogMs)), searchMs: summary(samples.map(s => s.searchMs)),
    resolveMs: summary(samples.filter(s => s.selectedHit).map(s => s.resolveMs)),
    catalogRecall10: hits('catalogHit') / samples.length, selectedRecall10: hits('selectedHit') / samples.length,
    exact: hits('exact'), incomplete: hits('incomplete'), extraHits: hits('extraHits'),
  }
}

async function seed(op: PaperAccess) {
  const labels: Gold[] = []
  for (let i = 0; i < 100; i++) labels.push(await addPdf(op, i))
  expect(new Set(labels.map(p => p.pick.id)).size).toBe(100)
  expect(new Set(labels.map(p => p.workId)).size).toBe(99)
  // Each gold phrase also has nine metadata-only decoys. A title is not evidence.
  const input = Array.from({ length: 900 }, (_, i) =>
    '@article{r' + i + ',title={' + labels[i % 100]!.query + ' survey ' + i + '},doi={10.1234/metadata.' + i + '}}').join('\n')
  const start = performance.now()
  const metadata = await importPaper(op, importSchema.parse({ requestId: 'metadata', input }))
  const batchMs = performance.now() - start
  expect(metadata.items.filter(item => item.outcome === 'created')).toHaveLength(900)
  expect(op.store.count()).toBe(1000)
  const pdfMs = labels.reduce((sum, item) => sum + item.ms, 0)
  return {
    labels,
    ingest: {
      pdfBytes: labels.reduce((sum, item) => sum + item.size, 0),
      firstPdfMs: round(labels[0]!.ms), followingPdfMs: summary(labels.slice(1).map(p => p.ms)),
      pdfMs: round(pdfMs), pdfPerSecond: round(100_000 / pdfMs), pagesPerSecond: round(400_000 / pdfMs),
      metadataMs: round(batchMs), recordsPerSecond: round(900_000 / batchMs),
    },
  }
}

async function measureSelection(op: PaperAccess, labels: Gold[], index: number) {
  // Rotate the target through the granted 64 so that position one is not privileged.
  const start = index + labels.length - (17 * index % 64)
  const picks = Array.from({ length: 64 }, (_, i) => labels[(start + i) % labels.length]!.pick)
  return measure({ ...op, picks }, labels[index]!)
}

async function negatives(op: PaperAccess, labels: Gold[]) {
  const selected = { ...op, picks: labels.slice(0, 64).map(l => l.pick) }
  let falseHits = 0
  for (const term of ['反事实', '无效对照', '缺失诊断', '异常标签', '卫星测距',
    'absent method', 'unknown sample', 'new labels', 'calibration loss', 'boundary conditions']) {
    const all = await fullText(op, term)
    const found = await search(selected, term)
    expect(all.incomplete || found.incomplete).toBeFalsy()
    if (all.records.length || found.refs.length) falseHits++
  }
  // Real matches elsewhere in the same project must stay hidden from this selection.
  for (const other of labels.slice(64, 74)) expect((await search(selected, other.query)).refs).toHaveLength(0)
  return falseHits
}

async function checkUpdate(op: PaperAccess, home: string, item: Gold) {
  const selected = { ...op, picks: [item.pick] }
  const ref = (await search(selected, item.query)).refs[0]!
  const { id, revision } = item.pick
  const start = performance.now()
  op.store.atomic(() => op.store.remove(id, revision))
  const deleteMs = performance.now() - start
  expect((await fullText(op, item.query)).records).toHaveLength(0)
  expect(await resolveWithAnchor(selected, ref)).toEqual({ status: 'unavailable' })
  expect(snapshot(home)).toMatchObject({ papers: 999, units: 9900, projected: op.store.index ? 9900 : 0 })
  const request = { ...fixture(0).request, requestId: 'replacement' }
  const begin = performance.now()
  const created = (await importPaper(op, request)).items[0]!
  const restoreMs = performance.now() - begin
  const duplicate = (await importPaper(op, { ...request, requestId: 'duplicate' })).items[0]!
  expect(duplicate.id).toBe(created.id)
  expect(op.store.require(created.id).attachments).toHaveLength(1)
  expect((await fullText(op, item.query)).records.map(p => p.id)).toEqual([created.id])
  expect(await resolveWithAnchor(selected, ref)).toEqual({ status: 'unavailable' })
  expect(snapshot(home)).toMatchObject({ papers: 1000, units: 10000, projected: op.store.index ? 10000 : 0 })
  return { deleteMs: round(deleteMs), restoreMs: round(restoreMs) }
}

test.skipIf(process.env.CLOUDSPIRE_PAPER_LIBRARY_BENCH !== '1')(
  'measures 100 labelled bilingual queries over 1000 records and 10000 PDF units',
  async () => {
    await withLibrary(async (home, open) => {
      const initial = process.resourceUsage()
      const on = join(home, 'indexed')
      const off = join(home, 'canonical')
      const writer = open(on, true)
      const { labels, ingest } = await seed(writer)
      writer.close()
      const size = snapshot(on)
      expect(size).toMatchObject({ papers: 1000, units: 10000, projected: 10000 })
      cpSync(on, off, { recursive: true })
      const disabled = open(off, false)
      expect(await disabled.store.rebuild(disabled.check)).toEqual({ count: 0, indexed: false })
      disabled.close()
      expect(snapshot(off)).toMatchObject({ papers: 1000, units: 10000, projected: 0 })

      // First read on each reopened SQLite connection. OS caches are not flushed.
      const conditions = [open(on, true), open(off, false)].map(op => ({
        op, samples: [] as Sample[], cold: undefined as Sample | undefined,
      }))
      for (const mode of conditions) mode.cold = await measureSelection(mode.op, labels, 99)
      for (let i = -10; i < 100; i++) {
        for (const mode of i % 2 ? conditions.slice().reverse() : conditions) {
          const result = await measureSelection(mode.op, labels, (100 + i) % 100)
          if (i >= 0) mode.samples.push(result)
        }
      }
      const results = []
      for (const { op, samples, cold } of conditions) {
        const noAnswerHits = await negatives(op, labels)
        const update = await checkUpdate(op, op.store.index ? on : off, labels[0]!)
        results.push({ index: op.store.index, cold, ...report(samples), noAnswerHits, update })
        op.close()
      }

      const restored = open(off, true)
      const probe = labels[1]!
      expect((await fullText(restored, probe.query)).records.map(p => p.id)).toEqual([probe.pick.id])
      const start = performance.now()
      expect(await restored.store.rebuild(restored.check)).toEqual({ count: 10000, indexed: true })
      const rebuildMs = round(performance.now() - start)
      expect(snapshot(off).projected).toBe(10000)
      expect((await fullText(restored, probe.query)).records.map(p => p.id)).toEqual([probe.pick.id])
      restored.close()
      const end = process.resourceUsage()
      console.info('Paper library benchmark', JSON.stringify({
        platform: process.platform, bun: Bun.version, cpu: cpus()[0]?.model, paddingBytes,
        size, ingest, warmups: 10, grantedSources: 64, results, rebuildMs,
        cpuUserMs: round((end.userCPUTime - initial.userCPUTime) / 1000),
        cpuSystemMs: round((end.systemCPUTime - initial.systemCPUTime) / 1000),
        peakRssMiB: round(end.maxRSS / 1024),
        fsReadOps: end.fsRead - initial.fsRead, fsWriteOps: end.fsWrite - initial.fsWrite,
      }))
      for (const result of results) {
        expect(result.cold).toMatchObject({ exact: true, catalogHit: true, incomplete: false })
        expect(result.catalogRecall10).toBeGreaterThanOrEqual(0.90)
        expect(result.selectedRecall10).toBeGreaterThanOrEqual(0.90)
        expect(result.exact).toBe(100)
        expect(result.incomplete).toBe(0)
        expect(result.extraHits).toBe(0)
        expect(result.noAnswerHits).toBe(0)
        expect(result.catalogMs.p95).toBeLessThanOrEqual(200)
        expect(result.searchMs.p95).toBeLessThanOrEqual(200)
      }
    })
  }, 180_000,
)

test('checks edition, selection, original page and quote without a search projection', async () => {
  await withLibrary(async (home, open) => {
    const op = open(home, false)
    const v1 = await addPdf(op, 0)
    const v2 = await addPdf(op, 1)
    expect(v2.workId).toBe(v1.workId)
    expect(v2.pick.id).not.toBe(v1.pick.id)
    const selected = { ...op, picks: [v2.pick] }
    const other = { ...op, picks: [v1.pick] }
    const ref = (await search(selected, v2.query)).refs[0]!
    expect(await resolveWithAnchor(selected, ref)).toMatchObject({
      status: 'verified', quote: v2.quote, anchor: { page: v2.page, paragraph: v2.paragraph },
    })
    expect((await search(other, v2.query)).refs).toHaveLength(0)
    expect(await resolveWithAnchor(other, ref)).toEqual({ status: 'unavailable' })
    expect((await fullText(op, v2.query)).records.map(p => p.id)).toEqual([v2.pick.id])
  })
})

test('keeps missing pages, damaged PDFs and scans visible as incomplete after import', async () => {
  await withLibrary(async (home, open) => {
    const op = open(home, true)
    const fixtures: Array<{ bytes: Uint8Array; quality: Attachment['quality']; count?: number }> = [
      { bytes: createSyntheticPdf([[]], { title: 'Metadata only' }), quality: 'scan', count: 0 },
      { bytes: Buffer.from('%PDF-1.7\nMetadata only'), quality: 'damaged', count: 0 },
      // A broken page tree may hide subsequent pages from PDF.js entirely.
      { bytes: createSyntheticPdf([['Earlier'], [], ['Later']], { missingPage: 2 }), quality: 'partial' },
      { bytes: createSyntheticPdf([['Before'], [], ['After']]), quality: 'partial', count: 2 },
    ]
    const picks: SourceSelection[] = []
    for (const [i, { bytes, quality, count }] of fixtures.entries()) {
      const { items } = await importPaper(op, importSchema.parse({
        requestId: 'edge' + i, input: '10.1234/edge.' + i,
        pdf: { storage: 'managed', name: 'edge.pdf', data: Buffer.from(bytes).toString('base64') },
      }))
      const paper = op.store.require(items[0]!.id)
      const file = paper.attachments[0]!
      expect(file.quality).toBe(quality)
      if (count !== undefined) expect(file.count).toBe(count)
      if (quality === 'partial') expect(file.failedPages).toContain(2)
      picks.push({ id: paper.id, revision: paper.revision, sourceId: file.sourceId, sourceRevision: file.revision })
    }
    const selected = { ...op, picks }
    expect(await fullText(op, 'Metadata only')).toMatchObject({ records: [], incomplete: true })
    expect(await search(selected, 'Metadata only')).toMatchObject({ refs: [], incomplete: true })
    const after = await search(selected, 'After')
    expect(after.incomplete).toBe(true)
    expect(await resolveWithAnchor(selected, after.refs[0]!)).toMatchObject({
      status: 'verified', quote: 'After', anchor: { page: 3 },
    })
  })
})
