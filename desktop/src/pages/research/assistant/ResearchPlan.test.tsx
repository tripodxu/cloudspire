import { createHash, webcrypto } from 'node:crypto'
import { vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createEvidenceRef } from '../../../../../src/services/research/evidence'
import { withResearchGuidance } from '@/lib/researchRequest'
import { ensureLocaleLoaded } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { UIMessage } from '@/types/chat'
import { useResearchChannel } from './channel'
import { ResearchPlan } from './ResearchPlan'
import { studyPath } from './studyPath'
import { planResearch, type ResearchRequest } from './intent'
import { launchPauseMessage } from '../../../../../src/shared/researchLaunch'

const question = '夜间温差的趋势有多稳定？'
const user: UIMessage = {
  type: 'user_text', id: 'u', content: question, timestamp: 1, modelContent: withResearchGuidance(question),
}
const goal = { id: 't', question: '是否存在稳定趋势？', alternative: '观测站点迁移', test: '按同一批站点重算趋势' }
const plan: UIMessage = {
  type: 'tool_use', id: 'p', toolName: 'ResearchStudy', toolUseId: 'test', timestamp: 2,
  input: { action: 'plan', purpose: 'analysis', objectives: [goal] },
}
const result: UIMessage = {
  type: 'tool_result', id: 'r', toolUseId: 'test', timestamp: 3, isError: false,
  content: JSON.stringify({ action: 'plan', status: 'planned', objectives: ['t'], raw: 'not displayed' }),
}
const pair = (id: string, input: object, receipt: object): UIMessage[] => [
  { type: 'tool_use', id, toolName: 'ResearchStudy', toolUseId: id, input, timestamp: 4 },
  { type: 'tool_result', id: id + '-result', toolUseId: id, isError: false, timestamp: 5,
    content: [{ type: 'text', text: JSON.stringify(receipt) }] },
]
const assessment = (id: string, verdict: string) => ({
  id, verdict, claim: 'Private claim', limitation: 'Private gap',
  ...(['supported', 'refuted'].includes(verdict) && {
    basis: { id: (id === 't' ? 'a' : 'd').repeat(24), metric: 'mean' }, check: { id: 'b'.repeat(24), quote: 'Private observation' },
  }),
})
const proof = (id: string, verdict: string) => ({
  id, verdict, links: ['supported', 'refuted'].includes(verdict) ? [
    { id: (id === 't' ? 'a' : 'd').repeat(24), via: 'calculation', metric: 'mean', value: 7 },
    { id: 'b'.repeat(24), via: 'excerpt', start: 0, end: 19 },
  ] : [],
})
const review = (verdict: string, record = proof('t', verdict)) => pair('review',
  { action: 'review', assessments: [assessment('t', verdict)] },
  { action: 'review', status: ['supported', 'refuted'].includes(verdict) ? 'reviewed' : 'partial',
    blocked: Number(verdict === 'blocked'), assessments: [record], readBack: 0 })

beforeEach(() => useSettingsStore.setState({ locale: 'zh' }))

it('opens page-linked text for a paper-only question without attributing it to a study conclusion', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const quote = 'Fig. 2 <a href="https://example.invalid">rain</a>'
  const ref = createEvidenceRef({ kind: 'paper', text: quote, unitId: 'page.5.part.1',
    scopeId: 'this-paper', sourceId: 'paper-a', revision: 'r-2' }, 0, quote.length)
  function library(id: string, input: object, row: object) {
    return pair(id, input, { untrustedPaperData: { records: [row] } }).map(m =>
      m.type === 'tool_use' ? { ...m, toolName: 'ResearchLibrary' } : m)
  }
  const rows = [{ ...user, modelContent: undefined }, ...library('catalog', { action: 'catalog' }, {
    citation: { title: 'A local paper' }, sourceId: 'paper-a', sourceRevision: 'r-2',
  }), ...library('original', { action: 'read', sourceId: 'paper-a' }, {
    ref, quote, page: 5, paragraph: 1, section: 'figure', method: 'text',
  })]
  const renderPlan = (messages: UIMessage[]) => <ResearchPlan messages={messages} running={false} sessionId="x" />
  const view = render(renderPlan(rows))
  const open = await screen.findByRole('button', { name: /本轮查阅的图表/ })
  expect(document.body).not.toHaveTextContent(/Fig\. 2|复核支持/)
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveTextContent('图 · 第 5 页')
  expect(dialog).toHaveTextContent(quote)
  expect(within(dialog).queryByRole('link')).toBeNull()
  view.rerender(renderPlan([...rows, { ...user, id: 'next' }]))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('opens a reviewed result at the original read only on demand and closes it after withdrawal', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const content = 'station,wind\nfog,7'
  const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
  const anchor = hash([hash(['research-anchor-v1', 'Read', 'read']), hash(content)]).slice(0, 24)
  const notes: UIMessage[] = [
    user, plan, result,
    { type: 'tool_use', input: { file_path: 'private.csv' }, toolName: 'Read', toolUseId: 'read', id: 'read', timestamp: 3 },
    { type: 'tool_result', content: '1→station,wind\n2→fog,7', toolUseId: 'read', id: 'data', timestamp: 3, isError: false },
    ...pair('review', { action: 'review', assessments: [assessment('t', 'supported')] },
      { action: 'review', status: 'reviewed', blocked: 0, assessments: [{ id: 't', verdict: 'supported',
        links: [{ ...proof('t', 'supported').links[0], locations: [{ role: 'read', anchor }] },
          proof('t', 'supported').links[1]] }], readBack: 0 }),
  ]
  const show = (messages: UIMessage[]) => <ResearchPlan messages={messages} sessionId="local" running={false} />
  const view = render(show(notes))
  expect(document.body).not.toHaveTextContent('fog,7')
  fireEvent.click(screen.getByRole('button', { name: /复核支持.*查看依据/ }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByRole('cell', { name: 'fog' })).toBeInTheDocument()
  expect(within(dialog).getByTitle('mean')).toHaveTextContent('均值')
  expect(within(dialog).getByRole('columnheader', { name: 'wind' })).toBeInTheDocument()
  expect(within(dialog).getByRole('rowheader', { name: '1' })).toBeInTheDocument()
  expect(within(dialog).getByRole('cell', { name: '7' })).toBeInTheDocument()
  expect(dialog).not.toHaveTextContent(/private|\.csv|reminder/i)
  view.rerender(show([...notes, ...pair('change', { action: 'inspect' },
    { action: 'inspect', status: 'working', recheck: { objectives: ['t'] } })]))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.body).not.toHaveTextContent('fog,7')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useResearchChannel.setState({ active: undefined })
})

