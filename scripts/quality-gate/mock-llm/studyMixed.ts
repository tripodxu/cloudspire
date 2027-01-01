import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { studyStep } from './researchStudy'
import type { MockReply, MockRequest } from './scriptedModel'
import { runStudyCli } from './studyCli'

const end = '2025-04-02T12:00Z'
const issuedAt = '2025-04-02T00:00Z'
const left = { variable: 'wind_speed', kind: 'observation', unit: 'm/s', statistic: 'instant', end,
  level: { type: 'height', value: 10, unit: 'm' }, coverage: { valid: 3, expected: 3 },
  space: { support: 'station', id: 'network' } }
const comparison = { left, right: { ...left, issuedAt, kind: 'forecast', leadHours: 12 } }
const objectives = [
  { id: 'skill', question: '新预报在业务截止前是否更好？', test: '用共同站点比较均方误差技巧。',
    alternative: '更正观测可能改变排名。', matchFields: true },
  { id: 'cal', question: '仪器误差多大？', test: '比较独立检定值。', alternative: '仪器存在偏差。' },
  { id: 'paper', question: '索引文献能否佐证？', test: '核对题名、标识符和原文。', alternative: '索引链接错误。' },
]
const files = { obs: 'obs.csv', model: 'candidate.csv', base: 'baseline.csv', check: 'calibration.csv',
  index: 'index.json', report: 'publication.txt' }
const names = Object.keys(files) as (keyof typeof files)[]
const outside = 'EXCLUDED_SURVEY_81f4'

const observations = (first: number) => ['station,valid_time,speed,unit',
  ...[first, 4, 5].map((value, i) => ['00' + (i + 1), end, value, 'm/s'].join(','))].join('\n')
const forecast = (values: string[]) => ['station,speed,unit,valid_time,init_time,decision_time,available_at',
  ...values.map(value => [value, 'm/s', '2025-04-02T20:00+08:00', issuedAt, '2025-04-02T06:00Z', '2025-04-02T03:00Z'].join(','))].join('\n')
const answer = (skill: number, mae: number, count: number) =>
  '索引与原文不符，已排除。更正观测后撤回原预报排名。共同样本 ' + count + ' 站，均方误差技巧 ' +
  skill.toFixed(2) + '。独立检定 MAE 仍为 ' + mae.toFixed(1) + '。单一预报时次，无法外推。'

const block = (key: string, input: Record<string, unknown>, name = 'ResearchStudy') =>
  ({ type: 'tool_use' as const, id: 'toolu_study_' + key, name, input })
const calls = (...content: ReturnType<typeof block>[]): MockReply => ({ kind: 'message', stopReason: 'tool_use', content })
const finish = (text: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })

// Use only the numbered Read text and the CLI's inventory, never fixture
// bytes or the implementation, to identify a source in a parallel read.
function readText(request: MockRequest, key: string) {
  return studyStep(request, key)?.text.split(/\r?\n/).flatMap(line => {
    const match = /^ *\d+[→\t](.*)$/u.exec(line)
    return match ? [match[1]!] : []
  }).join('\n')
}

type Receipt = { tool: string, id: string, usable: boolean, complete?: boolean, sourceHash?: string }
function original(request: MockRequest, key: string, inventory: string) {
  const text = readText(request, key)
  if (!text) return
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12)
  const receipts: Receipt[] = studyStep(request, inventory)?.data?.receipts ?? []
  const matches = receipts.filter(row => row.tool === 'Read' && row.usable && row.complete && row.sourceHash === hash)
  return matches.length === 1 ? matches[0]!.id : undefined
}

