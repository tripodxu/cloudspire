import { expect, spyOn, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { importPaper, importSchema } from './ingest.js'
import { executePaperTool } from './operations.js'
import { createSyntheticPdf } from './pdfFixture.js'
import { paperOverview, resolveWithAnchor, type PaperAccess } from './reading.js'
import { comparePapers, relatedPapers } from './relationships.js'
import { PaperStore } from './storage.js'

type Comparison = Awaited<ReturnType<typeof comparePapers>>

async function compareFixture(lines: string[], targets: string[], verify: (
  op: PaperAccess, paper: Comparison['timeline'][number], targetIds: string[], graph: Comparison,
) => Promise<void>, ...pages: string[][]) {
  // With no persisted library and no create flag the store uses private in-memory SQLite.
  const store = new PaperStore({ home: join(tmpdir(), randomUUID()), scopeId: 'comparison', index: false })
  const op: PaperAccess = {
    store, picks: [], actor: 'reader', grantId: 'grant', signal: new AbortController().signal,
    selection: resolveResearchSelection({ version: 1, papers: true }),
    external: async () => { throw Error('Unexpected external access') },
    check() { this.signal.throwIfAborted() },
  }
  try {
    const pdf = { name: 'study.pdf', storage: 'managed', data: Buffer.from(createSyntheticPdf([lines, ...pages])).toString('base64') }
    const source = await importPaper(op, importSchema.parse({ requestId: 'study', pdf }))
    const others = targets.length
      ? (await importPaper(op, importSchema.parse({ requestId: 'targets', input: targets.join('\n') }))).items : []
    op.picks = [...source.items, ...others].map(item => ({
      id: item.id, revision: item.revision, sourceId: item.sourceId ?? item.id,
      sourceRevision: store.require(item.id).attachments[0]?.revision,
    }))
    const ids = op.picks.map(pick => pick.sourceId)
    const graph = await comparePapers(op, ids)
    await verify(op, graph.timeline.find(p => p.sourceId === ids[0])!, ids.slice(1), graph)
  } finally {
    store.close()
  }
}

test('paper overview samples across unsectioned text and rejects empty headings, tables and references', async () => {
  const body = Array.from({ length: 64 }, (_, i) => '在第' + (i + 1) + '轮独立观测中，记录了风向随气压变化的过程。')
  await compareFixture(body, ['10.1234/other'], async (op, paper, others) => {
    const { refs } = await paperOverview(op)
    expect(refs.length).toBeGreaterThanOrEqual(3)
    expect(refs.length).toBeLessThanOrEqual(8)
    const positions = []
    for (const ref of refs) {
      expect(ref.sourceId).toBe(paper.sourceId)
      const row = await resolveWithAnchor(op, ref)
      if (row.status !== 'verified') throw Error('Unexpected unresolved sample')
      positions.push(body.indexOf(row.quote))
    }
    expect(Math.min(...positions)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...positions) - Math.min(...positions)).toBeGreaterThan(30)
    op.picks = op.picks.filter(p => others.includes(p.sourceId))
    expect((await paperOverview(op)).refs).toEqual([])
  })
  await compareFixture(['摘要', '2. 方法', '表 1 降水对照数据汇总与变化量。', '结论', '参考文献', ...body], [], async op => {
    expect((await paperOverview(op)).refs).toEqual([])
  })
})

test('comparison keeps short inline evidence, skips bare numbered headings and marks empty sections missing', async () => {
  await compareFixture([
    '2. 方法：使用双盲设计', '另有一组对照。', 'Experiments', 'Results', '12 samples.',
    '3.1 Conclusion:', 'References',
  ], [], async (op, paper) => {
    expect(paper.missing).toContain('experiments')
    expect(paper.missing).toContain('conclusion')
    expect(paper.extracts.map(e => [e.section, e.quote])).toEqual([
      ['methods', '2. 方法：使用双盲设计'], ['results', '12 samples.'],
    ])
    for (const extract of paper.extracts) {
      expect(await resolveWithAnchor(op, extract.ref)).toMatchObject({
        status: 'verified', quote: extract.quote, anchor: { page: 1 },
      })
    }
  })
})

test('repeated page headings do not hide the first methods or experimental evidence', async () => {
  const method = 'We compared daily totals at 12 stations.'
  const experiment = 'Four storms were held out.'
  await compareFixture(['Methods'], [], async (op, paper, _, graph) => {
    expect(graph.incomplete).toBeFalse()
    expect(paper.extracts.map(item => [item.section, item.quote])).toEqual([
      ['methods', method], ['experiments', experiment],
    ])
    for (const [i, item] of paper.extracts.entries()) {
      expect(op.picks[0]!.sourceRevision).toBe(item.ref.revision)
      expect(await resolveWithAnchor(op, item.ref)).toMatchObject({
        status: 'verified', quote: item.quote, anchor: { page: 5, paragraph: i === 0 ? 2 : 7 },
      })
    }
  }, ['Methods'], ['Methods'], ['Methods'], [
    '2. Methods', method, 'Experiments', 'Experiments', 'Experiments', 'Experiments', experiment,
  ])
})