it('shows only known launch failures paired to main analysis shells without crediting a receipt', () => {
  const shell = { type: 'tool_use', id: 'sh', toolName: 'Bash', toolUseId: 'job', timestamp: 4,
    input: { command: 'python /private/score.py' } } as const
  const content = launchPauseMessage('review')
  const failure = { type: 'tool_result', id: 'failed', toolUseId: 'job', timestamp: 5, isError: true, content } as const
  const card = (...steps: UIMessage[]) => <ResearchPlan sessionId="chat" running messages={[user, plan, result, ...steps]} />
  const { rerender } = render(card(shell, failure))
  const region = screen.getByRole('region')
  expect(region).toHaveTextContent('剩余请求留给复核和答复')
  expect(region).toHaveTextContent('已收到 1 条研究回执')
  expect(region).not.toHaveTextContent(/Study execution|private|复核支持/)
  expect(within(region).getAllByRole('button')).toHaveLength(1)
  for (const [reason, label] of [
    ['trace', '无法追溯'], ['history', '记录不完整'], ['pending', '未重复提交'], ['repairs', '两次修补'],
    ['limit', '运行次数已达上限'], ['read', '完整回读'], ['isolation', '隔离环境'],
  ] as const) {
    rerender(card({ ...shell, toolName: 'PowerShell' },
      { ...failure, content: [{ type: 'text', text: launchPauseMessage(reason) }] }))
    expect(region).toHaveTextContent(label)
  }
  for (const rows of [
    [failure], [failure, shell], [shell, { ...failure, isError: false }], [shell, { ...failure, content: content + ' extra' }],
    [{ ...shell, toolName: 'Read' }, failure], [{ ...shell, parentToolUseId: 'child' }, failure],
    [{ ...shell, isPending: true }, failure], [{ ...shell, status: 'stopped' }, failure],
    [{ ...shell, originalToolUseId: 'a' }, { ...failure, originalToolUseId: 'b' }],
    [shell, shell, failure], [shell, failure, failure], [{ type: 'assistant_text', id: 'text', content, timestamp: 8 }],
    [shell, failure, { ...user, id: 'fresh' }],
  ] satisfies UIMessage[][]) {
    rerender(card(...rows))
    expect(screen.getByRole('region')).not.toHaveTextContent(/剩余请求|暂停|Study execution/)
  }
  const design = { ...plan, input: { action: 'plan', purpose: 'design', objectives: [goal] } }
  for (const messages of [[user, design, result, shell, failure], [user, shell, failure, plan, result]]) {
    rerender(<ResearchPlan sessionId="chat" running messages={messages} />)
    expect(screen.getByRole('region')).not.toHaveTextContent(/剩余请求|暂停/)
  }
  const newer = [{ ...shell, toolUseId: 'retry' },
    { ...failure, toolUseId: 'retry', content: launchPauseMessage('repairs') }] as const
  rerender(card(shell, ...newer, failure))
  expect(screen.getByRole('region')).toHaveTextContent('两次修补')
  expect(screen.getByRole('region')).not.toHaveTextContent('剩余请求')
})

it('separates failed repairs and unknown jobs from completed scientific review', () => {
  const invocation = { action: 'trial', objective: 't', source: 'a'.repeat(24), step: 'repair',
    parent: 'b'.repeat(24), change: 'Private code change.' }
  const run = { objective: 't', source: invocation.source, parent: invocation.parent, step: 'repair', state: 'failed', repairs: 1 }
  const recorded = { action: 'trial', status: 'recorded', remaining: 6, trial: run }
  const card = (...steps: UIMessage[]) => <ResearchPlan sessionId="chat" running messages={[user, plan, result, ...steps]} />
  const { rerender } = render(card(...pair('repair', invocation, recorded)))
  const region = screen.getByRole('region')
  expect(region).toHaveTextContent('运行失败')
  expect(region).toHaveTextContent('已修补 1 次')
  expect(region).toHaveTextContent('还可登记 6 次')
  expect(region).not.toHaveTextContent(/Private|aaaa|复核支持|剩余请求/)
  for (const trial of [{ ...run, objective: 'different' }, { ...run, source: run.parent }, { ...run, repairs: 9 }]) {
    rerender(card(...pair('repair', invocation, { ...recorded, trial })))
    expect(region).not.toHaveTextContent(/运行失败|已修补|还可登记/)
  }
  rerender(card(...pair('wait', invocation, { action: 'trial', status: 'waiting' })))
  expect(region).toHaveTextContent('等待运行结束')
  rerender(card(...pair('unknown', invocation, { action: 'trial', status: 'incomplete' })))
  expect(region).toHaveTextContent('任务结果未确认')
  const task = { id: 'c'.repeat(24), tool: 'TaskOutput', kind: 'command', state: 'partial', usable: false }
  const inspect = (id: string, state: string) => pair(id, { action: 'inspect' },
    { action: 'inspect', status: 'working', objectives: ['t'], receipts: [{ ...task, state }], total: 1, nextOffset: null })
  rerender(card(...inspect('poll', 'partial')))
  expect(region).toHaveTextContent('任务结果未确认')
  rerender(card(...inspect('poll', 'partial'), ...inspect('done', 'ok')))
  expect(region).not.toHaveTextContent(/任务结果未确认|复核支持/)
  const [early, delayed] = inspect('early', 'partial')
  rerender(card(early!, ...inspect('finished', 'ok'), delayed!))
  expect(region).not.toHaveTextContent('任务结果未确认')
})

