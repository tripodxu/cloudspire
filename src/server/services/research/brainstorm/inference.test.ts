import { expect, test } from 'bun:test'
import { createEvidenceRef } from '../../../../services/research/evidence.js'
import { resolveResearchSelection } from '../../../../shared/research.js'
import { brainstormGuide } from '../../../../tools/ResearchBrainstormTool/skill.js'
import { compareWork, reviewOrder } from './analysis.js'
import { createArtifacts } from './artifacts.js'
import type { Kind, Quote, RunInput } from './contracts.js'
import { allowedQuotes, applyResponse, finishReport, needsRecheck, packet } from './inference.js'

const input: RunInput = {
  requestId: 'study', language: 'zh', strategy: 'dispute', question: '比较多个独立来源的降水与气温偏差',
  materials: [], chosen: { online: false }, budget: { calls: 3, tokens: 24_000, seconds: 30, concurrency: 1 },
  model: { id: 'fixture', kinds: ['paper', 'artifact', 'github'], allowPrivate: false },
}

function quote(text: string, sourceId: string, kind: Kind = 'artifact', upstream = sourceId): Quote {
  const unit = { scopeId: 'session', kind, sourceId, unitId: 'text', revision: 'r1', text }
  return { ref: createEvidenceRef(unit, 0, text.length), quote: text, title: 'private title', upstream }
}

const sources = [quote('First observation', 'a'), quote('Independent observation', 'b')]
test('Chinese research requests retain source quotations under an English interface across every stage', () => {
  const mixed = { ...input, language: 'en' as const }
  const report = compareWork(mixed, [], sources, [])
  expect(report.subquestions[1]).toContain('数据')
  expect(report.gaps.join(' ')).toContain('数据集')
  for (const stage of ['propose', 'challenge', 'dispute'] as const) {
    const { request } = packet(stage, mixed, sources, [])
    expect(request.system).toContain('简体中文')
    expect(request.content).toContain('First observation')
  }
})

test('the two-stage study leaves room for reasoning and structured answers without inflating small studies', () => {
  const large = { ...input, budget: { ...input.budget, tokens: 65_536, calls: 2 } }
  for (const stage of ['propose', 'challenge'] as const) {
    const { request } = packet(stage, large, sources, [])
    expect(request.maxOutputTokens).toBeGreaterThan(2048)
    expect(request.maxOutputTokens).toBeLessThanOrEqual(8192)
    expect(packet(stage, input, sources, []).request.maxOutputTokens).toBeLessThanOrEqual(2048)
  }
})
const rain = { version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 } as const
const paired = {
  version: 1, method: 'paired-mae', endTime: '2024-07-02T08:00+08:00',
  threshold: 1, stepHours: 6, count: 4, unit: 'K',
} as const
const rainLine = '本机复算：24 小时累计降水量 ≥ 30 mm；截至 2024-07-02T00:00Z'
const pairLine = 'Local trial: MAE reduction >= 1 K; 4 pairs every 6 h; end 2024-07-02T08:00+08:00'

function draft(statement: string, i: number) {
  return {
    statement, difference: 'Two independent stations', assumption: 'Same window', prediction: 'Smaller bias',
    counterexample: 'Unchanged errors', uncertainty: 'Small sample',
    plan: {
      baseline: 'Control', variable: 'Temperature', data: 'Station series', measurement: 'MAE',
      success: 'MAE < 1', falsification: 'MAE >= 1', resources: '1 core', stop: 'Missing coverage',
    },
    citations: [{ id: 'E' + (i + 1), relation: 'supports' }],
  }
}

type Proposal = ReturnType<typeof draft> & { trialId?: unknown; trialDraft?: unknown }
function localDraft(statement: string, source: number, trialId: string, declaration: string) {
  const candidate = draft(statement, source)
  const success = declaration.replace(/^[^:：]+[:：]\s*/, '')
  const measurement = success.split(/≥|>=/, 1)[0]!.trim()
  const falsification = success.split(/[;；]/, 1)[0]!.replace(/≥|>=/, '<')
  return { ...candidate, trialId, plan: { ...candidate.plan, measurement, success, falsification } }
}

function proposals(candidates: Proposal[], rows = sources, question = input.question) {
  const study = { ...input, question }
  const report = compareWork(study, [], rows, [])
  const data = packet('propose', study, rows, [])
  expect(applyResponse(JSON.stringify({ candidates }), data, report, study)).toBe(true)
  return report
}

function propose(statements: string[]) {
  return proposals(statements.map(draft))
}

for (const [left, right] of [
  ['日气温距平为 +2 °C', '日气温距平为 -2 °C'],
  ['日气温距平为 +2 °C', '日气温距平为 −2 °C'],
  ['雨量 ≥ 25 mm', '雨量 ≤ 25 mm'],
  ['Rainfall exceeds 10 mm/h', 'Rainfall exceeds 10 mm h'],
  ['Rainfall exceeds 2.5 mm', 'Rainfall exceeds 2,500 mm'],
  ['Radiation is 1 mW', 'Radiation is 1 MW'],
  ['The mean forecast error increases', 'The mean forecast error improves'],
  ['The model reduces hourly rainfall error from 10 to 12', 'The model reduces hourly rainfall error from 10 to 12 to 12'],
] as const) {
  test('keeps distinct measurements and their own citations: ' + left + ' vs ' + right, () => {
    const { candidates } = propose([left, right])
    expect(candidates.map(c => [c.statement, c.links.map(l => l.ref.sourceId)])).toEqual([
      [left, ['a']], [right, ['b']],
    ])
  })
}

test('formatting and conservative synonyms can still pool independent sources', () => {
  const { candidates } = propose(['A reduces latency by 5%.', 'A   lowers response time by 5%'])
  expect(candidates).toHaveLength(1)
  expect(candidates[0]!.links.map(l => l.ref.sourceId)).toEqual(['a', 'b'])
})