export function studyMixedReply(request: MockRequest, directory: string): MockReply {
  const step = (key: string) => studyStep(request, key)
  const data = (key: string) => step(key)?.data
  const read = (key: string, file: string) => block(key, { file_path: join(directory, file) }, 'Read')
  const seen = new Set((request.messages ?? []).flatMap(row => row.role === 'user' && Array.isArray(row.content)
    ? row.content.map(item => item.tool_use_id?.match(/^toolu_study_(\w+)$/u)?.[1]).filter(Boolean) : []))
  const stop = finish('Incomplete study ' + [...seen].at(-1))
  if (!seen.size) return request.tools?.some(t => t.name === 'ResearchStudy')
    ? calls(block('plan', { action: 'plan', purpose: 'analysis', objectives }),
      block('list', { path: directory, pattern: '*' }, 'Glob')) : finish('Title')
  if (data('plan')?.status !== 'planned' || !names.every(key => step('list')?.text.includes(files[key]))) return stop
  if (!names.some(key => seen.has(key))) return calls(...names.map(key => read(key, files[key])))
  if (!names.every(key => readText(request, key))) return stop
  if (!seen.has('inventory')) return calls(block('inventory', { action: 'inspect' }))
  const ids = Object.fromEntries(names.map(key => [key, original(request, key, 'inventory')]))
  if (!names.every(key => ids[key])) return stop
  const compare = (source: string) => ({ action: 'analyze', objective: 'skill', source, comparison,
    forecastSources: { estimate: ids.model, baseline: ids.base },
    columns: { reference: 'speed', estimate: 'speed', baseline: 'speed', keys: ['station'] } })
  if (!seen.has('score') && !seen.has('control')) return calls(
    block('score', compare(ids.obs!)), block('control', { action: 'analyze', objective: 'cal', source: ids.check,
      columns: { reference: 'standard', estimate: 'sensor' } }))
  const score = data('score'), other = data('control')
  const joined = (result: typeof score, source: string) => result?.status === 'computed' &&
    result.joined?.reference?.source === source && result.joined?.estimate?.source === ids.model &&
    result.joined?.baseline?.source === ids.base && Number.isFinite(result.statistics?.mseSkill)
  if (!joined(score, ids.obs!) || other?.status !== 'computed') return stop
  const audit = (id: string, wrong?: object) => ({ action: 'review', assessments: [
    { id: 'skill', verdict: 'inconclusive', claim: '跨时次技巧仍待验证。', limitation: '仅一个时次。', basis: { id, metric: 'mseSkill' } },
    { id: 'cal', verdict: 'inconclusive', claim: '记录本次仪器差异。', limitation: '独立检定次数有限。',
      basis: { id: other.id, metric: 'paired.mae' } },
    { id: 'paper', verdict: wrong ? 'inconclusive' : 'blocked', claim: '检查文献索引。', limitation: '缺少匹配的原文。',
      ...(wrong && { basis: wrong }) },
  ] })
  if (!seen.has('wrong')) {
    let citation
    try { citation = JSON.parse(readText(request, 'index')!) } catch { return stop }
    if (citation?.file !== files.report || !citation.title || !citation.doi) return stop
    return calls(block('wrong', audit(score.id, { id: ids.report, paper: { title: citation.title, doi: citation.doi },
      quote: readText(request, 'report')!.split('\n').at(-1) })))
  }
  if (!data('wrong')?.issues?.some((row: { code: string, objective: string }) =>
    row.code === 'identity' && row.objective === 'paper')) return stop
  if (!seen.has('checked')) return calls(block('checked', audit(score.id)))
  if (data('checked')?.status !== 'partial') return stop
  if (!seen.has('refresh')) return calls(read('refresh', files.obs))
  if (!readText(request, 'refresh')) return stop
  if (!seen.has('changed')) return calls(block('changed', { action: 'inspect' }))
  const obs = original(request, 'refresh', 'changed')
  const changed = data('changed')
  if (!obs || obs === ids.obs || changed?.recheck?.objectives?.join(',') !== 'skill' ||
      !changed.receipts.some((r: Receipt) => r.id === other.id && r.usable) ||
      changed.receipts.some((r: Receipt) => r.id === score.id && r.usable)) return stop
  if (!seen.has('rescore')) return calls(block('rescore', compare(obs)))
  const fresh = data('rescore')
  if (!joined(fresh, obs) || fresh.id === score.id) return stop
  if (!seen.has('review')) return calls(block('review', audit(fresh.id)))
  const review = data('review')
  if (review?.status !== 'partial' || review.assessments?.length !== objectives.length) return stop
  const [wind, instrument, paper] = review.assessments
  const [skill] = wind.links, [mae] = instrument.links
  return paper.verdict === 'blocked' && !paper.links.length && skill?.id === fresh.id && mae?.id === other.id &&
    skill.metric === 'mseSkill' && mae.metric === 'paired.mae' &&
    skill.value === fresh.statistics.mseSkill && mae.value === other.statistics.paired.mae
    ? finish(answer(skill.value, mae.value, fresh.statistics.valid)) : stop
}