it('keeps independent findings while a withdrawn three-table comparison is recomputed', () => {
  const start = pair('start', { action: 'plan', purpose: 'analysis', objectives: [goal, { ...goal, id: 'other' }] },
    { action: 'plan', status: 'planned', objectives: ['t', 'other'] })
  const analyze = (id: string, baseline: string) => pair(id, { action: 'analyze', objective: 't', source: '0'.repeat(24),
    forecastSources: { estimate: '1'.repeat(24), baseline }, columns: { reference: 'obs', estimate: 'forecast', baseline: 'base' } },
    { action: 'analyze', status: 'computed', objective: 't', id: (id === 'old' ? 'a' : 'e').repeat(24) })
  const checked = pair('audit', { action: 'review', assessments: [assessment('t', 'supported'), assessment('other', 'refuted')] },
    { action: 'review', status: 'reviewed', blocked: 0, assessments: [proof('t', 'supported'), proof('other', 'refuted')] })
  const changed = pair('changed', { action: 'inspect' },
    { action: 'inspect', status: 'working', recheck: { objectives: ['t'], reports: [] } })
  const rerun = analyze('new', '3'.repeat(24))
  const card = (...steps: UIMessage[]) => <ResearchPlan sessionId="chat" running
    messages={[user, ...start, ...analyze('old', '2'.repeat(24)), ...checked, ...changed, ...steps]} />
  const { rerender } = render(card())
  for (const rows of [[], [rerun[0]!], rerun]) {
    rerender(card(...rows))
    expect(screen.getByRole('status')).toHaveTextContent('2 项中 1 项待补')
    const [first, other] = screen.getAllByRole('listitem')
    expect(first).toHaveTextContent('资料已更新')
    expect(first).not.toHaveTextContent(/复核支持|已引用计算结果/)
    expect(other).toHaveTextContent('复核反驳')
    expect(other).toHaveTextContent('已引用计算结果')
  }
})

it('keeps a plan distinct from a check and withdraws an old verdict on a later failed or pending review', () => {
  const initial: UIMessage[] = [user, plan, result,
    { type: 'assistant_text', id: 'answer', content: '已核验，证据支持。', timestamp: 3 }]
  const card = (...messages: UIMessage[]) => <ResearchPlan messages={[...initial, ...messages]} sessionId="chat" running={false} />
  const { rerender } = render(card())
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent('仅有计划')
  expect(screen.getByRole('region')).toHaveTextContent('已收到 1 条研究回执')
  const checked = review('supported')
  rerender(card(...checked))
  expect(status).toHaveTextContent('记录已核对')
  expect(screen.getByRole('listitem')).toHaveTextContent('复核支持')
  expect(screen.getByRole('region')).not.toHaveTextContent(/Private|aaaaaaaa/)
  const correction = pair('correction', { action: 'review', assessments: [assessment('t', 'refuted')] },
    { action: 'review', status: 'revise', issues: [{ code: 'reversal', objective: 't' }] })
  rerender(card(...checked, ...correction))
  expect(status).toHaveTextContent('复核需修正')
  expect(screen.getByRole('region')).not.toHaveTextContent('复核支持')
  for (const next of [
    [correction[0]!],
    [correction[0]!, { ...correction[1]!, isError: true } as UIMessage],
    [{ ...correction[0]!, status: 'stopped' } as UIMessage, correction[1]!],
  ]) {
    rerender(card(...checked, ...next))
    expect(status).toHaveTextContent('待核验')
    expect(screen.getByRole('region')).not.toHaveTextContent('复核支持')
  }
})

it('focuses unresolved objectives in original order without hiding later evidence corrections', () => {
  const ids = ['t', 'not-yet', 'uncertain', 'counter']
  const verdicts = ['supported', 'blocked', 'inconclusive', 'refuted']
  const objectives = ids.map(id => ({ ...goal, id, question: '检验目标 ' + id }))
  const start = pair('plan', { action: 'plan', purpose: 'analysis', objectives },
    { action: 'plan', status: 'planned', objectives: ids })
  const checked = pair('check', { action: 'review', assessments: ids.map((id, i) => assessment(id, verdicts[i]!)) },
    { action: 'review', status: 'partial', blocked: 1, assessments: ids.map((id, i) => proof(id, verdicts[i]!)).reverse() })
  const card = (...steps: UIMessage[]) =>
    <ResearchPlan sessionId="chat" running={false} messages={[user, ...start, ...steps]} />
  const { rerender } = render(card(...checked))
  const filter = screen.getByRole('button', { name: '只看待补' })
  expect(filter).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(filter)
  const visible = () => screen.getAllByRole('listitem').map(li => li.getAttribute('value'))
  expect(visible()).toEqual(['2', '3'])
  expect(screen.getByRole('status')).toHaveTextContent('4 项中 2 项待补')
  expect(screen.queryByText('检验目标 counter')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '研究计划' }))
  expect(screen.queryByRole('listitem')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '研究计划' }))
  expect(visible()).toEqual(['2', '3'])
  const replaced = pair('inspect', { action: 'inspect' },
    { action: 'inspect', status: 'working', recheck: { objectives: ['t'], reports: [] } })
  rerender(card(...checked, ...replaced))
  expect(visible()).toEqual(['1', '2', '3'])
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('资料已更新')
  rerender(card(...checked, ...replaced, ...review('blocked')))
  expect(screen.queryByRole('button', { name: '只看待补' })).toBeNull()
  expect(visible()).toEqual(['1', '2', '3', '4'])
})

