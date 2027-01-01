import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureLocaleLoaded, translate } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { PaperFigureItem, PaperFigureSpan } from './paperFigureEvidence'
import { PaperFigures } from './PaperFigures'

beforeEach(() => { useSettingsStore.setState({ locale: 'en' }) })
afterEach(cleanup)

function span(sourceId: string, revision: string, unitId: string, quote: string, page = 4): PaperFigureSpan {
  return {
    quote, page,
    ref: {
      scopeId: 'scope', kind: 'paper', version: 1, sourceId, revision, unitId,
      start: 0, end: quote.length, digest: Array.from(unitId, c => c.charCodeAt(0).toString(16)).join('').padEnd(64, '0'),
    },
  }
}

function row(sourceId: string, revision: string, index: number, value: string): PaperFigureItem {
  const source = (id: string, text: string) => span(sourceId, revision, id, text)
  return {
    title: 'Station analysis', kind: 'table', number: '2', evidence: 'printed-row',
    label: source('caption', 'Table 2'), caption: source('caption', 'Table 2. Annual'),
    continuations: [source('line2', 'mean changes.')], mentions: [],
    columns: [
      { heading: source('h1', 'Area'), value: source('area' + index, 'Site ' + index) },
      { heading: source('h2', 'Bias (K)'), value: source('bias' + index, value), unit: source('h2', 'K') },
    ],
  }
}

it('combines rows from one printed table and keeps same-title papers and revisions separate', () => {
  const onOpen = vi.fn()
  const first = row('alpha', 'v1', 1, '−0.12')
  const second = row('alpha', 'v1', 2, '0.18')
  const items = [first, row('beta', 'v1', 1, '1.02'), second, row('alpha', 'v2', 1, '−0.33')]
  render(<PaperFigures result={{ items, files: 3, checked: 3, incomplete: false }} onOpen={onOpen} />)
  const tables = screen.getAllByRole('table')
  expect(tables).toHaveLength(3)
  const grid = within(tables[0]!)
  expect(grid.getAllByRole('row')).toHaveLength(3)
  expect(grid.getByText('−0.12')).toBeVisible()
  expect(tables[0]).not.toHaveTextContent('1.02')
  expect(tables[0]).not.toHaveTextContent('−0.33')
  expect(screen.getAllByText('mean changes.')).toHaveLength(3)
  fireEvent.click(grid.getByRole('button', { name: /Bias \(K\)/ }))
  fireEvent.click(grid.getByRole('button', { name: /0\.18/ }))
  fireEvent.click(within(tables[2]!).getByRole('button', { name: /−0\.33/ }))
  expect(onOpen.mock.calls).toEqual([
    [first.columns![1]!.heading.ref], [second.columns![1]!.value.ref], [items[3]!.columns![1]!.value.ref],
  ])
})

it('separates a panel description from a mention and sends each link to its own original', () => {
  const ref = (unit: string, quote: string, page = 4) => span('alpha', 'v1', unit, quote, page)
  const shared = 'Figure 3. (a) Coast (b) Offshore wind'
  const panelText = ref('full', '(b) Offshore wind')
  panelText.ref.start = shared.indexOf('(b)')
  panelText.ref.end = shared.length
  const item: PaperFigureItem = {
    title: 'Wind observations', kind: 'figure', number: '3', panel: 'b', evidence: 'review',
    label: ref('label', 'Figure 3'), caption: ref('full', shared),
    panelText, mentions: [ref('mention', 'See Figure 3b.', 12)],
  }
  const onOpen = vi.fn()
  render(<PaperFigures result={{ items: [item], files: 2, checked: 1, incomplete: true }} onOpen={onOpen} />)
  expect(screen.getByText('Wind observations')).toBeVisible()
  expect(screen.getByText('(b) Offshore wind').closest('mark')).toBeVisible()
  expect(screen.getByText('(b) Offshore wind').closest('blockquote')).toHaveTextContent(shared)
  expect(screen.getByText('Needs review')).toBeVisible()
  expect(screen.getByText(/images and raw data/i)).toBeVisible()
  expect(screen.getByText(/1 of 2/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /Page 4/ }))
  fireEvent.click(screen.getByText('See Figure 3b.').closest('details')!.querySelector('summary')!)
  fireEvent.click(screen.getByRole('button', { name: /Page 12/ }))
  expect(onOpen.mock.calls).toEqual([[item.caption.ref], [item.mentions[0]!.ref]])
})