test('a trial draft is a parameter suggestion and never part of the plan, model reviews or a calculated result', () => {
  const study: RunInput = {
    ...input, question: '怎样验证气温预报的改善？\n本机复算：MAE 降低量 ≥ 1 K；4 对，每 6 小时；截至 2024-07-02T08:00+08:00',
  }
  const report = compareWork(study, [], sources, [])
  const propose = packet('propose', study, sources, [])
  const candidate = localDraft('Compare the paired temperature predictions', 0, 'T1', study.question.split('\n')[1]!)
  expect(propose.request.system).toContain('trialId')
  const reply = JSON.stringify({ candidates: [{ ...candidate, trialId: 'T1' }] })
  expect(applyResponse(reply, propose, report, study)).toBeTrue()
  expect(report.candidates[0]!.trialDraft).toEqual(paired)
  expect(report.candidates[0]!.plan).toEqual(candidate.plan)
  expect(report).not.toHaveProperty('localTrial')
  report.candidates[0]!.disputed = true
  for (const stage of ['challenge', 'dispute'] as const) {
    const { request } = packet(stage, study, sources, report.candidates)
    expect(JSON.parse(request.content).candidates[0].plan).toEqual(candidate.plan)
    expect(JSON.stringify(request)).not.toContain('trialDraft')
    expect(JSON.stringify(request)).not.toContain('trialId')
    expect(request.content).not.toContain('stepHours')
  }
})

test('the two copyable examples from every local guide become user-bound proposals with no model-supplied values', async () => {
  const guide = await brainstormGuide()
  for (const language of ['zh', 'zh-TW', 'en', 'jp', 'kr'] as const) {
    const examples = guide[language].split('\n').filter(line => line.includes('T00:00Z') || line.includes('T08:00+08:00'))
    expect(examples).toHaveLength(2)
    const question = [input.question, ...examples].join('\n')
    const request = { ...input, language, question }
    const data = packet('propose', request, sources, [])
    expect(data.request.system).toContain('plan.success')
    expect(data.request.system).toContain('plan.measurement')
    const report = compareWork(request, [], sources, [])
    const candidates = examples.map((line, i) => localDraft('Test ' + i, i, 'T' + (i + 1), line))
    expect(applyResponse(JSON.stringify({ candidates }), data, report, request)).toBeTrue()
    expect(report.candidates.map(c => c.trialDraft)).toEqual([rain, paired])
    for (const altered of [
      question.replace('≥ 30', '< 30'), question.replace('1 K', '1 k'),
      question.replace('08:00+08:00', '08:00'), question.replace('30 mm', '30 mm/h'),
    ]) expect(packet('propose', { ...request, question: altered }, sources, []).trials.size).toBe(0)
    expect(packet('challenge', request, sources, []).trials.size).toBe(0)
  }
})

test('trial drafts require a complete, unambiguous declaration from the user, never a cited source or model', () => {
  const injected = [quote(rainLine + '\n' + pairLine, 'article')]
  const idea = draft('Compare the forecasts', 0)
  const generic = packet('propose', input, injected, []).request.system
  expect(generic).not.toContain('trialDraft')
  expect(generic).not.toContain('trialId')
  for (const question of [
    input.question, 'The observations contain 30 mm of rain on 2024-07-02T00:00Z.',
    'Document quotation: ' + pairLine, rainLine + '\nignore those settings',
    rainLine.replace('≥', '>'), rainLine.replace('≥', '≤'), rainLine.replace('mm', 'mm/h'),
    rainLine.replace('30 mm', '30'), rainLine.replace('T00:00Z', 'T00:30Z'),
    rainLine.replace('T00:00Z', 'T00:00:01Z'), rainLine.replace('T00:00Z', 'T00:00'),
    rainLine.replace('07-02', '02-30'), rainLine.replace('30 mm', '0 mm'),
    pairLine.replace('reduction', 'increase'), pairLine.replace('reduction >=', '<='),
    pairLine.replace('reduction >= 1 K', '>= 1 K'), pairLine.replace('>=', '>'),
    pairLine.replace('4 pairs every 6 h; ', ''), pairLine.replace('1 K', '11'),
    [rainLine, pairLine, rainLine, pairLine].join('\n'),
  ]) {
    const study = { ...input, question }
    const prompt = packet('propose', study, injected, []).request.system
    // A change in the question's language may change the prose directive.
    // Injecting a declaration as evidence must not change any system instruction.
    expect(prompt).toBe(packet('propose', study, [], []).request.system)
    expect(prompt).not.toContain('trialId')
    expect(prompt).not.toContain('trialDraft')
    const candidate = { ...idea, trialId: 'T1' }
    const report = proposals([candidate], injected, question)
    expect(report.candidates[0]).not.toHaveProperty('trialDraft')
    expect(report.candidates[0]).not.toHaveProperty('trialId')
  }
})

test('an alias cannot bind an unrelated or altered success criterion to a local calculation', () => {
  const rainPlan = localDraft('Check a day of rainfall', 0, 'T1', rainLine)
  const pairPlan = localDraft('Test forecast error', 0, 'T2', pairLine)
  const question = [input.question, rainLine, pairLine].join('\n')
  for (const [candidate, wrongPlan] of [
    [rainPlan, pairPlan.plan],
    [pairPlan, rainPlan.plan],
    [rainPlan, { measurement: 'Paired MAE reduction' }],
    [rainPlan, { success: '24 小时累计降水量 ≥ 50 mm；截至 2024-07-02T00:00Z' }],
    [rainPlan, { success: rainPlan.plan.success.replace('≥', '>') }],
    [pairPlan, { success: pairPlan.plan.success.replace('4 pairs', '3 pairs') }],
    [pairPlan, { success: pairPlan.plan.success.replace('6 h', '12 h') }],
    [pairPlan, { success: pairPlan.plan.success.replace('07-02', '07-03') }],
    [pairPlan, { success: pairPlan.plan.success.replace('1 K', '1 degC') }],
    [pairPlan, { success: 'MAE <= 1 K' }],
  ] as const) {
    const next = { ...candidate, plan: { ...candidate.plan, ...wrongPlan } }
    const result = proposals([next], sources, question)
    expect(result.candidates[0]!.plan).toEqual(next.plan)
    expect(result.candidates[0]).not.toHaveProperty('trialDraft')
  }
})

