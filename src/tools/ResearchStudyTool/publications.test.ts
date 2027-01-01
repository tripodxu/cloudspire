import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import type { AssistantMessage, Message, StreamEvent } from '../../types/message.js'
import { createStudyDisplay } from '../../query/studyDisplay.js'
import { studyPublicationFilter } from './publications.js'
import { runStudyAction, studyInput } from './study.js'

const user = (content: string) => ({ type: 'user', uuid: 'human-' + content.length, message: { content } }) as Message
const envelope = '<research-brainstorm-request>\nResearch Brainstorm mode.\n</research-brainstorm-request>\n\n'
const first = { title: 'First fixture study', author: 'A. Fixture', year: 2020, doi: '10.0000/test-a' }
const other = { title: 'Second fixture study', author: 'B. Example', year: 2021, doi: '10.0000/test-b' }

function turn() {
  const rows = [user('Compare two records.')]
  function add(name: string, input: object, result: object, content = JSON.stringify(result)) {
    const id = String(rows.length)
    rows.push(...[
      { type: 'assistant', uuid: 'a' + id, message: { content: [{ type: 'tool_use', name, input, id }] } },
      { type: 'user', uuid: 'r' + id, sourceToolAssistantUUID: 'a' + id, toolUseResult: result, message: {
        content: [{ type: 'tool_result', tool_use_id: id, content }],
      } },
    ] as Message[])
  }
  function run(input: object) {
    const result = runStudyAction(studyInput.parse(input), rows)
    add('ResearchStudy', input, result)
    return result
  }
  function read(paper: typeof first, abstract = false, date = String(paper.year), extra: string[] = [],
    heading = [paper.title, paper.author, date]) {
    const quote = 'A distinct body finding in ' + paper.title + '.'
    const text = [...heading, paper.doi, abstract ? 'Abstract' : 'Results', quote, ...extra].join('\n')
    const name = paper.title + '.txt'
    const lines = text.split('\n')
    add('Read', { file_path: name }, {
      type: 'text', file: { content: text, filePath: name, startLine: 1, numLines: lines.length, totalLines: lines.length },
    }, lines.map((line, i) => (i + 1) + '\t' + line).join('\n'))
    const receipts = run({ action: 'inspect' }).receipts as { id: string }[]
    return { id: receipts[0]!.id, quote, paper }
  }
  const objective = { id: 'a', question: 'Do results agree?', test: 'Compare cohorts', alternative: 'Selection effects' }
  const plan = { action: 'plan', purpose: 'literature', objectives: [objective] }
  return { rows, add, run, read, plan, objective }
}

const reportTitle = 'Wind exposure above urban canopies'
const reportByline = 'N. Sato and T. Lee'
const reportHeader = reportByline + ' (2019). ' + reportTitle
const method = 'The survey included 18 sensors near the surface.'
const finding = 'The highest values occurred in the valley.'
const exported = [reportHeader, '', 'https://doi.org/' + first.doi, '', 'Methods excerpt: original text.', '', method, finding].join('\n')

function reviewedExcerpt(text = exported, quote = method) {
  const s = turn()
  s.run(s.plan)
  function original(text: string) {
    const name = 'input/observations.txt'
    const sha256 = createHash('sha256').update(text).digest('hex')
    s.add('mcp__library__read', { name }, { kind: 'input', name, offset: 0, next: null, text, sha256 })
  }
  original(text)
  const [source] = s.run({ action: 'inspect' }).receipts as { id: string }[]
  const basis = { id: source!.id, quote }
  const request = { action: 'review', assessments: [
    { id: 'a', verdict: 'inconclusive', claim: 'One observed period.', basis, limitation: 'No replication.' },
  ] }
  const review = s.run(request)
  expect(review).toMatchObject({ status: 'partial', assessments: [
    { verdict: 'inconclusive', links: [{ id: source!.id, via: 'excerpt', start: text.indexOf(quote) }] },
  ] })
  return { ...s, original, request, review, checked: studyPublicationFilter(s.rows)! }
}

test('a reviewed excerpt can recover the printed article and locate direct quotations within its own original', () => {
  const { checked, original, rows } = reviewedExcerpt()
  for (const text of ['Sato and Lee (2019) reported “' + method + '”', '《' + reportTitle + '》', first.doi,
    '原文写道：“' + finding + '”', '作者报告：“' + method + '”']) expect(checked(text)).toBe(text)
  const printed = '**论文来源**：Sato, N. & Lee, T. (2019), *' + reportTitle +
    '*, Unverified Journal. DOI: ' + first.doi
  const limit = '；仅核对方法节选，未见附表。'
  const citation = checked(printed + limit)
  expect(citation).toContain(reportByline)
  expect(citation).toContain(first.doi)
  expect(citation).toContain('复核正文 L7')
  expect(citation).toContain(limit)
  expect(citation).not.toContain('Unverified Journal')
  expect(checked(citation)).toBe(citation)
  for (const error of [method.replace('18', '19'), 'The evidence is conclusive.']) {
    expect(checked('作者报告：“' + error + '”')).not.toContain(error)
  }
  expect(checked(printed.replace(first.doi, other.doi))).not.toContain(reportTitle)
  expect(checked(printed + '；仅限节选 ' + other.doi + '。')).not.toContain(reportTitle)
  expect(checked(printed.replace('Sato, N.', 'Sato, J. N.'))).not.toContain('J. N.')
  expect(checked('Lee and Sato (2019) reported “' + finding + '”')).not.toContain(finding)
  expect(checked('《' + other.title + '》')).not.toContain(other.title)
  original(exported.replace(method, 'The records have changed.'))
  expect(studyPublicationFilter(rows)!(first.doi)).not.toContain(first.doi)
})

test('an inferred byline stays bound to the accepted excerpt across another read and rejects a forged offset', () => {
  const quote = 'The measured rainfall was 37 mm.'
  const s = reviewedExcerpt(exported.replace(method, quote), quote)
  const valid = 'Sato and Lee (2019) reported measured rainfall of 37 mm.'
  expect(s.checked(valid)).toBe(valid)
  expect(s.checked(valid.replace('37', '73'))).not.toContain('73')
  const unrelated = s.read(other)
  const filter = studyPublicationFilter(s.rows)!
  expect(filter(first.doi)).toContain(first.doi)
  expect(filter(other.doi)).not.toContain(other.doi)
  expect(filter('原文：“' + unrelated.quote + '”')).not.toContain(unrelated.quote)
  const altered = structuredClone(s.review) as { assessments: { links: { start: number }[] }[] }
  altered.assessments[0]!.links[0]!.start++
  s.add('ResearchStudy', s.request, altered)
  expect(studyPublicationFilter(s.rows)!(first.doi)).not.toContain(first.doi)
})

test('a reviewed excerpt is rechecked against the exact text of a read-back report', () => {
  const s = turn()
  s.run({ ...s.plan, deliverable: 'document' })
  const { id, quote } = s.read({ ...first, author: reportByline, year: 2019 })
  const filePath = '/fixtures/summary.md'
  function deliver(content: string) {
    s.add('Write', { file_path: filePath, content }, { filePath, content, type: 'create' }, 'Saved.')
    s.add('Read', { file_path: filePath }, { type: 'text',
      file: { filePath, startLine: 1, numLines: 1, totalLines: 1, content } }, '1\t' + content)
    return s.run({ action: 'review', assessments: [{
      id: 'a', claim: 'One paper only.', basis: { id, quote }, verdict: 'inconclusive', limitation: 'Limited coverage.',
    }] })
  }
  const valid = 'Sato and Lee (2019) reported “' + quote + '”'
  expect(deliver(valid)).toMatchObject({ status: 'partial', readBack: 1 })
  expect(deliver(valid.replace(quote, method))).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
})

test('a reviewed excerpt cannot promote a catalogue entry, abstract, bibliography or mixed header', () => {
  for (const text of [
    exported.replace('Methods excerpt: original text.', 'Abstract'),
    exported.replace('Methods excerpt: original text.', 'Results were reported elsewhere.'),
    exported.replace(method, 'References\n' + method),
    exported.replace(method, 'Another surface study\nA. Author\n2003\nResults\n' + method),
    exported.replace('Methods excerpt: original text.', 'doi: ' + other.doi + '\nMethods'),
  ]) {
    const { checked } = reviewedExcerpt(text)
    expect(checked(first.doi)).not.toContain(first.doi)
    expect(checked('原文：“' + method + '”')).not.toContain(method)
  }
})

test('a reviewed excerpt keeps a clear title-first byline without inventing a DOI or a date', () => {
  const titleFirst = [reportTitle, reportByline, '2019', 'Results', method].join('\n')
  const { checked } = reviewedExcerpt(titleFirst)
  const label = 'Sato and Lee (2019) reported “' + method + '”'
  expect(checked(label)).toBe(label)
  expect(checked('《' + reportTitle + '》')).toContain(reportTitle)
  expect(checked(first.doi)).not.toContain(first.doi)
  for (const text of [titleFirst.replace('2019', 'Received: 2019'), titleFirst.replace(reportByline, 'Research Institute')]) {
    expect(reviewedExcerpt(text).checked(label)).not.toContain('2019')
  }
})

