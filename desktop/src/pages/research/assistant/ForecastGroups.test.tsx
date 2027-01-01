import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureLocaleLoaded, t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { FolderReviewResult } from './FolderReviewResult'
import { compareForecastFiles } from './forecastFiles'
import { inspectLocalTable } from './localTable'
import { folderCheckScope, planResearch, requestsFolderRows } from './intent'
import { tableReportContent } from './tableReportContent'
import { TripleCheck } from './TripleCheck'

const sample = [
  'event_id,time,obs,candidate,baseline',
  'private-event,a,0,0,2',
  'another-event,b,0,3,0',
  'private-event,c,0,0,2',
  'private-event,d,0,0,2',
].join('\n')
const ask = '以 obs 为参考，比较 baseline 和 candidate 的 MAE'
const grouped = ask + '，按天气过程整组留出'
const compare = (data: string, question = grouped) => inspectLocalTable(data, question)

beforeEach(async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'zh' })
})
afterEach(cleanup)

describe('grouped loss comparisons', () => {
  it.each([
    grouped, '按事件分组，' + ask, 'group by event, compare MAE of candidate and baseline against obs', ask,
  ])('surfaces a reversal hidden by every row-wise check for %s', question => {
    expect(requestsFolderRows(question)).toBe(true)
    expect(planResearch({ enabled: false, text: question, workDir: '/project', reuse: false,
      attachments: [{ path: '/private/observations.csv' }] })).toMatchObject({ type: 'local', localOnly: true })
    const table = compare(sample, question)
    expect(table.triple?.review.absolute?.leaveOneOut).toEqual({ positive: 4, negative: 0, zero: 0 })
    expect(table.triple?.groups).toMatchObject({ status: 'reviewed', kind: 'event', mae: { change: 1 } })
  })

  it('uses literal site IDs across times and never invents an event interval from overlapping stations', () => {
    const data = sample.replace('event_id', 'station_id').replace('a,0', 'b2,0')
    const result = compare(data, '按站点分组，' + ask)
    expect(result.triple?.groups).toMatchObject({ valid: 2, kind: 'station', interval: { status: 'spatial' } })
  })

  it('maps the original row numbers to the regional review after selecting stations', async () => {
    const header = 'station,region_id,temp,unit,level,statistic,valid_time'
    const obs = ',K,2 m,instant,2026-06-21T12:00Z'
    const extra = ',init_time,available_at,decision_time'
    const timing = ',2026-06-21T01:00Z,2026-06-21T02:00Z,2026-06-21T03:00Z'
    const forecast = compareForecastFiles(['obs', 'candidate', 'baseline'].map((name, role) => ({
      name: name + '.csv', digest: 'source-' + name,
      text: [header + (role ? extra : ''), ...['007,north', '001,west', '004,east'].map(line =>
        line + ',' + (280 + role) + obs + (role ? timing : ''))].join('\n'),
    })), ['004', '001'])
    render(<FolderReviewResult review={{ forecast, incomplete: false }} question="按区域分组，比较两套气温预报，站号 004 和 001" />)
    expect(screen.getByText(/所选观测/)).toHaveTextContent('2/3')
    const title = screen.getByText(/整组留出/)
    expect(title).toHaveTextContent('区域')
    fireEvent.click(title)
    const details = title.closest('details')!
    const grid = await within(details).findByRole('table', { name: 'MAE' })
    expect(within(grid).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['2', '3'])
    expect(details).toHaveTextContent('空间敏感性')
    expect(details).not.toHaveTextContent('east')
  })

  it('accepts standalone region grouping but never widens a geographic filter', () => {
    const task = '比较两套风速预报'
    expect(folderCheckScope('按区域分组，' + task)).toEqual({ forecast: true, citations: false })
    expect(folderCheckScope('按区域 A，' + task)).toBeUndefined()
    expect(folderCheckScope('按区域分组后筛选，' + task)).toBeUndefined()
  })

  it('requires one unambiguous group field, a genuine triple, and preserves filters', () => {
    for (const question of [
      ask + '，按站点分组', grouped + '，按区域分组', '不要' + grouped, '按天气过程分组，比较 obs 和 candidate 的 MAE',
      '只比较夏季，' + grouped, grouped + '，只保留前两行', grouped.replace('MAE', '偏差'),
    ]) {
      const table = compare(sample, question)
      expect(table.triple).toBeUndefined()
      expect(table.pair).toBeUndefined()
    }
    const conflict = sample.split('\n').map((line, i) => line + (i ? ',other' : ',storm_id')).join('\n')
    expect(compare(conflict).triple).toBeUndefined()
    expect(compare(sample.replace('event_id', 'event_flag')).triple).toBeUndefined()
  })

  it('distinguishes explicit header names from grouping dimensions and excludes flags', () => {
    const conflict = sample.split('\n').map((line, i) => line + (i ? ',other' : ',storm_id')).join('\n')
    expect(compare(conflict, '按 event_id 分组，' + ask).triple?.groups).toMatchObject({ valid: 2 })
    expect(compare(conflict, 'group by storm_id, ' + ask).triple?.groups).toMatchObject({ valid: 1 })
    expect(compare(sample, '按 storm_id 分组，' + ask).triple).toBeUndefined()
    for (const flag of ['event', '事件', 'event_flag']) {
      expect(compare(sample.replace('event_id', flag), ask).triple?.groups).toBeUndefined()
    }
  })

  it('keeps the verified full comparison visible when grouping is not possible', () => {
    const data = compare(sample.replace('private-event', 'NA'))
    expect(data.triple?.groups).toEqual({ status: 'blocked', reason: 'labels' })
    if (!data.triple) throw Error('Expected a valid full comparison')
    render(<TripleCheck triple={data.triple} />)
    expect(screen.getByText(/分组标记缺失/)).toBeVisible()
    expect(screen.queryByText(/整组留出/)).not.toBeInTheDocument()
  })

  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('localizes the report and the expandable table in %s', async locale => {
    await ensureLocaleLoaded(locale)
    useSettingsStore.setState({ locale })
    const data = compare(sample, ask)
    if (!data.triple) throw Error('Expected a grouped comparison')
    const { markdown } = tableReportContent({ ...data, name: 'data.csv' }, 'a'.repeat(64), t)!
    const title = t('research.review.groupHeader', { kind: t('research.review.groupEvent'), valid: 2, listed: 2 })
    expect(markdown).toContain(title)
    expect(markdown).not.toMatch(/research[.]review[.]group|\{(?:valid|listed|delta|kind|checks)\}/u)
    render(<TripleCheck triple={data.triple} />)
    fireEvent.click(screen.getByText(title))
    expect(await screen.findByRole('columnheader', { name: t('research.review.groupRest') })).toBeVisible()
  })

  it('shows changed groups alongside row checks and exports numeric evidence without untrusted group labels', async () => {
    const data = compare(sample)
    if (!data.triple) throw Error('Expected the grouped result')
    const report = tableReportContent({ ...data, name: 'data.csv' }, 'a'.repeat(64), t)
    expect(report?.markdown).not.toMatch(/private-event|another-event|\/private/)
    expect(report?.markdown).toContain('整组留出')
    expect(report?.markdown).toContain('-3')
    expect(report?.finding).toContain('1/2')
    render(<TripleCheck triple={data.triple} />)
    const summary = screen.getByText(/整组留出/)
    expect(summary).toHaveTextContent('2/2')
    fireEvent.click(summary)
    const details = summary.closest('details')!
    const grid = await within(details).findByRole('table', { name: 'MAE' })
    expect(within(grid).getByText('-3')).toBeVisible()
    expect(within(grid).getByText('3/3')).toBeVisible()
    expect(within(details).queryByRole('table', { name: 'MSE' })).not.toBeInTheDocument()
    expect(details).toHaveTextContent('不足 10')
    expect(details).not.toHaveTextContent('private-event')
  })

  it('keeps uncertainty conditional on explicitly labelled, disjoint time blocks', async () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      [i, '2026-02-' + String(i + 1).padStart(2, '0') + 'T00:00Z', 0, i % 2, 1].join(','))
    const data = compare(['time_block,time,obs,candidate,baseline', ...rows].join('\n'),
      '按时间块分组，' + ask + ' 和 RMSE')
    expect(data.triple?.groups).toMatchObject({ kind: 'block', interval: { status: 'paired', draws: 1000 } })
    if (!data.triple) throw Error('Expected the grouped result')
    const report = tableReportContent({ ...data, name: 'data.csv' }, 'b'.repeat(64), t)
    expect(report?.markdown).toContain('1000')
    expect(report?.markdown).toContain('2.5%')
    expect(report?.markdown).toContain('MSE')
    expect(report?.markdown).toContain('独立')
    render(<TripleCheck triple={data.triple} />)
    fireEvent.click(screen.getByText(/整组留出/))
    expect(await screen.findByRole('table', { name: 'MSE' })).toBeVisible()
  })
})