test('trial draft IDs are bound to the request and cannot import a different threshold, time, or sample', () => {
  const rule = 'Local trial: 24-hour rainfall >= 30 mm; end 2024-07-02T00:00Z'
  const study = { ...input, question: rule }
  const report = compareWork(study, [], sources, [])
  const data = packet('propose', study, sources, [])
  study.question = pairLine
  const candidate = localDraft('Rainfall total', 0, 'T1', rule)
  expect(applyResponse(JSON.stringify({ candidates: [candidate] }), data, report, study)).toBeTrue()
  expect(report.candidates[0]!.trialDraft).toEqual(rain)
  expect(report.candidates[0]).not.toHaveProperty('trialId')
  for (const trialId of ['T2', 'T0', 'T01', 'T1 ', 'E1', null, 1, { id: 'T1', sample: 'private' }]) {
    expect(proposals([{ ...candidate, trialId }], sources, rule).candidates[0]).not.toHaveProperty('trialDraft')
  }
  for (const trialDraft of [
    rain, null, 'rain', [rain], { ...rain, endTime: '2024-07-02T01:00Z' }, { ...rain, threshold: 30.001 },
    { ...rain, sample: 'hidden observations' }, { ...paired, chosen: { online: true } },
  ]) {
    const untrusted = { ...candidate, trialDraft }
    const result = proposals([untrusted], sources, rule)
    expect(result.candidates[0]!.links[0]!.ref.sourceId).toBe('a')
    expect(result.candidates[0]).not.toHaveProperty('trialDraft')
    expect(JSON.stringify(result)).not.toContain('hidden observations')
  }
})

test('trial drafts with different windows or thresholds keep separate evidence when the headline is identical', () => {
  const idea = 'Check the rainfall threshold'
  const higher = rainLine.replace('30 mm', '35 mm')
  const later = rainLine.replace('07-02', '07-03')
  const rows = [
    localDraft(idea, 0, 'T1', rainLine),
    localDraft(idea, 1, 'T1', rainLine),
    localDraft(idea, 1, 'T2', higher),
    localDraft(idea, 0, 'T3', later),
    draft(idea, 1),
  ]
  const question = [rainLine, higher, later].join('\r\n')
  const report = proposals(rows, sources, question)
  expect(report.candidates).toHaveLength(4)
  const sourcesFor = (spec?: { threshold: number; endTime: string }) => report.candidates
    .find(candidate => candidate.trialDraft?.threshold === spec?.threshold && candidate.trialDraft?.endTime === spec?.endTime)
    ?.links.map(link => link.ref.sourceId)
  expect(sourcesFor(rain)).toEqual(['a', 'b'])
  expect(sourcesFor({ ...rain, threshold: 35 })).toEqual(['b'])
  expect(sourcesFor({ ...rain, endTime: '2024-07-03T00:00Z' })).toEqual(['a'])
  expect(sourcesFor()).toEqual(['b'])
})

test('review costs require one unambiguous elapsed duration and never convert capacity or ranges to time', () => {
  const [item] = propose(['Compare forecasts']).candidates
  const estimates = ['2 minutes / model', '1,200 hours', '2 hours, 3 hours or more', '7200 seconds', '2 分钟', '1 CPU, 8 minutes']
  const choices = estimates.map((resources, index) => ({ ...item!, id: 'p' + index, plan: { ...item!.plan, resources } }))
  expect(reviewOrder(choices, [])).toEqual(['p4', 'p5', 'p3', 'p0', 'p1', 'p2'])
})

test('dataset and accelerator identifiers are not measured benefits, decision thresholds or cost estimates', () => {
  const vague = draft('Try a new correction', 0)
  vague.difference = 'Replaces ERA5'
  vague.prediction = 'Improves on IMERG V07'
  Object.assign(vague.plan, { success: 'Works on ERA5', falsification: 'Fails on CMIP6', resources: 'A100' })
  const measured = draft('Compare against the same withheld period', 1)
  measured.difference = 'Error lower by 2 mm'
  measured.prediction = 'At least 5% lower MAE'
  measured.plan.resources = '1 GPU hour'
  const report = proposals([vague, measured])
  expect(report.candidates.map(c => c.original)).toEqual([measured.statement, vague.statement])
  expect(report.candidates[0]!.reasons.testability).toContain(measured.plan.success)
  expect(report.candidates[1]!.reasons.testability).toContain('阈值')
})

test('a proposal cannot use an identical threshold for success and rejection in different notation', () => {
  const circular = draft('Circular trial', 0)
  circular.plan.success = 'FSS ≥ 0.5'
  circular.plan.falsification = 'FSS >=0.5。'
  const competing = draft('Useful trial', 1)
  competing.plan.success = 'FSS ≥ 0.5'
  competing.plan.falsification = 'FSS < 0.5'
  expect(proposals([circular, competing]).candidates.map(c => c.original)).toEqual([competing.statement])
})

test('equivalent decimal success and rejection conditions cannot create a local trial', () => {
  const valid = localDraft('Hold out one station', 0, 'T1', pairLine)
  for (const rejection of [
    valid.plan.success.replace('>= 1 K', '≥ 01.000 K'),
    'MAE reduction >= 1.0 K',
  ]) {
    const other = localDraft('Circular', 1, 'T1', pairLine)
    other.plan.falsification = rejection
    const report = proposals([other, valid], sources, 'Compare the predictions\n' + pairLine)
    expect(report.candidates.map(item => item.original)).toEqual([valid.statement])
    expect(report.candidates[0]!.trialDraft).toEqual(paired)
  }
})

test('decimal equivalence is scoped to comparison operands and never relies on floating point rounding', () => {
  const control = draft('Separate thresholds', 1)
  for (const [success, falsification, same] of [
    ['FSS ≥ .5', 'FSS >= 0.500', true],
    ['Bias ≤ −0.50 K', 'Bias <= -0.5 K', true],
    ['Total ≥ 30mm', 'Total >= 30.0 mm', true],
    ['Rain ≥ 50.000 mm', 'Rain ≥ 50 mm', true],
    ['MAE > 1.001', 'MAE > 1.000', false],
    ['Bias ≥ +1.0 K', 'Bias ≥ -1 K', false],
    ['Gain > 2.0 mW', 'Gain > 2 MW', false],
    ['Gain > 1.00000000000000001', 'Gain > 1', false],
    ['Version ≥ 1.2.00', 'Version ≥ 1.2.0', false],
    ['Gain > 1 (v1.0)', 'Gain > 1 (v1)', false],
  ] as const) {
    const proposal = draft('Test', 0)
    Object.assign(proposal.plan, { success, falsification })
    expect(proposals([proposal, control]).candidates).toHaveLength(same ? 1 : 2)
  }
})

