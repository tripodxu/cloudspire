import { expect, test } from 'bun:test'
import { auditLink, evidenceLink, passage, studySources, type EvidenceLink } from './sources.js'
import { runStudyAction, studyInput } from './study.js'
import { createHash } from 'node:crypto'
import type { StudyReceipt } from './receipts.js'
import type { Message } from '../../types/message.js'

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

test('pairs a reported result with its own definition without asserting semantic agreement', () => {
  const scopeQuote = 'Only daytime samples were averaged for each station.'
  const prefix = 'Abstract\nShort overview.\n2 Methods\n' + scopeQuote.replace(' averaged ', '\n averaged ') + '\nResults'
  const body = raw.replace('Abstract', prefix)
  const result = audit({ scopeQuote }, file(body))
  expect(result).toMatchObject({ id: link.id, line: 12, endLine: 12, scope: {
    start: body.indexOf('Only daytime'), end: body.indexOf('station.') + 'station.'.length, line: 9, endLine: 10,
  } })
  expect(JSON.stringify(result)).not.toContain('daytime')
  expect(audit({ scopeQuote: 'Only night samples were averaged.' }, file(body))).toMatchObject({ code: 'quote' })
  expect(audit({ scopeQuote: 'Short overview.' }, file(body))).toMatchObject({ code: 'identity' })
  expect(audit({ scopeQuote: 'Other work (2022)' }, file(body))).toMatchObject({ code: 'identity' })
  expect(audit({ scopeQuote: 'The second estimate' }, file(body))).toMatchObject({ code: 'quote' })
  expect(audit({ scopeQuote, paper: undefined }, file(body))).toMatchObject({ code: 'quote' })
  expect(audit({ scopeQuote, quote: 'Short overview.' }, file(body))).toMatchObject({ code: 'identity' })
  expect(audit({ scopeQuote }, file(body.replace('Results', 'Results\n' + scopeQuote)))).toMatchObject({ code: 'quote' })
})

test('paper positions follow decoded receipt lines across wrapping, with no inferred page', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const wrapped = quote.replace(' exceeded ', newline + '   exceeded ')
    const body = raw.replace('Abstract', 'Results').replace(quote, wrapped).replace(/\r\n?|\n/g, newline)
    const found = audit({}, file(body))
    expect(found).toMatchObject({ section: 'body', line: 7, endLine: 8,
      start: body.indexOf('The second'), end: body.indexOf('uncertainty.') + 'uncertainty.'.length })
    expect(found).not.toHaveProperty('page')
    expect(audit({ quote: 'The second estimate' }, file(body))).toMatchObject({ line: 7, endLine: 7 })
    expect(audit({ quote: 'The second estimate fell.' }, file(body))).not.toHaveProperty('line')
  }
})

test('arXiv evidence binds the exact front-matter version and the printed line range', () => {
  const arxiv = '2409.13740v2'
  const marker = 'arXiv:' + arxiv + ' [cs.IR] 7 Sep 2024'
  const header = { title: paper.title, arxiv }
  const text = [marker, paper.title, paper.author, 'Results', quote.replace('exceeded the', 'exceeded\r\nthe')].join('\r\n')
  const read = (doc: string, fields = header) => audit({ paper: fields }, file(doc))
  expect(read(text)).toMatchObject({ section: 'body', line: 5, endLine: 6 })
  expect(read(text.replace(marker, 'https://arxiv.org/pdf/' + arxiv + '.pdf'))).toMatchObject({ section: 'body' })
  const family = '10.48550/arXiv.2409.13740'
  expect(audit({ paper: { ...header, doi: family } }, file(family + '\n' + text))).toMatchObject({ section: 'body' })
  expect(audit({ paper: { ...header, author: paper.author, year: 2024 } }, file(text))).toMatchObject({ section: 'body' })
  for (const changed of [
    text.replace('v2', 'v1'), text.replace(marker, 'See also ' + marker),
    text.replace(marker, 'https://example.invalid/abs/' + arxiv),
    text.replace(marker, 'arXiv:2409.13741v2\n' + marker),
    text.replace('Results', 'Results\narXiv:2409.13741v2'),
    text.replace(marker, 'doi:10.48550/arXiv.2409.13741v2\n' + marker), family + 'v1\n' + text,
  ]) expect(read(changed)).toMatchObject({ code: 'identity' })
  expect(read(text, { ...header, arxiv: '2409.13740' })).toMatchObject({ code: 'identity' })
})