test('a failed or incomplete later review withdraws citations until a fresh review succeeds', () => {
  for (const kind of ['missing', 'invalid', 'mismatch', 'failed']) {
    const s = turn()
    s.run(s.plan)
    const basis = s.read(first)
    const check = { action: 'review', assessments: [
      { id: 'a', verdict: 'inconclusive', claim: 'One result.', basis, limitation: 'No replication.' },
    ] }
    expect(s.run(check).status).toBe('partial')
    expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
    s.add('ResearchStudy', check, { action: 'review', status: 'partial' },
      kind === 'mismatch' ? '{"action":"review","status":"reviewed"}' : 'incomplete')
    if (kind === 'missing') s.rows.pop()
    if (kind === 'failed') {
      const msg = s.rows.at(-1) as unknown as { message: { content: { is_error?: boolean }[] } }
      msg.message.content[0]!.is_error = true
    }
    expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
    expect(s.run(check).status).toBe('partial')
    expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
  }
})

test('a late review cannot restore a withdrawn citation or precede its own plan confirmation', () => {
  const s = turn()
  s.run(s.plan)
  const basis = s.read(first)
  const row = { id: 'a', verdict: 'inconclusive', claim: 'One result.', basis, limitation: 'No replication.' }
  const review = { action: 'review', assessments: [row] }
  expect(s.run(review).status).toBe('partial')
  expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
  const early = s.rows.slice()
  const [planResult] = early.splice(2, 1)
  early.splice(-1, 0, planResult!)
  expect(studyPublicationFilter(early)?.(first.doi)).not.toContain(first.doi)

  expect(s.run({ action: 'review', assessments: [{ ...row, basis: { ...basis, quote: 'Missing passage.' } }] }).status)
    .toBe('revise')
  const [delayed] = s.rows.splice(-3, 1)
  s.rows.push(delayed!)
  expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  expect(s.run(review).status).toBe('partial')
  expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
})