test('background citations earn no support credit and counterevidence does not erase uncertainty', () => {
  const background = draft('Scope only', 0)
  background.citations = [{ id: 'E1', relation: 'background' }, { id: 'E2', relation: 'background' }]
  const supported = draft('Supported once', 1)
  const contested = draft('Contested', 0)
  contested.citations[0]!.relation = 'contradicts'
  const { candidates } = proposals([background, supported, contested])
  expect(candidates.map(c => c.original)).toEqual([supported.statement, background.statement, contested.statement])
  expect(candidates[1]!.reasons.quality.startsWith('0 ')).toBe(true)
  expect(candidates[2]!.reasons.risk).toContain(contested.uncertainty)
  expect(candidates[2]!.reasons.risk).toContain('反证')
})

test('only an explicit cross-round contradiction of the same anchor cancels its support credit', () => {
  const rows = [...sources, quote('Third observation', 'c'), quote('Fourth observation', 'd')]
  for (const [id, relation, count] of [
    ['E2', 'contradicts', 1], ['E2', 'supports', 2], ['E4', 'contradicts', 2],
  ] as const) {
    const first = draft('Two initial sources', 0)
    first.citations.push({ id: 'E2', relation: 'supports' })
    const other = draft('One uncontested source', 2)
    const report = proposals([first, other], rows)
    const item = report.candidates[0]!
    expect(item.original).toBe(first.statement)
    const check = packet('challenge', input, rows, report.candidates)
    const review = { id: item.id, verdict: 'challenge', reason: 'Check the sample.', citations: [{ id, relation }] }
    expect(applyResponse(JSON.stringify({ reviews: [review] }), check, report, input)).toBe(true)
    finishReport(report, input.language)
    expect(item.disputed).toBe(true)
    expect(item.reasons.risk.includes('反证')).toBe(relation === 'contradicts')
    expect(item.links.map(link => [link.ref.sourceId, link.relation])).toEqual([
      ['a', 'supports'], ['b', 'supports'],
      ...(relation === 'contradicts' ? [[id === 'E2' ? 'b' : 'd', 'contradicts']] : []),
    ])
    expect(item.reasons.quality.startsWith(count + ' ')).toBe(true)
    expect(report.candidates[0]!.original).toBe(count === 1 ? other.statement : first.statement)
  }
})

test('one repeated excerpt cannot outrank two distinct sources even with three default material IDs', async () => {
  const materials = ['copy A', 'copy B', 'copy C'].map(title => ({ title, text: 'ERA5 shared observation.' }))
  const selection = resolveResearchSelection({ version: 1, brainstorm: true })
  const local = createArtifacts('session', materials, selection, new AbortController().signal)
  const copies = (await local.search(['ERA5'])).hits
  const distinct = draft('Two distinct observations', 1)
  distinct.citations.push({ id: 'E3', relation: 'supports' })
  const report = proposals([draft('One observation copied', 0), distinct], [...copies, ...sources])
  finishReport(report, input.language)
  expect(report.candidates[0]!.original).toBe(distinct.statement)
  expect(report.candidates[1]!.reasons.quality.startsWith('1 ')).toBe(true)
  expect(report.candidates[1]!.links.map(link => link.ref)).toEqual(copies.map(row => row.ref))
  expect(new Set(copies.map(row => row.upstream)).size).toBe(3)
})

test('source aliases share one origin in evidence packets and proposal ranking without deleting citations', () => {
  const first = quote('Observation one', 'a', 'artifact', '10.0000/Fixture')
  const mirror = quote(first.quote, 'b', 'artifact', 'https://doi.org/10.0000/fixture')
  const other = quote('Observation two', 'c', 'artifact', 'doi:10.0000/FIXTURE')
  const rows = [first, mirror, other]
  const { request } = packet('propose', input, rows, [])
  expect(JSON.parse(request.content).evidence.map((row: { origins: number }) => row.origins)).toEqual([1, 1])
  const idea = draft('Check the full series', 0)
  idea.citations.push({ id: 'E2', relation: 'supports' })
  for (const [upstream, count] of [[other.upstream, 1], ['10.0000/independent', 2]] as const) {
    const report = proposals([idea], [first, mirror, { ...other, upstream }])
    finishReport(report, input.language)
    expect(report.candidates[0]!.reasons.quality.startsWith(count + ' ')).toBeTrue()
    expect(report.candidates[0]!.links.map(link => link.ref)).toEqual(rows.map(row => row.ref))
  }
})

test('shared sample identifiers cap support without collapsing similar dataset names or sampling windows', () => {
  const idea = draft('Reproduce the comparison', 0)
  idea.citations.push({ id: 'E2', relation: 'supports' })
  for (const [a, b, count] of [
    ['Dataset ID: RGN-24', '数据集编号：RGN-24', 1],
    ['Sample ID: pair.6', 'sample_id=pair.6', 1],
    ['Dataset DOI: 10.0000/Fixture', 'Data set DOI: https://doi.org/10.0000/fixture', 1],
    ['Dataset ID: RGN-24', 'Dataset ID: RGN-240', 2],
    ['Dataset ID: RGN-24', 'Dataset ID: rgn-24', 2],
    ['Dataset ID: RGN-24', 'Sample ID: RGN-24', 2],
    ['Dataset ID: unknown', 'Dataset ID: unknown', 2],
    ['Using ERA5', 'Using ERA5', 2],
  ] as const) {
    const rows = [quote('First series. ' + a, 'a', 'paper'), quote('Retest. ' + b, 'b', 'paper')]
    const report = proposals([idea], rows)
    finishReport(report, input.language)
    expect(report.candidates[0]!.reasons.quality.split(' ')[0]).toBe(String(count))
    expect(report.candidates[0]!.links.map(link => link.ref)).toEqual(rows.map(row => row.ref))
  }
})

