import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { importPaper, importSchema } from './ingest.js'
import { createSyntheticPdf } from './pdfFixture.js'
import { resolveWithAnchor, type PaperAccess } from './reading.js'
import { comparePapers } from './relationships.js'
import { PaperStore } from './storage.js'

async function compareFixture(lines: string[], targets: string[], verify: (
  op: PaperAccess, paper: Awaited<ReturnType<typeof comparePapers>>['timeline'][number], targetIds: string[],
) => Promise<void>) {
  // With no persisted library and no create flag the store uses private in-memory SQLite.
  const store = new PaperStore({ home: join(tmpdir(), randomUUID()), scopeId: 'comparison', index: false })
  const op: PaperAccess = {
    store, picks: [], actor: 'reader', grantId: 'grant', signal: new AbortController().signal,
    selection: resolveResearchSelection({ version: 1, papers: true }),
    external: async () => { throw Error('Unexpected external access') },
    check() { this.signal.throwIfAborted() },
  }
  try {
    const pdf = { name: 'study.pdf', storage: 'managed', data: Buffer.from(createSyntheticPdf([lines])).toString('base64') }
    const source = await importPaper(op, importSchema.parse({ requestId: 'study', pdf }))
    const others = targets.length
      ? (await importPaper(op, importSchema.parse({ requestId: 'targets', input: targets.join('\n') }))).items : []
    op.picks = [...source.items, ...others].map(item => ({
      id: item.id, revision: item.revision, sourceId: item.sourceId ?? item.id,
      sourceRevision: store.require(item.id).attachments[0]?.revision,
    }))
    const ids = op.picks.map(pick => pick.sourceId)
    const graph = await comparePapers(op, ids)
    await verify(op, graph.timeline.find(p => p.sourceId === ids[0])!, ids.slice(1))
  } finally {
    store.close()
  }
}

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