it('uses the complete repair receipt in plan order and identifies open goals without repeating claims', () => {
  const ticket = 'c'.repeat(24)
  const ids = ['t', 'failed', 'uncertain', 'counter']
  const verdicts = ['supported', 'blocked', 'inconclusive', 'refuted']
  const goals = ids.map(id => ({ ...goal, id, question: '检验目标 ' + id }))
  const start = pair('plan', { action: 'plan', purpose: 'analysis', objectives: goals },
    { action: 'plan', status: 'planned', objectives: ids })
  const rejected = pair('first', { action: 'review', assessments: ids.map((id, i) => assessment(id, verdicts[i]!)) },
    { action: 'review', status: 'revise', issues: [{ objective: 'uncertain', code: 'quote' }],
      repair: { id: ticket, keep: ['t', 'failed', 'counter'], replace: ['uncertain'] } })
  const repaired = pair('second', { action: 'review', resume: ticket, assessments: [assessment('uncertain', 'inconclusive')] },
    { action: 'review', status: 'partial', blocked: 1, assessments: ids.map((id, i) => proof(id, verdicts[i]!)).reverse() })
  const { rerender } = render(<ResearchPlan sessionId="chat" running={false} messages={[user, ...start, ...rejected, ...repaired]} />)
  expect(screen.getByRole('status')).toHaveTextContent('4 项中 2 项待补')
  const items = screen.getAllByRole('listitem')
  for (const [index, label] of ['复核支持', '受阻', '证据不足', '复核反驳'].entries()) expect(items[index]).toHaveTextContent(label)
  expect(screen.getByRole('region')).not.toHaveTextContent(/Private|cccccccc/)
  const inspect = pair('inspect', { action: 'inspect' },
    { action: 'inspect', status: 'working', recheck: { objectives: ['t'], reports: [] } })
  rerender(<ResearchPlan sessionId="chat" running={false} messages={[user, ...start, ...rejected, ...repaired, ...inspect]} />)
  expect(screen.getByRole('status')).toHaveTextContent('4 项中 3 项待补')
  expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('待核验')
  expect(screen.getAllByRole('listitem')[0]).not.toHaveTextContent('已引用计算结果')
  expect(screen.getAllByRole('listitem')[3]).toHaveTextContent('已引用计算结果')
  expect(screen.getAllByRole('listitem')[3]).toHaveTextContent('复核反驳')
  rerender(<ResearchPlan sessionId="chat" running={false} messages={[user, ...start, ...repaired]} />)
  expect(screen.getByRole('region')).not.toHaveTextContent(/复核支持|复核反驳/)
})

it('shows the evidence used for each objective separately from requested file delivery', () => {
  const start = pair('declared', { action: 'plan', purpose: 'analysis', deliverable: 'document', objectives: [goal] },
    { action: 'plan', status: 'planned', objectives: ['t'] })
  const card = (messages: UIMessage[]) => <ResearchPlan messages={[user, ...start, ...messages]} sessionId="s" running={false} />
  const source = 'a'.repeat(24)
  const cited = (via: string, readBack: number, extra = {}) => {
    const metric = 'paired.mae'
    const compute = via === 'calculation'
    const basis = compute ? { id: source, metric } : { id: source, quote: 'Private observation' }
    const link = compute ? { id: source, via, metric, value: 2, ...extra }
      : { id: source, via, start: 0, end: 19, ...extra }
    return pair('review', { action: 'review', assessments: [{ ...assessment('t', 'inconclusive'), basis }] },
      { action: 'review', status: 'partial', readBack, blocked: 0, assessments: [
        { id: 't', verdict: 'inconclusive', links: [link] },
      ] })
  }
  const { rerender } = render(card(cited('calculation', 0)))
  const region = screen.getByRole('region')
  expect(screen.getByRole('listitem')).toHaveTextContent('证据不足')
  expect(screen.getByRole('listitem')).toHaveTextContent('已引用计算结果')
  expect(region).toHaveTextContent('尚无交付文件回读记录')
  rerender(card(cited('calculation', 1, { sameInputRun: 'b'.repeat(24) })))
  expect(region).toHaveTextContent('相同输入下数值一致')
  expect(region).not.toHaveTextContent(/回读记录|已交付|已复现/)
  rerender(card(cited('program', 0, { programRead: 'd'.repeat(24), outputLine: 1 })))
  expect(region).toHaveTextContent('已引用运行结果')
  rerender(card(cited('excerpt', 0)))
  expect(region).toHaveTextContent('仅引述资料或观测')
  expect(region).not.toHaveTextContent(/已引用计算|已引用运行|Private|aaaaaaaa/)
  rerender(card(review('blocked')))
  expect(region).toHaveTextContent('未关联证据')
  rerender(card(cited('calculation', 1, { sameInputRun: source })))
  expect(region).toHaveTextContent('待核验')
  expect(region).not.toHaveTextContent(/已引用|未关联|回读记录|相同输入/)
})

it('withholds calculated evidence when the call, receipt and assessment disagree about the goal', () => {
  const basis = { id: 'a'.repeat(24), metric: 'paired.mae' }
  const checked = pair('review', { action: 'review', assessments: [{ ...assessment('t', 'supported'), basis }] },
    { action: 'review', status: 'reviewed', blocked: 0, assessments: [{ id: 't', verdict: 'supported',
      links: [{ ...basis, via: 'calculation', value: 7.25 }, ...proof('t', 'supported').links.slice(1)] }] })
  const card = (objective?: string, returned?: string) => {
    const score = objective ? pair('compute',
      { action: 'analyze', objective, source: 'd'.repeat(24), columns: { reference: 'observed', estimate: 'model' } },
      { action: 'analyze', status: 'computed', objective: returned, id: basis.id, statistics: { paired: { mae: 7.25 } } }) : []
    return <ResearchPlan sessionId="s" messages={[user, plan, result, ...score, ...checked]} running={false} />
  }
  const { rerender } = render(card())
  const region = screen.getByRole('region')
  for (const history of [card(), card('t'), card('t', 't')]) {
    rerender(history)
    expect(region).toHaveTextContent('已引用计算结果')
    expect(region).not.toHaveTextContent(/Private|aaaaaaaa|7\.25/)
  }
  for (const wrong of [card('t', 'other'), card('other', 't'), card('other', 'other'), card('other')]) {
    rerender(wrong)
    expect(region).toHaveTextContent('待核验')
    expect(region).not.toHaveTextContent(/记录已核对|复核支持|已引用计算结果/)
  }
})