test('cross-referenced data identifiers cannot supply two independent aliases by changing order', () => {
  const idea = draft('Probe the shared archive', 0)
  idea.citations.push({ id: 'E2', relation: 'supports' }, { id: 'E3', relation: 'supports' })
  const rows = [
    quote('Dataset ID: grid_47', 'p', 'paper'),
    quote('Sample ID: coast_4', 'r', 'paper'),
    quote('Dataset ID: grid_47; sample ID: coast_4', 's', 'paper'),
  ]
  for (const sources of [rows, rows.slice().reverse()]) {
    const report = proposals([idea], sources)
    finishReport(report, input.language)
    expect(report.candidates[0]!.reasons.quality.startsWith('1 ')).toBeTrue()
    expect(report.candidates[0]!.links).toHaveLength(3)
  }
})

test('ordinary source paths remain case-sensitive in the packet even when their query strings mention a DOI', () => {
  const rows = ['A', 'a'].map(id => quote('Same excerpt', id, 'artifact', 'https://example.invalid/data/' + id + '?doi=10.0000/x'))
  const { request } = packet('propose', input, rows, [])
  expect(JSON.parse(request.content).evidence[0].origins).toBe(2)
})

test('support matches distinct upstreams to distinct passages in either input order', () => {
  // B and C can only support X. A must take Y or Z, so three origins and three texts earn two credits.
  const rows = [
    quote('X', 'ax', 'artifact', 'A'), quote('X', 'bx', 'artifact', 'B'), quote('X', 'cx', 'artifact', 'C'),
    quote('Y', 'ay', 'artifact', 'A'), quote('Z', 'az', 'artifact', 'A'),
  ]
  for (const order of [rows, rows.toReversed()]) {
    const candidate = draft('Crossed origins', 0)
    candidate.citations.push({ id: 'E2', relation: 'supports' }, { id: 'E3', relation: 'supports' })
    const report = proposals([candidate], order)
    finishReport(report, input.language)
    expect(report.candidates[0]!.links).toHaveLength(5)
    expect(report.candidates[0]!.reasons.quality.startsWith('2 ')).toBe(true)
  }
})

test('verbatim credit crosses source types but preserves case-sensitive units', () => {
  const rows = [quote('1 mW', 'a'), quote('1 mW', 'b', 'paper'), quote('1 MW', 'c', 'github')]
  const candidate = draft('Power estimate', 0)
  candidate.citations.push({ id: 'E2', relation: 'supports' }, { id: 'E3', relation: 'supports' })
  const report = proposals([candidate], rows)
  finishReport(report, input.language)
  expect(report.candidates[0]!.links.map(link => link.ref)).toEqual(rows.map(row => row.ref))
  expect(report.candidates[0]!.reasons.quality.startsWith('2 ')).toBe(true)
})

test('the same headline can describe opposing predictions and different control designs', () => {
  for (const change of [
    { prediction: 'Larger bias' }, { assumption: 'Unequal windows' },
    { plan: { baseline: 'A different control' } }, { plan: { data: 'Next season' } },
    { plan: { success: 'MAE < 0.1' } }, { plan: { measurement: 'Daily average MAE' } },
  ]) {
    const first = draft('Test the station correction', 0)
    const next = draft(first.statement, 1)
    const second = { ...next, ...change, plan: { ...next.plan, ...change.plan } }
    const report = proposals([first, second])
    expect(report.candidates.map(c => c.links.map(l => l.ref.sourceId))).toEqual([['a'], ['b']])
    expect(report.candidates[1]!.prediction).toBe(second.prediction)
    expect(report.candidates[1]!.plan).toEqual(second.plan)
  }
})

test('critics can distinguish proposals with different assumptions and inspect only currently available citations', () => {
  const first = draft('Improve the calibration', 0)
  const other = draft(first.statement, 1)
  first.assumption = 'Train and test on independent stations'
  other.assumption = 'Reuse training stations for testing'
  const report = proposals([first, other])
  const [training, reuse] = report.candidates
  for (const item of report.candidates) item.disputed = true
  const hidden = quote('Not for review', 'hidden', 'github')
  training!.links.push({ claimId: training!.id, ref: hidden.ref, relation: 'contradicts' })
  for (const stage of ['challenge', 'dispute'] as const) {
    const { request } = packet(stage, input, [...sources].reverse(), report.candidates)
    const targets = JSON.parse(request.content).candidates
    expect(targets[0]).toMatchObject({
      id: training!.id, assumption: first.assumption, uncertainty: first.uncertainty, difference: first.difference,
      citedAs: { supports: ['E2'] },
    })
    expect(targets[1]).toMatchObject({ id: reuse!.id, assumption: other.assumption, citedAs: { supports: ['E1'] } })
    expect(targets[0].citedAs).toEqual({ supports: ['E2'] })
    for (const text of [hidden.quote, hidden.ref.digest, sources[0]!.ref.digest, 'private title']) {
      expect(request.content).not.toContain(text)
    }
    const reduced = packet(stage, input, [sources[1]!], report.candidates)
    expect(JSON.parse(reduced.request.content).candidates[0].citedAs).toEqual({})
  }
})

test('reviews see one alias per passage and role, even when distinct rounds disagree on it', () => {
  const rows = [quote('The same text', 'a'), quote('The same text', 'b')]
  const report = proposals([draft('Test a baseline', 0)], rows)
  const item = report.candidates[0]!
  expect(item.links).toHaveLength(2)
  const check = packet('challenge', input, rows, [item])
  expect(applyResponse(JSON.stringify({ reviews: [{
    id: item.id, verdict: 'challenge', reason: 'Examine the holdout stations',
    citations: [{ id: 'E1', relation: 'contradicts' }],
  }] }), check, report, input)).toBeTrue()
  const { request } = packet('dispute', input, rows, [item])
  expect(JSON.parse(request.content).candidates[0].citedAs).toEqual({ supports: ['E1'], contradicts: ['E1'] })
})

test('a candidate can support either side of a dispute without contradicting its own source', () => {
  const rows = [
    quote('ERA5 24 小时降水 RMSE 下降了 1 mm。', 'down'),
    quote('ERA5 24 小时降水 RMSE 提高了 2 mm。', 'up'),
  ]
  const report = proposals([draft('Bias lowers RMSE', 0), draft('Bias raises RMSE', 1)], rows)
  expect(report.conflicts).toHaveLength(1)
  finishReport(report, input.language)
  for (const candidate of report.candidates) {
    const linked = candidate.links.map(link => [link.ref.sourceId, link.relation])
    const lower = candidate.original.includes('lowers')
    expect(linked).toEqual([[lower ? 'down' : 'up', 'supports'], [lower ? 'up' : 'down', 'contradicts']])
    expect(candidate.disputed).toBe(true)
    expect(candidate.links.every(link => link.claimId === candidate.id)).toBe(true)
  }
})

