import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { Metrics, TotalsLine } from '@/components/chat/insights/Metrics'
import { useSettingsStore } from '@/stores/settingsStore'

afterEach(cleanup)
it('reports missing totals once and preserves independent prompt, price and savings counters', () => {
  useSettingsStore.setState({ locale: 'en' })
  const missing = { requests: 1, measured: 0, priced: 0, tokens: null, prompt: null, cacheRead: null, cost: null, saved: null }
  const view = render(<TotalsLine totals={missing} />)
  expect(screen.getByText('0/1 requests measured')).toBeVisible()
  expect(screen.getAllByText(/Not recorded/)).toHaveLength(1)
  expect(screen.queryByText(/Not recorded Tokens/)).toBeNull()
  view.rerender(<TotalsLine totals={{ ...missing, cacheRead: 0, cost: 0.04, priced: 1, saved: 0 }} />)
  expect(screen.getByText('Cache read 0')).toBeVisible()
  expect(screen.getByText(/Estimated cost.*0.04.*1\/1/)).toBeVisible()
  expect(screen.getByText('Tokens saved 0')).toBeVisible()
  expect(screen.queryByText(/Cache hit/)).toBeNull()
  view.rerender(<TotalsLine totals={{ ...missing, prompt: 500 }} />)
  expect(screen.getByText('Input tokens 500')).toBeVisible()
  expect(screen.queryByText(/Cache hit/)).toBeNull()
})

it('keeps the ratio denominator separate from output, exposes pricing and distinguishes missing from inapplicable', () => {
  useSettingsStore.setState({ locale: 'en' })
  const usage = { input: 20, output: 50, read: 60, write: 20, cost: null }
  const view = render(<Metrics usage={usage} source="USD-r1" />)
  expect(screen.getByText('60.0%')).toBeVisible()
  expect(screen.getByText(/60 ÷ prompt tokens 100/)).toBeVisible()
  expect(screen.getByText('Not recorded')).toBeVisible()
  expect(screen.getByText('USD-r1')).not.toBeVisible()
  fireEvent.click(screen.getByText('Pricing source'))
  expect(screen.getByText('USD-r1')).toBeVisible()
  view.rerender(<Metrics usage={{ ...usage, input: null }} />)
  expect(screen.queryByText('Pricing source')).toBeNull()
  expect(screen.queryByText('60.0%')).toBeNull()
  expect(screen.getAllByText('Not recorded')).toHaveLength(2)
  expect(screen.queryByText(/÷ prompt tokens/)).toBeNull()
  view.rerender(<Metrics usage={{ ...usage, input: 0, read: 0, write: 0 }} />)
  expect(screen.getByText('Not applicable')).toBeVisible()
  view.rerender(<TotalsLine totals={{ requests: 2, advisors: 1, measured: 1, priced: 1, cost: 0.1,
    breakdown: { input: 11, output: 50, read: 60, write: 29 },
    cacheRead: 60, prompt: 100, saved: 20, tokens: 150 }} />)
  expect(screen.getByText(/1\/2 requests/)).toBeVisible()
  expect(screen.getByText('Advisor calls included · 1')).toBeVisible()
  fireEvent.click(screen.getByText('Breakdown of fully measured requests'))
  for (const n of [11, 50, 60, 29]) expect(screen.getByText(String(n))).toBeVisible()
  expect(screen.getByText(/60\.0% \(60 \/ 100\)/)).toBeVisible()
})

it('only presents a complete token composition when every counter is known, including an explicit zero', () => {
  useSettingsStore.setState({ locale: 'en' })
  const usage = { input: 10, output: 20, read: 70, write: 0, cost: null }
  const view = render(<Metrics usage={usage} />)
  const ring = screen.getByRole('img', { name: 'Token composition · 100 tokens' })
  expect(ring.querySelectorAll('circle[stroke-dasharray]')).toHaveLength(3)
  view.rerender(<Metrics usage={{ ...usage, write: null }} />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByText('70')).toBeVisible()
})