test('printed arXiv versions share a family even if the title changed and the review used only author and year', () => {
  function keys(title: string, identifier: string) {
    const byline = { title, author: paper.author, year: paper.year }
    const text = [title, identifier, paper.author, String(paper.year), 'Results', quote].join('\n')
    const proof = audit({ paper: byline }, file(text))
    if ('code' in proof || !proof.workKeys) throw Error('Expected located work')
    return proof.workKeys
  }
  const first = keys('A model evaluation', 'arXiv:2101.12345v1')
  const revised = keys('An updated model evaluation', 'doi:10.48550/arXiv.2101.12345v2')
  const separate = keys('An unrelated comparison', 'arXiv:2101.12346v1')
  expect(first.some(key => revised.includes(key))).toBeTrue()
  expect(first.some(key => separate.includes(key))).toBeFalse()
  expect(JSON.stringify(first)).not.toMatch(/model evaluation|2101\.12345/)
})

test('wrapped hyphenated titles and affiliation marks do not obscure verified names or permit approximate matches', () => {
  const title = 'Testing temperature-dependent residuals'
  const front = ['Hydrology bulletin 2021', paper.doi, '', 'Testing temperature-', 'dependent residuals', '',
    paper.author + '1,2, Other Name2 and Another Author3', 'Published 2021', 'Results', quote]
  const verified = (author: string, name = title, rows = front) => audit({ paper: { ...paper, title: name, author } }, file(rows.join('\n')))
  expect(verified(paper.author)).toMatchObject({ section: 'body' })
  expect(verified('Other Name')).toMatchObject({ section: 'body' })
  expect(verified('Another Author')).toMatchObject({ section: 'body' })
  expect(verified(paper.author, title.replace('-', '- '))).toMatchObject({ section: 'body' })
  for (const name of [title.replace('-', ''), title.slice(0, -1), 'dependent residuals']) {
    expect(verified('Researcher', name)).toHaveProperty('error')
  }
  for (const author of ['Research', 'Researche', 'Researcher1', 'Name2', 'Name3']) {
    expect(verified(author)).toHaveProperty('error')
  }
  expect(verified('Researcher', title, front.map(line => line.replace('Researcher1,2', 'Researcher1a')))).toHaveProperty('error')
})

test('only paper line wrapping can vary and offsets always locate the actual unique passage', () => {
  const printing = 'The second   estimate exceeded\r\n    the instrument\u00a0uncertainty.'
  const body = raw.replace('Abstract', 'Results').replace(quote, printing)
  const index = body.indexOf(printing)
  expect(audit({}, file(body))).toMatchObject({ start: index, end: index + printing.length, section: 'body' })
  expect(audit({ quote: printing }, file(body))).toMatchObject({ start: index, end: index + printing.length })
  expect(audit({ quote: 'exceeded the instrument' }, file(body))).toMatchObject({
    start: body.indexOf('exceeded'), end: body.indexOf('instrument') + 'instrument'.length,
  })
  expect(audit({ paper: undefined }, file(body))).toMatchObject({ code: 'quote' })
  for (const differentlyPrinted of [printing.replace('\r\n', '\n\n'), printing.replace('\r\n', '\f'),
    printing.replace('exceeded', 'did not exceed'), printing.replace('second', 'Second'),
    printing.replace('estimate', 'esti-\nmate'), printing + '\n' + quote]) {
    expect(audit({}, file(body.replace(printing, differentlyPrinted)))).toMatchObject({ code: 'quote' })
  }
  const negative = body.replace(printing, 'A shift of −12.2\n   degrees.')
  expect(audit({ quote: '12.2 degrees.' }, file(negative))).toMatchObject({ code: 'quote' })
  expect(audit({ quote: '−12.2 degrees.' }, file(negative))).toMatchObject({ section: 'body' })
})