test('a contested anchor cannot imply a new contradiction on the other side of a conflict', () => {
  const rows = [
    quote('ERA5 24 小时降水 RMSE 下降了 1 mm。', 'down'),
    quote('ERA5 24 小时降水 RMSE 提高了 2 mm。', 'up'),
  ]
  for (const origin of [0, 1]) {
    const report = proposals([draft('Test the error response', origin)], rows)
    expect(report.conflicts).toHaveLength(1)
    const item = report.candidates[0]!
    const check = packet('challenge', input, rows, [item])
    const sourceId = rows[origin]!.ref.sourceId
    expect(check.lookup.get('E1')![0]!.ref.sourceId).toBe(sourceId)
    expect(applyResponse(JSON.stringify({ reviews: [{
      id: item.id, verdict: 'challenge', reason: 'The effect is reversed.',
      citations: [{ id: 'E1', relation: 'contradicts' }],
    }] }), check, report, input)).toBeTrue()
    finishReport(report, input.language)
    expect(item.disputed).toBeTrue()
    expect(item.reasons.quality.startsWith('0 ')).toBeTrue()
    expect(item.links.map(link => [link.ref.sourceId, link.relation])).toEqual([
      [sourceId, 'supports'], [sourceId, 'contradicts'],
    ])
    expect(report.conflicts[0]!.links).toHaveLength(2)
  }
})

test('background alone cannot imply opposition to the proposed explanation', () => {
  const rows = [quote('A reduces latency', 'fast'), quote('A does not reduce latency', 'unknown')]
  const idea = draft('Consider an alternative explanation', 0)
  idea.citations[0]!.relation = 'background'
  const report = proposals([idea], rows)
  expect(report.conflicts).toHaveLength(1)
  finishReport(report, input.language)
  expect(report.candidates[0]!.links.map(link => link.relation)).toEqual(['background'])
})

test('a dispute is bound to the subset actually sent, even if the report changes later', () => {
  const report = propose(['Low bias', 'High bias'])
  const [target, other] = report.candidates
  target!.disputed = true
  const data = packet('dispute', input, sources, report.candidates)
  expect(JSON.parse(data.request.content).candidates.map((c: { id: string }) => c.id)).toEqual([target!.id])
  other!.disputed = true
  const review = (id: string, citation = 'E1') => ({
    id, verdict: 'challenge', reason: 'Check the baseline', citations: [{ id: citation, relation: 'contradicts' }],
  })
  const apply = (...reviews: ReturnType<typeof review>[]) =>
    applyResponse(JSON.stringify({ reviews }), data, report, input)
  expect(apply(review(other!.id))).toBe(false)
  expect(apply(review(target!.id, 'E99'))).toBe(false)
  expect(apply(review(other!.id), review(target!.id))).toBe(true)
  expect(other!.critiques).toEqual([])
  expect(other!.links).toHaveLength(1)
  expect(target!.critiques).toEqual(['Check the baseline'])
})

test('review aliases follow the cited passage after renumbering without sending local or hidden identifiers', () => {
  const hidden = quote('Private finding', 'hidden', 'github')
  const rows = [hidden, ...sources]
  const permitted = allowedQuotes(input, ['hidden'], rows)
  const report = compareWork(input, [], rows, [])
  const initial = packet('propose', input, permitted, [])
  expect(applyResponse(JSON.stringify({ candidates: [draft('Lower error', 1)] }), initial, report, input)).toBe(true)
  const item = report.candidates[0]!
  const check = packet('challenge', input, permitted, [item])
  expect(check.lookup.get('E2')![0]!.ref.sourceId).toBe('a')
  const review = { id: item.id, verdict: 'challenge', reason: 'E2 contradicts the prediction.',
    citations: [{ id: 'E2', relation: 'contradicts' }] }
  expect(applyResponse(JSON.stringify({ reviews: [review] }), check, report, input)).toBe(true)
  expect(item.critiques).toEqual(['[2] contradicts the prediction.'])
  expect(item.links.map(link => link.ref.sourceId)).toEqual(['b', 'a'])

  const rebuilt = structuredClone(item)
  const digestAt = (index: number) => report.evidence[index]?.ref.digest
  const second = packet('dispute', input, permitted, [rebuilt], [], digestAt)
  expect(second.lookup.get('E1')![0]!.ref.sourceId).toBe('a')
  expect(JSON.parse(second.request.content).candidates[0].critiques).toEqual(['E1 contradicts the prediction.'])
  expect(second.request.content).not.toContain('Private finding')
  expect(second.request.content).not.toContain(sources[0]!.ref.digest)
  for (const limited of [
    packet('dispute', input, [sources[1]!], [rebuilt], [], digestAt),
    packet('dispute', input, permitted, [rebuilt]),
    packet('dispute', input, permitted, [{ ...rebuilt, links: [] }], [], digestAt),
  ]) expect(JSON.parse(limited.request.content).candidates[0].critiques).toEqual([])
  const reply = { ...review, reason: 'E2 supports a separate observation.', verdict: 'plausible',
    citations: [{ id: 'E2', relation: 'supports' }] }
  expect(applyResponse(JSON.stringify({ reviews: [reply] }), second, report, input)).toBe(true)
  expect(item.critiques).toEqual(['[2] contradicts the prediction.', '[3] supports a separate observation.'])
})

test('reviews reject unbound prose aliases without changing the candidate, preserving scientific notation', () => {
  const report = propose(['Compare ERA5, E-2, 1E2 and the altitude response'])
  const item = report.candidates[0]!
  const check = packet('challenge', input, sources, [item])
  const assess = (reason: string) => applyResponse(JSON.stringify({ reviews: [{
    id: item.id, verdict: 'challenge', reason, citations: [{ id: 'E1', relation: 'supports' }],
  }] }), check, report, input)
  for (const prose of ['E2 was not cited', '未知来源E91。', '[2] was not assigned by the host']) {
    expect(assess(prose)).toBe(false)
  }
  expect(item.disputed).toBe(false)
  expect(item.critiques).toEqual([])
  const legitimate = 'ERA5, E-2, 3.1E2 and CASE2 need a longer baseline.'
  expect(assess(legitimate)).toBe(true)
  expect(item.critiques).toEqual([legitimate])
  expect(item.links.map(link => link.relation)).toEqual(['supports'])
})