test('a read-back report cannot pass review with a made-up DOI, a swapped quotation or a source that was replaced', () => {
  const s = turn()
  s.run({ ...s.plan, deliverable: 'document' })
  const basis = s.read(first)
  const check = s.read(other)
  const review = { action: 'review', assessments: [
    { id: 'a', verdict: 'supported', claim: 'Both report findings.', basis, check },
  ] }
  function publish(content: string, path = '/private/report.md') {
    s.add('Write', { file_path: path, content }, { filePath: path, content, type: 'create' }, 'Saved.')
    const lines = content.split('\n')
    s.add('Read', { file_path: path }, { type: 'text', file: { filePath: path, startLine: 1,
      numLines: lines.length, totalLines: lines.length, content } }, lines.map((v, i) => (i + 1) + '\t' + v).join('\n'))
  }
  const valid = 'Fixture (2020) reports “' + basis.quote + '”\n\nDOI: ' + first.doi
  publish('print("10.0000/not_a_paper")', '/private/example.py')
  publish(valid)
  expect(s.run(review)).toMatchObject({ status: 'reviewed', readBack: 2 })
  for (const bad of [valid + '\n\nDOI: 10.0000/unknown', valid.replace(basis.quote, check.quote),
    'M. A. Fixture (2020) reports “' + basis.quote + '”',
    'Fixture, M. A. (2020) reports a change.',
    valid + '\n\nThe methods differ (p. 82).',
    valid + '\n\nThe samples overlap (pp. 93, 95–99).',
    valid + '\n\nThis estimate is disputed. 〔reviewed body L94〕',
    '- Fixture, A., Invented, B. **First fixture study**. DOI: ' + first.doi,
    '“' + basis.quote + '” (Fixture, 2020, p. 99)', '“' + basis.quote + '” (〔unverified page · L42〕)']) {
    publish(bad)
    const rejected = s.run(review)
    expect(rejected).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
    expect(JSON.stringify(rejected)).not.toMatch(/unknown|private|Fixture|0000\//)
    expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  }
  publish(valid)
  expect(s.run(review)).toMatchObject({ status: 'reviewed', readBack: 2 })
  s.read({ ...first, doi: '10.0000/new-edition' })
  expect(s.run(review).status).toBe('revise')
})

test('a newly written report cannot reintroduce a prior reading with an otherwise valid current citation', () => {
  const s = turn()
  s.run({ ...s.plan, deliverable: 'document' })
  const old = 'The measured rainfall was 9.5 mm.'
  const current = 'The measured rainfall was 12.7 mm.'
  s.read(first, false, '2020', [old])
  const check = s.read(other)
  const basis = { ...s.read(first, false, '2020', [current]), quote: current }
  function deliver(content: string) {
    const filePath = '/fixtures/revision.md'
    s.add('Write', { file_path: filePath, content }, { filePath, content, type: 'create' }, 'Saved.')
    s.add('Read', { file_path: filePath }, { type: 'text', file: {
      filePath, startLine: 1, numLines: 1, totalLines: 1, content,
    } }, '1\t' + content)
    return s.run({ action: 'review', assessments: [
      { id: 'a', verdict: 'supported', claim: current, basis, check },
    ] })
  }
  const stale = 'Fixture (2020) reported measured rainfall of 9.5 mm.'
  const rejected = deliver(stale)
  expect(rejected).toMatchObject({ status: 'revise', issues: [{ code: 'citation' }] })
  expect(JSON.stringify(rejected)).not.toMatch(/Fixture|9\.5|12\.7/u)
  for (const text of [stale.replace('9.5', '12.7'),
    'Fixture (2020) originally reported rainfall of 9.5 mm. The corrected value is 12.7 mm.']) {
    expect(deliver(text)).toMatchObject({ status: 'reviewed', readBack: 1 })
  }
})

test('a repair can explicitly reuse only the verified side of the same paper comparison', () => {
  for (const link of ['basis', 'check'] as const) {
    const s = turn()
    s.run(s.plan)
    const basis = s.read(first), check = s.read(other)
    const bad = link === 'basis' ? 'check' : 'basis'
    const row = { id: 'a', verdict: 'supported', claim: 'Both report an effect.', basis, check }
    const fail = s.run({ action: 'review', assessments: [
      { ...row, [bad]: { ...row[bad], quote: 'A fabricated quotation.' } },
    ] })
    expect(fail).toMatchObject({ status: 'revise', repair: { keep: [], replace: ['a'], reuse: [{ id: 'a', link }] } })
    expect(JSON.stringify(fail)).not.toMatch(/10\.0000|fixture|fabricated|body finding/i)
    expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
    const resume = (fail.repair as { id: string }).id
    const edit = { ...row, [link]: undefined, reuse: link }
    const revised = s.run({ action: 'review', resume, assessments: [edit] })
    expect(revised).toMatchObject({ status: 'reviewed', assessments: [
      { id: 'a', links: [{ id: basis.id, section: 'body' }, { id: check.id, section: 'body' }] },
    ] })
    const filter = studyPublicationFilter(s.rows)!
    expect(filter(first.doi)).toBe(first.doi)
    expect(filter(other.doi)).toBe(other.doi)
  }
})

test('unavailable or conflicting paper reuse cannot import evidence or bypass a changed original', () => {
  for (const kind of ['unticketed', 'both', 'wrong', 'changed', 'cross', 'denied']) {
    const s = turn()
    s.run({ ...s.plan, objectives: [s.objective, { ...s.objective, id: 'b' }] })
    const basis = s.read(first), check = s.read(other)
    const row = { id: 'a', verdict: 'inconclusive', claim: 'Only one study.', limitation: 'No independent result.' }
    const bad = { ...check, quote: 'A fabricated quotation.' }
    const retry = s.run({ action: 'review', assessments: [
      { ...row, basis, check: bad }, { ...row, id: 'b', basis: bad },
    ] })
    expect(retry).toMatchObject({ repair: { reuse: [{ id: 'a', link: 'basis' }] } })
    const resume = (retry.repair as { id: string }).id
    if (kind === 'changed') s.read({ ...first, doi: '10.0000/different' })
    if (kind === 'denied') s.add('ResearchStudy', { action: 'review' }, { status: 'failed' })
    const patch = { ...row, id: kind === 'cross' ? 'b' : 'a', reuse: kind === 'wrong' ? 'check' : 'basis',
      ...(kind === 'both' && { basis }) }
    const otherRow = { ...row, id: kind === 'cross' ? 'a' : 'b', verdict: 'blocked' }
    const attempt = s.run({ action: 'review', ...(kind !== 'unticketed' && { resume }), assessments: [patch, otherRow] })
    expect(attempt.status).toBe('revise')
    expect(attempt).toMatchObject(kind === 'changed' ? { issues: [{ code: 'source' }] } : { restart: { reason: 'resume' } })
    expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  }
})

test('a review with no valid side to preserve requires a fresh review without a ticket', () => {
  const s = turn()
  s.run(s.plan)
  const basis = s.read(first)
  const fail = s.run({ action: 'review', assessments: [
    { id: 'a', verdict: 'inconclusive', claim: 'Original not found.', limitation: 'Verify the words.',
      basis: { ...basis, quote: 'A fabricated quotation.' } },
  ] })
  expect(fail.repair).toBeUndefined()
  expect(fail.next).toContain('without resume')
})

test('an older whole-row repair ticket still replays without granting access to individual links', () => {
  for (const requestSide of [false, true]) {
    const s = turn()
    s.run({ ...s.plan, objectives: [s.objective, { ...s.objective, id: 'b' }] })
    const basis = s.read(first), check = s.read(other)
    const original = { id: 'a', verdict: 'supported', claim: 'Two reports.', basis, check }
    const request = { action: 'review', assessments: [
      { ...original, check: { ...check, quote: 'Not in the paper.' } },
      { id: 'b', verdict: 'blocked', claim: 'No measurements.', limitation: 'Need a field test.' },
    ] }
    const issue = runStudyAction(studyInput.parse(request), s.rows)
    const { id } = issue.repair as { id: string }
    const repair = { id, keep: ['b'], replace: ['a'],
      next: 'Send one short review with resume set to this id and complete replacements for the flagged assessments only. Leave deliveries out. Every row will be rechecked.' }
    s.add('ResearchStudy', request, { ...issue, repair })
    const result = s.run({ action: 'review', resume: id,
      assessments: [requestSide ? { ...original, basis: undefined, reuse: 'basis' } : original] })
    expect(result.status).toBe(requestSide ? 'revise' : 'partial')
    if (!requestSide) expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
  }
})

test('a short revision retains only actually revalidated sources for the completed assessment set', () => {
  const s = turn()
  s.run({ ...s.plan, objectives: [s.objective, { ...s.objective, id: 'b' }] })
  const reference = s.read(first)
  const kept = { id: 'a', verdict: 'inconclusive', claim: 'Only one original.', basis: reference, limitation: 'No replication.' }
  const blocked = { id: 'b', verdict: 'blocked', claim: 'No data for transfer.' }
  const retry = s.run({ action: 'review', assessments: [kept, blocked] })
  expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  const resume = (retry.repair as { id: string }).id
  const fixed = s.run({ action: 'review', resume, assessments: [{ ...blocked, limitation: 'Collect transfer data.' }] })
  expect(fixed.status).toBe('partial')
  expect(studyPublicationFilter(s.rows)?.(first.doi)).toContain(first.doi)
  expect(studyPublicationFilter(s.rows)?.(other.doi)).not.toContain(other.doi)
  s.rows.splice(-4, 2)
  expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
})

function reviewed(partial = false) {
  const s = turn()
  const objectives = partial ? [s.objective, { ...s.objective, id: 'b' }] : [s.objective]
  s.run({ ...s.plan, objectives })
  const basis = s.read(first)
  const check = s.read(other)
  const assessment = { id: 'a', verdict: 'supported', claim: 'The readings agree.', basis, check }
  const unresolved = { id: 'b', verdict: 'blocked', claim: 'No other cohort.', limitation: 'Acquire another cohort.' }
  const result = s.run({ action: 'review', assessments: partial ? [assessment, unresolved] : [assessment] })
  expect(result.status).toBe(partial ? 'partial' : 'reviewed')
  return { ...s, assessment }
}

test('only the visible main user turn or a complete explicit research envelope activates the filter', () => {
  const s = turn()
  for (const text of ['Discuss 10.0000/test', 'Quote ' + envelope + 'example', envelope.split('</')[0]!]) {
    expect(studyPublicationFilter([user(text)])).toBeUndefined()
  }
  const explicit = [user(envelope + 'Find a source.')]
  expect(studyPublicationFilter(explicit)?.hasPlan).toBeFalse()
  expect(studyPublicationFilter(explicit)?.(first.doi)).not.toContain(first.doi)
  expect(studyPublicationFilter(explicit, 'worker')).toBeUndefined()
  s.add('Read', s.plan, { action: 'plan', status: 'planned', objectives: ['a'] })
  expect(studyPublicationFilter(s.rows)).toBeUndefined()
  s.run(s.plan)
  expect(studyPublicationFilter(s.rows)?.hasPlan).toBeTrue()
  expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  expect(studyPublicationFilter(s.rows, 'worker')).toBeUndefined()
  expect(studyPublicationFilter([...s.rows, user('Switch to editing.')])).toBeUndefined()
  expect(studyPublicationFilter([...s.rows, { type: 'scope-gap' } as unknown as Message])).toBeUndefined()
})

test('unknown references disappear before review without copying protected text or changing the surrounding findings', () => {
  const filter = studyPublicationFilter([user(envelope + '核查出处')])!
  for (const citation of [
    'doi: 10.0000/test-a', 'ＤＯＩ：１０．００００／test-a', '10.\u200b0000/test-a',
    '[Unseen work](https://doi.org/10.0000/test-a)', 'https://archive.invalid/articles/test-a',
    'https://arxiv.org/abs/2401.00000', 'arXiv:2401.00000', '[论文](https://archive.invalid/item/123)',
    '[《未核对的研究》](https://archive.invalid/detail)', '[Example et al. (2020)](https://archive.invalid/record)',
    '《未核对的研究》', '(Example, 2020)', 'Fixture et al. (2020)', '测试者等（2020）',
    'paper “Unseen publication title”',
  ]) {
    const out = filter('观察结果。' + citation + '。仍待复核。')
    expect(out).toContain('观察结果。')
    expect(out).toContain('。仍待复核。')
    expect(out).toContain('未核验')
    expect(out).not.toMatch(/test-a|0000|Unseen|archive\.invalid|Example|Fixture|测试者|未核对的研究/)
    expect(filter(out)).toBe(out)
  }
})

test('a UTC suffix followed by another date never becomes a byline, even next to an unsupported citation', () => {
  const show = studyPublicationFilter([user(envelope + 'Compare measurements.')])!
  const times = 'At 2024-05-31T23:00Z.\nAt 2024-06-01T00:00Z.'
  expect(show(times)).toBe(times)
  expect(show(times + ' Z. Example 2024 reported an increase.')).toBe(times + ' 〔unverified citation〕 reported an increase.')
})

test('ordinary data, links, code, file paths, labels and observation periods remain byte identical', () => {
  const filter = studyPublicationFilter([user(envelope + 'Compare two records.')])!
  const text = [
    'Use [source data](https://data.invalid/observations?id=1) and https://example.invalid/tools/code.',
    'Station A (2020), 2024-03-01T18:00Z, 12:00 UTC, 1.5e2 m/s, 10.2024/3 = a ratio.',
    '方法版本（2024），时间段（2020—2023），变量“几个字的普通标签”，将“缺测值”标为 NA。',
    '“This is a quoted phrase” and "a simple inline description".',
    '1. Station group (2021). Compare time series.',
    '[paper](./files/paper.pdf) and [article](C:/work/notes.md).',
    'C:\\work\\articles\\record.csv, ./paper/analysis.py and /work/2024/notes.txt',
    'Use ' + '\u0060' + 'doi = "10.0000/test-a"' + '\u0060' + ' as an example literal.',
    '~~~python', 'print("https://doi.org/10.0000/test-a")', '~~~',
  ].join('\r\n')
  expect(filter(text)).toBe(text)
})

test('only the same reviewed body record can authenticate a title, author-year pair and DOI', () => {
  for (const partial of [false, true]) {
    const { rows } = reviewed(partial)
    const before = JSON.stringify(rows)
    const filter = studyPublicationFilter(rows)!
    const good = '《First fixture study》 (Fixture, 2020) [First fixture study](https://doi.org/10.0000/TEST-A).'
    expect(filter(good)).toBe(good)
    expect(filter('A. Fixture (2020) studied this.')).toBe('A. Fixture (2020) studied this.')
    expect(filter('《First fixture》 (Fixture, 2021) 10.0000/test-aa')).not.toMatch(/First fixture|Fixture|test-aa/)
    expect(filter('[First fixture study](https://doi.org/10.0000/test-b)')).not.toContain('test-b')
    expect(filter('https://mirror.invalid/doi/10.0000/test-a')).not.toContain('mirror.invalid')
    const mixed = filter(good + ' Also see https://doi.org/10.0000/absent.')
    expect(mixed).toContain(good)
    expect(mixed).not.toContain('absent')
    expect(mixed).not.toContain('distinct body finding')
    expect(JSON.stringify(rows)).toBe(before)
  }
})

test('a modified source invalidates its citation without withdrawing an unrelated record', () => {
  const s = reviewed()
  const file = { file_path: first.title + '.txt' }
  s.add('Write', file, { isError: true })
  expect(studyPublicationFilter(s.rows)?.(first.doi)).toBe(first.doi)
  s.add('Edit', file, { changed: true })
  const filter = studyPublicationFilter(s.rows)!
  expect(filter(first.doi)).not.toContain(first.doi)
  expect(filter(other.doi)).toBe(other.doi)
  const changed = reviewed()
  changed.read(first, true)
  expect(studyPublicationFilter(changed.rows)?.(first.doi)).not.toContain(first.doi)
})

test('different records cannot be spliced into one reference and standalone bibliographies do not leak an invented title', () => {
  const filter = studyPublicationFilter(reviewed().rows)!
  const mixed = filter('《First fixture study》 (Example, 2021), 10.0000/test-b.')
  expect(mixed).not.toContain('Example')
  expect(mixed).not.toContain('test-b')
  const bibliography = filter('## References\n1. Unseen, Q. (2021). Wrong title. Journal. doi:10.0000/none\n\nNext steps.')
  expect(bibliography).not.toMatch(/Unseen|Wrong title|0000/)
  expect(bibliography).toContain('Next steps.')
  const links = '[Study data](https://data.invalid/v1/download) and [code](https://code.invalid/repo).'
  expect(filter(links)).toBe(links)
})

test('formatting and soft line breaks never join the title of one source to the DOI of a different one', () => {
  const filter = studyPublicationFilter(reviewed().rows)!
  for (const join of [' DOI: ', ' — **DOI**: ', '\r\n', ' 的 DOI 为 ', ' (DOI: ', '\n    doi: ']) {
    const title = '《' + first.title + '》'
    const citation = title + join + 'https://doi.org/'
    expect(filter(citation + other.doi)).not.toContain(other.doi)
    expect(filter(citation + first.doi)).toBe(citation + first.doi)
  }
  for (const text of ['《First fixture study》\n\nhttps://doi.org/10.0000/test-b',
    '- 《First fixture study》\n- https://doi.org/10.0000/test-b', '《First fixture study》 and https://doi.org/10.0000/test-b']) {
    expect(filter(text)).toBe(text)
  }
  for (const marker of ['\u0060', '**']) {
    const approved = marker + first.doi + marker
    expect(filter(approved)).toBe(approved)
  }
  expect(filter('参见 \u006010.0000/unread\u0060。')).not.toContain('unread')
  expect(filter('  * 《未知研究》\n    DOI: 10.0000/unread')).not.toMatch(/未知研究|unread/)
})

test('a lead, a rejected correction, a lost source and a stale review cannot authenticate a citation', () => {
  const s = turn()
  s.run(s.plan)
  const link = s.read(first, true)
  const limited = { id: 'a', claim: 'The abstract suggests an effect.', verdict: 'inconclusive',
    basis: link, limitation: 'Retrieve full text.' }
  expect(s.run({ action: 'review', assessments: [limited] }).status).toBe('partial')
  expect(studyPublicationFilter(s.rows)?.(first.doi)).not.toContain(first.doi)
  const valid = reviewed()
  const lost = valid.rows.filter(row => row.uuid !== 'r3')
  expect(studyPublicationFilter(lost)?.(first.doi)).not.toContain(first.doi)
  const wrong = { ...valid.assessment.basis, quote: 'Does not occur in the article.' }
  expect(valid.run({ action: 'review', assessments: [{ ...valid.assessment, basis: wrong }] }).status).toBe('revise')
  expect(studyPublicationFilter(valid.rows)?.(first.doi)).not.toContain(first.doi)
})

test('a bibliographic item is one record even across mixed Markdown and unanchored journal details', () => {
  const checked = studyPublicationFilter(reviewed().rows)!
  const unknown = studyPublicationFilter([user(envelope + 'Inspect the bibliography.')])!
  for (const entry of [
    '## References\nFixture, A. (2020). First fixture study. Unchecked Journal 27. ' + other.doi,
    '| Fixture et al. (2020) | 《First fixture study》 | Unchecked Journal | [DOI](https://doi.org/' + other.doi + ') |',
    '### **参考文献**\n[1] **A. Fixture** (2020). *Second fixture study*. **Unchecked Journal**.',
    'References:\n[2] Example B. A nonexistent title. Unchecked Journal. 2021;27(4):1–4.',
    'References:\n3. A. Fixture (2020).\n   Unchecked title.\n   Unchecked Journal. ' + first.doi,
  ]) {
    for (const filter of [checked, unknown]) {
      const safe = filter(entry)
      expect(safe).not.toMatch(/Unchecked|nonexistent|test-b|Second fixture study/)
      expect(safe).toMatch(/unverified|未核验/u)
      expect(filter(safe)).toBe(safe)
    }
  }
  const item = '## References\n1. Fixture, A. (2020). *First fixture study*. Unchecked Journal 9. ' + first.doi
  const verified = checked(item)
  expect(verified).toContain(first.title)
  expect(verified).toContain(first.doi)
  expect(verified).not.toContain('Unchecked')
  expect(checked(verified)).toBe(verified)
  expect(unknown(item)).not.toMatch(/Fixture|Unchecked|test-a|First fixture study/)
})

test('verified DOI boundaries preserve full-width commentary without allowing citation substitution', () => {
  const checked = studyPublicationFilter(reviewed(true).rows)!
  for (const id of [first.doi, 'https://doi.org/' + first.doi]) {
    const comment = '复核 ' + id + '（下称 Fixture 2020），抄录原文。'
    expect(checked(comment)).toBe(comment)
    expect(checked('请核对 ' + id + '（另见 10.0000/unknown）')).not.toContain('unknown')
    expect(checked('请核对 ' + id + '-wrong（来源）')).not.toContain(first.doi)
    expect(checked('《Second fixture study》 ' + id + '（另名）')).not.toContain(first.doi)
    expect(checked('[DOI](https://doi.org/' + first.doi + '（错误）)')).not.toContain(first.doi)
  }
})

test('bulleted author-year articles use a single verified record even without a References heading', () => {
  const checked = studyPublicationFilter(reviewed().rows)!
  const source = '- Fixture et al. (2020), *First fixture study*, Unverified Journal, 22, 120–124, ' +
    'https://doi.org/' + first.doi + '（下称 Fixture 2020）。'
  const item = checked(source)
  expect(item).toContain(first.doi)
  expect(item).toContain(first.title)
  expect(item).not.toContain('Unverified Journal')
  expect(checked(item)).toBe(item)
  for (const bad of [
    source.replace(first.title, 'Invented result'),
    source.replace(first.doi, other.doi),
    source.replace('Fixture et al.', 'Example et al.'),
  ]) expect(checked(bad)).not.toMatch(/Invented|Journal|test-[ab]/u)
  const finding = '- Fixture et al. (2020) reported a maximum at one station.'
  expect(checked(finding)).toBe(finding)
  // The checked body has no measurement. A valid author/year cannot
  // authenticate an extra quantity in the bullet.
  expect(checked(finding.replace('maximum', 'maximum of 45 mm'))).toBe(
    finding.replace('maximum', 'maximum of 〔unverified measurement scope〕'),
  )
})

test('a surname-first reference with a trailing date retains only verified fields and reviewed body lines', () => {
  const s = reviewed(true)
  const checked = studyPublicationFilter(s.rows)!
  const source = '- Fixture, A., Invented, D., 等：**' + first.title + '**, *Unchecked Journal* 13, 23–39, 2020, DOI: ' + first.doi + '。'
  const safe = checked(source)
  expect(safe).toContain(first.author)
  expect(safe).toContain(first.title)
  expect(safe).toContain(first.doi)
  expect(safe).toContain('复核正文 L6')
  expect(safe).not.toMatch(/Invented|Unchecked|23–39|body finding|\.txt/u)
  expect(checked(safe)).toBe(safe)
  for (const bad of [source.replace(first.doi, other.doi), source.replace(first.title, 'An invented title')]) {
    expect(checked(bad)).not.toMatch(/Invented|invented|test-[ab]|L6/u)
  }
  s.read({ ...first, doi: '10.0000/updated' })
  expect(studyPublicationFilter(s.rows)!(safe)).not.toMatch(/L6|test-a|Fixture/u)
})

test('a bibliography groups each reviewed passage and its definition only within a single original', () => {
  const s = turn()
  s.run({ ...s.plan, objectives: [s.objective, { ...s.objective, id: 'b' }] })
  const method = 'We include only matched winters.'
  const extra = 'Missing observations were excluded.'
  const basis = s.read(first, false, '2020', [method, 'No other records.', extra])
  const review = (second: typeof basis) => s.run({ action: 'review', assessments: [
    { id: 'a', verdict: 'inconclusive', claim: 'One record.', basis: { ...basis, scopeQuote: method }, limitation: 'No replication.' },
    { id: 'b', verdict: 'inconclusive', claim: 'One method.', basis: { ...second, quote: extra }, limitation: 'No comparison.' },
  ] })
  expect(review(basis).status).toBe('partial')
  const item = '- Fixture, A. **' + first.title + '**. DOI: ' + first.doi
  const checked = studyPublicationFilter(s.rows)!
  const safe = checked(item)
  expect(safe).toContain('〔reviewed body L6, L7, L9〕')
  expect(safe).not.toMatch(/winters|observations|records|L8/u)
  expect(checked(safe.replace('L7', 'L77'))).toBe(safe)
  const claim = 'The estimates are identical. 〔reviewed body L6, L7, L9〕'
  expect(checked(claim)).toBe('The estimates are identical. 〔unverified citation〕')
  expect(checked('~~~txt\n' + claim + '\n~~~')).toBe('~~~txt\n' + claim + '\n~~~')
  const otherRead = s.read(first, false, '2020', [method, 'No other records.', extra])
  expect(review(otherRead).status).toBe('partial')
  const ambiguous = studyPublicationFilter(s.rows)!(safe)
  expect(ambiguous).toContain(first.doi)
  expect(ambiguous).not.toMatch(/L\d+|reviewed body/u)
})

test('consecutive rejected citation items omit orphan page locators without losing a mixed finding', () => {
  const s = turn()
  s.run(s.plan)
  const checked = studyPublicationFilter(s.rows)!
  const unknown = '“An unlocated passage in a different study.”'
  const list = ['- ' + unknown + ' (Example, 2021)', '- ' + unknown + '（同上，p. 32）',
    '- ' + unknown + '（同上，pp. 33、35）', '- ' + unknown + '（第 37 页）']
  const findings = [
    '- 空白样本占 15%，另见 ' + unknown + '（第 39 页）。',
    '- [表格](https://data.invalid/table.csv)',
    '- ' + '`' + 'print("example")' + '`',
    '| 记录 | 12 | ' + unknown + ' |', '~~~text', ...list, '~~~',
    '- 〔引文未核验〕（同上，p. 34）',
  ]
  for (const newline of ['\n', '\r\n']) {
    const text = [...list, ...findings, ...list].join(newline)
    const out = checked(text)
    const notice = '- 〔未核验的引证已省略〕'
    const expected = findings.slice()
    expected[0] = expected[0]!.replace(unknown + '（第 39 页）', '〔引文未核验〕')
    expected[3] = expected[3]!.replace(unknown, '〔引文未核验〕')
    // Preserve the literal marker. It does not vouch for an adjacent page.
    expected[expected.length - 1] = '- 〔引文未核验〕（同上，〔页码未核验〕）'
    expect(out).toBe([notice, ...expected, notice].join(newline))
    expect(checked(out)).toBe(out)
  }
})

test('omission notices are local to a list, language and indentation, including across provider blocks', () => {
  const checked = studyPublicationFilter([user(envelope + 'Check sources.')])!
  for (const [title, notice] of [
    ['Notes', '〔unverified citations omitted〕'], ['说明', '〔未核验的引证已省略〕'],
    ['證據', '〔未核驗的引證已省略〕'], ['まとめ', '〔未確認の引用を省略〕'], ['요약', '〔확인되지 않은 인용 생략〕'],
  ] as const) {
    const text = [title, '1. 10.0000/unknown', '2. 10.0000/other (ibid., pp. 11–15)',
      '   - 10.0000/other', '', '- 10.0000/unknown', '- 10.0000/other', ''].join('\n')
    const safe = checked(text)
    expect(safe).toBe([title, '1. ' + notice, '   - ' + notice, '', '- ' + notice, ''].join('\n'))
    expect(checked(safe)).toBe(safe)
  }
})

test('a rejected quote cannot retain an attached page number or acquire a receipt location', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const unknown = '“A different finding not printed in the paper.”'
  for (const text of [
    'The estimate was 13.1 mm. ' + unknown + ' (p. 345).',
    'The estimate was 13.1 mm. Fixture et al. (2020), pp. 345–347: “' + assessment.check.quote + '”',
    '13.1 mm。原文：' + unknown + '（第 345 页）。',
    '13.1 mm。原文：' + unknown + '（同上，p. 345）。',
    '13.1 mm. ' + unknown + ' (Ibid., pp. 345, 347).',
    '13.1 mm. ' + unknown + ' (Ibid., pp. 345、347).',
    '| 13.1 mm | ' + unknown + ' (p. 345) |',
  ]) {
    const shown = checked(text)
    expect(shown).toContain('13.1 mm')
    expect(shown).toMatch(/unverified quotation|引文未核验/u)
    expect(shown).not.toMatch(/345|347|L\d+|different finding|Second fixture/u)
    expect(checked(shown)).toBe(shown)
  }
  for (const text of [
    unknown + ' (p. 0.05)', unknown + ' p. 23–28 mm', unknown + '. See p. 42 for instructions.',
  ]) expect(checked(text)).toBe(text.replace(unknown, '〔unverified quotation〕'))
  const literal = '~~~txt\n' + unknown + ' (p. 345)\n~~~'
  expect(checked(literal)).toBe(literal)
})