test('a bounded section scan distinguishes exhausted headings from unread paragraphs', async () => {
  await compareFixture([
    ...Array(32).fill('Methods'), ...Array(32).fill('Experiments'), 'Data beyond the scan.', 'Results', 'Five cases.',
  ], [], async (_, paper, _ids, graph) => {
    expect(graph.incomplete).toBeTrue()
    expect(paper.missing).toContain('methods')
    expect(paper.missing).not.toContain('experiments')
    expect(paper.extracts.map(item => item.quote)).toEqual(['Five cases.'])
  })
})

test('missing pages and metadata-only records leave unobserved sections unknown', async () => {
  await compareFixture(['Methods', 'Three baselines.'], ['10.1234/other'], async (_, paper, ids, graph) => {
    expect(graph.incomplete).toBeTrue()
    expect(paper.quality).toBe('partial')
    expect(paper.extracts[0]?.quote).toBe('Three baselines.')
    expect(paper.missing).toEqual([])
    expect(graph.timeline.find(row => row.sourceId === ids[0])).toMatchObject({ quality: 'metadata', missing: [] })
  }, [])
})

test('repeated headings share a continuation budget without labelling skipped evidence missing', async () => {
  const sections = ['Methods', 'Experiments', 'Results', 'Conclusion', 'Related work']
  const lines = sections.flatMap((name, index) => [...Array(31).fill(name), 'Observed sample ' + index + '.'])
  await compareFixture(lines, [], async (_, paper, _ids, graph) => {
    expect(graph.incomplete).toBeTrue()
    expect(paper.extracts.map(e => e.section)).toEqual(['methods', 'experiments', 'results', 'conclusion'])
    expect(paper.missing).toEqual([])
  })
})

test('a removed selection stops the scan before another page or a stale anchor can escape', async () => {
  await compareFixture([...Array(4).fill('Methods'), 'Late evidence.'], [], async (op, paper) => {
    const read = op.store.units.bind(op.store)
    const pages = spyOn(op.store, 'units').mockImplementation((...args) => {
      const rows = read(...args)
      op.picks = []
      return rows
    })
    try {
      await expect(comparePapers(op, [paper.sourceId])).rejects.toThrow('Source unavailable')
      expect(pages).toHaveBeenCalledTimes(1)
    } finally {
      pages.mockRestore()
    }
  })
})

test('reference links drop unmatched punctuation, preserve DOI parentheses and only point to exact selected editions', async () => {
  await compareFixture([
    'References', '[1] (doi:10.1234/ABC(2014)).', '[2] （doi:10.1234.2/C）。',
    '[3] arXiv:2401.00001v2', '[4] (doi:10.1234/aside)', '[5] doi:10.1234/Case(2)',
    '[6] DOI:10.48550/arXiv.2401.00001v2.',
  ], ['10.1234/abc(2014)', '10.1234.2/c', '2401.00001v2', '2401.00001v1', '10.1234/case(2)'], async (op, paper, ids) => {
    expect(paper.citations.map(c => [c.identifier, c.to])).toEqual([
      ['10.1234/abc(2014)', ids[0]], ['10.1234.2/c', ids[1]], ['2401.00001v2', ids[2]],
      ['10.1234/aside', undefined], ['10.1234/case(2)', ids[4]], ['10.48550/arxiv.2401.00001v2', ids[2]],
    ])
    for (const [i, citation] of paper.citations.entries()) {
      expect(await resolveWithAnchor(op, citation.ref)).toMatchObject({
        status: 'verified', anchor: { page: 1, paragraph: i + 2 },
      })
    }
  })
})

test('related traces a selected seed in both directions, groups editions and keeps resolvable citation anchors', async () => {
  await compareFixture([
    'References', '[1] arXiv:2401.00001v2', '[2] arXiv:2401.00001v1', '[3] doi:10.1234/extra',
  ], ['2401.00001v2', '2401.00001v1', '10.1234/extra'], async (op, paper, ids) => {
    const [draft, earlier, outside] = ids
    op.picks = op.picks.filter(p => p.sourceId !== outside)
    const result = await executePaperTool(op, { action: 'related', sourceIds: [paper.sourceId] })
    if (!('neighbors' in result)) throw Error('Missing discovery')
    expect(result.neighbors).toHaveLength(1)
    const neighbor = result.neighbors[0]!
    expect(neighbor).toMatchObject({
      seed: paper.sourceId, sourceId: draft, relation: 'cited-by-seed', quality: 'metadata',
      citation: { identifier: '2401.00001v2', to: draft },
    })
    expect(JSON.stringify(result)).not.toContain(outside!)
    expect(await resolveWithAnchor(op, neighbor.citation!.ref)).toMatchObject({
      status: 'verified', anchor: { page: 1, paragraph: 2 },
    })
    const reverse = await relatedPapers(op, [draft!])
    expect(reverse.neighbors).toMatchObject([{
      seed: draft, sourceId: paper.sourceId, relation: 'cites-seed',
      citation: { to: draft, ref: neighbor.citation!.ref },
    }])
    expect(reverse.discovery).toMatchObject({ incomplete: true, missingReferences: 1 })
    expect(JSON.stringify(reverse)).not.toContain(earlier!)
  })
})

