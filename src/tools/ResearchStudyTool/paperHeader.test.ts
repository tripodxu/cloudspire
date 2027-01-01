import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { studyInput } from './study.js'
import { auditLink, paperHeader, studySources, type EvidenceLink } from './sources.js'

const title = 'Station-scale runoff in 1996'
const doi = '10.1234/flow.2020'
const byline = 'L. Álvarez and J. B. Knight'
const first = byline + ' (2023). ' + title
const resolver = 'https://doi.org/' + doi
const licence = 'Journal of Surface Hydrology | CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).'
const quote = 'Only upstream stations were eligible for the analysis.'
const identity = { title, doi }
const full = { ...identity, author: 'L. Álvarez', year: 2023 }
const article = [first, '', resolver, licence, '', '## Methods', '[2] ' + quote].join('\r\n')

function audit(text: string, paper: NonNullable<EvidenceLink['paper']> = identity) {
  const id = 'a'.repeat(24)
  const digest = createHash('sha256').update(text).digest('hex')
  const sources = studySources([{ id, kind: 'read', state: 'ok', tool: 'Read', complete: true, artifact: 'article',
    started: 1, index: 2, text, requestDigest: digest, digest }])
  const request = studyInput.parse({ action: 'review', assessments: [
    { id: 'a', claim: 'Check the study sample.', verdict: 'inconclusive', limitation: 'Single source.', basis: { id, quote, paper } },
  ] })
  if (request.action !== 'review') throw new Error('Expected a review')
  return auditLink(request.assessments[0]!.basis!, sources)
}

test('a leading author list and year keep the exact title, printed DOI and raw body offsets together', () => {
  expect(paperHeader(identity, article)).toMatchObject({ title, byline, year: 2023, doi: { own: doi, printed: doi } })
  const expected = { paper: 'located', section: 'body', start: article.indexOf(quote), end: article.length, line: 7, endLine: 7 }
  for (const paper of [full, identity, { ...full, author: byline }, { ...full, author: 'Knight' },
    { title, year: full.year, author: 'J. B. Knight' }]) {
    const proof = audit(article, paper)
    expect(proof).toMatchObject(expected)
    expect(JSON.stringify(proof)).not.toContain(title)
  }
  const short = ['K. Ray (2019). Rainfall over the coast', 'DOI: ' + doi, '1 Introduction', quote].join('\n')
  expect(audit(short, { title: 'Rainfall over the coast', doi })).toMatchObject({ section: 'body', line: 4 })
  const dated = 'Runoff extremes (1996). Comparison of regional estimates'
  expect(paperHeader({ ...identity, title: dated }, article.replace(title, dated))).toMatchObject({ year: 2023 })
  expect(paperHeader(identity, article.replace(licence, '© 2023 ' + licence))).toMatchObject({ year: 2023 })
})

test('a title or DOI cannot excuse inconsistent front matter, an approximate title or an invented author', () => {
  for (const change of [
    { title: first }, { title: title.slice(1) }, { title: title + '.' }, { title: title.replace('-', ' ') },
    { doi: doi + '1' }, { year: 1996 }, { year: 2020 }, { author: 'L. Knight' }, { author: 'Álvare' },
    { author: 'and' }, { author: 'Álvarez and J.' }, { author: 'J.' },
  ]) expect(audit(article, { ...full, ...change }), JSON.stringify(change)).toMatchObject({ code: 'identity' })
  for (const extra of ['2021', 'Published 2022', '© 2022 ' + licence, 'Other title\nT. Reader\n2021', 'DOI: 10.1234/other']) {
    expect(audit(article.replace(licence, extra)), extra).toMatchObject({ code: 'identity' })
  }
})

test('the author-first form needs one original document, an article DOI and a standalone section', () => {
  for (const text of [
    [first, resolver, quote].join('\n'), ['References', article].join('\n'), 'Catalog\n' + article, '[1] ' + article,
    'Introduction\nOther text.\n' + article, 'According to ' + article, article.replace('## Methods', 'Methods were summarized below.'),
    article.replace(resolver, ''), article.replace(resolver, 'Dataset | DOI: ' + doi),
    article.replace(resolver, resolver + ' and related work'), article.replace(licence, 'Unverified catalog metadata'),
    article.replace(licence, licence.replace('creativecommons.org', 'creativecommons.org.example')),
    article.replace(quote, 'Earlier article.\n\nF. Analyst (2020). Another paper\nMethods\n' + quote),
    article.replace(quote, 'Earlier article.\n\nAnother paper\nF. Analyst\n2020\nMethods\n' + quote),
    article.replace(quote, 'Earlier article.\n\nDOI: 10.1234/other\nResults\n' + quote),
  ]) expect(audit(text, { title, author: 'Knight', year: 2023 }), text).toMatchObject({ code: 'identity' })
  expect(paperHeader(identity, [first, resolver].join('\n'))).toBeFalse()
  expect(paperHeader(identity, [first, resolver, 'Methods', 'Results', 'Discussion'].join('\n'))).toBeFalse()
})

test('section exports distinguish an excerpt label from prose and a bare list of headings', () => {
  for (const label of ['Results excerpt — section 5.2, line breaks normalized.', 'Introduction extract: translated from the archival edition.', '方法 摘录：原文第 3 章']) {
    const evidence = article.replace('## Methods', label + '\n')
    expect(audit(evidence, full)).toMatchObject({ section: 'body', line: 8 })
    expect(paperHeader(full, evidence.split('[2]')[0]!)).toBeFalse()
  }
  for (const label of ['Results were inconclusive.', 'Methods section described separately', 'Results excerpted elsewhere.']) {
    expect(paperHeader(identity, article.replace('## Methods', label))).toBeFalse()
  }
})

test('direct header recovery cannot borrow a byline from another work on the same page', () => {
  for (const second of ['F. Analyst (2020). Another paper', 'Other paper\nF. Analyst\n2020', 'doi: 10.1234/other']) {
    const mixed = article + '\n\n' + second + '\nResults\nA separate result.'
    expect(paperHeader(identity, mixed)).toBeFalse()
    expect(audit(mixed)).toMatchObject({ section: 'body', line: 7 })
  }
})