test('standalone print pages in findings never acquire the nearest quotation’s receipt lines', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const text = '## Results\nThe estimates differ (p. 812). A different method, **p. 93**.\n\np. 17'
  const safe = checked(text)
  expect(safe).toBe(text.replace(/p\. \d+/gu, '〔unverified page〕'))
  expect(checked(safe)).toBe(safe)
  const mixed = '“' + assessment.basis.quote + '”（**p. 45，回查行 6**）。\n' +
    '其余结论（p. 76、p. 98）及另一段（第 24 页；L30–32）。'
  const shown = checked(mixed)
  expect(shown).toBe(mixed.replace('p. 45', '〔页码未核验 · L6〕').replace(/p\. \d+|第 24 页/gu, '〔页码未核验〕'))
  expect(checked(shown)).toBe(shown)
})

test('a page list is a single unverified locator and only the exact accompanying words can supply lines', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const claim = '| 估计量 | 差异为 3 mm，见 pp.82、97。 |'
  const text = [claim, '参见pp. 18, 24–27。', '“' + assessment.basis.quote + '”（pp. 12、18）。',
    '原文：“This claim is not in either paper.”（pp. 13, 17）。',
    '原文：“This claim is not in either paper.”（p. 91，尚需复核）。'].join('\n')
  const safe = checked(text)
  expect(safe).toBe([claim.replace('pp.82、97', '〔页码未核验〕'), '参见〔页码未核验〕。',
    '“' + assessment.basis.quote + '”（〔页码未核验 · L6〕）。', '原文：〔引文未核验〕。',
    '原文：〔引文未核验〕（〔页码未核验〕，尚需复核）。'].join('\n'))
  expect(checked(safe)).toBe(safe)
  for (const ordinary of ['pp. 11–19', 'pp. 11, 19 mm', 'p. 1,234.', '~~~text\npp. 11, 19\n~~~']) {
    expect(checked(ordinary)).toBe(ordinary)
  }
})