it('carries a repair across serial evidence gathering but a failed, parallel or repeated review consumes it', () => {
  const ids = ['a', 'b']
  const source = 'f'.repeat(24)
  const metric = 'paired.mae'
  const score = (id: string) => pair('compute-' + id,
    { action: 'analyze', objective: id, source, columns: { reference: 'observed', estimate: 'model' } },
    { action: 'analyze', status: 'computed', id: id.repeat(24), statistics: { paired: { mae: 3 } } })
  const row = (id: string, from = id) => ({ ...assessment(id, 'inconclusive'), basis: { id: from.repeat(24), metric } })
  const repair = { id: 'c'.repeat(24), keep: ['a'], replace: ['b'] }
  const initial = [user, ...pair('start', { action: 'plan', purpose: 'analysis', objectives: ids.map(id => ({ ...goal, id })) },
    { action: 'plan', status: 'planned', objectives: ids }), ...score('a'),
    ...pair('first', { action: 'review', assessments: [row('a'), row('b', 'a')] },
      { action: 'review', status: 'revise', issues: [{ code: 'objective', objective: 'b', link: 'basis' }], repair })]
  const resume = (key: string) => pair(key, { action: 'review', resume: repair.id, assessments: [row('b')] },
    { action: 'review', status: 'partial', blocked: 0, assessments: ids.map(id => ({
      id, verdict: 'inconclusive', links: [{ id: id.repeat(24), via: 'calculation', metric, value: 3 }],
    })) })
  const computed = score('b')
  const patched = resume('second')
  const [retry, retried] = resume('retry')
  const path = (...steps: UIMessage[]) => studyPath([...initial, ...steps])?.review
  expect(path(...computed)).toEqual({ status: 'unverified' })
  expect(path(...computed, ...patched)).toMatchObject({ status: 'checked', open: 2 })
  const field = { variable: 'wind_speed', unit: 'm/s', statistic: 'instant', end: '2024-04-12T03:00Z',
    level: { type: 'height', value: 10, unit: 'm' }, space: { support: 'station', id: 'S' }, coverage: { valid: 2, expected: 2 } }
  const compare = pair('align', { action: 'compare', objective: 'b', source, comparison: { left: field, right: field } },
    { action: 'compare', status: 'compatible' })
  const control = { objective: 'b', source: 'd'.repeat(24), step: 'control' }
  const trial = pair('control', { action: 'trial', ...control },
    { action: 'trial', status: 'recorded', trial: { ...control, state: 'observed', repairs: 0 } })
  expect(path(...compare, ...computed, ...trial, ...patched)).toMatchObject({ status: 'checked', open: 2 })
  expect(path(...computed, ...patched, retry!, retried!)).toEqual({ status: 'unverified' })
  expect(path(...computed, retry!, { ...retried!, isError: true } as UIMessage, ...patched)).toEqual({ status: 'unverified' })
  expect(path(...computed, retry!, ...patched, retried!)).toEqual({ status: 'unverified' })
  expect(path(computed[0]!, ...patched, computed[1]!)).toEqual({ status: 'unverified' })
})

it('keeps diagnostic calculations and observations open, never as support or refutation', () => {
  const utc = '2024-04-12T03:00Z'
  const basis = { id: 'd'.repeat(24), metric: 'combined.value', value: -3 }
  const point = { utc: '2024-04-12T03:00:00.000Z', value: 4, row: 2 }
  const initial = [user, ...pair('start', { action: 'plan', purpose: 'analysis', objectives: [{ ...goal, matchFields: true }] },
    { action: 'plan', status: 'planned', objectives: ['t'] }),
    ...pair('point', { action: 'series', objective: 't', source: 'e'.repeat(24), series: {
      time: 'time', value: 'model', stepMinutes: 60, stamp: 'instant', at: [utc],
      combine: { column: 'observed', operation: 'difference' },
    } }, { action: 'series', status: 'computed', id: basis.id, scope: 'diagnostic',
      statistics: { combined: { value: -3 }, points: { p0: { ...point, status: 'ok' } } } })]
  function card(verdict: string) {
    const outcome = pair('judge', { action: 'review', assessments: [{ ...assessment('t', verdict), basis }] },
      { action: 'review', status: verdict === 'inconclusive' ? 'partial' : 'reviewed', blocked: 0, assessments: [{
        id: 't', verdict, links: [{ ...basis, via: 'calculation', scope: 'diagnostic' }, ...proof('t', verdict).links.slice(1)],
      }] })
    return <ResearchPlan sessionId="chat" running={false} messages={[...initial, ...outcome]} />
  }
  const { rerender } = render(card('inconclusive'))
  expect(screen.getByRole('status')).toHaveTextContent('1 项中 1 项待补')
  expect(screen.getByRole('listitem')).toHaveTextContent('证据不足')
  const blocked = pair('blocked', { action: 'review', assessments: [{ ...assessment('t', 'blocked'),
    basis: { id: basis.id, observation: { column: 'model', utc, value: 4 } } }] },
    { action: 'review', status: 'partial', blocked: 1, assessments: [{ id: 't', verdict: 'blocked', links: [
      { id: basis.id, via: 'observation', scope: 'diagnostic', metric: 'points.p0.value', ...point },
    ] }] })
  rerender(<ResearchPlan sessionId="chat" running={false} messages={[...initial, ...blocked]} />)
  expect(screen.getByRole('listitem')).toHaveTextContent('受阻')
  for (const verdict of ['supported', 'refuted']) {
    rerender(card(verdict))
    expect(screen.getByRole('status')).toHaveTextContent('待核验')
    expect(screen.getByRole('listitem')).not.toHaveTextContent(/复核支持|复核反驳/)
  }
})

it('does not apply a late inspection of old originals to the replacement review', () => {
  const [inspect, stale] = pair('inspect', { action: 'inspect' },
    { action: 'inspect', status: 'working', recheck: { objectives: ['t'], reports: [] } })
  const id = 'e'.repeat(24)
  const updated = pair('analyze', { action: 'analyze', source: 'c'.repeat(24), objective: 't',
    columns: { reference: 'observed', estimate: 'model' } },
    { action: 'analyze', status: 'computed', id, statistics: { paired: { mae: 3 } } })
  const basis = { id, metric: 'paired.mae' }
  const checked = pair('fresh', { action: 'review', assessments: [{ ...assessment('t', 'supported'), basis }] },
    { action: 'review', status: 'reviewed', blocked: 0, assessments: [{ id: 't', verdict: 'supported',
      links: [{ ...basis, via: 'calculation', value: 3 }, proof('t', 'supported').links[1]] }] })
  const before = [user, plan, result, ...review('supported')]
  const current = [...updated, ...checked]
  const open = (...steps: UIMessage[]) => studyPath([...before, ...steps])?.review
  expect(open(inspect!, ...current, stale!)).toMatchObject({ status: 'checked', open: 0 })
  expect(open(...current, inspect!, stale!)).toMatchObject({ status: 'checked', open: 1 })
})