test('a wrapped publication licence can precede the title without a blank line', () => {
  const rights = ['© Authors 2021. Distributed under', 'an open access licence.']
  const article = ['Journal of instrumentation', paper.doi, ...rights,
    paper.title, paper.author, 'Published 2021', 'Abstract. A summary.', '1 Introduction', quote]
  expect(audit({}, file(article.join('\n')))).toMatchObject({ section: 'body' })
  expect(audit({ paper: { ...paper, title: 'an open access licence.' } }, file(article.join('\n'))))
    .toMatchObject({ code: 'identity' })
  const nonHeader = article.map(line => line === rights[0] ? 'A study about' : line)
  expect(audit({}, file(nonHeader.join('\n')))).toMatchObject({ code: 'identity' })
})

test('rejects a near title, foreign DOI, suffix collision, conflated authors, dates and unresolved metadata', () => {
  for (const change of [
    { title: 'surface fluxes' }, { title: 'Other work' }, { doi: '10.1234/wrong' }, { doi: '10.1234/study.0' },
    { doi: 'not-an-id' }, { author: 'Research' }, { year: 2022 }, { doi: undefined, year: undefined },
  ]) expect(audit({ paper: { ...paper, ...change } }), JSON.stringify(change)).toHaveProperty('error')
  expect(audit({}, file(raw.replace('Abstract', 'References')))).toHaveProperty('error')
  expect(audit({ quote: paper.author })).toHaveProperty('error')
})

const header = [paper.title, paper.author, '2021', 'doi: ' + paper.doi]
const result = ['Results', quote]
const related = ['Another fixture record', 'X. Example', '2022', 'doi: 10.0000/another']
const section = (lines: string[], changes: Partial<typeof paper> = {}, excerpt = quote) =>
  audit({ paper: { ...paper, ...changes }, quote: excerpt }, file(lines.join('\n')))

test('a failed paper link identifies the first unverified field without echoing evidence', () => {
  const article = [...header, ...result]
  const checks = [
    [section(article, { title: 'Untrusted name' }), /exact title/i],
    [section(article, { doi: '10.0000/foreign' }), /DOI does not match/i],
    [section([paper.title, paper.author, '2021', ...result]), /no .*article DOI/i],
    [section(article, { author: 'Untrusted name' }), /author.*byline/i],
    [section(article, { year: 2022 }), /publication year/i],
    [section(article, { doi: undefined, author: undefined }), /DOI, exact arXiv identifier or .*author.*year/i],
    [section([...header, related[3]!, ...result]), /multiple DOIs/i],
    [section([...header, quote]), /section heading/i],
    [section([...header, 'Results', 'References', quote]), /before .*references/i],
    [section([...header, 'Results', ...related, ...result]), /another paper/i],
    [audit({}, { ...file(raw), complete: false }), /complete .*read/i],
  ] as const
  for (const [issue, reason] of checks) {
    expect(issue).toMatchObject({ code: 'identity' })
    expect(issue.error).toMatch(reason)
    for (const value of [paper.title, paper.author, paper.doi, quote, 'Untrusted name', '10.0000/', '2021', '2022']) {
      expect(issue.error).not.toContain(value)
    }
  }
  expect(new Set(checks.map(([issue]) => issue.error)).size).toBe(checks.length)
  const minimal = section(article, { author: undefined, year: undefined })
  expect(minimal).toMatchObject({ section: 'body' })
  expect(section(article, { doi: undefined })).toEqual(minimal)
})