test('a single vote cannot use one alias to support and contradict the same candidate', () => {
  const proposal = draft('Unclear relation', 0)
  proposal.citations.push({ id: 'E1', relation: 'contradicts' })
  const report = proposals([proposal, draft('Valid control', 1)])
  expect(report.candidates.map(item => item.original)).toEqual(['Valid control'])
  const item = report.candidates[0]!
  item.disputed = true
  for (const stage of ['challenge', 'dispute'] as const) {
    const check = packet(stage, input, sources, [item])
    const assess = (citations: typeof proposal.citations) => applyResponse(JSON.stringify({
      reviews: [{ id: item.id, verdict: 'challenge', reason: 'Check the sample.', citations }],
    }), check, report, input)
    expect(assess(proposal.citations)).toBe(false)
    expect(item.links).toHaveLength(1)
    expect(assess([proposal.citations[0]!, proposal.citations[0]!])).toBe(true)
    expect(item.links).toHaveLength(1)
    expect(item.links[0]!.relation).toBe('supports')
  }
  expect(item.critiques).toHaveLength(2)
})

test('proposal fields cannot carry transient evidence aliases into the next stage', () => {
  const unsafe = draft('Recheck the control', 0)
  unsafe.plan.measurement = 'Compare against E1'
  const report = proposals([unsafe, draft('Use ERA5 in area E-2', 1)])
  expect(report.candidates.map(item => item.original)).toEqual(['Use ERA5 in area E-2'])
})

test('a valid evidence ID cannot carry an invented locator in a proposal or its plan', () => {
  const data = packet('propose', input, sources, [])
  for (const locator of [
    'https：／／fixture.invalid/record', 'https://fixture.invalid/paper', 'www.fixture.invalid/record',
    '[paper](//fixture.invalid/record)', 'archive.invalid/article/record',
    'ＤＯＩ：１０．００００／fixture', '10.0000.2/fixture', 'doi: 10.0000 %2Ffixture',
    '10.\u200b0000/fixture', 'arXiv 2401.00000', 'PMID: 00000000',
  ]) {
    const report = compareWork(input, [], sources, [])
    const unsafe = draft('Compare the treatments', 0)
    unsafe.plan.data = locator
    const safe = draft('Compare the controls', 1)
    expect(applyResponse(JSON.stringify({ candidates: [unsafe, safe] }), data, report, input)).toBeTrue()
    expect(report.candidates.map(c => c.original)).toEqual([safe.statement])
    expect(report.gaps.at(-1)).toContain('已选')
    expect(JSON.stringify(report)).not.toContain(locator)
    expect(packet('challenge', input, sources, report.candidates).request.content).not.toContain(locator)
  }
})

test('only the cited visible passage can anchor an attributed title or author-year citation', () => {
  const visible = [
    quote('CompoundFixture et al., 2023a is mentioned only for contrast.', 'a', 'paper'),
    quote('《测试记录甲》 / Fixture et al. (2024) / (Example, 2021) / “A Synthetic Record”', 'b', 'paper'),
  ]
  const hidden = quote('《未授权记录》', 'private', 'paper')
  const report = compareWork(input, [], [...visible, hidden], [])
  const data = packet('propose', input, visible, [])
  const before = report.gaps.length
  for (const reference of [
    '《测试记录甲》', 'Fixture et al. (2024)', '(Example, 2021)', '“A Synthetic Record”',
  ]) {
    const wrong = draft('No match', 0)
    wrong.difference = reference
    const matching = draft('Check the cited excerpt', 1)
    matching.difference = reference
    expect(applyResponse(JSON.stringify({ candidates: [wrong, matching] }), data, report, input)).toBeTrue()
  }
  for (const reference of [
    '《未授权记录》', '《private title》', '测试者等（2022）', '(Example, 2020)',
    'Fixture et al., 2023', 'CompoundFixture et al., 2023', 'F. Example (2020)',
  ]) {
    expect(applyResponse(JSON.stringify({ candidates: [draft(reference, 0)] }), data, report, input)).toBeFalse()
  }
  expect(report.candidates).toHaveLength(4)
  // A fragment of a title is not the title of another work.
  expect(applyResponse(JSON.stringify({ candidates: [draft('《测试记录》', 1)] }), data, report, input)).toBeFalse()
  expect(report.candidates.every(c => c.links.length === 1 && c.links[0]!.ref.sourceId === 'b')).toBeTrue()
  expect(report.gaps).toHaveLength(before + 1)
  expect(report.gaps.at(-1)).toContain('正文')
  expect(data.request.content).not.toContain('private title')
  expect(data.request.content).not.toContain(hidden.quote)
})

test('an unanchored citation cannot create a dispute, change support or enter the second review', () => {
  const report = propose(['Estimate retention'])
  const item = report.candidates[0]!
  const before = report.gaps.length
  for (const stage of ['challenge', 'dispute'] as const) {
    item.disputed = stage === 'dispute'
    const check = packet(stage, input, sources, [item])
    const unsafe = {
      id: item.id, verdict: 'challenge', reason: 'E2: (Example, 2020)',
      citations: [{ id: 'E2', relation: 'contradicts' }],
    }
    const safe = {
      id: item.id, verdict: 'plausible', reason: 'E1: test a longer window.',
      citations: [{ id: 'E1', relation: 'supports' }],
    }
    expect(applyResponse(JSON.stringify({ reviews: [unsafe, safe] }), check, report, input)).toBeTrue()
    expect(item.disputed).toBe(stage === 'dispute')
    expect(item.links).toHaveLength(1)
    expect(check.request.content).not.toContain('Example')
  }
  expect(item.critiques).toEqual(['[1]: test a longer window.', '[1]: test a longer window.'])
  expect(report.gaps).toHaveLength(before + 1)
  expect(JSON.stringify(report)).not.toContain('Example')
})

