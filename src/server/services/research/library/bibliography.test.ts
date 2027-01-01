import { describe, expect, test } from 'bun:test'
import {
  BIBLIOGRAPHY_BYTES,
  BibliographyError,
  CITATION_LIMIT,
  citationSchema,
  exportBibliography,
  exportPaperBibliography,
  normalizeArxiv,
  normalizeDoi,
  parseBibliography,
  parseBibliographyRows,
  type Citation,
} from './bibliography.js'

const bib = [
  '% exported collection', '@comment{never open {local} attachments}',
  '@preamble{"do not execute"}', '@string{part = "Evidence"}',
  '@article{李2024,',
  '  title = part # { from {ABC} \\& \\{traits\\}},',
  '  author = {{Research and Development Unit} and 李, 岚 and García, Ada},',
  '  journal = "The {Data} Review", year = 2024, doi = {10.1234/EXAMPLE},',
  '  url = {https://arxiv.org/abs/2401.12345v3}, eprint = {2401.12345},',
  '  keywords = {{analysis, data}, 检索}, abstract = {Abstract},',
  '  volume = {7}, number = {2}, pages = {12--16}, file = {private.pdf},',
  '  publisher = {Publisher}, issn = {1234-5678}, isbn = {0123456789012}, vendor = {custom}',
  '}',
].join('\n')

const expected = {
  title: 'Evidence from ABC & {traits}', authors: ['Research and Development Unit', '李, 岚', 'García, Ada'],
  journal: 'The Data Review', year: 2024, doi: '10.1234/example', citeKey: '李2024', kind: 'article',
  arxiv: '2401.12345v3', keywords: ['analysis, data', '检索'], abstract: 'Abstract',
  volume: '7', issue: '2', pages: '12--16', publisher: 'Publisher', issn: '1234-5678', isbn: '0123456789012',
  url: 'https://arxiv.org/abs/2401.12345v3',
}