test('duplicate and clipped quotes report bounded original coordinates without exposing the source', () => {
  const repeated = 'sample label'
  const body = [...header, 'Results 📄', '   sample   label', '📄 sample label', repeated].join('\r\n')
  const duplicate = audit({ quote: repeated }, file(body))
  expect(duplicate).toMatchObject({ code: 'quote' })
  expect(duplicate.error).toContain('more than once')
  expect(duplicate.error).toContain('6:4–6:17')
  expect(duplicate.error).toContain('7:4–7:15')
  expect(duplicate.error).toContain('zero-based UTF-16')
  expect(duplicate.error).toContain(`${body.indexOf('   sample')}, ${body.indexOf('📄 sample')}`)
  expect(duplicate.error).toMatch(/reader.*support/i)
  expect(duplicate.error).toMatch(/rereading only/i)
  expect(duplicate.error).not.toContain('8:1')
  expect(duplicate.error).not.toContain(repeated)
  expect(passage(body, repeated, true)).toBeUndefined()

  const numeric = [...header, 'Results', 'Δ −12.4e-5 units']
  const clipped = section(numeric, {}, '12.4e-5 units')
  expect(clipped).toMatchObject({ code: 'quote' })
  expect(clipped.error).toContain('cuts through a number')
  expect(clipped.error).toContain('6:4–6:16')
  expect(clipped.error).toContain('exponent')
  expect(clipped.error).not.toContain('12.4')
  expect(section(numeric, {}, '−12.4e-5 units')).toMatchObject({ section: 'body' })
})

test('two unique exact ends can point to a passage to reread but never repair a word or change evidence', () => {
  const excerpt = 'Workers found stable soundproofing in older rooms.'
  const broken = 'Workers found stable sound-\r\n  proofing in older rooms.'
  const article = [...header, 'Results', broken].join('\r\n')
  const issue = audit({ quote: excerpt }, file(article))
  expect(issue).toMatchObject({ code: 'quote' })
  expect(issue.error).toContain('No exact match')
  expect(issue.error).toContain('hyphens')
  expect(issue.error).toContain('6:1–7:26')
  expect(issue.error).toContain(String(article.indexOf(broken)))
  expect(issue.error).toContain('Only the two ends were located.')
  expect(issue.error).not.toContain('Workers')
  expect(issue.error).not.toContain(paper.title)
  expect(passage(article, excerpt, true)).toBeUndefined()
  expect(audit({ quote: 'proofing in older rooms.' }, file(article))).toMatchObject({ section: 'body' })
  const missing = audit({ quote: 'unrelated assertion from a different paper' }, file(article))
  expect(missing.error).toContain('No exact match')
  expect(missing.error).toMatch(/short direct quote.*signs.*multipliers/i)
  expect(missing.error).not.toMatch(/\d+:\d+|offset|unrelated assertion|Workers/i)
})

test('a failed quote can locate a single exact piece of its own text without granting evidence', () => {
  for (const [attempt, original] of [
    ['📍 Misquoted: the ceramic membrane retained the dissolved tracer after washing.',
      'In trials the ceramic membrane retained the dissolved tracer after washing.'],
    ['The archive   preserved handwritten annotations between adjacent catalogue records as claimed.',
      'The archive preserved handwritten\r\n   annotations between adjacent catalogue records in storage.'],
    ['Summary: independently sampled winds changed by −3.17e-2 units during the paired observation window; see appendix.',
      'We found that independently sampled winds changed by −3.17e-2 units during the paired observation window.'],
    ['说明：纵向裂纹在重复弯折后逐步扩展并集中在两种材料的结合部位。',
      '纵向裂纹在重复弯折后逐步扩展并集中在两种材料的结合部位。'],
  ] as const) {
    const article = [...header, 'Results', original].join('\r\n')
    const issue = audit({ quote: attempt }, file(article))
    expect(issue).toMatchObject({ code: 'quote' })
    expect(issue.error).toMatch(/^No exact match\./)
    expect(issue.error).toMatch(/locator only/i)
    expect(issue.error).toMatch(/zero-based UTF-16, end exclusive/i)
    expect(issue.error).not.toMatch(/membrane|handwritten|sampled|3\.17|appendix|summary|misquoted|裂纹|说明/i)
    expect(issue).not.toHaveProperty('start')
    expect(passage(article, attempt, true)).toBeUndefined()
    const match = /slice\((\d+), (\d+)\)/u.exec(issue.error!)
    expect(match).not.toBeNull()
    const candidate = attempt.slice(Number(match![1]), Number(match![2]))
    expect(candidate.length).toBeLessThanOrEqual(80)
    const proof = audit({ quote: candidate }, file(article))
    expect(proof).toMatchObject({ paper: 'located', section: 'body' })
    expect('start' in proof && article.slice(proof.start, proof.end).replace(/\s+/gu, ' ')).toBe(candidate.replace(/\s+/gu, ' '))
    expect(audit({ quote: attempt }, file(article))).toEqual(issue)
  }
})