test('related prioritizes incoming citations over lexical matches without widening the seed comparison', async () => {
  await compareFixture(['References', '[1] DOI:10.1234/seed'], [
    '@article{a,title={强降水预报},doi={10.1234/seed}}',
    '@article{b,title={降水预报评估},doi={10.1234/lexical}}',
    '@article{c,title={Other},doi={10.1234/other}}',
  ], async (op, paper, ids) => {
    const seeds = [ids[0]!, ids[2]!]
    const related = await relatedPapers(op, seeds)
    expect(related).toMatchObject(await comparePapers(op, seeds))
    expect(related.neighbors.map(n => [n.sourceId, n.relation])).toEqual([
      [paper.sourceId, 'cites-seed'], [ids[1], 'lexical'],
    ])
    expect(related.neighbors[1]!.common).toContain('降水')
    expect(related.neighbors[1]!.citation).toBeUndefined()
    expect(related.neighbors[1]!.score).toBeGreaterThan(related.neighbors[0]!.score)
  })
})

test('related ignores English function words in titles while keeping topical matches', async () => {
  await compareFixture(['Results', 'Sample'], [
    '@article{a,title={The weather in winter},doi={10.1234/a}}',
    '@article{b,title={The influence of heat in circuits},doi={10.1234/b}}',
    '@article{c,title={Weather forecasting},doi={10.1234/c}}',
  ], async (op, _, ids) => {
    const related = await relatedPapers(op, [ids[0]!])
    expect(related.neighbors.map(n => n.sourceId)).toEqual([ids[2]!])
    expect(related.neighbors[0]!.common).toEqual(['weather'])
  })
})

test('related can resume an empty incoming page and rejects a revoked source during discovery', async () => {
  await compareFixture(['References', ...Array(65).fill('Entry without identifier'), '10.1234/seed'],
    ['10.1234/seed'], async (op, paper, ids) => {
      const result = await relatedPapers(op, ids)
      expect(result.neighbors).toEqual([])
      expect(result.nextCursor).toBeUndefined()
      const next = result.discovery.nextReferences!
      expect(next.sourceIds).toEqual([...ids, paper.sourceId])
      expect(await executePaperTool(op, next)).toMatchObject({ references: [
        { sourceId: ids[0], citations: [] },
        { sourceId: paper.sourceId, citations: [{ to: ids[0] }] },
      ] })
      const read = op.store.units.bind(op.store)
      const scan = spyOn(op.store, 'units').mockImplementation((...args) => {
        const page = read(...args)
        op.picks = op.picks.filter(p => p.sourceId !== paper.sourceId)
        return page
      })
      try {
        await expect(relatedPapers(op, ids)).rejects.toThrow('Source unavailable')
      } finally {
        scan.mockRestore()
      }
    })
})

test('a longer or malformed token cannot create a citation by matching a valid identifier inside it', async () => {
  await compareFixture([
    'References', '[1] arXiv:2401.000011', '[2] arXiv:2401.00001v2draft', '[3] arXiv:2401.00001v2.1',
    '[4] notarxiv:2401.00001', '[5] 110.1234/short', '[6] not-arxiv.org/abs/2401.00001',
    '[7] arXiv:math.OC/04051234', '[8] https://arxiv.org/pdf/2401.00001v2.pdf.',
    '[9] https://arxiv.org/html/2401.00001v2', '[10] arXiv：math.OC/0405123.',
    '[11] https://doi.org/10.1234/short', '[12] arXiv:2401.00001 [cs.AI]',
  ], ['2401.00001', '2401.00001v2', 'math.OC/0405123', '10.1234/short'], async (op, paper, ids) => {
    expect(paper.citations.map(c => [c.identifier, c.to])).toEqual([
      ['2401.00001v2', ids[1]], ['2401.00001v2', ids[1]], ['math.OC/0405123', ids[2]],
      ['10.1234/short', ids[3]], ['2401.00001', ids[0]],
    ])
    for (const [index, citation] of paper.citations.entries()) {
      expect(await resolveWithAnchor(op, citation.ref)).toMatchObject({
        status: 'verified', anchor: { page: 1, paragraph: index + 9 },
      })
    }
  })
})