describe('local bibliography', () => {
  test('case-fold only ASCII DOI characters and decode a resolver path once', () => {
    expect(normalizeDoi(' DOI: 10.1234.2/ABC/Ä ')).toBe('10.1234.2/abc/Ä')
    expect(normalizeDoi('https://dx.doi.org/10.1234%2FABC%2F%C3%A4?x=y#section')).toBe('10.1234/abc/ä')
    expect(normalizeDoi('https://doi.org/10.1234/a%252Bb%23')).toBe('10.1234/a%2bb#')
    expect(normalizeDoi('https://publisher.invalid/doi/full/10.1234/a(1)')).toBe('10.1234/a(1)')
    expect(normalizeDoi('https://journals.plos.org/journal/article?id=10.1234%2FABC')).toBe('10.1234/abc')
    for (const value of ['10.001/', '10.1234/trailing text', 'https://doi.org/10.1234/%ZZ',
      'https://doi.org.example.invalid/10.1234/abc', 'file:///10.1234/private', 'a'.repeat(4100)]) {
      expect(normalizeDoi(value)).toBeUndefined()
    }
  })

  test('recognize exact arXiv revisions, old archives and DOI links without losing the version', () => {
    expect(normalizeArxiv('arXiv:2401.12345v12 [cs.AI]')).toBe('2401.12345v12')
    expect(normalizeArxiv('https://arxiv.org/pdf/2401.01234v2.pdf?download=1')).toBe('2401.01234v2')
    expect(normalizeArxiv('https://arxiv.org/abs/math.GT/0309136v1')).toBe('math.GT/0309136v1')
    expect(normalizeArxiv('hep-th/9901001')).toBe('hep-th/9901001')
    expect(normalizeArxiv('https://doi.org/10.48550/arXiv.1401.0001v4')).toBe('1401.0001v4')
    for (const id of ['0001.1234', '2400.12345', '2402.00000', '1302.10001', '2401.12345v0',
      'hep-th/2401001', 'https://arxiv.org.example.invalid/pdf/2401.12345', 'a'.repeat(4100)]) {
      expect(normalizeArxiv(id)).toBeUndefined()
    }
  })

  test('a local identifier list creates metadata only, with no invented author, title or DOI', () => {
    const rows = parseBibliography('10.1234/ABC\r\n\n arxiv:2401.12345v3\nhttps://paper.invalid/abstract')
    expect(rows.map(r => [r.title, r.authors, r.doi, r.arxiv, r.url])).toEqual([
      [undefined, undefined, '10.1234/abc', undefined, undefined],
      [undefined, undefined, undefined, '2401.12345v3', undefined],
      [undefined, undefined, undefined, undefined, 'https://paper.invalid/abstract'],
    ])
    expect(rows.every(r => r.source === 'identifier')).toBe(true)
    expect(citationSchema.parse({ doi: 'https://doi.org/10.1234/ABC' }).doi).toBe('10.1234/abc')
    for (const s of ['https://user:password@paper.invalid/private', 'file:///a.pdf', 'javascript:alert(0)', 'plain text']) {
      expect(() => parseBibliography(s)).toThrow(BibliographyError)
    }
  })

  test('parse BibTeX groups, strings, comments and concatenation without evaluating commands', () => {
    const rows = parseBibliography(bib + '\n@misc(x, title="Unknown year", archiveprefix={other}, eprint={2401.12345})')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ ...expected, source: 'bibtex' })
    expect(rows[0]?.raw).toContain('vendor = {custom}')
    expect(rows[1]?.title).toBe('Unknown year')
    expect(rows[1]?.year).toBeUndefined()
    expect(rows[1]?.arxiv).toBeUndefined()
  })

  test('read RIS continuation lines, alternate tags and repeated fields in input order', () => {
    const input = [
      'TY  - CPAPER', 'A1  - 张玲', 'AU  - Team', 'T1  - 方法', 'T2  - Conference',
      'Y1  - 2022/07/03', 'N2  - First', '   next', 'KW  - a', 'KW  - b', 'SP  - 7', 'EP  - 12',
      'UR  - https://doi.org/10.1234/Paper', 'L1  - private.pdf', 'ER  -',
    ].join('\r\n')
    const rows = parseBibliography(input + '\nTY  - JOUR\nTI  - Next\nJO  - Journal\nER  -')
    expect(rows[0]).toEqual({
      source: 'ris', kind: 'inproceedings', title: '方法', conference: 'Conference', year: 2022,
      authors: ['张玲', 'Team'], abstract: 'First next', keywords: ['a', 'b'], pages: '7-12',
      doi: '10.1234/paper', url: 'https://doi.org/10.1234/Paper', raw: input,
    })
    expect(rows[1]?.journal).toBe('Journal')
  })

  test('keep RIS venue roles when the preprint designation overrides a journal or conference type', () => {
    const records = parseBibliography([
      'TY  - JOUR', 'TI  - A', 'M3  - Preprint', 'T2  - Journal of Tests', 'ER  -',
      'TY  - CPAPER', 'TI  - B', 'M3  - Preprint', 'BT  - Colloquium', 'ER  -',
      'TY  - UNPB', 'TI  - C', 'T2  - A subtitle', 'ER  -',
    ].join('\n'))
    expect(records[0]).toMatchObject({ kind: 'preprint', journal: 'Journal of Tests' })
    expect(records[0]?.conference).toBeUndefined()
    expect(records[1]).toMatchObject({ kind: 'preprint', conference: 'Colloquium' })
    expect(records[2]?.conference).toBeUndefined()
  })

  test('group BibTeX creator names with standalone and at either boundary while preserving literal symbols', () => {
    const record = {
      title: 'A&B {C} $X_i^2$ #5 (20%) ~ \\text{literal}',
      authors: ['Collective AND', 'And Lab', 'Science and Technology Council', 'Li, Wei & Xu', 'Anders'],
      keywords: ['R&D', 'Science, technology', '{Results}', 'one；two'],
      doi: '10.1234/ab_1#2%3', url: 'https://example.invalid/pdf?a=b&c=x%20y#v1',
    }
    const restored = parseBibliography(exportBibliography([record], 'bibtex'))
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject(record)
  })

  test('accept Zotero API/native data and CSL JSON without importing hidden files or notes', () => {
    const data = {
      itemType: 'journalArticle', title: 'Essay', publicationTitle: 'Journal', date: 'June 7, 2025',
      creators: [{ creatorType: 'author', firstName: 'Li', lastName: 'Wei' },
        { creatorType: 'editor', name: 'Editor' }, { name: 'Research Team' }],
      tags: ['Graph', { tag: '检索' }], extra: 'DOI: 10.9999/E\narXiv: 2401.00001v1',
      attachments: [{ path: 'secret.pdf' }], localOnly: 42,
    }
    const rows = parseBibliography(JSON.stringify({ items: [
      { key: 'X', data }, { itemType: 'attachment', title: 'private' }, { itemType: 'note', note: 'do not import' },
      { id: 5, type: 'paper-conference', title: '演讲', 'event-title': 'Event', keyword: 'a; b',
        author: [{ given: 'Ada', family: 'B', 'non-dropping-particle': 'de' }, { literal: 'Unit' }],
        issued: { 'date-parts': [[2023, 4]] }, DOI: '10.1234/ABC' },
    ] }))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      citeKey: 'X', source: 'zotero', title: 'Essay', year: 2025, journal: 'Journal', doi: '10.9999/e',
      arxiv: '2401.00001v1', authors: ['Wei, Li', 'Research Team'], keywords: ['Graph', '检索'],
    })
    expect(rows[0]?.raw).toContain('localOnly')
    const exported = JSON.parse(exportBibliography(rows, 'zotero'))
    expect(exported[0].author).toEqual([{ family: 'Wei', given: 'Li' }, { literal: 'Research Team' }])
    expect(exported[1].author[0]).toEqual({ family: 'B', given: 'Ada', 'non-dropping-particle': 'de' })
    const edited = JSON.parse(exportBibliography([{ ...rows[0], authors: ['Corrected'] }], 'zotero'))
    expect(edited[0].author).toEqual([{ literal: 'Corrected' }])
    expect(rows[1]).toMatchObject({ citeKey: '5', authors: ['de B, Ada', 'Unit'], keywords: ['a', 'b'], year: 2023 })
  })

  for (const format of ['bibtex', 'ris', 'zotero'] as const) {
    test(format + ' honors an explicit edition without rewriting the source metadata or losing the venue', () => {
      const original = parseBibliography('@unpublished{p,type={preprint},title={T},doi={10.1234/t}}')[0]!
      const citation = { ...original, journal: 'Journal of Experiments' }
      const output = exportPaperBibliography([
        { citation, edition: 'published', provenance: { edition: 'user' } },
        { citation: { ...citation, kind: 'article' }, edition: 'preprint', provenance: { edition: 'user' } },
        { citation: original, edition: 'other', provenance: { edition: 'user' } },
        { citation: { ...original, conference: 'Symposium' }, edition: 'published', provenance: { edition: 'user' } },
        { citation: { ...original, conference: 'Symposium' }, edition: 'preprint', provenance: { edition: 'user' } },
        { citation: { ...citation, conference: 'Symposium' }, edition: 'preprint', provenance: { edition: 'user' } },
      ], format)
      const records = parseBibliography(output, format)
      expect(records[0]).toMatchObject({ kind: 'article', title: 'T', doi: '10.1234/t', journal: citation.journal })
      expect(records[1]).toMatchObject({ kind: 'preprint', title: 'T', doi: '10.1234/t', journal: citation.journal })
      expect(records[2]).toMatchObject({ kind: 'misc', title: 'T', doi: '10.1234/t' })
      expect(records[3]).toMatchObject({ kind: 'inproceedings', conference: 'Symposium' })
      expect(records[4]).toMatchObject({ kind: 'preprint', conference: 'Symposium' })
      expect(records[4]?.journal).toBeUndefined()
      expect(records[5]).toMatchObject({ kind: 'preprint', conference: 'Symposium', journal: citation.journal })
      if (format === 'zotero') expect(JSON.parse(output)[1]).toMatchObject({ type: 'article', genre: 'preprint' })
      expect(citation.kind).toBe('preprint')
      const unchanged: Parameters<typeof exportPaperBibliography>[0] = [
        { citation, edition: 'published', provenance: {} },
        { citation: { title: 'T', journal: 'Journal', kind: 'article' }, edition: 'published', provenance: { edition: 'user' } },
      ]
      expect(exportPaperBibliography(unchanged, format)).toBe(exportBibliography(unchanged.map(p => p.citation), format))
    })

    test(format + ' carries ambiguous reader choices separately from publication type across re-exports', () => {
      const draft = { title: 'A', arxiv: '2401.12345v1', kind: 'article', keywords: ['a,b', 'c'] }
      const provenance = { edition: 'user', private: 'local-only' }
      const papers: Parameters<typeof exportPaperBibliography>[0] = [
        { citation: draft, edition: 'published', provenance },
        { citation: { ...draft, doi: '10.1234/a' }, edition: 'published', provenance },
        { citation: { title: 'A monograph', kind: 'book' }, edition: 'published', provenance },
        { citation: { ...draft, journal: 'Journal' }, edition: 'other', provenance },
        { citation: { title: 'No identifiers' }, edition: 'other', provenance },
        { citation: draft, edition: 'preprint', provenance: {} },
      ]
      const output = exportPaperBibliography(papers, format)
      expect(output).not.toContain('local-only')
      const rows = parseBibliographyRows(output)
      expect(rows.map(r => r.edition)).toEqual(['published', 'published', 'published', 'other', 'other', undefined])
      expect(rows[0]?.citation).toMatchObject(draft)
      expect(rows[2]?.citation.kind).toBe('book')
      expect(rows[3]?.citation.journal).toBe('Journal')
      expect(rows[5]?.citation).toMatchObject(draft)
      expect(rows.map(r => r.citation)).toEqual(parseBibliography(output))
      expect(rows.every(r => citationSchema.safeParse(r.citation).success)).toBe(true)
      const exported = exportPaperBibliography(rows.slice(0, 5).map(r => ({
        citation: r.citation, edition: r.edition!, provenance: { edition: format },
      })), format)
      expect(parseBibliographyRows(exported, format).map(r => r.edition)).toEqual(rows.slice(0, 5).map(r => r.edition))
      expect(exportPaperBibliography(papers.slice(-1), format)).toBe(exportBibliography([draft], format))
    })

    test(format + ' keeps an explicit identifier correction without deleting or reinterpreting the link', () => {
      const doiUrl = 'https://doi.org/10.1234/former'
      const url = 'https://arxiv.org/abs/2401.12345v2'
      const papers: Parameters<typeof exportPaperBibliography>[0] = [
        { citation: { url: doiUrl }, edition: 'other', provenance: { doi: 'user' } },
        { citation: { url }, edition: 'preprint', provenance: { arxiv: 'user' } },
        { citation: { url, arxiv: '2401.12345' }, edition: 'preprint', provenance: { arxiv: 'user' } },
        { citation: { doi: '10.48550/arxiv.2401.12345' }, edition: 'preprint', provenance: { arxiv: 'user' } },
      ]
      const output = exportPaperBibliography(papers, format)
      const restored = parseBibliography(output)
      expect(restored.map(c => [c.doi, c.arxiv, c.url])).toEqual(papers.map(({ citation: c }) => [c.doi, c.arxiv, c.url]))
      const repeated = exportPaperBibliography(restored.map((citation, i) => ({
        citation, edition: papers[i]!.edition, provenance: { url: format },
      })), format)
      expect(parseBibliography(repeated)).toEqual(restored)
      // Filling a bare identifier keeps the original citation source. The
      // imported resolver's own field provenance still needs to survive.
      const merged = exportPaperBibliography([{
        citation: { source: 'identifier', arxiv: '2401.12345', url },
        edition: 'preprint', provenance: { arxiv: 'identifier', url: format },
      }], format)
      expect(parseBibliography(merged)[0]?.arxiv).toBe('2401.12345')
      const ordinary = parseBibliography(exportBibliography(papers.map(p => p.citation), format))
      expect(ordinary[0]?.doi).toBe('10.1234/former')
      expect(ordinary.map(c => c.arxiv)).toEqual([undefined, '2401.12345v2', '2401.12345v2', '2401.12345'])
    })

    test(format + ' round-trips supported fields and separates colliding citation keys', () => {
      const values = parseBibliography(bib)
      const output = exportBibliography([...values, ...values], format)
      expect(output).not.toContain('private.pdf')
      expect(output).not.toContain('vendor')
      const records = parseBibliography(output)
      expect(records[0]).toMatchObject(expected)
      expect(records[1]).toMatchObject({ ...expected, citeKey: '李2024-2' })
    })
  }

  test('a changed arXiv version and an explicit publication travel together across all exchange formats', () => {
    const original = {
      title: 'Work', arxiv: '2401.12345', url: 'https://arxiv.org/abs/2401.12345v2', keywords: ['x;y', 'z'],
    }
    let paper: Parameters<typeof exportPaperBibliography>[0][number] = {
      citation: original, edition: 'published', provenance: { edition: 'user', arxiv: 'user' },
    }
    for (const format of ['bibtex', 'ris', 'zotero', 'bibtex'] as const) {
      const [row] = parseBibliographyRows(exportPaperBibliography([paper], format))
      expect(row).toMatchObject({ edition: 'published', citation: original })
      paper = { citation: row!.citation, edition: row!.edition!, provenance: { edition: format } }
    }
  })

  test('ignore unrelated custom fields, duplicate RIS hints, malformed markers and marker text in content', () => {
    const marker = 'Cloudspire:v1:published:ids'
    const url = 'https://arxiv.org/abs/2401.12345v2'
    const inputs = [
      '@article{a, type={Published}, cloudspire={published}, url={' + url + '}}',
      '@article{a, cloudspire={' + marker + ' extra}, url={' + url + '}}',
      'TY  - JOUR\nM3  - Published\nC8  - ' + marker + '\nC8  - private\nUR  - ' + url + '\nER  -',
      'TY  - JOUR\nC8  - Cloudspire:v2:published:ids\nUR  - ' + url + '\nER  -',
      JSON.stringify({ type: 'article-journal', genre: 'published', custom: { cloudspire: [marker] }, URL: url }),
      JSON.stringify({ type: 'article-journal', cloudspire: marker, custom: { edition: 'published' }, URL: url }),
    ]
    for (const format of ['bibtex', 'ris', 'zotero'] as const) {
      const record = { title: marker, abstract: 'x\nC8  - ' + marker, url, keywords: [marker] }
      inputs.push(exportBibliography([record], format))
    }
    for (const input of inputs) {
      const [row] = parseBibliographyRows(input)
      expect(row?.edition).toBeUndefined()
      expect(row?.citation.arxiv).toBe('2401.12345v2')
    }
  })

  test('preserve explicit preprints with DOIs and recover common arXiv aliases without converting a journal article', () => {
    const [preprint] = parseBibliography(JSON.stringify({ itemType: 'preprint', DOI: '10.1234/draft', title: 'Draft' }))
    for (const format of ['bibtex', 'ris', 'zotero'] as const) {
      expect(parseBibliography(exportBibliography([preprint!], format))[0])
        .toMatchObject({ kind: 'preprint', doi: '10.1234/draft', title: 'Draft' })
    }
    const records = parseBibliography([
      '@article{a,title={A},journal={arXiv preprint arXiv:2401.12345v1}}',
      '@article{b,title={B},journal={CoRR},volume={abs/2401.12345v2}}',
      '@article{c,title={C},journal={Published Journal},eprint={2401.12345v2}}',
    ].join('\n'))
    expect(records[0]).toMatchObject({ arxiv: '2401.12345v1', kind: 'preprint' })
    expect(records[1]).toMatchObject({ arxiv: '2401.12345v2', kind: 'preprint' })
    expect(records[2]).toMatchObject({ arxiv: '2401.12345v2', kind: 'article', journal: 'Published Journal' })
  })

  test('a full 1000-row import retains ordered, version-specific fields in all three formats', () => {
    const corpus: Citation[] = Array.from({ length: 1000 }, (_, i) => ({
      citeKey: 'paper' + i,
      title: '实验 & 复现 {A} #' + i,
      authors: ['Lee, Ada', '张三', 'Data and Models'],
      year: 2000 + i % 25,
      keywords: ['检索', 'classification', 'a,b'],
      pages: '1-12',
      abstract: 'Synthetic measurement ' + i,
      ...(i % 3 === 0 ? { kind: 'misc', arxiv: '2401.' + String(i + 1).padStart(5, '0') + 'v2' }
        : i % 3 === 1 ? { kind: 'article', journal: 'Journal ' + i, doi: '10.1234/test.' + i }
          : { kind: 'inproceedings', conference: 'Conference ' + i, doi: '10.1234/test.' + i }),
    }))
    for (const format of ['bibtex', 'ris', 'zotero'] as const) {
      const parsed = parseBibliography(exportBibliography(corpus, format))
      const records = parsed.map(({ source: _source, raw: _raw, ...record }) => record)
      expect(records).toEqual(corpus)
    }
  }, 15_000)

  test('data in a field cannot inject a new record, TeX command or RIS tag', () => {
    const title = 'x } \\input{private} ~ $a_b^2$ # % &'
    const item = { title, abstract: 'a\nER  -\nTY  - JOUR\nTI  - wrong\nER  -', citeKey: 'a}\n@article{b' }
    const bibtex = exportBibliography([item], 'bibtex')
    expect(bibtex).not.toContain('\\input{')
    expect(parseBibliography(bibtex)[0]?.title).toBe(title)
    const ris = parseBibliography(exportBibliography([item], 'ris'))
    expect(ris).toHaveLength(1)
    expect(ris[0]?.title).toBe(title)
  })

  test('reject truncated or ambiguous input, excessive nesting and expansion before publishing a batch', () => {
    for (const input of [
      '', '[]', '{invalid}', '@misc{a, title={old}, title={new}}', '@misc{a, title={cut}', '@string{}',
      '@misctitle', '@misc(a,title="unclosed})', 'TY  - BOOK\nTI  - broken', 'TY  - JOUR\nTY  - JOUR\nER  -',
      JSON.stringify([{ type: 'article', title: 'a'.repeat(4097) }]),
    ]) expect(() => parseBibliography(input)).toThrow(BibliographyError)
    for (const input of [
      '10.1234/a\n'.repeat(CITATION_LIMIT + 1), 'a'.repeat(BIBLIOGRAPHY_BYTES + 1),
      '@misc{a, title=' + '{'.repeat(140) + 'x' + '}'.repeat(141),
      '@string{a={' + 'x'.repeat(10000) + '}}\n@article{x,title=' + 'a#'.repeat(27) + 'a}',
    ]) expect(() => parseBibliography(input)).toThrow('too-large')
    expect(() => exportBibliography(Array<Citation>(CITATION_LIMIT + 1).fill({}), 'ris')).toThrow('too-large')
  })
})