test('single-fragment hints stay inside the verified body and never rescue ambiguous or altered measurements', () => {
  const finding = 'The independent recorder measured a signed change of −12.34 degrees over the complete reference window.'
  const text = [...header, 'Results', finding].join('\n')
  const changed = { quote: 'Incorrect opening: ' + finding }
  expect(audit(changed, file(text)).error).toMatch(/slice\(/)
  for (const input of [
    { ...file(text), complete: false }, { ...file(text), generated: true }, file(text, 'Unknown'), file(text, 'WebFetch'),
    file(text.replace('Results', 'Abstract')), file(text.replace('Results', 'References')),
    file(text.replace(paper.doi, '10.0000/alternate')), file(text + '\n' + finding),
    file(text.replace('−12.34', '−12.3401')), file(text.replace('−12.34', '12.34')),
    file(text.replace('−12.34', '−12.\n\n34')), file(text.replace('−12.34', '−12.\f34')),
    file(text + ' '.repeat(128 * 1024)),
  ]) {
    const issue = audit(changed, input)
    expect(issue).toHaveProperty('error')
    expect(issue.error).not.toMatch(/slice\(|\d+:\d+|offset|recorder|12\.34/i)
  }
  for (const invalid of [
    { ...changed, paper: undefined }, { ...changed, paper: { ...paper, year: 1994 } },
    { quote: 'Wrong number 8. ' + finding }, { quote: 'Wrong paragraph.\n\n' + finding },
    { quote: 'prefix'.repeat(120) + finding },
  ]) expect(audit(invalid, file(text)).error).not.toMatch(/slice\(|\d+:\d+|offset/i)
})

test('a surviving end cannot be joined to another paragraph or used to drop a negation', () => {
  const prefix = 'Primary endpoint.'
  const full = 'Matched pairs remained stable across all independent sampling locations during winter.'
  const sample = (body: string) => file([...header, 'Results', body].join('\n'))
  for (const gap of ['\r\n\r\n', '\n \n', '\f']) {
    expect(audit({ quote: prefix + ' ' + full + ' Apparent.' }, sample(prefix + gap + full)).error)
      .not.toMatch(/slice\(|\d+:\d+|offset/)
  }
  expect(audit({ quote: 'Not ' + full }, sample(full)).error).not.toMatch(/slice\(|\d+:\d+|offset/)
  const scopeQuote = 'During winter all independent sampling locations were included in the archive.'
  const failed = audit({ scopeQuote: 'Extra label: ' + scopeQuote }, sample(scopeQuote + '\n' + quote))
  expect(failed.error).toMatch(/^scopeQuote: No exact match\..*slice\(/)
  expect(failed.error).not.toContain('archive')
})

test('a locator survives review, but the replacement quote and the retained study must still pass independently', () => {
  const rows: Message[] = [{ type: 'user', uuid: 'human', message: { content: 'Compare sampling methods.' } } as Message]
  function record(name: string, input: object, output: object) {
    const id = String(rows.length)
    rows.push(...[
      { type: 'assistant', uuid: 'a' + id, message: { content: [{ type: 'tool_use', name, id, input }] } },
      { type: 'user', uuid: 'r' + id, sourceToolAssistantUUID: 'a' + id, toolUseResult: output,
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(output) }] } },
    ] as Message[])
  }
  function run(input: object) {
    const result = runStudyAction(studyInput.parse(input), rows)
    record('ResearchStudy', input, result)
    return result
  }
  run({ action: 'plan', purpose: 'literature', objectives: [
    { id: 'design', question: 'Did the studies use replicates?', test: 'Read both methods.', alternative: 'Only one sample.' },
  ] })
  function original(name: string, phrase: string) {
    const paper = { title: 'Replication study in ' + name, doi: '10.1234/replicates-' + name }
    const text = [paper.title, 'Q. Reader', '2020', paper.doi, 'Methods', phrase].join('\n')
    record('mcp__example__read', { name }, { name, text, sha256: sha(text), offset: 0, next: null })
    const receipts = run({ action: 'inspect' }).receipts as { id: string }[]
    return { id: receipts[0]!.id, paper, quote: phrase }
  }
  const basis = original('acoustics', 'The technicians recorded independent replicates for each enclosed chamber.')
  const check = original('optics', 'Independent replicates were measured with the second detector.')
  const assessment = { id: 'design', verdict: 'supported', claim: 'Both studies describe replication.' }
  const invalid = { ...basis, quote: '  Extra label: ' + basis.quote + '\t' }
  const failure = run({ action: 'review', assessments: [{ ...assessment, basis: invalid, check }] })
  expect(failure).toMatchObject({ status: 'revise', issues: [{ code: 'quote', link: 'basis' }],
    repair: { reuse: [{ id: 'design', link: 'check' }] } })
  expect(JSON.stringify(failure)).not.toMatch(/technicians|detector|Extra label|acoustics|optics/i)
  const { advice } = (failure.issues as { advice: string }[])[0]!
  const slice = /trim\(\)\.slice\((\d+), (\d+)\)/u.exec(advice)
  expect(slice).not.toBeNull()
  const corrected = { ...basis, quote: invalid.quote.trim().slice(Number(slice![1]), Number(slice![2])) }
  const repair = { action: 'review', resume: (failure.repair as { id: string }).id,
    assessments: [{ ...assessment, basis: corrected, reuse: 'check' }] }
  expect(run(repair)).toMatchObject({ status: 'reviewed', assessments: [
    { links: [{ id: basis.id, section: 'body' }, { id: check.id, section: 'body' }] },
  ] })
  expect(run(repair)).toMatchObject({ status: 'revise', restart: { reason: 'resume' } })
})

test('no guessed location for an ambiguous, cross-boundary, incomplete or untrusted source', () => {
  const split = 'The specimen changed during transport.'
  const original = [...header, 'Results', split].join('\n')
  const row = file(original)
  const changed = { quote: split.replace('changed', 'survived') }
  expect(audit(changed, row).error).toContain('6:1–6:' + split.length)
  for (const input of [
    { ...row, complete: false }, { ...row, generated: true }, { ...row, kind: 'command' as const },
    { ...row, state: 'partial' as const }, file(original, 'WebFetch'), file(original, 'Unknown'),
    file(original.replace('Results', 'Abstract')), file(original.replace('Results', 'References')),
    file(original.replace('changed', '\n\n')), file(original.replace('changed', '\f')),
    file(original.replace('changed', 'x'.repeat(2000))), file(original + '\nThe specimen elsewhere'),
    file(original + ' '.repeat(128 * 1024)),
  ]) {
    const issue = audit(changed, input)
    expect(issue).toHaveProperty('error')
    expect(issue.error).not.toMatch(/\d+:\d+|offset/i)
  }
  expect(audit({ ...changed, paper: { ...paper, year: 2000 } }, row).error).not.toMatch(/\d+:\d+|offset/i)
})

test('quote length validation names both bounds without echoing the rejected text', () => {
  for (const value of ['tiny', 'private'.repeat(100)]) {
    const result = evidenceLink.safeParse({ ...link, quote: value })
    expect(result.success).toBe(false)
    if (!result.success) {
      const message = result.error.issues[0]!.message
      expect(message).toMatch(/6.*640/)
      expect(message).not.toContain(value)
    }
  }
})

test('a dataset or software DOI cannot become the article identifier through a line or column break', () => {
  for (const marker of ['Dataset | DOI: ', 'Associated data\nDOI: ', 'Software:\n', '补充数据 | ']) {
    expect(audit({}, file(raw.replace('https://doi.org/', marker + 'https://doi.org/'))))
      .toMatchObject({ code: 'identity' })
  }
  expect(audit({}, file(raw.replace('https://doi.org/', 'Article | DOI: https://doi.org/'))))
    .toMatchObject({ paper: 'located' })
})

test('multiple works or identifiers in one header cannot lend each other metadata', () => {
  const linked = [...header, 'Associated data DOI: 10.0000/another', ...result]
  for (const candidate of [
    section(linked, { doi: '10.0000/another' }),
    section([...header, ...related, ...result], { doi: '10.0000/another', author: 'X. Example', year: 2022 }),
    section([...header, ...related, ...result], { doi: undefined }),
    section([...header, '', ...related.slice(0, 3), ...result], { author: undefined, year: undefined }),
    section([...header.slice(0, 2), '', ...related, ...result], { doi: '10.0000/another', author: undefined, year: undefined }),
    section(['Journal of testing', '', ...header, ...result], { title: 'Journal of testing' }),
    section(['Journal of testing', '', ...header, ...result], { title: 'Journal of testing', author: undefined }),
    section([paper.title, paper.author, '2021', 'Associated data DOI: 10.0000/another', ...result], { doi: '10.0000/another' }),
  ]) expect(candidate).toMatchObject({ code: 'identity' })
})

test('the byline and publication date exclude affiliations, title dates, DOI digits and editorial history', () => {
  const dates = ['Submitted 2019; published 2021; updated 2022']
  const timed = [paper.title, paper.author, 'Department of Metrology', ...dates, paper.doi, ...result]
  expect(section(timed)).toMatchObject({ section: 'body' })
  for (const change of [{ year: 2019 }, { year: 2022 }, { author: 'Department of Metrology' }]) {
    expect(section(timed, change)).toMatchObject({ code: 'identity' })
  }
  const title = 'Observed in 1998'
  const doi = '10.2023/report.2016'
  for (const year of [1998, 2023, 2016]) {
    expect(section([title, paper.author, doi, ...result], { title, doi, year })).toMatchObject({ code: 'identity' })
  }
  for (const date of ['2021 / 2022', 'Received 2021', 'Published online 2021; published in print 2022']) {
    expect(section([paper.title, paper.author, date, paper.doi, ...result])).toMatchObject({ code: 'identity' })
  }
  expect(section([paper.title, paper.author, 'Received 2021', paper.doi, ...result], { year: undefined }))
    .toMatchObject({ section: 'body' })
})

test('a locator in the bibliography or a quotation crossing that boundary is not a body passage', () => {
  for (const heading of ['8. References', '## 6.3 Bibliography', 'IV. Literature cited', '6 参考文献', '【7】参考文献']) {
    const article = [...header, 'Results', 'End of the main article.', heading, quote]
    expect(section(article)).toMatchObject({ code: 'identity' })
    expect(section(article, {}, article.slice(-3).join('\n'))).toMatchObject({ code: 'identity' })
  }
  expect(section([...header, ...result, '8. References', 'Other work, 2020'])).toMatchObject({ section: 'body' })
})

test('structured abstract fields and running prose remain leads across line wraps', () => {
  for (const excerpt of [
    ['Abstract', 'Background: An open question.', 'Methods: Matched samples.', 'Results: ' + quote],
    ['**Abstract.** An open question.', 'Results suggest a difference.', quote],
    ['## Abstract', '### Methods', 'Matched samples.', '### Results', quote],
    ['Summary', 'Introduction', 'An open question.', 'Methods', 'Matched samples.', 'Conclusions', quote],
    ['【摘 要】', '方法：按日配对。', '结果：' + quote],
    ['**摘要**', '目的', '建立对照。', '方法', '逐站配对。', '结果', quote],
  ]) {
    const text = [...header, ...excerpt, '1 Introduction', 'The body starts here.'].join('\r\n')
    expect(audit({}, file(text)), excerpt.join(' ')).toMatchObject({
      section: 'abstract', start: text.indexOf(quote), end: text.indexOf(quote) + quote.length,
    })
  }
})

test('an explicit main section can end an abstract without changing source offsets', () => {
  for (const sections of [
    ['Abstract. Summary text.', '1 Introduction'],
    ['Abstract', 'Methods: A brief description.', 'Results: An observation.', '2. Methods'],
    ['## Abstract', '### Results', 'The summary only.', '## Methods'],
    ['摘要', '结果：简要描述。', '引言'],
    ['【摘 要】简要描述。', '一、引言'],
    ['摘要', '结论：简要描述。', '1', '引言'],
  ]) {
    const text = [...header, ...sections, quote].join('\r\n')
    expect(audit({}, file(text)), sections.join(' ')).toMatchObject({
      section: 'body', start: text.indexOf(quote), end: text.indexOf(quote) + quote.length,
    })
  }
})

test('formatted bibliography headings close the paper even after valid results', () => {
  for (const heading of [
    '**References**', '## **References and Notes**', '### 6.3 __Bibliography__ ###', 'Literature\r\ncited',
    '## Notes and references', '【参考文献】', '**参 考 文 献**', '参考\r\n文献', '七、參考文獻',
  ]) {
    const text = [...header, 'Results', 'A valid body finding.', heading, '[1] ' + quote].join('\r\n')
    expect(audit({}, file(text)), heading).toMatchObject({ code: 'identity' })
    expect(audit({ quote: 'A valid body finding.' }, file(text)), heading).toMatchObject({ section: 'body' })
  }
  expect(section([...header, 'Results', 'References to the controls were retained.', quote]))
    .toMatchObject({ section: 'body' })
})

test('the original article cannot claim a result in another concatenated paper', () => {
  const complete = [...header, 'Results', 'The first result.', '']
  for (const second of [related, related.slice(0, 3), ['# Another fixture record', 'X. Example', 'Abstract', 'A separate summary']]) {
    expect(section([...complete, ...second, ...result])).toMatchObject({ code: 'identity' })
  }
  expect(section([...complete, ...related, quote])).toMatchObject({ code: 'identity' })
  expect(section([...complete, ...related.slice(0, 3), quote])).toMatchObject({ code: 'identity' })
  const merged = [...complete, ...related, ...result]
  expect(section(merged, {}, 'The first result.')).toMatchObject({ section: 'body' })
  expect(section(merged, {}, merged.slice(5).join('\n'))).toMatchObject({ code: 'identity' })
})

test('one normalized DOI may recur in page headers and a body can discuss other DOIs', () => {
  const proceedings = 'Proceedings of the annual conference'
  expect(section([proceedings, ...header.slice(1), ...result], { title: proceedings })).toMatchObject({ section: 'body' })
  const title = 'Introduction to the tested protocol'
  expect(section([title, paper.author, '发表于2021年', 'Vol. 2 | DOI: ' + paper.doi, ...result], { title }))
    .toMatchObject({ section: 'body' })
  const same = 'https://doi.org/10.1234/STUDY.01'
  expect(section([...header, 'Introduction', '10.0000/another provided the comparison.', ...result])).toMatchObject({ section: 'body' })
  const article = ['Journal of testing', '', ...header, same, 'https://dx.doi.org/10.1234%2Fstudy.01',
    'Abstract', 'The summary.', 'Introduction', 'The protocol cited 10.0000/another for comparison.',
    '\f' + same, '2. Results', quote, 'References', 'Other reference']
  expect(section(article)).toMatchObject({ section: 'body', start: article.join('\n').indexOf(quote) })
  expect(section([paper.title, paper.author, '2021', same, 'Abstract', 'A short summary', 'Introduction',
    '', paper.title, paper.author, '2021', paper.doi, ...result])).toMatchObject({ section: 'body' })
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
  const text = [...header, 'Results', quote, quote].join('\n')
  expect(audit({}, envelope({ text, sha256: sha(text) })).error).toContain('6:1–6:' + quote.length)
  for (const change of [{ sha256: sha('') }, { text: raw + ' ' }, { next: 1200 }, { offset: 4 }, { name: '' }]) {
    expect(audit({}, envelope(change))).toHaveProperty('error')
  }
  expect(audit({}, envelope({}, 'Anything'))).toHaveProperty('error')
})
