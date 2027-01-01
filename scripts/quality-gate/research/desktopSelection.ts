// Synthetic engineering fixture. No personal data or external search.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { studyStep } from '../mock-llm/researchStudy'
import type { MockReply, MockRequest } from '../mock-llm/scriptedModel'
import type { RecordedRequest } from '../mock-llm/server'
import { localTurn } from './desktopCalculation'

export const selectionQuestion = '请用当前项目的模拟 CSV 数据计算第一条记录所属站点和气压层的首末气温差，并复核能否判断长期趋势。无需公开检索。'
const objective = {
  id: 'trend', question: '短时气温变化能代表长期趋势吗？', alternative: '变化可能来自日内波动。',
  test: '按同一站点和气压层比较首末时次，再检查样本跨度。',
}
const answer = (value: number) => `模拟样本的末次气温比首次高 ${value} ℃。仅有三个时次，无法判断长期趋势。`
export const fixture = { objective, final: answer(4.5), label: '选用 3 / 9 行' }
const file = 'synthetic-atmosphere.csv'
const metric = 'change.delta'
// Both dimensions matter. Coercing the station ID to a number merges two sites.
const csv = ['station_id,level,fixture_utc,fixture_temp_c', ...[17.125, 20.375, 21.625].flatMap((value, i) => {
  const time = '2024-03-10T0' + i + ':00Z'
  return [`007,0850,${time},${value}`, `7,0850,${time},-12.375`, `007,0700,${time},34.125`]
})].join('\n')

// Observe the plan only. The file reader's explicit inspection view is separate.
export const watchSelection = `(() => {
  const tokens = ${JSON.stringify([...new Set(csv.split(/[,\n]/).filter(s => s.length > 1)), file])}
  let leaked = false
  const check = () => {
    const text = document.querySelector('[data-testid="research-plan"]')?.textContent || ''
    const counts = text.match(/选用\\s*\\d+\\s*\\/\\s*\\d+\\s*行/g) || []
    leaked ||= tokens.some(token => text.includes(token)) || /[a-f0-9]{12}|(?:^|\\D)7(?:\\D|$)/.test(text) ||
      counts.length > 1 || (counts.length === 1 && (counts[0] !== ${JSON.stringify(fixture.label)} ||
        !text.includes('已引用计算结果') || !text.includes('证据不足')))
  }
  const observer = new MutationObserver(check)
  observer.observe(document.body, { childList: true, characterData: true, subtree: true })
  window.checkFixtureAnswer = () => {
    check()
    observer.disconnect()
    if (leaked) throw Error('Early coverage or source data in the research plan')
  }
})()`

export function selectionProbe(project: string) {
  const path = join(project, file)
  writeFileSync(path, csv, { flag: 'wx' })
  const call = (key: string, input: Record<string, unknown>, name = 'ResearchStudy'): MockReply =>
    ({ kind: 'message', stopReason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_study_' + key, name, input }] })
  const finish = (text: string): MockReply => ({ kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text }] })
  function reply(request: MockRequest): MockReply {
    const review = studyStep(request, 'judgement')?.data
    const score = studyStep(request, 'score')?.data
    if (review) {
      const link = review.assessments?.[0]?.links?.[0]
      return finish(review.status === 'partial' && link?.id === score?.id && link?.metric === metric
        ? answer(link.value) : 'Incomplete review')
    }
    if (score) return score.status === 'computed' ? call('judgement', { action: 'review', assessments: [{
      id: objective.id, claim: '短时升温能代表长期趋势。', verdict: 'inconclusive',
      limitation: '模拟样本跨度过短，需要更长序列。', basis: { id: score.id, metric },
    }] }) : finish('Calculation failed')
    const inventory = studyStep(request, 'inventory')?.data
    const read = studyStep(request, 'sample')
    if (inventory) {
      const source = inventory.receipts?.find((r: { tool: string }) => r.tool === 'Read')
      // FileReadTool uses either compact or padded line numbers.
      const lines = read?.text.split(/\n+<system-reminder>/, 1)[0]?.trimEnd().split(/\r?\n/)
        .map(line => line.replace(/^\s*\d+[→\t]/, ''))
      if (!source?.usable || !source.complete || !lines || lines.join('\n') !== csv) return finish('Missing complete table')
      const [station, level, time, value] = lines[0]!.split(',')
      const [site, layer] = lines[1]!.split(',')
      const [from, middle, to] = lines.slice(1).map(row => row.split(','))
        .filter(([s, l]) => s === site && l === layer).map(row => row[2])
      return call('score', { action: 'series', objective: objective.id, source: source.id, series: {
        time, value, stamp: 'instant', stepMinutes: 60, at: [middle], change: { from, to },
        where: [{ column: station, equals: site }, { column: level, equals: layer }],
      } })
    }
    if (read) return call('inventory', { action: 'inspect' })
    const plan = studyStep(request, 'scope')
    if (plan) return plan.data?.status === 'planned' ? call('sample', { file_path: path }, 'Read') : finish('Plan rejected')
    return request.tools?.some(t => t.name === 'Read')
      ? call('scope', { action: 'plan', purpose: 'analysis', objectives: [objective] }) : finish('Mock title')
  }
  function verify(requests: RecordedRequest[]) {
    const { main, calls } = localTurn(requests, selectionQuestion)
    assert.deepEqual(main.map(r => r.stopReason), ['tool_use', 'tool_use', 'tool_use', 'tool_use', 'tool_use', 'end_turn'])
    assert.deepEqual(calls.map(c => c.name === 'Read' ? 'Read' : c.input.action), ['plan', 'Read', 'inspect', 'series', 'review'])
    assert.equal(calls[1]!.input.file_path, path)
    const original = studyStep(main[3]!.body, 'inventory')?.data?.receipts?.find((r: { tool: string }) => r.tool === 'Read')
    const score = studyStep(main[4]!.body, 'score')?.data
    const review = studyStep(main[5]!.body, 'judgement')?.data
    assert.ok(original?.complete && original.usable && original.id === calls[3]!.input.source)
    assert.equal(calls[3]!.input.objective, objective.id)
    assert.ok(score?.status === 'computed' && score.objective === objective.id && score.sourceHash === original.sourceHash)
    assert.match(score.sourceHash, /^[a-f0-9]{12}$/)
    const { matchedRows, totalRows, conditions } = score.settings.selection
    assert.deepEqual([matchedRows, totalRows, score.statistics.rows], [3, 9, 3])
    const expected = [{ column: 'station_id', equals: '007' }, { column: 'level', equals: '0850' }]
    assert.deepEqual((calls[3]!.input.series as { where: unknown }).where, expected)
    assert.deepEqual(new Set(conditions), new Set(expected))
    const { from, to, delta } = score.statistics.change
    const middle = score.statistics.points.p0
    assert.deepEqual([from.row, middle.row, to.row, delta], [1, 4, 7, 4.5])
    assert.equal(review.status, 'partial')
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const rows = [1, 4, 7]
    const anchor = hash([hash(['research-anchor-v1', 'Read', calls[1]!.id]), hash(csv), rows]).slice(0, 24)
    assert.deepEqual(review.assessments, [{ id: objective.id, verdict: 'inconclusive',
      links: [{ id: score.id, via: 'calculation', metric, value: delta, locations: [{ role: 'read', anchor, rows }] }] }])
    return { fixture: 'synthetic', matchedRows, totalRows, calculations: 1, review: review.status, verdict: review.assessments[0].verdict }
  }
  return { reply, verify }
}