it('matches the requested metric and optional exact value within a calculation receipt', () => {
  const id = 'a'.repeat(24)
  function status(metric: string, value?: number) {
    const basis = { id, metric, value }
    return studyPath([user, plan, result, ...pair('review',
      { action: 'review', assessments: [{ ...assessment('t', 'inconclusive'), basis }] },
      { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive',
        links: [{ id, via: 'calculation', metric: 'paired.mae', value: 3 }] }] })])?.review?.status
  }
  expect(status('paired.mae')).toBe('checked')
  expect(status('paired.mae', 3)).toBe('checked')
  expect(status('paired.rmse', 3)).toBe('unverified')
  expect(status('paired.mae', 4)).toBe('unverified')
})

it('restores a measurement only after an explicit qualified correction of a dependent check', () => {
  const id = 'a'.repeat(24), resume = 'c'.repeat(24)
  const score = pair('compute', { action: 'analyze', objective: 't' },
    { action: 'analyze', status: 'computed', objective: 't', id })
  function status(code = 'dependent', patch: object = {}, metric = 'mean') {
    const ticket = pair('reject', { action: 'review', assessments: [assessment('t', 'supported')] },
      { action: 'review', status: 'revise', issues: [{ code, objective: 't' }],
        repair: { id: resume, keep: [], replace: ['t'], reuse: [{ id: 't', link: 'basis' }] } })
    return studyPath([user, plan, result, ...score, ...ticket, ...pair('retain',
      { action: 'review', resume, assessments: [{ ...assessment('t', 'inconclusive'), reuse: 'basis', ...patch }] },
      { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive',
        links: [{ id, via: 'calculation', metric, value: 3 }] }] })])?.review?.status
  }
  expect(status()).toBe('checked')
  expect(status('objective')).toBe('unverified')
  expect(status('dependent', { limitation: undefined })).toBe('unverified')
  expect(status('dependent', { reuse: 'check' })).toBe('unverified')
  expect(status('dependent', {}, 'max.value')).toBe('unverified')
})

it('matches a point to its value, instant and available series column across equivalent time zones', () => {
  const id = 'a'.repeat(24), utc = '2024-06-10T04:00:00.000Z'
  const point = { utc, row: 2, value: 4 }
  const series = (objective: string, returned?: string) => pair('series', { action: 'series', objective, source: 'b'.repeat(24),
    series: { time: 'time', stamp: 'instant', value: 'model', stepMinutes: 60, at: ['2024-06-10T04:00Z'] } },
    { action: 'series', status: 'computed', id, objective: returned, statistics: { points: { p0: { ...point, status: 'ok' } } } })
  function status(change: object, earlier = series('t')) {
    const basis = { id, observation: { column: 'model', utc, value: 4, ...change } }
    return studyPath([user, plan, result, ...earlier, ...pair('review',
      { action: 'review', assessments: [{ ...assessment('t', 'inconclusive'), basis }] },
      { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive',
        links: [{ id, via: 'observation', metric: 'points.p0.value', ...point }] }] })])?.review?.status
  }
  expect(status({})).toBe('checked')
  expect(status({}, series('t', 't'))).toBe('checked')
  expect(status({}, series('t', 'other'))).toBe('unverified')
  expect(status({}, series('other'))).toBe('unverified')
  expect(status({ utc: '2024-06-10T12:00+08:00' })).toBe('checked')
  for (const change of [{ value: 5 }, { column: 'observed' }, { utc: '2024-06-10T12:00Z' }, { utc: '2024-06-10T04:00-00:00' }]) {
    expect(status(change)).toBe('unverified')
  }
})

