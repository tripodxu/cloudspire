import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureLocaleLoaded } from '@/i18n'
import { openExternalHttpUrl } from '@/lib/docsLinks'
import { useSettingsStore } from '@/stores/settingsStore'
import type { ResearchIndex } from '../../../../../src/shared/researchIndex'
import type { LocalDiscovery } from './localDiscovery'
import { ResearchSources } from './ResearchSources'

vi.mock('@/lib/docsLinks', () => ({ openExternalHttpUrl: vi.fn() }))
const local: LocalDiscovery = {
  papers: { status: 'ok', items: [{ id: 'session-paper', title: '本地降水资料' }], incomplete: true },
  repositories: { status: 'unavailable', items: [], incomplete: true },
}
const index: ResearchIndex = {
  searches: [{ query: 'rainfall', status: 'ok' }, { query: 'uncertainty', status: 'ok' }],
  papers: [
    { source: 'crossref', title: 'Indexed rainfall analysis', year: 2022, doi: '10.1234/rain', matches: [0, 1], abstract: 'An index abstract' },
    { source: 'arxiv', title: 'Sampling intervals', arxiv: '2101.01234v2', matches: [1] },
  ],
  github: { query: 'rainfall', status: 'ok' },
  repositories: [{ name: 'lab/rainfall', language: 'Python', license: 'MIT', description: 'Sampling tools' }],
}

beforeEach(async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'zh' })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useSettingsStore.setState({ locale: 'en' })
})

function openSources() {
  fireEvent.click(screen.getByRole('button', { name: /候选资料/ }))
}

it('keeps an excluded local group distinct from a completed empty lookup', () => {
  render(<ResearchSources local={{
    papers: { status: 'empty', items: [], incomplete: false },
    repositories: { status: 'excluded', items: [], incomplete: false },
  }} />)
  expect(screen.getByRole('status')).toHaveTextContent(/本机文献 0.*关注仓库 —/)
  openSources()
  expect(screen.getByText('本轮未纳入检索')).toBeVisible()
})

it('summarizes four source groups, preserves original titles and never opens a result without a gesture', () => {
  const paper = vi.fn()
  const repository = vi.fn()
  render(<ResearchSources local={local} index={index} onUsePaper={paper} onUseRepository={repository} />)
  const toggle = screen.getByRole('button', { name: /候选资料/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(toggle).toHaveTextContent(/本机文献 1.*关注仓库 —.*公开文献 2.*公开仓库 1/)
  expect(screen.queryByText('本地降水资料')).toBeNull()
  openSources()
  expect(screen.getByText('本地降水资料')).toBeVisible()
  expect(screen.getByText(/检索范围或结果有所截断/)).toBeVisible()
  expect(screen.getByText('Indexed rainfall analysis')).toBeVisible()
  expect(screen.getByText('Crossref · 2022')).toBeVisible()
  expect(screen.getByText('arXiv')).toBeVisible()
  expect(screen.getByRole('heading', { name: '公开仓库 · GitHub' })).toBeVisible()
  expect(screen.getByText('An index abstract')).toBeVisible()
  expect(screen.getByText(/索引摘要和仓库说明仅为线索/)).toBeVisible()
  expect(screen.getByText(/命中检索词.*rainfall.*uncertainty/)).toBeVisible()
  expect(openExternalHttpUrl).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /10\.1234\/rain/ }))
  fireEvent.click(screen.getByRole('button', { name: /2101\.01234v2/ }))
  fireEvent.click(screen.getByRole('button', { name: 'lab/rainfall' }))
  expect(vi.mocked(openExternalHttpUrl).mock.calls).toEqual([
    ['https://doi.org/10.1234/rain'], ['https://arxiv.org/abs/2101.01234v2'], ['https://github.com/lab/rainfall'],
  ])
  expect(paper).not.toHaveBeenCalled()
  expect(repository).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button', { name: '使用文献' })[0]!)
  fireEvent.click(screen.getByRole('button', { name: '使用仓库' }))
  expect(paper).toHaveBeenCalledExactlyOnceWith(index.papers[0])
  expect(repository).toHaveBeenCalledExactlyOnceWith(index.repositories[0])
  openSources()
  expect(screen.queryByText('An index abstract')).toBeNull()
})

it('labels one-hop leads by the seed DOI and direction, without inflating keyword matches', () => {
  const seed = index.papers[0]!
  const withTrail: ResearchIndex = { ...index,
    papers: [seed,
      { source: 'semanticscholar', title: 'Earlier rain gauges', doi: '10.1234/before', matches: [], direction: 'reference' },
      { source: 'semanticscholar', title: 'Recent rain gauges', doi: '10.1234/after', matches: [], direction: 'citation' },
    ], trail: { seed: seed.doi!, status: 'ok' },
  }
  const apply = vi.fn()
  const { rerender } = render(<ResearchSources index={withTrail} onUsePaper={apply} initiallyOpen />)
  expect(screen.getByText('起点论文引用了这篇文献')).toBeVisible()
  expect(screen.getByText('这篇文献引用了起点论文')).toBeVisible()
  expect(screen.getByText(/引文追踪 · 10\.1234\/rain/)).toBeVisible()
  expect(screen.getAllByText(/命中检索词/)).toHaveLength(1)
  const actions = screen.getAllByRole('button', { name: '使用文献' })
  expect(actions[1]).toHaveAccessibleDescription('Earlier rain gauges')
  fireEvent.click(actions[1]!)
  expect(apply).toHaveBeenCalledWith(withTrail.papers[1])
  expect(openExternalHttpUrl).not.toHaveBeenCalled()
  rerender(<ResearchSources index={{ ...index, papers: [seed], trail: {
    seed: seed.doi!, status: 'rate', retryAt: 1_850_000_000_000,
  } }} initiallyOpen />)
  expect(screen.getByText(/索引服务已限流/)).toBeVisible()
  expect(screen.getByText(/后重试/)).toBeVisible()
  expect(screen.getByText('Indexed rainfall analysis')).toBeVisible()
  expect(screen.queryByText('Earlier rain gauges')).toBeNull()
})

it('distinguishes pending, rate-limited, restricted and empty results without implying a successful search', () => {
  const { rerender } = render(<ResearchSources pending />)
  expect(screen.getByText(/检索中/)).toBeVisible()
  rerender(<ResearchSources index={{
    searches: [{ query: 'climate', status: 'rate', retryAt: 1_850_000_000_000 }, { status: 'restricted' }],
    github: { status: 'empty', query: 'weather' }, papers: [], repositories: [],
  }} />)
  openSources()
  expect(screen.getByText(/索引服务已限流/)).toBeVisible()
  expect(screen.getByText(/后重试/)).toBeVisible()
  expect(screen.getByText(/当前授权范围不允许公开检索/)).toBeVisible()
  expect(screen.getByText(/未找到匹配候选/)).toBeVisible()
  expect(screen.queryByText('使用文献')).toBeNull()
  expect(openExternalHttpUrl).not.toHaveBeenCalled()
})

it('ignores a malformed public packet instead of creating arbitrary links and leaves the local matches available', () => {
  render(<ResearchSources local={local} index={{ ...index, repositories: [{ name: 'https://example.invalid/path' }] }} />)
  openSources()
  expect(screen.getByText('本地降水资料')).toBeVisible()
  expect(screen.queryByText(/example.invalid|10\.1234/)).toBeNull()
})