it('keeps conflicting table and prose values attached to the right original and uses the question language', async () => {
  await ensureLocaleLoaded('zh')
  const onOpen = vi.fn()
  const table = row('alpha', 'v1', 1, '−0.24')
  const other = row('beta', 'v1', 1, '0.35')
  const revision = row('alpha', 'v2', 1, '−0.24')
  const comparison = {
    condition: span('alpha', 'v1', 'condition', 'Site 1', 7),
    value: span('alpha', 'v1', 'text', '−0.28', 7),
  }
  table.textComparison = comparison
  revision.textComparison = comparison
  const result = { items: [other, table, revision], files: 3, checked: 3, incomplete: false }
  render(<PaperFigures result={result} onOpen={onOpen} t={(key, params) => translate('zh', key, params)} />)
  const tables = screen.getAllByRole('table')
  expect(screen.getByText(/图表核对/)).toBeVisible()
  expect(within(tables[1]!).getByRole('button', { name: '−0.24' })).toHaveAttribute('title', '核对原页')
  const note = screen.getByRole('note', { name: '表格与正文数值不同' })
  expect(note.closest('figure')).toContainElement(tables[1]!)
  expect(note).toHaveTextContent('先核对样本、分母和舍入方式，请保留两处原文。')
  expect(note).not.toHaveTextContent('0.35')
  fireEvent.click(within(note).getByRole('button', { name: /条件.*Site 1.*第 7 页/ }))
  fireEvent.click(within(note).getByRole('button', { name: /表格.*−0\.24.*第 4 页/ }))
  fireEvent.click(within(note).getByRole('button', { name: /正文.*−0\.28.*第 7 页/ }))
  expect(onOpen.mock.calls).toEqual([[comparison.condition.ref], [table.columns![1]!.value.ref], [comparison.value.ref]])
})

it('does not treat a partial reading as proof that a requested figure is absent', () => {
  const none = { items: [], files: 2, checked: 2, incomplete: false }
  const { rerender } = render(<PaperFigures result={none} onOpen={vi.fn()} />)
  expect(screen.getByText('No matching figure or table.')).toBeVisible()
  rerender(<PaperFigures result={{ ...none, incomplete: true }} onOpen={vi.fn()} />)
  expect(screen.queryByText('No matching figure or table.')).toBeNull()
  expect(screen.getByText(/coverage is incomplete/i)).toBeVisible()
  expect(screen.queryByRole('button')).toBeNull()
})

it('keeps nearby printed lines collapsed and unpaired, opening each fragment in its own paper', async () => {
  await ensureLocaleLoaded('zh')
  const onOpen = vi.fn()
  function example(id: string, quote: string): PaperFigureItem {
    const piece = (unit: string, text: string, x: number, y: number) => ({
      ...span(id, 'v1', unit, text), method: 'text' as const, pageWidth: 300, pageHeight: 400,
      bounds: { x, y, width: 50, height: 10 },
    })
    return {
      ...row(id, 'v1', 1, '1.2'), evidence: 'review', reason: 'uncertain-layout', columns: undefined,
      continuations: undefined, reviewLines: [
        [piece('part1', quote, 10, 40)],
        [piece('part2', 'Min', 10, 60), piece('part3', 'Max', 100, 60)],
      ],
    }
  }
  const long = 'x'.repeat(160)
  const first = example('alpha', long)
  const other = example('beta', 'Different observation period')
  render(<PaperFigures result={{ items: [first, other], files: 2, checked: 2, incomplete: true }}
    onOpen={onOpen} t={(key, params) => translate('zh', key, params)} />)
  const summaries = screen.getAllByText(/表号附近的原文节选/)
  expect(summaries).toHaveLength(2)
  const details = summaries[0]!.closest('details')!
  expect(details.open).toBe(false)
  fireEvent.click(summaries[0]!)
  expect(details.open).toBe(true)
  expect(summaries[1]!.closest('details')!.open).toBe(false)
  expect(details).toHaveTextContent(/未确认.*列.*不能据此读数/)
  expect(details).not.toHaveTextContent('Different observation period')
  expect(screen.queryByRole('table')).toBeNull()
  const buttons = within(details).getAllByRole('button')
  expect(buttons.map(button => button.textContent)).toEqual([long, 'Min', 'Max'])
  expect(buttons[0]!.closest('li')).not.toBe(buttons[1]!.closest('li'))
  expect(buttons[1]!.closest('li')).toBe(buttons[2]!.closest('li'))
  for (const button of buttons) {
    expect(button).toHaveAttribute('title', '核对原页')
    expect(button).toHaveAttribute('type', 'button')
    button.focus()
    expect(button).toHaveFocus()
    fireEvent.click(button)
  }
  fireEvent.click(summaries[1]!)
  fireEvent.click(within(summaries[1]!.closest('details')!).getByRole('button', { name: /Max/ }))
  expect(onOpen.mock.calls).toEqual([...first.reviewLines!.flat().map(s => [s.ref]), [other.reviewLines![1]![1]!.ref]])
})