it('shows only the reviewed original-table row count for an exact, order-independent series selection', () => {
  const id = 'a'.repeat(24), source = 'b'.repeat(24), sourceHash = 'c'.repeat(12)
  const where = [{ column: 'Private station', equals: '007' }, { column: 'height', equals: 'Surface' }]
  const point = { row: 8, utc: '2024-06-10T04:00:00.000Z', value: 17.25 }
  const input = { action: 'series', objective: 't', source, series: {
    time: 'time', value: 'rain', stepMinutes: 60, stamp: 'instant', at: [point.utc], where,
  } }
  const selection = { conditions: [...where].reverse(), matchedRows: 3, totalRows: 9 }
  const receipt = { action: 'series', status: 'computed', id, objective: 't', sourceHash,
    statistics: { rows: 3, max: { value: point.value }, points: { p0: { ...point, status: 'ok' } } }, settings: { selection } }
  const selected = pair('compute', input, receipt)
  const basis = { id, metric: 'max.value' }
  const calculation = { ...basis, via: 'calculation', value: point.value }
  const check = (ref: object | undefined, links: object[]) => pair('review',
    { action: 'review', assessments: [{ ...assessment('t', 'inconclusive'), basis: ref }] },
    { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive', links }] })
  const checked = check(basis, [calculation])
  const card = (...steps: UIMessage[]) =>
    <ResearchPlan sessionId="chat" running={false} messages={[user, plan, result, ...steps]} />
  const { rerender } = render(card(...selected))
  const item = screen.getByRole('listitem')
  expect(item).not.toHaveTextContent('选用')
  rerender(card(...selected, ...checked))
  expect(item).toHaveTextContent('选用 3 / 9 行')
  expect(item).not.toHaveTextContent(/Private|007|height|Surface|17\.25|cccccccc/)
  const observed = (row = point.row) => check({ id, observation: { column: 'rain', utc: point.utc, value: point.value } },
    [{ id, via: 'observation', metric: 'points.p0.value', ...point, row }])
  rerender(card(...selected, ...observed()))
  expect(item).toHaveTextContent('选用 3 / 9 行')

  const changed = (patch: object) => pair('compute', input, { ...receipt, settings: { selection: { ...selection, ...patch } } })
  for (const earlier of [[], pair('compute', { ...input, series: { ...input.series, where: undefined } }, receipt),
    pair('compute', input, { ...receipt, objective: undefined }), pair('compute', input, { ...receipt, sourceHash: 'bad' }),
    changed({ matchedRows: 4 }), changed({ totalRows: 2 }), changed({ totalRows: 9.5 }),
    changed({ conditions: [where[0], where[0]] }), changed({ conditions: [{ ...where[0], equals: '7' }, where[1]] }),
    changed({ conditions: [where[0], { ...where[1], equals: 'surface' }] }),
    changed({ conditions: [where[0], { ...where[1], equals: ' Surface' }] }),
    [...selected, ...pair('conflict', input, { ...receipt, sourceHash: 'd'.repeat(12) })],
    [...selected, ...pair('conflict', input, { ...receipt, id: 'f'.repeat(24), sourceHash: 'd'.repeat(12) })],
  ]) {
    rerender(card(...earlier, ...checked))
    expect(item).not.toHaveTextContent('选用')
  }
  for (const later of [check(undefined, [calculation]), check(basis, []), check(basis, [{ ...calculation, id: source }]),
    check(basis, [{ ...calculation, value: 41 }]), observed(1), observed(10),
    [...checked, ...pair('inspect', { action: 'inspect' },
      { action: 'inspect', status: 'working', recheck: { objectives: ['t'] } })]]) {
    rerender(card(...selected, ...later))
    expect(item).not.toHaveTextContent('选用')
  }
  const start = pair('plan', { action: 'plan', purpose: 'analysis', objectives: [goal, { ...goal, id: 'v' }] },
    { action: 'plan', status: 'planned', objectives: ['t', 'v'] })
  const split = pair('split', { action: 'review', assessments: [assessment('v', 'blocked'), { ...assessment('t', 'inconclusive'), basis }] },
    { action: 'review', status: 'partial', blocked: 1, assessments: [
      proof('v', 'blocked'), { id: 't', verdict: 'inconclusive', links: [calculation] },
    ] })
  rerender(<ResearchPlan sessionId="chat" running={false} messages={[user, ...start, ...selected, ...split]} />)
  const [linked, other] = screen.getAllByRole('listitem')
  expect(linked).toHaveTextContent('选用 3 / 9 行')
  expect(other).not.toHaveTextContent('选用')
})

it('does not merge or guess the coverage of different samples cited by one objective', () => {
  const source = 'd'.repeat(24), sourceHash = 'e'.repeat(12)
  const first = { id: 'a'.repeat(24), metric: 'max.value' }
  const second = { id: 'b'.repeat(24), metric: 'min.value' }
  function series(id: string, station: string, table = source) {
    const conditions = [{ column: 'station', equals: station }]
    return pair(id, { action: 'series', objective: 't', source: table,
      series: { time: 'utc', stamp: 'instant', stepMinutes: 60, value: 'rain', where: conditions } },
    { action: 'series', status: 'computed', id, sourceHash, objective: 't',
      settings: { selection: { conditions, matchedRows: 3, totalRows: 9 } },
      statistics: { rows: 3, max: { value: 5 }, min: { value: 3 } } })
  }
  const both = pair('review',
    { action: 'review', assessments: [{ ...assessment('t', 'inconclusive'), basis: first, check: second }] },
    { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive',
      links: [{ ...first, via: 'calculation', value: 5 }, { ...second, via: 'calculation', value: 3 }] }] })
  const card = (other: UIMessage[]) => <ResearchPlan sessionId="s" running={false}
    messages={[user, plan, result, ...series(first.id, 'S1'), ...other, ...both]} />
  const { rerender } = render(card(series(second.id, 'S1')))
  const item = screen.getByRole('listitem')
  expect(item.textContent?.match(/选用 3 \/ 9 行/g)).toHaveLength(1)
  for (const other of [[], series(second.id, 'S2'), series(second.id, 'S1', 'f'.repeat(24))]) {
    rerender(card(other))
    expect(item).toHaveTextContent('已引用计算结果')
    expect(item).not.toHaveTextContent('选用')
  }
})

it('rejects foreign, incomplete, mismatched and unsupported verdicts without crediting a claimed calculation', () => {
  const data = proof('t', 'supported')
  const card = (...steps: UIMessage[]) =>
    <ResearchPlan sessionId="chat" running={false} messages={[user, plan, result, ...steps]} />
  const { rerender } = render(card())
  const wrong = review('supported', { ...data, links: data.links.map(link => ({ ...link, id: 'e'.repeat(24) })) })
  const [call, returned] = review('supported')
  const [parallel, parallelResult] = review('refuted').map(row => ({ ...row, toolUseId: 'other' }))
  for (const steps of [
    review('supported', { ...data, id: 'other' }), review('supported', proof('t', 'refuted')),
    wrong, [call!, parallel!, returned!, parallelResult!],
    review('supported', { ...data, links: [] }), review('supported', { ...data, links: data.links.slice(0, 1) }),
    review('supported').map(item => ({ ...item, parentToolUseId: 'child' })),
    review('supported').reverse(),
  ]) {
    rerender(card(...steps))
    expect(screen.getByRole('region')).not.toHaveTextContent(/记录已核对|复核支持|复核反驳/)
  }
})

it('replays a single verified excerpt correction only as a limited literature finding', () => {
  const id = 'a'.repeat(24), resume = 'c'.repeat(24)
  const row = { id: 't', verdict: 'supported', claim: 'One method was described.' }
  function status(purpose = 'literature', patch: object = {}, via = 'excerpt', other = id, link?: string) {
    const start = pair('plan', { action: 'plan', purpose, objectives: [goal] },
      { action: 'plan', status: 'planned', objectives: ['t'] })
    const ticket = pair('reject', { action: 'review', assessments: [
      { ...row, basis: { id, quote: 'First passage.' }, check: { id: other, quote: 'Second passage.' } },
    ] }, { action: 'review', status: 'revise',
      issues: [{ code: 'dependent', objective: 't' }, { code: 'identity', objective: 't', link }],
      repair: { id: resume, keep: [], replace: ['t'], reuse: [{ id: 't', link: 'basis' }] } })
    return studyPath([user, ...start, ...ticket, ...pair('retain', { action: 'review', resume,
      assessments: [{ ...row, verdict: 'inconclusive', reuse: 'basis', limitation: 'Only one study.', ...patch }] },
    { action: 'review', status: 'partial', blocked: 0, assessments: [{ id: 't', verdict: 'inconclusive',
      links: [{ id, via, start: 130, end: 144, ...(via === 'paper' && { paper: 'located', section: 'body', line: 7, endLine: 7 }) }] }] })])?.review?.status
  }
  expect(status()).toBe('checked')
  expect(status('analysis')).toBe('unverified')
  expect(status('literature', { limitation: undefined })).toBe('unverified')
  expect(status('literature', {}, 'paper')).toBe('unverified')
  expect(status('literature', {}, 'excerpt', 'e'.repeat(24))).toBe('unverified')
  expect(status('literature', {}, 'excerpt', id, 'basis')).toBe('unverified')
})

