import { expect, test } from 'bun:test'
import { auditLink, studySources, type EvidenceLink } from './sources.js'
import { createHash } from 'node:crypto'
import type { StudyReceipt } from './receipts.js'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const quote = 'The second estimate exceeded the instrument uncertainty.'
const paper = { title: 'Testing the uncertainty of surface fluxes', author: 'Q. Researcher', year: 2021, doi: '10.1234/study.01' }
const raw = [paper.title.replace('of surface', 'of\nsurface'), paper.author, '2021', 'https://doi.org/10.1234/Study.01',
  'Abstract', quote, 'References', 'Other work (2022) 10.1234/wrong'].join('\n')
const file = (text: string, tool = 'Read'): StudyReceipt => ({
  id: 'e'.repeat(24), started: 2, index: 3, tool, kind: 'read', state: 'ok', artifact: 'test', complete: true,
  requestDigest: sha(tool), digest: sha(text), text,
})
const link: EvidenceLink = { id: file(raw).id, quote, paper }
const audit = (changes: Partial<EvidenceLink>, row = file(raw)) => auditLink({ ...link, ...changes }, studySources([row]))

test('identifies a located passage without certifying the paper or exposing any source content', () => {
  const actual = audit({})
  expect(actual).toMatchObject({ id: link.id, start: raw.indexOf(quote), end: raw.indexOf(quote) + quote.length,
    paper: 'located' })
  expect(JSON.stringify(actual)).not.toContain(quote)
  expect(JSON.stringify(actual)).not.toContain(paper.title)
  expect(audit({ paper: { title: paper.title, doi: 'doi:10.1234/STUDY.01' } })).toEqual(actual)
  expect(audit({ paper: { ...paper, doi: undefined } })).toEqual(actual)
})

test('rejects a near title, foreign DOI, suffix collision, conflated authors, dates and unresolved metadata', () => {
  for (const change of [
    { title: 'surface fluxes' }, { title: 'Other work' }, { doi: '10.1234/wrong' }, { doi: '10.1234/study.0' },
    { doi: 'not-an-id' }, { author: 'Research' }, { year: 2022 }, { doi: undefined, year: undefined },
  ]) expect(audit({ paper: { ...paper, ...change } }), JSON.stringify(change)).toHaveProperty('error')
  expect(audit({}, file(raw.replace('Abstract', 'References')))).toHaveProperty('error')
  expect(audit({ quote: paper.author })).toHaveProperty('error')
})

test('search, summaries, failed, generated, unpaired and ambiguous materials cannot certify a quotation', () => {
  for (const input of [
    { kind: 'discovery' as const }, { tool: 'WebFetch' }, { kind: 'write' as const }, { generated: true },
    { state: 'pending' as const }, { state: 'failed' as const }, { state: 'partial' as const }, { kind: 'command' as const },
  ]) expect(audit({}, { ...file(raw), ...input })).toHaveProperty('error')
  expect(audit({ id: 'f'.repeat(24) })).toHaveProperty('error')
  expect(audit({ quote: 'The second estimate did not exceed' })).toHaveProperty('error')
  expect(audit({ quote: '......' }, file('......'))).toHaveProperty('error')
  expect(audit({}, file(raw + quote))).toHaveProperty('error')
})

test('a self-contained text response must match its digest and cannot masquerade as a source by tool name', () => {
  const doc = { name: 'article.md', offset: 0, next: null, text: raw, sha256: sha(raw) }
  function envelope(change: object, tool = 'mcp__local__read') {
    return { ...file(JSON.stringify({ ...doc, ...change }), tool), kind: 'other' as const, artifact: undefined }
  }
  expect(audit({}, envelope({}))).toMatchObject({ paper: 'located' })
  for (const change of [{ sha256: sha('') }, { text: raw + ' ' }, { next: 1200 }, { offset: 4 }, { name: '' }]) {
    expect(audit({}, envelope(change))).toHaveProperty('error')
  }
  expect(audit({}, envelope({}, 'Anything'))).toHaveProperty('error')
})
