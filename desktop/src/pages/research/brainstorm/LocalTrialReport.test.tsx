import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { t, translate } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { Report } from './client'
import { formatRecord } from './record'
import { report, view } from './report.fixture'
import { ReportView } from './ReportView'
import { trialDelta } from './TrialChanges'

type Trial = NonNullable<Report['localTrial']>
const sourceDigest = 'a2'.repeat(32)
const endTime = '2021-07-21T08:00:00+08:00'
const rain: Trial = {
  spec: { version: 1, method: 'rain-24h', endTime, threshold: 30 },
  sourceDigest, status: 'met', validRows: 24, expectedRows: 24, outsideRows: 1, issues: [],
  rain: { totalMm: 30 },
}
const pairs: Trial = {
  spec: { version: 1, method: 'paired-mae', endTime, threshold: 1, stepHours: 6, count: 4, unit: 'K' },
  sourceDigest, status: 'not-met', validRows: 4, expectedRows: 4, outsideRows: 0, issues: [],
  paired: { baselineMae: 2, candidateMae: 1.25, reduction: 0.75, leadHours: 12, baselineRmse: 2.5, candidateRmse: 1.5 },
}
const incomplete: Trial = {
  ...rain, validRows: 22, status: 'insufficient', rain: undefined,
  issues: [{ code: 'duplicate', line: 12, count: 1 }, { code: 'coverage', count: 2 }],
}
const evidence = { ...report.evidence[0]!, title: 'Private title', quote: 'Private row', upstream: '/private/raw.csv' }
const study = (localTrial: Trial): Report => ({
  ...report, question: 'Private question', works: [], conflicts: [], candidates: [], evidence: [evidence], localTrial,
})
const markdown = (trial: Trial) => formatRecord({ ...view, runId: 'Private id', report: study(trial) }, t)
const secret = /private|quoted|No reduction|Measured delay|Queue|img src|sourceId|workflowRunId/i

beforeEach(() => useSettingsStore.setState({ locale: 'en' }))

it('shows the UTC interval and inclusive rain threshold without rendering private report fields or verifying on mount', () => {
  const onVerify = vi.fn()
  const result = (busy: boolean) => <ReportView report={study(rain)} busy={busy} onReview={vi.fn()} onVerify={onVerify} />
  const { container, rerender } = render(result(false))
  expect(container.innerHTML).not.toMatch(secret)
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.getByText('30 mm')).toBeVisible()
  expect(screen.getByText('≥ 30 mm')).toBeVisible()
  expect(screen.getByRole('strong')).toHaveTextContent(/^30 mm$/)
  expect(screen.getByText('Threshold met')).toBeVisible()
  expect(screen.getByText('UTC window (2021-07-20 00:00, 2021-07-21 00:00]')).toBeVisible()
  expect(container).toHaveTextContent('24 / 24')
  expect(container).toHaveTextContent('Outside window: 1')
  const verify = screen.getByRole('button', { name: 'Verify input' })
  verify.focus()
  rerender(result(true))
  expect(verify).toHaveFocus()
  fireEvent.click(verify)
  expect(onVerify).not.toHaveBeenCalled()
  rerender(result(false))
  fireEvent.click(verify)
  expect(onVerify).toHaveBeenCalledExactlyOnceWith(evidence)
})