test('venue fields cannot promote a book or chapter to an article in a subsequent exchange', () => {
  const citations = parseBibliography([
    '@collection{a,title={Volume},journal={Editorial series},doi={10.1234/volume}}',
    '@inbook{b,title={Section},journal={Volume},doi={10.1234/section}}',
    '@incollection{c,title={Chapter},journal={Volume},doi={10.1234/chapter}}',
    '@techreport{d,title={Report},journal={Agency},doi={10.1234/report}}',
  ].join('\n'))
  for (const format of ['zotero', 'ris'] as const) {
    const converted = parseBibliography(exportBibliography(citations, format))
    expect(converted.map(c => c.kind)).toEqual(['book', 'incollection', 'incollection', 'techreport'])
    expect(converted.map(c => [c.title, c.journal, c.doi])).toEqual(citations.map(c => [c.title, c.journal, c.doi]))
  }
})

test('explicit chapter material and a user-selected draft edition travel separately', () => {
  const citation = { kind: 'incollection', title: 'Chapter', arxiv: '2306.12345v2', journal: 'Collected work' }
  for (const format of ['zotero', 'ris', 'bibtex'] as const) {
    const text = exportPaperBibliography([{ citation, edition: 'preprint', provenance: { edition: 'user' } }], format)
    expect(parseBibliographyRows(text)[0]).toMatchObject({ edition: 'preprint', citation })
  }
})

