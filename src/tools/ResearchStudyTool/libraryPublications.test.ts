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
  const catalog = (citation = paper) => call({ action: 'catalog' }, {
    records: [{ sourceId, sourceRevision: 'r1', citation, id: 'e', revision: 'v1', quality: 'text' }],
  })
  const read = (titleBlock = passage(header, 1)) =>
    call({ action: 'read', sourceId, page: 1 }, { records: [titleBlock], incomplete: false })
  const apply = (value: string) => libraryPublicationFilter(rows)!(value)
  return { rows, call, catalog, read, apply }
}

test('an isolated paper chat verifies catalog fields against the selected original and checks body quotations', () => {
  const s = session()
  const citation = '《' + paper.title + '》 (Analyst, 2021) https://doi.org/' + paper.doi
  const statement = 'The paper reported “' + quote + '”'
  expect(s.apply(citation)).not.toContain(paper.doi)
  s.catalog()
  expect(s.apply(citation)).not.toContain(paper.title)
  s.read()
  expect(s.apply(citation)).toBe(citation)
  expect(s.apply(statement)).not.toContain(quote)
  const block = passage(quote, 2)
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
