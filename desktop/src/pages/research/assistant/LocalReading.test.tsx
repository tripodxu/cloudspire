import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { OriginalPassages } from './LocalReading'
import type { PaperPassage, PaperReading } from './paperReading'

beforeEach(() => { useSettingsStore.setState({ locale: 'en' }) })
afterEach(cleanup)

function passage(text: string, section: string, page: number, ocr = false): PaperPassage {
  return { text, section, page, paragraph: 2, ocr }
}

const reading: PaperReading = {
  incomplete: true,
  papers: [
    { title: 'Methods paper', items: [
      passage('An overview of the observations.', 'abstract', 1),
      passage('The metric SENSOR_4 improved.', 'methods', 3),
    ] },
    { title: 'Second paper', items: [
      passage('A verti-\ncal  gradient was recorded.', 'results', 9, true),
      passage('The threshold was adjusted.', 'discussion', 12),
    ] },
  ],
}

it('reports only the terms actually searched, even when there is no match', () => {
  const empty = { papers: [{ title: 'Source', items: [] }], incomplete: false, queries: ['dry spells', 'storms'] }
  const { rerender } = render(<OriginalPassages reading={empty} />)
  expect(screen.getByText('Searched the selected papers separately for dry spells · storms.')).toBeVisible()
  expect(screen.getByText('No matching passages')).toBeVisible()
  expect(screen.queryByText(/Some passages|Check the surrounding text/)).toBeNull()
  rerender(<OriginalPassages reading={{ ...empty, incomplete: true }} />)
  expect(screen.queryByText('No matching passages')).toBeNull()
  expect(screen.getByText('No verified passage')).toBeVisible()
  expect(screen.getByText(/Some passages/)).toBeVisible()
})

it('marks the exact local query while preserving the original line break and source', () => {
  const { container } = render(<OriginalPassages reading={{ ...reading, queries: ['vertical gradient'] }} />)
  const mark = container.querySelector('mark')
  expect(mark?.textContent).toBe('verti-\ncal  gradient')
  expect(mark?.closest('figure')).toHaveTextContent('Page 9 · ¶ 2')
  expect(mark?.closest('blockquote')?.textContent).toBe(reading.papers[1]!.items[0]!.text)
})

it('surfaces exact terms across papers, preserving source text, anchors and access to every other passage', () => {
  const question = 'Does SENSOR_4 capture the “vertical gradient” at private-site-23?'
  const { container } = render(<OriginalPassages reading={reading} question={question} />)
  const quotes = container.querySelectorAll('blockquote')
  expect(quotes).toHaveLength(4)
  expect(quotes[0]!.textContent).toBe(reading.papers[1]!.items[0]!.text)
  expect(quotes[0]!.querySelector('mark')?.textContent).toBe('verti-\ncal  gradient')
  const figure = quotes[0]!.closest('figure')
  expect(figure).toHaveTextContent('Second paper')
  expect(figure).toHaveTextContent('Results')
  expect(figure).toHaveTextContent('Page 9 · ¶ 2')
  expect(figure).toHaveTextContent(/OCR · check original/)
  expect(quotes[1]!.querySelector('mark')).toHaveTextContent('SENSOR_4')
  expect(quotes[1]!.closest('figure')).toHaveTextContent('Methods paper')
  expect(screen.getByText(/Some passages/)).toBeVisible()
  expect(container).not.toHaveTextContent('private-site-23')
  expect(quotes[2]).not.toBeVisible()
  fireEvent.click(container.querySelector('summary')!)
  expect(quotes[2]).toBeVisible()
  expect(quotes[3]).toBeVisible()
  fireEvent.click(container.querySelector('summary')!)
  expect(quotes[2]).not.toBeVisible()
})

it('updates matches per question and keeps every passage visible when no specific term matches', () => {
  const { container, rerender } = render(<OriginalPassages reading={reading} question="SENSOR_4" />)
  expect(container.querySelector('mark')).toHaveTextContent('SENSOR_4')
  rerender(<OriginalPassages reading={reading} question="Explain the “emissivity” in these observations" />)
  expect(container.querySelector('mark, details')).toBeNull()
  expect(screen.getByText(/No matching terms/i)).toBeVisible()
  for (const quote of container.querySelectorAll('blockquote')) expect(quote).toBeVisible()
  for (const question of [undefined, 'Why do the observations disagree with the paper?',
    'WHY DO THE PAPERS DIFFER?', '结合论文和观测，能否解释这些结果？']) {
    rerender(<OriginalPassages reading={reading} question={question} />)
    expect(container.querySelector('mark, details')).toBeNull()
    expect(screen.queryByText(/No matching terms/i)).toBeNull()
    expect(screen.getByText('An overview of the observations.')).toBeVisible()
  }
})

it.each([
  ['Compare RH with 17', 'THRESHOLD and RH2 precede RH.', 'RH'],
  ['检查列名 temp_air', 'Only temp_air is retained.', 'temp_air'],
  ['检查 rh 列', 'The field rh is corrected.', 'rh'],
  ['What affects pH?', 'The pH fluctuated.', 'pH'],
  ['Assess V07', 'V070 and V07.1 precede V07.', 'V07'],
  ['这批观测与论文的湿度是否一致？', '变化与湿度相关。', '湿度'],
  ['How does viscosity change?', 'Viscosity decreased.', 'Viscosity'],
  ['Which “aerosol” observations?', 'Ａｅｒｏｓｏｌ profiles.', 'Ａｅｒｏｓｏｌ'],
])('matches a specific term without rewriting the quote for %s', (question, text, hit) => {
  const source = { incomplete: false, papers: [{ title: 'Source', items: [passage(text, 'body', 4)] }] }
  const { container } = render(<OriginalPassages reading={source} question={question} />)
  expect(container.querySelector('mark')?.textContent).toBe(hit)
  expect(container.querySelector('mark')?.previousSibling?.textContent?.length ?? 0).toBe(text.lastIndexOf(hit))
  expect(container.querySelector('blockquote')?.textContent).toBe(text)
  expect(container.querySelector('details')).toBeNull()
})

it('does not match identifier prefixes, numeric values alone, or a paper title', () => {
  const source = { incomplete: false, papers: [{ title: 'RH', items: [passage('RH2, RH_A and 17.', 'body', 2)] }] }
  const { container } = render(<OriginalPassages reading={source} question="Compare RH to 17" />)
  expect(container.querySelector('mark')).toBeNull()
  expect(screen.getByText('RH2, RH_A and 17.')).toBeVisible()
  expect(screen.getByText(/No matching terms/i)).toBeVisible()
})