test('a page list cannot detach a quotation from its named author', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const quote = '“' + assessment.basis.quote + '”'
  for (const text of [
    'Fixture et al. (2020), pp. 16, 19: ' + quote,
    quote + ' (Fixture, 2020, pp. 16, 19)',
  ]) {
    expect(checked(text)).toBe(text.replace('pp. 16, 19', '〔unverified page · L6〕'))
    const swapped = checked(text.replace(assessment.basis.quote, assessment.check.quote))
    expect(swapped).not.toMatch(/Second fixture|L6|16|19/u)
    expect(swapped).toContain('unverified quotation')
  }
})

test('a print page split across provider blocks stays out of both the preview and the transcript', () => {
  const display = createStudyDisplay(studyPublicationFilter(reviewed().rows)!)
  const frame = (event: object) => ({ type: 'stream_event', event }) as StreamEvent
  const visible = ['A finding (p', '. 8', '9).'].flatMap((text, index) => {
    const row = { type: 'assistant', uuid: String(index), message: { content: [{ type: 'text', text }] } } as AssistantMessage
    return [frame({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }),
      frame({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }),
      row, frame({ type: 'content_block_stop', index })].flatMap(item => display.push(item))
  })
  visible.push(...display.finish())
  const preview = visible.flatMap(v => v.type === 'stream_event' && v.event.type === 'content_block_delta' &&
    v.event.delta.type === 'text_delta' ? [v.event.delta.text] : []).join('')
  const transcript = visible.flatMap(v => v.type === 'assistant' ? v.message.content : [])
  expect(preview).toBe('A finding (〔unverified page〕).')
  expect(transcript.map(block => block.type === 'text' && block.text).join('')).toBe(preview)
})

test('unrelated ranges, coordinates, links, code and non-literature answers retain their original text', () => {
  const checked = studyPublicationFilter(reviewed().rows)!
  for (const text of [
    'We ruled out all anomalies. Cooling caused the observed change.',
    'Journal 27, 15–29, pp. 15–29. DOI: ' + first.doi, 'Estimate (p. 0.05), p. 12–15 mm; p. 3,141.',
    'Read L6 and lines 30–35. 第 13 行，结果为 5.8，p < 0.01。',
    'https://example.org/path/p.42 and [p. 57](https://example.org/doc).',
    '`p. 77`\n~~~text\nResult (p. 55).\n~~~',
  ]) expect(checked(text)).toBe(text)
  const own = turn()
  own.run({ ...own.plan, purpose: 'analysis' })
  const text = 'Output (p. 17). 目录（第 8 页）。'
  expect(studyPublicationFilter(own.rows)!(text)).toBe(text)
})

