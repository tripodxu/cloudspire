import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../services/research/evidence.js'
import type { Message } from '../../types/message.js'
import { libraryPublicationFilter } from './publications.js'

const user = { type: 'user', uuid: 'person', message: { content: 'Review the selection.' } } as Message
const paper = { title: 'Checking the reference ensemble', year: 2021, authors: ['M. Analyst'], doi: '10.1234/record' }
const sourceId = 'source-a'
const quote = 'The estimate was lower under the alternative mask.'
const header = [paper.title, ...paper.authors, paper.year, paper.doi, 'Abstract', 'An overview.'].join('\n')
function passage(text: string, page: number, revision = 'r1') {
  const ref = createEvidenceRef({ scopeId: 'group', sourceId, unitId: 'page.' + page, revision, kind: 'paper', text }, 0, text.length)
  return { page, ref, quote: text, method: 'text', truncated: false }
}
function session() {
  const rows = [user]
  const call = (input: object, data: object, name = 'ResearchLibrary', metadata = data) => {
    const id = String(rows.length)
    rows.push(...[
      { type: 'assistant', uuid: 'a' + id, message: { content: [{ type: 'tool_use', id, name, input }] } },
      { type: 'user', uuid: 'u' + id, sourceToolAssistantUUID: 'a' + id, toolUseResult: metadata, message: {
        content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ untrustedPaperData: data }) }],
      } },
    ] as Message[])
  }
  const catalog = (citation: object = paper) => call({ action: 'catalog' }, {
    records: [{ sourceId, sourceRevision: 'r1', citation, id: 'e', revision: 'v1', quality: 'text' }],
  })
  const read = (titleBlock = passage(header, 1)) =>
    call({ action: 'read', sourceId, page: 1 }, { records: [titleBlock], incomplete: false })
  const apply = (value: string) => libraryPublicationFilter(rows)!(value)
  return { rows, call, catalog, read, apply }
}

test('a retracted edition cannot lend its DOI or quote to an isolated library answer', () => {
  const s = session()
  s.catalog()
  s.read(passage(header.replace('Abstract', 'This article has been retracted.\nAbstract'), 1))
  const block = { ...passage(quote, 2), section: 'results' }
  s.call({ action: 'resolve', ref: block.ref }, { ...block, status: 'verified' })
  expect(s.apply(paper.doi)).not.toContain(paper.doi)
  expect(s.apply('The paper reported “' + quote + '”')).not.toContain(quote)
  // An overlapping read that omitted the notice cannot silently restore it.
  s.read()
  expect(s.apply(paper.doi)).not.toContain(paper.doi)
  const corrected = session()
  corrected.catalog()
  corrected.read(passage(header.replace('Abstract', 'Publication status: Corrected\nAbstract'), 1))
  expect(corrected.apply(paper.doi)).toBe(paper.doi)
})

test('an isolated paper chat verifies catalog fields against the selected original and checks body quotations', () => {
  const s = session()
  const citation = '《' + paper.title + '》 (Analyst, 2021) https://doi.org/' + paper.doi
  const statement = 'The paper reported “' + quote + '”'
  expect(s.apply(citation)).not.toContain(paper.doi)
  s.catalog()
  expect(s.apply(citation)).not.toContain(paper.title)
  const byline = 'Analyst, M. (2021) reported one finding.'
  expect(s.apply(byline)).not.toContain('Analyst')
  s.read()
  expect(s.apply(citation)).toBe(citation)
  expect(s.apply(byline)).toBe(byline)
  expect(s.apply(byline.replace('M.', 'J. M.'))).toBe('〔unverified citation〕 reported one finding.')
  expect(s.apply(statement)).not.toContain(quote)
  const block = { ...passage(quote, 2), section: 'results' }
  s.call({ action: 'resolve', ref: block.ref }, { ...block, status: 'verified' })
  expect(s.apply(statement)).toBe(statement)
  expect(s.apply(statement.replace('lower', 'higher'))).not.toContain('higher')
  expect(s.apply('An invented citation. https://doi.org/10.1234/other')).not.toContain('10.1234')
  expect(libraryPublicationFilter(s.rows, 'child')).toBeUndefined()
  expect(libraryPublicationFilter([...s.rows, { ...user, uuid: 'next' }])!(citation)).not.toContain(paper.title)
  s.call({ action: 'resolve', ref: block.ref }, { status: 'stale' })
  expect(s.apply(citation)).not.toContain(paper.doi)
  expect(s.apply(statement)).not.toContain(quote)
})