test('Zotero RIS event fields never turn locations into edition flags or conference aliases into journals', () => {
  const marker = 'Cloudspire:v1:other'
  const input = [
    'TY  - CPAPER', 'TI  - Either', 'C1  - ' + marker, 'T2  - Annual meeting', 'C3  - Proceedings A', 'ER  -',
    'TY  - CPAPER', 'TI  - Alias', 'C1  - Rome', 'JO  - Forum B', 'C3  - Proceedings B', 'ER  -',
    'TY  - CPAPER', 'TI  - Book', 'C1  - Paris', 'C3  - Proceedings C', 'ER  -',
    'TY  - JOUR', 'TI  - Journal', 'JO  - Short title', 'C3  - Other data', 'ER  -',
  ].join('\n')
  const rows = parseBibliographyRows(input, 'ris')
  expect(rows.map(({ edition }) => edition)).toEqual([undefined, undefined, undefined, undefined])
  expect(rows.map(({ citation: c }) => [c.conference, c.journal])).toEqual([
    ['Annual meeting', undefined], ['Forum B', undefined], ['Proceedings C', undefined], [undefined, 'Short title'],
  ])
  const exported = exportPaperBibliography([{
    citation: rows[0]!.citation, edition: 'other', provenance: { edition: 'user' },
  }], 'ris')
  expect(exported).toContain('C8  - ' + marker)
  expect(exported).not.toContain('C1  -')
  expect(parseBibliographyRows(exported)[0]).toMatchObject({
    edition: 'other', citation: { conference: 'Annual meeting' },
  })
})