test('a local locator uses this exact quotation, not the reviewed seed, an inline page label or another edition', () => {
  const s = turn()
  s.run(s.plan)
  const basis = s.read(first, false, '2020', [
    '[PDF 8 | Journal 243]', 'Comparison at matched sites', 'excluded incomplete winters.',
    'A second definition is possible.', 'A second definition is possible.',
  ])
  const check = s.read(other)
  expect(s.run({ action: 'review', assessments: [
    { id: 'a', verdict: 'supported', claim: 'Both report findings.', basis, check },
  ] }).status).toBe('reviewed')
  const filter = studyPublicationFilter(s.rows)!
  const exact = '“Comparison at matched sites excluded incomplete winters.”'
  const requested = exact + ' (p. 243)'
  const located = exact + ' (〔unverified page · L8–9〕)'
  expect(filter(exact)).toBe(exact)
  expect(filter(requested)).toBe(located)
  expect(filter(located)).toBe(located)
  expect(filter(located.replace('L8–9', 'L42'))).toBe(located)
  expect(filter('“A second definition is possible.” (p. 12)')).not.toMatch(/possible|12|L\d+/u)
  const ambiguous = '“A distinct body finding in”'
  expect(filter(ambiguous + ' (p. 243)')).toBe(ambiguous + ' (〔unverified page〕)')
  expect(filter(ambiguous + ' (Fixture, 2020, p. 243)')).toBe(ambiguous + ' (Fixture, 2020, 〔unverified page · L6〕)')
  s.read({ ...first, doi: '10.0000/new-edition' })
  expect(studyPublicationFilter(s.rows)!(located)).not.toMatch(/L8|matched sites/u)
})

test('a trailing parenthetical attribution must match the quoted body in the same item', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  for (const tail of [' (Fixture, 2020)', '（Fixture, 2020, p. 6）', ' (Fixture et al., 2020)']) {
    const valid = '“' + assessment.basis.quote + '”' + tail
    expect(checked(valid)).toBe(valid.replace('p. 6', '〔unverified page · L6〕'))
    const wrong = checked('“' + assessment.check.quote + '”' + tail)
    expect(wrong).not.toMatch(/Second fixture study|Fixture|2020|p\. 6/u)
    expect(wrong).toMatch(/quotation|引文/u)
    const separate = '“' + assessment.check.quote + '”\n\nA separate finding' + tail
    expect(checked(separate)).toBe(separate)
  }
  const variable = '变量“ABC” (Fixture, 2020)'
  expect(checked(variable)).toBe(variable)
  const evidence = '- “' + assessment.check.quote + '” (Example, 2021)'
  const list = ['- 10.0000/unseen', evidence, '- 10.0000/unseen'].join('\n')
  expect(checked(list)).toBe(['- 〔unverified citations omitted〕', evidence, '- 〔unverified citations omitted〕'].join('\n'))
})

test('unverified pages neither authorize a locator nor erase the verified quotation and byline', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const quote = '“' + assessment.basis.quote + '”'
  for (const locator of ['p. 999', 'p. 1234', 'pp. 1234–1235', '第 1234 页']) {
    const notice = locator.includes('页') ? '〔页码未核验 · L6〕' : '〔unverified page · L6〕'
    for (const text of [
      quote + ' (Fixture, 2020, ' + locator + ')',
      'Fixture et al. (2020, ' + locator + ') reported ' + quote,
      'Fixture et al. (2020), ' + locator + ': ' + quote,
      quote + ' (' + locator + ')',
      quote + ', ' + locator + '.',
    ]) {
      const shown = checked(text)
      expect(shown).toBe(text.replace(locator, notice))
      expect(checked(shown)).toBe(shown)
    }
  }
  const withPage = quote + ' (Fixture, 2020, p. 1234), DOI: '
  expect(checked(withPage + first.doi)).toBe(withPage.replace('p. 1234', '〔unverified page · L6〕') + first.doi)
  expect(checked(withPage + other.doi)).not.toContain(other.doi)
  for (const bad of ['Fixture, 2020, 2021', 'Fixture, 2020, p. 1234, 2021',
    'Fixture, 2020, p. 12, DOI: ' + other.doi, 'Example, 2021, p. 1234', 'Fixture, 2019, p. 999']) {
    const shown = checked(quote + ' (' + bad + ')')
    expect(shown).not.toContain(assessment.basis.quote)
    expect(shown).not.toMatch(/2021|2019|test-b|1234|999/u)
  }
  for (const text of [quote + ' (1200–1400 m)', quote + ' (2019–2020)', quote + ' (p. 0.05)',
    quote + ' p. 12–15 mm', 'The range was 1000–1234. ' + quote,
    quote + '，第 2 至 4 组的组间差为 0.12。', 'See p. 1234 for instructions.', 'Method label “ABC” (p. 2)']) {
    expect(checked(text)).toBe(text)
  }
})

test('a formatted page attribution binds the quotation to that paper, including in a blockquote', () => {
  const { rows, assessment } = reviewed(true)
  const checked = studyPublicationFilter(rows)!
  for (const locator of ['Fixture et al. (2020), p. 8: ', 'Fixture 2020，p. 8：  \n  > ', 'Fixture 2020，第 8 页：']) {
    const valid = locator + '“' + assessment.basis.quote + '”'
    expect(checked(valid)).toBe(valid.replace(/p\. 8|第 8 页/u, locator.includes('页') ? '〔页码未核验 · L6〕' : '〔unverified page · L6〕'))
    const wrong = checked(locator + '“' + assessment.check.quote + '”')
    expect(wrong).not.toContain(assessment.check.quote)
    expect(wrong).toMatch(/quotation|引文/)
  }
  const separate = 'Fixture et al. (2020) found no trend.\n\n“' + assessment.check.quote + '”'
  expect(checked(separate)).toBe(separate)
})

test('a complete quotation inside inline Markdown needs a reviewed original, including in a handoff', () => {
  const s = turn()
  s.run(s.plan)
  const basis = s.read(first), check = s.read(other)
  const unreviewed = studyPublicationFilter(s.rows)!
  const quote = '\x60"' + basis.quote + '"\x60'
  expect(unreviewed('目前查到：' + quote + '（第 31 页）。')).toBe('目前查到：〔引文未核验〕。')
  expect(s.run({ action: 'review', assessments: [
    { id: 'a', verdict: 'supported', claim: 'Both report findings.', basis, check },
  ] }).status).toBe('reviewed')
  const reviewed = studyPublicationFilter(s.rows)!
  for (const [open, close] of [['\x60"', '"\x60'], ['\x60\x60 “', '” \x60\x60'], ['\x60「', '」\x60']]) {
    const valid = open + basis.quote + close
    expect(reviewed(valid + ' (p. 23)')).toBe(valid + ' (〔unverified page · L6〕)')
    expect(reviewed('Fixture (2020) reported ' + valid)).toBe('Fixture (2020) reported ' + valid)
    expect(reviewed('Fixture (2020) reported ' + open + check.quote + close)).not.toContain(check.quote)
    expect(reviewed('Fixture 2020, p. 16: ' + open + check.quote + close)).not.toContain(check.quote)
    for (const filter of [unreviewed, reviewed]) {
      for (const value of ['Changes in winter ... exceeded the summer estimate.', 'The slope at night reached 0.127',
        basis.quote.replace('body', '…')]) {
        const shown = filter('原表还列出：' + open + value + close + '（第 86 页）。仍需复查。')
        expect(shown).toBe('原表还列出：〔引文未核验〕。仍需复查。')
        expect(filter(shown)).toBe(shown)
      }
    }
  }
})

test('a page introducing Chinese prose cannot bypass a literature check or inherit nearby receipt lines', () => {
  const s = turn()
  s.run(s.plan)
  const checked = reviewed()
  for (const filter of [studyPublicationFilter(s.rows)!, studyPublicationFilter(checked.rows)!]) {
    const text = '样本分组（第 312 页显示的结果）仍需重算。第 44 页的说明则涉及另一时期。'
    const shown = filter(text)
    expect(shown).toBe('样本分组（〔页码未核验〕显示的结果）仍需重算。〔页码未核验〕的说明则涉及另一时期。')
    expect(filter(shown)).toBe(shown)
  }
})

test('inline code, equations, file names and abbreviation labels survive literature checks', () => {
  const filter = studyPublicationFilter(reviewed().rows)!
  for (const text of [
    'Use \x60print("No measurements are available for this interval.")\x60 here.',
    'Example: \x60"The value was " + "measured at noon."\x60 and \x60{"note":"No experiments were conducted."}\x60',
    'Formula \x60"error = measured - predicted + offset"\x60 and \x60"SSE(base) / SSE(model) + 1"\x60.',
    '打开 \x60"input/mean results by study group.txt"\x60，查看 \x60第 15 页的记录\x60。',
    'Labels \x60"QPF vs. GPM V06"\x60 and \x60"RMSE and MAE at UTC 12"\x60.',
    'Use \x60"mean absolute error (MAE)"\x60 for the axis label.',
    '~~~py\n"No measurements are available for this interval."\n~~~',
  ]) expect(filter(text)).toBe(text)
  const ordinary = turn()
  ordinary.run({ ...ordinary.plan, purpose: 'analysis' })
  const example = 'Use \x60"Display the results for this interval."\x60 as a label. 第 10 页还有一幅图。'
  expect(studyPublicationFilter(ordinary.rows)!(example)).toBe(example)
  expect(studyPublicationFilter([user('Discuss a file.')])).toBeUndefined()
})