it('binds a retained paper to the failed side, current ticket and two located original bodies', () => {
  const first = { id: '1'.repeat(24), quote: 'Private first passage.', paper: { title: 'First study', doi: '10.0000/first' } }
  const second = { id: '2'.repeat(24), quote: 'Private second passage.', paper: { title: 'Second study', doi: '10.0000/second' } }
  const start = pair('plan', { action: 'plan', purpose: 'literature', objectives: [goal] },
    { action: 'plan', status: 'planned', objectives: ['t'] })
  const row = { id: 't', verdict: 'supported', claim: 'Private statement' }
  const repair = { id: 'c'.repeat(24), keep: [], replace: ['t'], reuse: [{ id: 't', link: 'basis' }] }
  function path(failed = 'check', section = 'body') {
    const rejected = pair('r1', { action: 'review', assessments: [{ ...row, basis: first, check: { ...second, quote: 'Wrong quote.' } }] },
      { action: 'review', status: 'revise', issues: [{ code: 'quote', objective: 't', link: failed }], repair })
    const checked = pair('r2', { action: 'review', resume: repair.id, assessments: [{ ...row, reuse: 'basis', check: second }] },
      { action: 'review', status: 'reviewed', blocked: 0, assessments: [{ id: 't', verdict: 'supported',
        links: [first, second].map(({ id }) => ({ id, via: 'paper', paper: 'located', section, line: 7, endLine: 8 })) }] })
    return studyPath([user, ...start, ...rejected, ...checked])?.review?.status
  }
  expect(path()).toBe('checked')
  expect(path('basis')).toBe('unverified')
  expect(path('check', 'abstract')).toBe('unverified')
})

it('uses the language of the question for tentative steps and the source panel without changing the desktop setting', async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'en' })
  render(<ResearchPlan messages={[{ ...user, awaitingReplay: true }]} sessionId="chat" running />)
  expect(screen.getByRole('region', { name: '研究计划' })).toHaveTextContent('盘点资料')
  expect(screen.getByRole('button', { name: /候选资料/ })).toHaveTextContent('检索中')
  expect(useSettingsStore.getState().locale).toBe('en')
})

it('shows a tentative path first, replaces it with accepted goals and never labels an interrupted tool as confirmed', () => {
  const { rerender } = render(<ResearchPlan messages={[user]} sessionId="chat" running />)
  const region = screen.getByRole('region', { name: '研究计划' })
  expect(within(region).getByText('正在制定计划')).toBeVisible()
  expect(region.textContent).not.toContain('完成')
  rerender(<ResearchPlan messages={[user, plan, { ...result, isError: true }]} sessionId="chat" running={false} />)
  expect(region).toHaveTextContent('未收到有效计划')
  expect(region).not.toHaveTextContent(goal.question)
  rerender(<ResearchPlan messages={[user, plan, result]} sessionId="chat" running={false} />)
  expect(region).toHaveTextContent(goal.question)
  expect(region).toHaveTextContent(goal.alternative)
  expect(region).toHaveTextContent(goal.test)
  expect(region).not.toHaveTextContent('not displayed')
  const toggle = within(region).getByRole('button', { name: '研究计划' })
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText(goal.test)).not.toBeInTheDocument()
  rerender(<ResearchPlan messages={[user, plan, result, { ...user, id: 'other' }]} sessionId="chat" running />)
  expect(screen.getByText('正在制定计划')).toBeVisible()
  expect(screen.queryByText(goal.question)).not.toBeInTheDocument()
  rerender(<ResearchPlan messages={[user, plan, result, { ...user, id: 'ordinary', modelContent: '' }]} sessionId="chat" running />)
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
})

it('distinguishes folder discovery, reading previous matches and reading in one turn', async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'en' })
  function request(text: string) {
    const route = planResearch({ text, enabled: true, workDir: '/tmp', attachments: [], reuse: false })
    if (route?.type !== 'local') throw new Error('Expected a local folder request')
    return route
  }
  const show = (request: ResearchRequest) => act(() => {
    useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, busy: true,
      turn: { language: 'zh', request }, progress: { stage: 'reading', runs: [] } } })
  })
  const listing = request('请查找 "/private/field notes" 中与降水相关的论文和脚本，只列清单。')
  show(listing)
  render(<ResearchPlan sessionId="chat" messages={[]} running={false} />)
  const steps = () => within(screen.getByRole('list', { name: '拟进行' }))
    .getAllByRole('listitem').map(item => item.textContent)
  expect(steps()).toEqual(['在指定目录中筛选资料', '列出可用资料与限制'])
  show({ ...listing, question: '再读刚才找到的脚本', folders: [], folderScope: undefined, resourceFollowUp: true })
  expect(steps()).toEqual(['从上次清单中筛选资料', '核对文件版本，定位原文'])
  show({ ...listing, question: '只看刚才找到的论文', folders: [], folderScope: undefined, inventoryFollowUp: true })
  expect(steps()).toEqual(['从上次清单中筛选资料', '列出可用资料与限制'])
  show(request('请查找并阅读 "/private/field notes" 中与降水相关的论文。'))
  expect(steps()).toEqual(['在指定目录中筛选资料', '核对文件版本，定位原文'])
  expect(screen.getByRole('region')).not.toHaveTextContent('/private')
  expect(screen.getByRole('region')).not.toHaveTextContent('竞争假设')
})

it('gives a local turn priority over older chat history without copying a private path or showing another session', () => {
  useResearchChannel.setState({ active: { sessionId: 'chat', enabled: true, busy: true,
    turn: { language: 'zh', request: { type: 'local', question: '比较站点', localOnly: true,
      folders: ['/private/experiment'], papers: [], samples: [], repositories: [], materials: [], innovate: true,
      sync: false, confirmFollow: false, reuse: false } }, progress: { stage: 'reading', runs: [] },
  } })
  const { rerender } = render(<ResearchPlan sessionId="chat" messages={[user, plan, result]} running={false} />)
  const region = screen.getByRole('region')
  expect(region).toHaveTextContent('仅本机')
  expect(region).not.toHaveTextContent(goal.test)
  expect(region).not.toHaveTextContent('/private')
  rerender(<ResearchPlan sessionId="different" messages={[]} running={false} />)
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
  act(() => useResearchChannel.setState({ active: undefined }))
})