test('selected papers keep catalog identity separate from body evidence on read and resolve', () => {
  const statement = 'The paper reported “' + quote + '”'
  for (const section of ['references', 'abstract', 'unknown', undefined, 'results', 'body']) {
    for (const action of ['read', 'resolve']) {
      const s = session()
      s.catalog()
      s.read()
      const block = { ...passage(quote, 2), section }
      if (action === 'read') s.call({ action, sourceId, page: 2 }, { records: [block] })
      else s.call({ action, ref: block.ref }, { ...block, status: 'verified' })
      expect(s.apply(paper.doi)).toBe(paper.doi)
      expect(s.apply(statement).includes(quote)).toBe(section === 'results' || section === 'body')
    }
  }
})

test('body labels do not turn a mixed first page or an embedded bibliography into quotation evidence', () => {
  const s = session()
  s.catalog()
  const first = { ...passage(header + '\n' + quote, 1), section: 'body' }
  s.read(first)
  expect(s.apply(paper.doi)).toBe(paper.doi)
  const statement = 'The paper reported “' + quote + '”'
  expect(s.apply(statement)).not.toContain(quote)
  s.call({ action: 'read', sourceId, page: 2 }, {
    records: [{ ...passage('Results\nNegative result.\nReferences\n' + quote, 2), section: 'results' }],
  })
  expect(s.apply(statement)).not.toContain(quote)
})

test('selected preprints bind their arXiv version to page one and keep unrelated catalog aliases out of the answer', () => {
  const arxiv = '2409.13740v2'
  const url = 'https://arxiv.org/abs/' + arxiv
  const front = [paper.title, 'arXiv:' + arxiv, 'Abstract', 'Summary.'].join('\n')
  const s = session()
  s.catalog({ title: paper.title, arxiv })
  s.read(passage(front, 1))
  expect(s.apply(url)).toBe(url)
  expect(s.apply('[arXiv:' + arxiv + '](' + url + ')')).toBe('[arXiv:' + arxiv + '](' + url + ')')
  expect(s.apply('[arXiv:2409.13740v1](' + url + ')')).not.toContain(arxiv)
  expect(s.apply(url + '?q=different')).not.toContain(arxiv)
  expect(s.apply(url.replace('v2', 'v1'))).toContain('unverified citation')
  const wrong = session()
  wrong.catalog({ title: paper.title, arxiv })
  wrong.read(passage(front.replace('v2', 'v3'), 1))
  expect(wrong.apply(url)).toContain('unverified citation')
  const published = session()
  published.catalog({ ...paper, arxiv })
  published.read()
  expect(published.apply(paper.doi)).toBe(paper.doi)
  expect(published.apply(url)).toContain('unverified citation')
})

test('wrong revision, OCR, swapped source, overwritten quote, unrelated metadata and an unpaired result fail closed', () => {
  const original = passage(header, 1)
  for (const block of [
    passage(header, 1, 'r2'), { ...original, method: 'ocr' }, { ...original, truncated: true },
    { ...original, ref: { ...original.ref, sourceId: 'b' } }, { ...original, quote: header + '...' },
    passage(header.replace(paper.doi, '10.1234/other'), 1), passage(header.replace(paper.title, 'Not the selected title'), 1),
  ]) {
    const s = session()
    s.catalog()
    s.read(block)
    expect(s.apply(paper.doi)).not.toContain(paper.doi)
  }
  for (const invalid of ['role', 'other', 'metadata', 'broken', 'ambiguous']) {
    const s = session()
    s.catalog()
    const input = { action: invalid === 'role' ? 'notes' : 'read', sourceId, page: 1 }
    const output = { records: [original] }
    s.call(input, output, invalid === 'other' ? 'Read' : 'ResearchLibrary', invalid === 'metadata' ? {} : output)
    if (invalid === 'broken') s.rows.splice(-2, 1)
    if (invalid === 'ambiguous') s.catalog({ ...paper, title: 'Another title' })
    expect(s.apply(paper.doi)).not.toContain(paper.doi)
  }
})