test('Markdown code marks around cited words do not turn a fabricated or swapped quotation into literal code', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  for (const [open, close] of [
    ['Fixture et al. (2020) reported “\x60', '\x60”'],
    ['Fixture et al. (2020), p. 8: 「\x60\x60', '\x60\x60」'],
    ['Fixture et al. (2020) wrote: \x60', '\x60'],
  ]) {
    const valid = open + assessment.basis.quote + close
    expect(checked(valid)).toBe(valid.replace('p. 8', '〔unverified page · L6〕'))
    for (const falseQuote of [assessment.check.quote, 'A quite different result.', assessment.basis.quote.replace('distinct', 'dis-tinct')]) {
      const result = checked(open + falseQuote + close)
      expect(result).not.toContain(falseQuote)
      expect(result).toMatch(/quotation|引文/)
      expect(checked(result)).toBe(result)
    }
  }
  const real = '原文：“\x60' + assessment.basis.quote + '\x60”。'
  expect(checked(real)).toBe(real)
  expect(checked('原文：“\x60This is not in either original paper.\x60”')).not.toContain('either original')
  const literal = 'Use \x60print("units")\x60 to inspect \x60input/record.csv\x60.\n\n\x60\x60\x60py\nprint("code is outside prose")\n\x60\x60\x60'
  expect(checked(literal)).toBe(literal)
})

test('a literature answer can quote the located body, without substituting rewritten or mismatched text', () => {
  const { rows, assessment } = reviewed()
  const checked = studyPublicationFilter(rows)!
  const genuine = 'Fixture et al. (2020) reported “' + assessment.basis.quote + '”'
  expect(checked(genuine)).toBe(genuine)
  expect(checked('“' + assessment.check.quote + '”')).toContain(assessment.check.quote)
  for (const falseQuote of [
    'Fixture et al. (2020) reported “' + assessment.check.quote + '”',
    '原句为“一个完全未报告的测量结果”。',
    '研究中的正文 “A distinct finding not present in the study.”',
    '“A distinct body finding … First fixture study.”',
    '文中写道「An unsupported direct quotation from a document.」',
  ]) {
    const out = checked(falseQuote)
    expect(out).not.toMatch(/未报告|body finding|A distinct|unsupported direct/)
    expect(out).toMatch(/unverified|未核验/u)
    expect(checked(out)).toBe(out)
  }
  const design = '待验证的两种假设是“形态差异会抬高平均值”和“差异来自仪器”。'
  expect(checked(design)).toBe(design)
  const code = '\u0060print("never in the paper")\u0060'
  expect(checked(code)).toBe(code)
  const own = turn()
  own.run({ ...own.plan, purpose: 'analysis' })
  const label = 'For the plot use “Normalized error by forecast horizon”.'
  expect(studyPublicationFilter(own.rows)!(label)).toBe(label)
})

test('mixed-script author-year references still require one located byline and year', () => {
  const checked = studyPublicationFilter(reviewed().rows)!
  for (const author of ['Fixture 等（2020）', 'Fixture等人 (2020)']) {
    expect(checked(author)).toBe(author)
    expect(checked(author.replace('2020', '2009'))).not.toMatch(/2009|Fixture/u)
  }
  const missing = turn()
  missing.run(missing.plan)
  expect(studyPublicationFilter(missing.rows)!('**Fixture 等（2020）**')).not.toContain('Fixture')
})

test('author-year evidence can recover one printed article DOI without borrowing an unrelated identifier', () => {
  for (const identity of ['doi: ' + first.doi, 'https://doi.org/' + first.doi, 'Dataset | DOI: ' + first.doi, 'Dataset: ' + first.doi, '']) {
    const s = turn()
    s.run(s.plan)
    const { title, author, year } = first
    const quote = 'The body of the article gives a second measurement.'
    const filePath = 'original.txt'
    const lines = [title, author, String(year), identity, 'Results', quote, 'Other instrument: ' + other.doi]
    s.add('Read', { file_path: filePath }, { type: 'text',
      file: { filePath, content: lines.join('\n'), startLine: 1, numLines: lines.length, totalLines: lines.length },
    }, lines.map((v, i) => (i + 1) + '\t' + v).join('\n'))
    const [paper] = s.run({ action: 'inspect' }).receipts as { id: string }[]
    const basis = { id: paper!.id, paper: { title, author, year }, quote }
    const answer = s.run({ action: 'review', assessments: [
      { id: 'a', verdict: 'inconclusive', claim: 'One article.', basis, limitation: 'Independent check needed.' },
    ] })
    expect(answer.status).toBe('partial')
    expect(answer.next).toMatch(/DOI/)
    expect(JSON.stringify(answer)).not.toContain(first.doi)
    const render = studyPublicationFilter(s.rows)!
    if (identity.startsWith('doi:') || identity.startsWith('https:')) {
      expect(render(first.doi)).toBe(first.doi)
    } else expect(render(first.doi)).not.toContain(first.doi)
    expect(render(other.doi)).not.toContain(other.doi)
  }
})

test('a located DOI can verify names from an unambiguous byline and year without trusting prose', () => {
  const s = turn()
  s.run(s.plan)
  const read = s.read({ ...first, author: 'Alice Fixture, Bonnie Reader and Carol Example' })
  const basis = { ...read, paper: { title: first.title, doi: first.doi } }
  const review = s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'inconclusive',
    claim: 'A single result.', basis, limitation: 'No independent repeat.' }] })
  expect(review.status).toBe('partial')
  const filter = studyPublicationFilter(s.rows)!
  for (const text of ['Fixture 等（2020）', '(Fixture et al., 2020)', 'A. Fixture (2020)', 'Alice Fixture (2020) reported a change.',
    'Fixture et al. (2020, p. 4)', 'Fixture 等（2020，§2）', 'Fixture 等（2020）原文：“' + read.quote + '”',
    '[Fixture et al. (2020, p. 4)](https://doi.org/' + first.doi + ')']) {
    expect(filter(text)).toBe(text)
  }
  for (const text of ['Reader 等（2020）', 'B. Fixture (2020)', 'Absent 等（2020，§2）',
    'Fixture et al. (2019, p. 4)', 'Fixture 等（2019，摘要）', 'Fixture (2019, §2) reported a change.',
    '[Fixture 等（2019，§2）](https://example.invalid/file)']) {
    expect(filter(text)).toMatch(/未核验|unverified/u)
  }
})

function authorReview(author: string, supplied?: string, heading?: string[]) {
  const s = turn()
  s.run(s.plan)
  const read = s.read({ ...first, author }, false, String(first.year), [], heading)
  const basis = { ...read, paper: { title: first.title, doi: first.doi, author: supplied } }
  expect(s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'inconclusive', basis,
    claim: 'One result.', limitation: 'No independent result.' }] }).status).toBe('partial')
  return { ...s, quote: read.quote, filter: studyPublicationFilter(s.rows)! }
}

test('author initials belong to one printed name in order, even when only one author was submitted', () => {
  const { filter } = authorReview('Quinn May Rivera and E. Patel', 'Quinn May Rivera')
  for (const byline of ['Q. M. Rivera', 'Quinn May Rivera', 'Rivera, Q. M. & Patel, E.',
    'Quinn May Rivera and E. Patel', 'Rivera & Patel', 'Rivera 等人', '**Q. M. Rivera**']) {
    const text = byline + ' (2020) reported a change.'
    expect(filter(text)).toBe(text)
  }
  for (const byline of ['E. Q. M. Rivera', 'M. Q. Rivera', 'Q. M. Rivera and Erin Patel',
    'Rivera, Q. E. & Patel, M.', 'Patel, E. & Rivera, Q. M.', 'Quinn May Rivera and Ellis Patel',
    '**E. Q. M. Rivera**', '_Rivera, E. M. & Patel, Q._']) {
    const out = filter(byline + ' (2020) reported a change.')
    expect(out).toBe('〔unverified citation〕 reported a change.')
    expect(filter(out)).toBe(out)
  }
})

test('a labelled bibliography keeps the one reviewed original without copying unsupported author or journal details', () => {
  const author = 'Q. Rivera and E. Patel'
  const s = authorReview(author, undefined, [author + ' (2020). ' + first.title])
  const item = 'Rivera, M. Q. & Patel, E. (2020), *' + first.title + '*, Unchecked Journal, 42.'
  for (const prefix of ['**来源：** ', '- **出处**：', 'Source: ', '']) {
    const safe = s.filter(prefix + item)
    expect(safe).toContain(first.title)
    expect(safe).toContain(first.doi)
    expect(safe).toContain(author)
    expect(safe).toContain('L4')
    expect(safe).not.toMatch(/M\.|Unchecked|42/u)
    expect(s.filter(safe)).toBe(safe)
  }
  const undated = s.filter('**来源：** ' + item.replace(' (2020)', ''))
  expect(undated).toContain(first.doi)
  expect(undated).not.toMatch(/M\.|Unchecked/u)
  for (const bad of [item.replace('2020', '2021'), item + ' DOI: ' + other.doi, item.replace(first.title, 'Another title')]) {
    expect(s.filter('**来源：** ' + bad)).not.toMatch(/Rivera|Patel|Unchecked|fixture|test-|L4|Another/u)
  }
  s.read({ ...first, doi: '10.0000/updated' })
  expect(studyPublicationFilter(s.rows)!('**来源：** ' + item)).not.toMatch(/Rivera|Patel|Unchecked|fixture|test-|L4/u)
})