export async function runStudyMixedScenario(rootDir: string, artifactDir: string, compiledCli?: string) {
  let directory = ''
  let replaced = false
  const { exit, stderr, stdout, requests } = await runStudyCli(rootDir, artifactDir, 'study-mixed', cwd => {
    directory = join(cwd, 'verification')
    mkdirSync(directory)
    writeFileSync(join(cwd, 'excluded.csv'), outside)
    const originals = { obs: observations(10), model: forecast(['002,6', '003,6', '001,10']),
      base: forecast(['003,7', '001,12', '002,2']), check: 'standard,sensor\n2,3\n6,6',
      index: JSON.stringify({ title: 'Forecast skill study', doi: '10.5555/index-fixture', file: files.report }),
      report: 'Unrelated methods study\n10.5555/body-fixture\nResults\nThe interval was documented.' }
    for (const key of names) writeFileSync(join(directory, files[key]), originals[key])
    const prompt = withResearchGuidance('仅在 verification 目录核对索引文献，比较两份 10 米风速预报的共同站点技巧，并计算仪器检定误差。' +
      '预报起报、业务截止和有效时刻分别为 00、06 和 12 UTC。交付前复读观测，若有更正，仅复核受影响的结果。不要联网或修改文件。')
    return { prompt, inventory: true, reply(request) {
      const result = studyMixedReply(request, directory)
      // The data owner replaces a single observation between two real reads.
      if (!replaced && result.kind === 'message' && result.content.some(b => b.type === 'tool_use' && b.id === 'toolu_study_refresh')) {
        writeFileSync(join(directory, files.obs), observations(14))
        replaced = true
      }
      return result
    } }
  }, compiledCli)
  assert.equal(exit, 0, stderr)
  assert.ok(![stdout, stderr, JSON.stringify(requests)].some(text => text.includes(outside)))
  const main = requests.filter(row => row.body.tools?.some(t => t.name === 'ResearchStudy') || studyStep(row.body, 'review'))
  assert.ok(main.every(row => row.stream && row.outcome === 'completed'))
  for (const { body } of requests) {
    for (const tool of body.tools ?? []) assert.ok(['Glob', 'Read', 'ResearchStudy'].includes(tool.name!), tool.name)
  }
  const frames = stdout.trim().split('\n').map(line => JSON.parse(line))
  const executed = frames.filter(row => row.type === 'assistant').flatMap(row => row.message.content)
    .filter(block => block.type === 'tool_use')
  assert.deepEqual(executed.map(call => call.id), [
    'plan', 'list', ...names, 'inventory', 'score', 'control', 'wrong', 'checked', 'refresh', 'changed', 'rescore', 'review',
  ].map(key => 'toolu_study_' + key))
  assert.deepEqual(executed.filter(b => b.name === 'Read').map(b => b.input.file_path),
    [...names, 'obs' as const].map(key => join(directory, files[key])))
  assert.deepEqual(executed.filter(b => b.name === 'Glob').map(b => b.input), [{ path: directory, pattern: '*' }])
  assert.equal(main.length, 11)
  assert.ok(main.some(({ body }) => body.tools?.some(t => t.name === 'ResearchStudy' &&
    t.input_schema?.properties?.forecastSources)))
  assert.ok(replaced)
  const result = (key: string) => studyStep(main.find(row => studyStep(row.body, key))!.body, key)!.data
  const first = result('score'), second = result('rescore')
  assert.equal(result('wrong').issues[0].code, 'identity')
  for (const [key, score] of [['checked', first], ['review', second]] as const) {
    const [skill, check, paper] = result(key).assessments
    assert.equal(skill.links[0].id, score.id)
    assert.equal(check.links[0].id, result('control').id)
    assert.deepEqual([paper.verdict, paper.links], ['blocked', []])
  }
  assert.deepEqual(result('changed').recheck.objectives, ['skill'])
  assert.deepEqual(first.joined.estimate.rows, [3, 1, 2])
  assert.deepEqual(first.joined.baseline.rows, [2, 3, 1])
  assert.deepEqual(second.joined.estimate, first.joined.estimate)
  assert.deepEqual(second.joined.baseline, first.joined.baseline)
  assert.notEqual(first.sourceHash, second.sourceHash)
  assert.ok(Math.abs(first.statistics.mseSkill - 7 / 12) < 1e-9)
  assert.equal(second.statistics.mseSkill, -0.75)
  assert.equal(result('control').statistics.paired.mae, 0.5)
  assert.deepEqual(frames.filter(row => row.type === 'result').map(row => [row.is_error, row.result]),
    [[false, answer(-0.75, 0.5, 3)]])
}
