import '@testing-library/jest-dom'
import { webcrypto } from 'node:crypto'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureLocaleLoaded } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { clearResearch, startResearch, useResearchChannel } from './channel'
import { planResearch } from './intent'
import ResearchResponse from './ResearchResponse'
import { ResearchPlan } from './ResearchPlan'

const list = vi.fn()
const table = vi.fn()
const preview = vi.fn()
const unbound = vi.fn()
vi.mock('@/lib/desktopHost', () => ({ getDesktopHost: () => ({ files: {
  listResearchResources: list, readResearchResource: preview, readResearchTableResource: table, readResearchFile: unbound,
} }) }))

const id = 'station-review'
const clock = '2024-09-11T00:00Z,2024-09-11T03:00Z,2024-09-11T06:00Z'
const when = '2024-09-11T12:00Z'
function series(rows: string[], model = false) {
  return ['station,temperature,unit,level,statistic,valid_time' + (model ? ',init_time,available_at,decision_time' : ''),
    ...rows.map(row => row + ',K,2 m,instant,' + when + (model ? ',' + clock : ''))].join('\n')
}
const texts = {
  'obs.csv': series(['006,280', '009,282', '012,283']),
  'baseline.csv': series(['009,283', '006,282', '012,284'], true),
  'candidate.csv': series(['012,286', '006,280', '009,282'], true),
  'references.json': JSON.stringify({ title: 'Boundary layer', doi: '10.5555/first', file: 'paper.md' }),
  'paper.md': '# A different article\nDOI: 10.5555/second\n## Methods\nMeasured temperatures.',
} as const
const resources = Object.entries(texts).map(([name, data], i) => ({
  name, kind: name.endsWith('.csv') ? 'table' : 'note', size: data.length, version: String(i + 1).repeat(64),
}))
function listing(check = true, truncated = false) {
  const items = resources.filter(item => check || item.kind === 'table')
  return { resources: items, coverage: { directories: 1, scanned: 5, candidates: items.length, skipped: 0, truncated } }
}
const read = (_root: string, name: keyof typeof texts, version: string) => ({ version, text: texts[name], truncated: false })
const active = () => useResearchChannel.getState().active
async function submit(citations = true, quantity = '气温', folder = './temperatures') {
  const request = planResearch({ enabled: true, attachments: [], reuse: false, workDir: '/project',
    text: '请比较两套' + quantity + '预报在共同站点上的误差' + (citations ? '，核对文献索引与原文' : '') + '。\n' + folder })
  if (request?.type !== 'local') throw Error('Local route expected')
  expect(startResearch(id, { request, language: 'zh' })).toBe(true)
  await waitFor(() => expect(active()?.busy).toBe(false), { timeout: 6000 })
  return active()?.progress
}
beforeEach(async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'zh' })
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Local only') }))
  list.mockImplementation(async (_dir, scope) => listing(scope === 'citations'))
  table.mockImplementation(async (...args: Parameters<typeof read>) => read(...args))
  preview.mockImplementation(async (...args: Parameters<typeof read>) => read(...args))
})
afterEach(() => {
  cleanup()
  clearResearch(id)
  expect(unbound).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('shows the three originals and a conflicting bibliography without losing the numerical result', async () => {
  const result = await submit()
  expect(result?.folderReview).toMatchObject({
    citations: [{ status: 'conflict' }], forecast: { status: 'scored', sources: {
      estimate: { rows: [2, 3, 1] }, baseline: { rows: [2, 1, 3] },
    }, triple: { statistics: { rows: 3, mseSkill: -0.5 } } },
  })
  useSettingsStore.setState({ locale: 'en' })
  render(<><ResearchPlan sessionId={id} messages={[]} running={false} /><ResearchResponse sessionId={id} /></>)
  const plan = screen.getByTestId('research-plan')
  expect(plan).toHaveTextContent('核对文献索引')
  expect(plan).toHaveTextContent('共同样本')
  const panel = screen.getByTestId('research-assistant-response')
  for (const label of ['本机复核', 'MAE', 'RMSE', 'candidate.csv', '2, 3, 1', '10.5555/first', '10.5555/second', '不一致']) {
    expect(panel).toHaveTextContent(label)
  }
  const summary = screen.getByText(/去掉 006/)
  fireEvent.click(summary)
  const example = summary.closest('details')!
  expect(within(example).getByRole('columnheader', { name: '平均绝对误差（MAE，K）' })).toHaveTextContent('MAE')
  expect(within(example).getByRole('columnheader', { name: '均方根误差（RMSE，K）' })).toHaveTextContent('RMSE')
  expect(example).toHaveTextContent('obs.csv · 1')
  expect(example).toHaveTextContent('candidate.csv · 2')
  expect(example).toHaveTextContent('baseline.csv · 2')
  expect(example).toHaveTextContent('1.5')
  expect(panel).not.toHaveTextContent('/project/')
  expect(panel).not.toHaveTextContent(resources[0]!.version)
})

it.each(['风速', '10 米气温', '降水', '850 hPa 气温', '强降水', '阵风', '雷达反射率', '相对湿度', 'sea ice ',
  '热浪期间的气温', '2 米最高气温'])('does not silently substitute a different measurement for %s', async quantity => {
  expect((await submit(false, quantity))?.folderReview?.forecast).toEqual({ status: 'blocked', reason: 'support' })
})

it.each(['24 小时时效的气温', '6小时预报时效的气温', '时效 18 h 的气温', '24-hour temperature ',
  '气温提前期一天的', '2 m 气温（时效 +18h）', '12 小时平均气温', '6 和 12 小时时效的气温'])(
  'withholds an unsupported sample window or lead for %s', async quantity => {
    expect((await submit(false, quantity))?.folderReview?.forecast).toMatchObject({ status: 'blocked' })
  })

it.each(['2 米气温', '12 小时时效的气温', 'temperature at 12-hour lead ', '时效 +12h 的气温'])(
  'accepts explicitly supported levels and leads for %s', async quantity => {
    expect((await submit(false, quantity))?.folderReview?.forecast).toMatchObject({ status: 'scored' })
  })

it('an event qualifier restricts even correctly named measurements and leaves independent citations intact', async () => {
  table.mockImplementation(async (...args: Parameters<typeof read>) => {
    const bound = read(...args)
    return { ...bound, text: bound.text.replaceAll('temperature', 'precipitation_rate').replaceAll(',K,', ',mm/h,') }
  })
  expect((await submit(true, '强降水'))?.folderReview).toMatchObject({
    forecast: { status: 'blocked' }, citations: [{ status: 'conflict' }],
  })
})

it('revalidates the requested date and station scope when the three file versions have not changed', async () => {
  expect((await submit(true, '2024年9月11日的气温'))?.folderReview?.forecast).toMatchObject({ status: 'scored' })
  expect((await submit(true, '2024年10月的气温'))?.folderReview).toMatchObject({
    forecast: { status: 'blocked', reason: 'timing' }, citations: [{ status: 'conflict' }],
  })
  expect(table).toHaveBeenCalledTimes(3)
  const screenView = render(<ResearchResponse sessionId={id} />)
  expect(screenView.container).toHaveTextContent('检验时段')
  expect(screenView.container).not.toHaveTextContent('RMSE')
  screenView.unmount()
  expect((await submit(true, '2024-09-11T12:00Z 的气温'))?.folderReview?.forecast).toMatchObject({ status: 'scored' })
  const reads = table.mock.calls.length
  expect((await submit(true, '站点 XY01 的气温'))?.folderReview?.forecast).toEqual({ status: 'blocked', reason: 'support' })
  expect(table).toHaveBeenCalledTimes(reads)
  expect(preview).toHaveBeenCalledTimes(2)
})

it('recomputes a different station selection while reusing identical scope and independent citations', async () => {
  expect((await submit())?.folderReview?.forecast).toMatchObject({ status: 'scored', triple: { statistics: { rows: 3 } } })
  expect((await submit(true, '站号 012、006 的气温'))?.folderReview).toMatchObject({
    forecast: { status: 'scored', selection: { stations: ['006', '012'], total: 3 },
      sources: { reference: { rows: [1, 3] }, estimate: { rows: [2, 1] }, baseline: { rows: [2, 3] } },
      triple: { statistics: { rows: 2, paired: { mae: 1.5 } } } },
    citations: [{ status: 'conflict' }],
  })
  expect(table).toHaveBeenCalledTimes(6)
  expect((await submit(true, '站点 006 和 012 的气温'))?.folderReview?.forecast).toMatchObject({
    status: 'scored', selection: { stations: ['006', '012'] },
  })
  expect(table).toHaveBeenCalledTimes(6)
  expect((await submit(true, '站点 009 的气温'))?.folderReview?.forecast).toMatchObject({
    status: 'scored', selection: { stations: ['009'] }, triple: { statistics: { rows: 1, paired: { mae: 0 } } },
  })
  expect((await submit())?.folderReview?.forecast).toMatchObject({ status: 'scored', triple: { statistics: { rows: 3 } } })
  expect(table).toHaveBeenCalledTimes(12)
  expect(preview).toHaveBeenCalledTimes(2)
})

it('replaces the previous calculation but keeps independently revalidated citations across explicit checks', async () => {
  const old = (await submit())?.folderReview
  expect(old?.forecast).toMatchObject({ status: 'scored', triple: { statistics: { mseSkill: -0.5 } } })
  const updated = resources.map(row => row.name === 'obs.csv' ? { ...row, version: 'a'.repeat(64) } : row)
  list.mockResolvedValue({ ...listing(), resources: updated })
  table.mockImplementation(async (...args: Parameters<typeof read>) => {
    const item = read(...args)
    return item.version === 'a'.repeat(64) ? { ...item, text: item.text.replace('012,283', '012,286') } : item
  })
  const fresh = (await submit())?.folderReview
  expect(fresh).toMatchObject({ forecast: { status: 'scored', triple: { statistics: { mseSkill: 1 } } },
    citations: [{ status: 'conflict' }] })
  expect(list).toHaveBeenCalledTimes(4)
  expect(table).toHaveBeenCalledTimes(6)
  expect(preview).toHaveBeenCalledTimes(2)
  render(<ResearchResponse sessionId={id} />)
  expect(screen.getByTestId('research-assistant-response')).toHaveTextContent('已撤回旧评分')
})

it('rechecks the bibliography alone, applies new constraints, then forgets both groups on close', async () => {
  await submit()
  const updated = resources.map(row => row.name === 'paper.md' ? { ...row, version: 'd'.repeat(64) } : row)
  list.mockResolvedValue({ ...listing(), resources: updated })
  preview.mockImplementation(async (...args: Parameters<typeof read>) => {
    const item = read(...args)
    return item.version === 'd'.repeat(64) ? { ...item, text: '# Boundary layer\nDOI: 10.5555/first\n## Results\nUpdated.' } : item
  })
  expect((await submit())?.folderReview).toMatchObject({ citations: [{ status: 'match' }], forecast: { status: 'scored' } })
  expect(table).toHaveBeenCalledTimes(3)
  expect(preview).toHaveBeenCalledTimes(4)
  const revised = (await submit(true, '24 小时时效的气温'))?.folderReview
  expect(revised?.forecast).toMatchObject({ status: 'blocked', reason: 'timing' })
  expect(preview).toHaveBeenCalledTimes(4)
  clearResearch(id)
  table.mockClear()
  await submit()
  expect(table).toHaveBeenCalledTimes(3)
  expect(preview).toHaveBeenCalledTimes(6)
})

it('does not keep scores from an incomplete or expanded directory, including a dataset added during the final check', async () => {
  await submit()
  const expanded = [...resources, { name: 'more.nc', kind: 'dataset', version: 'c'.repeat(64), size: 8 }]
  list.mockResolvedValueOnce(listing()).mockResolvedValueOnce({ resources: expanded,
    coverage: { ...listing().coverage, scanned: 6, candidates: 6 } })
  expect((await submit())?.folderReview).toMatchObject({
    forecast: { status: 'blocked', reason: 'changed' }, citations: [{ status: 'conflict' }],
  })
  list.mockResolvedValue(listing(true, true))
  expect((await submit())?.folderReview).toMatchObject({ incomplete: true, forecast: { status: 'blocked' } })
  list.mockResolvedValue(listing())
  await submit()
  expect(table).toHaveBeenCalledTimes(6)
})

it('does not use an earlier score when the same versions appear under another explicit directory', async () => {
  await submit()
  await submit(true, '气温', './another')
  expect(table).toHaveBeenCalledTimes(6)
  expect(preview).toHaveBeenCalledTimes(4)
})

it('keeps the score when only the version of the bibliography changed', async () => {
  list.mockResolvedValueOnce(listing()).mockResolvedValue({
    ...listing(), resources: resources.map(r => r.name === 'paper.md' ? { ...r, version: 'f'.repeat(64) } : r),
  })
  expect((await submit())?.folderReview).toMatchObject({
    forecast: { status: 'scored' }, citations: [], citationsChanged: true,
  })
})

it('never opens notes during a forecast-only check or reuses a stale table', async () => {
  table.mockResolvedValueOnce({ ...read('', 'obs.csv', 'e'.repeat(64)) })
  const result = await submit(false)
  expect(result?.folderReview?.forecast).toEqual({ status: 'blocked', reason: 'changed' })
  expect(preview).not.toHaveBeenCalled()
  expect(list).toHaveBeenCalledWith('/project/temperatures', 'data')
})

it('withholds only the superseded comparison on final readback', async () => {
  list.mockResolvedValueOnce(listing()).mockResolvedValue({
    ...listing(), resources: resources.map((r, i) => i ? r : { ...r, version: 'f'.repeat(64) }),
  })
  expect((await submit())?.folderReview).toMatchObject({
    forecast: { status: 'blocked', reason: 'changed' }, citations: [{ status: 'conflict' }],
  })
})

it('does not compute a selectively truncated sample or fall back to an unrestricted read', async () => {
  list.mockResolvedValue(listing(false, true))
  expect((await submit(false))?.folderReview?.forecast).toMatchObject({ status: 'blocked' })
  expect(table).not.toHaveBeenCalled()
})