test('a blocked assessment with no linked papers cannot vouch for a source label or a bare byline', () => {
  const s = turn()
  const ids = ['a', 'b', 'c']
  s.run({ ...s.plan, objectives: ids.map(id => ({ ...s.objective, id })) })
  s.read({ ...first, author: 'Q. Rivera and E. Patel' })
  expect(s.run({ action: 'review', assessments: ids.map(id => ({
    id, verdict: 'blocked', claim: 'No verified result.', limitation: 'Missing evidence.',
  })) })).toMatchObject({ status: 'partial', blocked: 3 })
  const filter = studyPublicationFilter(s.rows)!
  const following = '\n其余测量仍需复查。'
  for (const text of [
    '**来源：** Rivera, M. Q. & Patel, E. (2020), *First fixture study*, Unchecked Journal.',
    'Source: Rivera, M. Q. & Patel, E. — First fixture study. DOI: ' + first.doi,
    '来源：M. Q. Rivera and E. Patel，《First fixture study》。',
    '出处：Q. Rivera and E. Patel（2020），《First fixture study》。',
    '来源：张三、李四（2020），《未知题名》，期刊。',
    'Rivera, Q. & Patel, E. (2020) reported a change.',
  ]) {
    const safe = filter(text + following)
    expect(safe).not.toMatch(/Rivera|Patel|Unchecked|fixture|张三|李四|期刊|2020|L6/u)
    expect(safe).toContain('未核验')
    expect(safe).toContain(following)
  }
})

test('an exact passage can retain its source after removing bad initials, without licensing a different paper', () => {
  const { filter, quote } = authorReview('Q. Rivera and E. Patel')
  const citation = 'Rivera, M. Q. & Patel, E.'
  for (const text of [citation + ' (2020) reported “' + quote + '”', '“' + quote + '” (' + citation + ', 2020)',
    '“' + quote + '” (' + citation + ', 2020, p. 953)', 'M. Q. Rivera (2020), p. 953: “' + quote + '”']) {
    const safe = filter(text)
    expect(safe).toContain(quote)
    expect(safe.replace(quote, '')).toContain(first.title)
    expect(safe).not.toMatch(/M\. Q\.|953/u)
    expect(filter(safe)).toBe(safe)
  }
  expect(filter('M. Q. Rivera (2020) reported “An unavailable body passage.”')).not.toMatch(/M\.|Rivera|unavailable/u)
  expect(filter('M. Q. Rivera (2019) reported “' + quote + '”')).not.toContain(quote)
  for (const anchor of ['《' + first.title + '》', 'https://doi.org/' + first.doi]) {
    const safe = filter('可复核 ' + citation + ' (2020) ' + anchor + '。')
    expect(safe).not.toContain('M. Q.')
    expect(safe).toContain(anchor)
    expect(filter(safe)).toBe(safe)
  }
})

test('full-width double quotes bind the same exact titles and passages without changing verified punctuation', () => {
  const { rows, assessment } = reviewed()
  const filter = studyPublicationFilter(rows)!
  for (const text of ['文献＂' + first.title + '＂ DOI: ' + first.doi,
    'Fixture 等（2020）报告＂' + assessment.basis.quote + '＂。']) expect(filter(text)).toBe(text)
  for (const text of ['文献＂' + first.title + '＂ DOI: ' + other.doi,
    'Fixture 等（2020）报告＂' + assessment.check.quote + '＂。', '文献＂Unknown title＂']) {
    const safe = filter(text)
    expect(safe).toMatch(/未核验/u)
    expect(safe).not.toMatch(/test-b|Second fixture|Unknown/u)
  }
})

test('same-surname abbreviations must identify the lead, and Chinese lists keep the printed name order', () => {
  const { filter } = authorReview('Amelia Chen and Adam Chen')
  for (const name of ['A. Chen', 'Chen et al.', 'Adam Chen']) {
    expect(filter(name + ' (2020) reported an effect.')).not.toContain('Chen')
  }
  const complete = 'Amelia Chen and Adam Chen (2020) reported an effect.'
  expect(filter(complete)).toBe(complete)
  const chinese = authorReview('张明、李云', '张明').filter
  const valid = '张明、李云（2020）指出结果需复查。'
  expect(chinese(valid)).toBe(valid)
  expect(chinese('李云、张明（2020）指出结果需复查。')).toBe('〔文献未核验〕指出结果需复查。')
  for (const text of ['来源：气象站 A（2020），原始逐时数据。', 'A. Set the baseline (2020) before comparison.',
    'The North and South (2020) groups were balanced.', '方法版本（2020）与窗口（2021）不同。',
    '气温、降水（2020）与风速（2021）均缺测。', 'Check the stations in Paris, London (2020) and Vienna (2019).']) {
    expect(chinese(text)).toBe(text)
  }
})

test('a heading, an institution and a year in a title are not a guessed publication byline', () => {
  for (const author of ['Center for Digital Studies', 'Digital Studies, Central University', 'Amy Studies and Brian Studies']) {
    const s = turn()
    s.run(s.plan)
    const title = 'Patterns observed in 2016'
    const read = s.read({ ...first, title, author })
    const basis = { ...read, paper: { title, doi: first.doi } }
    expect(s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'inconclusive', basis,
      claim: 'One record only.', limitation: 'No replication.' }] }).status).toBe('partial')
    const filter = studyPublicationFilter(s.rows)!
    expect(filter('Studies et al. (2020)')).not.toContain('Studies')
    expect(filter('Fixture et al. (2016)')).not.toContain('Fixture')
    expect(filter(first.doi)).toBe(first.doi)
  }
})

test('a DOI alone cannot turn a date of receipt or a year in a title into a publication year', () => {
  for (const date of ['Received: 2018', 'Print preview 2018-02-02', 'Page 2018', 'Published: 2020\nPublished: 2021',
    'Received: 2018\nPublished: 2020']) {
    const s = turn()
    s.run(s.plan)
    const title = 'Outcomes observed in 2016'
    const read = s.read({ ...first, title, author: 'Alice Fixture and Bonnie Reader' }, false, date)
    const basis = { ...read, paper: { title, doi: first.doi } }
    expect(s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'inconclusive', basis,
      claim: 'A single article.', limitation: 'No other sample.' }] }).status).toBe('partial')
    const filter = studyPublicationFilter(s.rows)!
    for (const year of [2016, 2018, 2020, 2021]) {
      const citation = 'Fixture et al. (' + year + ')'
      expect(filter(citation) === citation).toBe(year === 2020 && date.endsWith('2020'))
    }
  }
})

test('short labels survive near a citation while attributed quotations and adjacent fields stay bound', () => {
  const { rows, assessment } = reviewed()
  const filter = studyPublicationFilter(rows)!
  for (const text of [
    'Fixture 等（2020）将“ABC”设为组名。', 'Fixture 等（2020）的“2·3”级别。', '该论文的变量“z”用于比较。',
    'The paper uses “Δt” as an interval.', 'Fixture 等（2020）中“finding in First”可定位。',
    'Fixture 等（2020，§2）报告：“' + assessment.basis.quote + '”',
    'Figure A (2020, 2021) compares two time windows.', '方法版本（2019，§2）。',
  ]) expect(filter(text)).toBe(text)
  for (const text of [
    'Fixture 等（2020，§2）报告：“' + assessment.check.quote + '”',
    '**Fixture 等（2020）**报告：“' + assessment.check.quote + '”',
    'Fixture et al. (2020, p. 4) reported “' + assessment.check.quote + '”',
    'Fixture 等（2020）报告：“ABC”。', 'paper “ABC”',
    '“' + first.title + '” DOI: ' + other.doi, 'paper “' + assessment.basis.quote + '”',
  ]) {
    const safe = filter(text)
    expect(safe).toMatch(/未核验|unverified/u)
    expect(safe).not.toMatch(/Second fixture study|ABC|test-b/u)
  }
})

test('single author narrative claims cannot change a known year or invent an author', () => {
  const s = turn()
  s.run(s.plan)
  const basis = s.read({ ...first, author: 'Alice Fixture' })
  const check = s.read(other)
  const review = (claim: string) => s.run({ action: 'review', assessments: [{ id: 'a', verdict: 'supported', claim, basis, check }] })
  for (const claim of ['Alice Fixture (2010) reported an effect.', 'Fixture (2010) found a bias.', 'Example (2010) contradicts this.']) {
    expect(review(claim).status).toBe('revise')
  }
  expect(review('The estimates agree.').status).toBe('reviewed')
  const filter = studyPublicationFilter(s.rows)!
  expect(filter('Alice Fixture (2010) reported an effect.')).not.toContain('2010')
  expect(filter('Fixture (2010) found a bias.')).not.toContain('2010')
  expect(filter('Alice Fixture (2020) reported an effect.')).toBe('Alice Fixture (2020) reported an effect.')
  expect(filter('At Station A (2021) we measured a change.')).toBe('At Station A (2021) we measured a change.')
  expect(filter('At North Station (2021) the record ends.')).toBe('At North Station (2021) the record ends.')
})
