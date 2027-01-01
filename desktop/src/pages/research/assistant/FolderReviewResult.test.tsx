import '@testing-library/jest-dom'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ensureLocaleLoaded } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { compareForecastFiles } from './forecastFiles'
import { FolderReviewResult } from './FolderReviewResult'

afterEach(cleanup)

function compared() {
  const header = 'station,temp,unit,level,statistic,valid_time'
  const values = ',K,2 m,instant,2026-06-21T12:00Z'
  const forecast = ',init_time,available_at,decision_time'
  const timing = ',2026-06-21T01:00Z,2026-06-21T02:00Z,2026-06-21T03:00Z'
  const result = compareForecastFiles(['obs', 'candidate', 'baseline'].map((name, role) => ({
    name: name + '.csv', digest: 'source-' + name,
    text: [header + (role ? forecast : ''), ...['007', '001'].map(id =>
      id + ',' + (280 + role) + values + (role ? timing : ''))].join('\n'),
  })))
  if (result.status !== 'scored') throw Error('Expected a complete comparison')
  return result
}

it('keeps selected station IDs in source order and distinguishes source rows from the selected sample', async () => {
  await ensureLocaleLoaded('zh')
  useSettingsStore.setState({ locale: 'en' })
  const complete = compared()
  const selected = { ...complete, selection: { stations: ['007', '001'], total: 5 } }
  const { rerender } = render(<FolderReviewResult question="比较指定站点的误差" review={{ forecast: selected, incomplete: false }} />)
  expect(screen.getByText(/所选观测/)).toHaveTextContent('2/5')
  expect(screen.getByText('007, 001')).toBeVisible()
  rerender(<FolderReviewResult question="比较全网误差" review={{ forecast: complete, incomplete: false }} />)
  expect(screen.queryByText(/所选观测/)).not.toBeInTheDocument()
  expect(screen.queryByText('007, 001')).not.toBeInTheDocument()
})

it('counts rows even if several observations refer to one selected station', () => {
  useSettingsStore.setState({ locale: 'en' })
  const selected = { ...compared(), selection: { stations: ['007'], total: 10 } }
  render(<FolderReviewResult review={{ forecast: selected, incomplete: false }} />)
  expect(screen.getByText(/Selected observation rows/)).toHaveTextContent('2/10')
})