it('shows both forecast errors and their absolute MAE reduction on paired samples only', () => {
  const { container } = render(<ReportView report={study(pairs)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.getByText('Below threshold')).toBeVisible()
  expect(screen.getByText('0.75 K')).toBeVisible()
  expect(screen.getByRole('strong')).toHaveTextContent(/^0\.75 K$/)
  expect(screen.getByText('≥ 1 K')).toBeVisible()
  expect(screen.getByText('UTC window [2021-07-20 06:00, 2021-07-21 00:00]')).toBeVisible()
  expect(container).toHaveTextContent('12 h')
  expect(screen.getByRole('table')).toHaveTextContent(/MAE.*2.*1.25.*RMSE.*2.5.*1.5/)
  expect(container).toHaveTextContent(/statistical significance/i)
  expect(container.innerHTML).not.toMatch(secret)
})

it('gives actionable line and coverage diagnostics without publishing a partial score', () => {
  const { container } = render(<ReportView report={study(incomplete)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.getByText('No score')).toBeVisible()
  expect(screen.queryByRole('strong')).toBeNull()
  expect(container).toHaveTextContent('22 / 24')
  expect(screen.getByRole('list')).toHaveTextContent(/duplicate.*line 12/i)
  expect(screen.getByRole('list')).toHaveTextContent(/missing.*2/i)
  expect(screen.queryByText('30 mm')).toBeNull()
  expect(markdown(incomplete)).not.toContain('totalMm')
})

it.each([rain, pairs, incomplete])('exports only versioned parameters, counts, issues, fingerprint and results ($status)', trial => {
  const extra = { path: '/Private/data.csv', raw: 'Private content' }
  const record = markdown({
    ...trial, ...extra,
    rain: trial.rain && { ...trial.rain, ...extra },
    paired: trial.paired && { ...trial.paired, ...extra },
    issues: trial.issues.map(issue => ({ ...issue, ...extra })),
  })
  expect(record).not.toMatch(secret)
  expect(record).not.toContain(evidence.ref.digest)
  expect(JSON.parse(record.split('```json\n')[1]!.split('\n```')[0]!)).toEqual(trial)
})

it('does not fall through to the ordinary report or export if the local result is malformed', () => {
  const invalid = { ...rain, sourceDigest: 'Private title' }
  const { container } = render(<ReportView report={study(invalid)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(container.innerHTML).not.toMatch(secret)
  expect(screen.getByRole('alert')).toBeVisible()
  expect(() => markdown(invalid)).toThrow()
  expect(() => markdown({ ...incomplete, rain: { totalMm: 30 } })).toThrow()
})

it('refuses to display or export a claimed pass that contradicts the two MAEs', () => {
  const inconsistent: Trial = { ...pairs, status: 'met', paired: { ...pairs.paired!, reduction: 2 } }
  render(<ReportView report={study(inconsistent)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.queryByText('Threshold met')).toBeNull()
  expect(screen.getByRole('alert')).toBeVisible()
  expect(() => markdown(inconsistent)).toThrow()
})

it('will only verify or export a local trial with one local artifact', () => {
  const external = { ...evidence, ref: { ...evidence.ref, kind: 'github' as const } }
  for (const anchors of [[external], [evidence, external], []]) {
    const invalid = { ...study(rain), evidence: anchors }
    const { unmount } = render(<ReportView report={invalid} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Verify input' })).toBeNull()
    expect(() => formatRecord({ ...view, report: invalid }, t)).toThrow()
    unmount()
  }
})

it('does not suppress a zero total or round a fractional reduction up to its threshold', () => {
  const zero: Trial = { ...rain, status: 'not-met', rain: { totalMm: 0 } }
  const { rerender } = render(<ReportView report={study(zero)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.getByText('0 mm')).toBeVisible()
  const close = { ...pairs, paired: { ...pairs.paired!, candidateMae: 1.00025, reduction: 0.99975 } }
  rerender(<ReportView report={study(close)} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.getByText('0.99975 K')).toBeVisible()
  expect(screen.getByText('Below threshold')).toBeVisible()
})

it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('localizes the result, issues and export in %s', locale => {
  useSettingsStore.setState({ locale })
  const codes: Trial['issues'][number]['code'][] = [
    'header', 'row', 'timestamp', 'missing', 'number', 'negative', 'duplicate', 'step', 'unit', 'lead', 'coverage',
  ]
  const allIssues = { ...incomplete, issues: codes.map(code => ({ code, line: 2, count: 1 })) }
  for (const trial of [rain, pairs, allIssues]) {
    const changes = trial === rain ? trialDelta({ ...rain.spec, threshold: 35 }, rain.spec) : undefined
    const { container, unmount } = render(<ReportView report={study(trial)} trialChanges={changes}
      busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
    expect(container.textContent + markdown(trial)).not.toMatch(/research\.brainstorm\.|\{[a-zA-Z]+\}/)
    if (trial === rain) {
      expect(screen.getByText(/≥ 35 mm.*≥ 30 mm/)).toBeVisible()
      if (locale !== 'en') expect(container).not.toHaveTextContent('Original hypothesis')
    }
    if (trial === allIssues) {
      expect(screen.getAllByRole('listitem')).toHaveLength(codes.length)
      if (locale !== 'en') {
        for (const code of codes) {
          expect(container).not.toHaveTextContent(translate('en', `research.brainstorm.trialResult.issue.${code}`))
        }
      }
    }
    unmount()
  }
})