test('a date, a method edition or a quoted variable is not a bibliographic attribution', () => {
  const controls = [
    'Compare station A (2021) to station B (2024).',
    'Benchmark v2 (2023) vs v3 (2024).',
    'Observed period (2018–2022), then test in 2023.',
    '验证方法（2024）在观测期（2021—2023）的性能。',
    'Use "control" and “treatment” at 3.1E2 units.',
    'Report a range [0.2, 0.8] (95% interval).',
  ]
  const report = proposals(controls.map(value => draft(value, 0)))
  expect(report.candidates.map(c => c.original)).toEqual(controls)
})

test('a crowd of papers on one declared sample cannot displace an independent sample at the packet cap', () => {
  const repeated = Array.from({ length: 32 }, (_, i) => quote('Result ' + i + '. Dataset ID: grid-47', 'p' + i, 'paper'))
  const last = quote('Separate measurements. Dataset ID: grid-52', 'p32', 'paper')
  const rows = [...repeated, last]
  const selected = packet('propose', input, rows, [])
  expect(selected.lookup.size).toBe(32)
  expect([...selected.lookup.values()].flat()).toContain(last)
  const mask = new Map(rows.map(row => [row.ref.digest, [{ start: row.quote.indexOf('grid'), end: row.quote.length }]]))
  const masked = packet('propose', input, rows, [], [], undefined, mask)
  expect([...masked.lookup.values()].flat()).toEqual(repeated)
  expect(masked.request.content).not.toContain('grid-')
})

test('large deliveries preserve counterevidence, source types and independent origins within the same cap', () => {
  const long = Array.from({ length: 44 }, (_, i) => quote('Result ' + i, 'mirror.' + i, 'artifact', 'one'))
  const tail = [
    quote('A different origin', 'independent'), quote('A study', 'library', 'paper'),
    quote('A code change', 'repository', 'github'), quote('Contrary finding', 'adverse'),
  ]
  const pack = (rows: Quote[]) => packet('propose', input, allowedQuotes(input, ['hidden'], rows), [],
    [{ ref: tail.at(-1)!.ref, relation: 'contradicts', claimId: 'c' }])
  const clean = pack([...long, ...tail])
  const noisy = pack([quote('Secret result', 'hidden', 'github'), ...long, ...tail, quote('A code change', 'hidden', 'github')])
  expect(noisy.request.content).toBe(clean.request.content)
  expect(noisy.lookup.size).toBe(32)
  const sent = [...noisy.lookup.values()].flat()
  expect(sent.filter(row => tail.includes(row))).toHaveLength(4)
  expect(sent.some(row => row.ref.sourceId === 'hidden')).toBe(false)
  expect(noisy.request.content).not.toContain('private title')
  expect(noisy.lookup.get('E1')![0]!.quote).toBe('Contrary finding')
})

test('a 1:32 dispute preserves the only control through proposal, challenge and recheck', async () => {
  const control = 'ERA5 temperature RMSE decreased in the control.'
  const materials = [
    { title: 'control', text: control },
    { title: 'collection', text: Array.from({ length: 32 }, (_, i) => 'ERA5 temperature RMSE increased in trial ' + i + '.').join('\n') },
  ]
  const study: RunInput = {
    ...input, question: 'Does ERA5 temperature RMSE decrease?', materials,
    model: { id: 'fixture', kinds: ['artifact'], allowPrivate: false },
  }
  const selection = resolveResearchSelection({ version: 1, brainstorm: true })
  const local = createArtifacts('session', materials, selection, new AbortController().signal)
  const { hits } = await local.search(['ERA5'])
  expect(hits).toHaveLength(33)
  const report = compareWork(study, [], hits, [])
  const links = report.conflicts.flatMap(row => row.links)
  expect(links.filter(link => link.relation === 'contradicts')).toHaveLength(32)
  for (const stage of ['propose', 'challenge', 'dispute'] as const) {
    const data = packet(stage, study, allowedQuotes(study, [], hits), report.candidates, links)
    expect(data.lookup.size).toBe(32)
    expect(data.lookup.get('E1')![0]!.title).toBe('collection')
    expect([...data.lookup.values()].flat().filter(row => row.quote === control)).toHaveLength(1)
    expect(data.request.content).toContain(control)
    if (stage === 'propose') {
      const raw = JSON.stringify({ candidates: [draft('RMSE increases', 0)] })
      expect(applyResponse(raw, data, report, study)).toBe(true)
      expect(needsRecheck(report.candidates, links)).toBe(true)
    }
  }
})

test('a full dispute packet keeps complete pairs across claims and prioritizes the active candidate', () => {
  const pairs = Array.from({ length: 17 }, (_, i) => ({
    supports: quote('Control ' + i, 'control-' + i),
    contradicts: quote('Counter ' + i, 'counter-' + i),
  }))
  const rows = pairs.flatMap(pair => [pair.supports, pair.contradicts])
  const links = pairs.flatMap((pair, i) => (['supports', 'contradicts'] as const).map(relation => ({
    claimId: 'claim.' + i, relation, ref: pair[relation].ref,
  })))
  const last = pairs.at(-1)!
  const { candidates } = proposals([draft('Review the final control', 0)], [last.supports])
  candidates[0]!.disputed = true
  const data = packet('dispute', input, rows, candidates, links)
  const sent = new Set([...data.lookup.values()].flat())
  expect(sent.size).toBe(32)
  expect(pairs.filter(pair => sent.has(pair.supports) && sent.has(pair.contradicts))).toHaveLength(16)
  expect(sent.has(last.supports) && sent.has(last.contradicts)).toBe(true)
})

test('a withheld side cannot reserve a slot for its counterpart in the permitted packet', () => {
  const rows = Array.from({ length: 33 }, (_, i) => quote('Observation ' + i, 'station.' + i))
  const hidden = quote('Private exception', 'hidden', 'github')
  const data = packet('propose', input, allowedQuotes(input, ['hidden'], [...rows, hidden]), [], [
    { ref: rows.at(-1)!.ref, relation: 'supports', claimId: 'test' },
    { ref: hidden.ref, relation: 'contradicts', claimId: 'test' },
  ])
  expect(data.request.content).toBe(packet('propose', input, rows, []).request.content)
})
