import { fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { OriginalDialog, ReportView } from '@/pages/research/brainstorm/ReportView'
import { formatRecord } from '@/pages/research/brainstorm/record'
import { report, source, view } from '@/pages/research/brainstorm/report.fixture'

beforeEach(() => useSettingsStore.setState({ locale: 'en' }))

it('keeps untested conditions discoverable even if the sources do not contradict each other', () => {
  const { rerender } = render(<ReportView report={{ ...report, conflicts: [] }} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Conflicts 0 · Gaps 1' }))
  expect(screen.getByText('No variance specified')).toBeVisible()
  rerender(<ReportView report={report} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  expect(screen.getByRole('tab', { name: 'Conflicts 1 · Gaps 1', selected: true })).toBeVisible()
  expect(screen.getByText('Higher or lower delay?')).toBeVisible()
})

it('distinguishes a review request from a cited objection on the hypothesis and in its record', () => {
  const candidate = report.candidates[0]!
  const background = { ...candidate.links[0]!, relation: 'background' as const }
  const uncertain = {
    ...report, conflicts: [], candidates: [{ ...candidate, links: [background], critiques: ['Check sample completeness.'] }],
  }
  const verify = vi.fn()
  const { rerender } = render(<ReportView report={uncertain} busy={false} onReview={vi.fn()} onVerify={verify} />)
  fireEvent.click(screen.getByRole('tab', { name: /Hypotheses/ }))
  expect(screen.getByText('Check sample completeness.')).toBeVisible()
  expect(screen.getByText('Needs review')).toBeVisible()
  expect(screen.queryByText('Counterevidence cited')).toBeNull()
  const record = formatRecord({ ...view, report: uncertain }, t)
  expect(record).toContain('Needs review')
  expect(record).not.toContain('Counterevidence cited')
  rerender(<ReportView report={{ ...report, evidence: report.evidence.slice(0, 1) }} busy={false} onReview={vi.fn()} onVerify={verify} />)
  expect(screen.getByText('Needs review')).toBeVisible()
  rerender(<ReportView report={report} busy={false} onReview={vi.fn()} onVerify={verify} />)
  expect(screen.getByText('Counterevidence cited')).toBeVisible()
  expect(formatRecord(view, t)).toContain('Counterevidence cited')
  fireEvent.click(screen.getByText('Counterevidence [2]'))
  expect(verify).toHaveBeenCalledWith(report.evidence[1])
})

it('does not mistake a full-length pasted excerpt for a fingerprint-checked calculation sample', () => {
  const full = { ...source, ref: { ...source.ref, start: 0 }, quote: source.original }
  render(<OriginalDialog original={full} onClose={vi.fn()} />)
  const dialog = screen.getByRole('dialog')
  expect(dialog).toHaveTextContent(/Revision and UTF-16 span match/)
  expect(dialog.querySelector('mark')?.textContent).toBe(full.original)
  expect(dialog.querySelector('pre')).toBeNull()
})

it('navigates by keyboard, retains contrary anchors and edits a hypothesis without altering the original', () => {
  const verify = vi.fn()
  const review = vi.fn()
  render(<ReportView report={report} busy={false} onReview={review} onVerify={verify} />)
  const tab = screen.getByRole('tab', { name: /Prior work/ })
  tab.focus()
  fireEvent.keyDown(tab, { key: 'ArrowRight' })
  expect(screen.getByText('Higher or lower delay?')).toBeInTheDocument()
  expect(screen.getByText('No variance specified')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Counterevidence [2]'))
  expect(verify).toHaveBeenCalledWith(report.evidence[1])
  fireEvent.click(screen.getByRole('tab', { name: /Hypotheses/ }))
  expect(screen.getByText('No reduction')).toBeInTheDocument()
  expect(screen.getByText('100 pairs')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Edit and decide'))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByLabelText('Falsifiable statement'), { target: { value: 'Only at low traffic' } })
  fireEvent.change(dialog.getByLabelText('Your decision'), { target: { value: 'reject' } })
  fireEvent.click(dialog.getByText('Save'))
  expect(review).toHaveBeenCalledWith({ candidateId: 'c1', decision: 'reject', statement: 'Only at low traffic' })
  expect(report.candidates[0]!.original).toBe('Delay decreases')
})

it('compares two selected candidates side by side and shows the original after a manual change', () => {
  const candidates = ['First', 'Second', 'Third'].map(statement => ({
    ...report.candidates[0]!, id: statement, statement, edited: true,
  }))
  render(<ReportView report={{ ...report, candidates }} busy={false} onReview={vi.fn()} onVerify={vi.fn()} />)
  fireEvent.click(screen.getByRole('tab', { name: /Hypotheses/ }))
  fireEvent.change(screen.getByLabelText('Compare option 1'), { target: { value: 'Third' } })
  fireEvent.change(screen.getByLabelText('Compare option 2'), { target: { value: 'First' } })
  const [left, right] = screen.getAllByRole('article')
  expect(within(left!).getByText('Third')).toBeVisible()
  expect(within(right!).getByText('First')).toBeVisible()
  expect(screen.getAllByText('Human edit')).toHaveLength(2)
  expect(screen.getAllByText('Delay decreases')).toHaveLength(2)
  expect(screen.getAllByText(/apply only to the original hypothesis/)).toHaveLength(2)
  const record = formatRecord({ ...view, report: { ...report, candidates } }, t)
  expect(record).toMatch(/Human edit\s+First[\s\S]+apply only to the original hypothesis[\s\S]+Agent inference\s+Delay decreases[\s\S]+Counterevidence/)
})

it('renders untrusted markup as text, highlights the exact UTF-16 range and guards Markdown export', () => {
  render(<OriginalDialog original={source} onClose={vi.fn()} />)
  expect(document.querySelector('mark')?.textContent).toBe(source.quote)
  expect(document.querySelector('img')).toBeNull()
  const revision = screen.getByText(/s · a · r · p1/)
  expect(revision).not.toBeVisible()
  fireEvent.click(screen.getByText('Revision'))
  expect(revision).toBeVisible()
  expect(screen.getByRole('dialog')).toHaveTextContent('<img src="invalid">')
  const markdown = formatRecord(view, t)
  expect(markdown).toContain('    <img src="invalid">')
  expect(markdown).toContain('Counterevidence')
  expect(markdown).toContain('User-provided excerpt')
  for (const item of report.evidence) expect(markdown).toContain(item.ref.digest)
  expect(() => formatRecord({ ...view, report: { ...report, evidence: [source] } }, t)).toThrow('Missing reference')
})

it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('shows local comparison and hypothesis details in %s', locale => {
  useSettingsStore.setState({ locale })
  render(<ReportView report={report} onReview={vi.fn()} onVerify={vi.fn()} busy={false} />)
  const tabs = screen.getAllByRole('tab')
  for (const tab of tabs) {
    fireEvent.click(tab)
    expect(screen.getByRole('tabpanel')).not.toHaveTextContent('research.brainstorm.')
  }
  expect(formatRecord(view, t)).not.toContain('research.brainstorm.')
})

it('shows the paper title first, with exact edition and location available on demand', () => {
  const item = {
    ...source, title: 'Paper · with subtitle · edition-id · edition-v2',
    ref: { ...source.ref, kind: 'paper' as const },
  }
  const expectedPicks = [{ id: 'edition-id', revision: 'edition-v2', sourceId: 'a', sourceRevision: 'r' }]
  const study = { ...report, evidence: [item] }
  const verify = vi.fn()
  const renderWith = (busy: boolean) => <ReportView report={study} busy={busy}
    papers={{ revision: 'grant', expectedPicks }} onVerify={verify} onReview={vi.fn()} />
  const { rerender } = render(renderWith(false))
  fireEvent.click(screen.getByRole('tab', { name: /Evidence/ }))
  expect(screen.getByRole('heading', { name: '[1] Paper · with subtitle' })).toBeVisible()
  const button = screen.getByRole('button', { name: /Verify source/ })
  button.focus()
  rerender(renderWith(true))
  expect(button).toHaveFocus()
  fireEvent.click(button)
  expect(verify).not.toHaveBeenCalled()
  rerender(renderWith(false))
  const edition = screen.getByText(item.title)
  expect(edition).not.toBeVisible()
  fireEvent.click(screen.getByText('Revision'))
  expect(edition).toBeVisible()
  fireEvent.click(button)
  expect(verify).toHaveBeenCalledWith(item)
})

it('keeps verification discoverable for both directions and reveals the full evidence anchor on demand', () => {
  const verify = vi.fn()
  render(<ReportView report={report} busy={false} onVerify={verify} onReview={vi.fn()} />)
  const citations = screen.getByRole('group', { name: 'Verify source' })
  fireEvent.click(within(citations).getByRole('button', { name: /Support \[1\].*Observation A/ }))
  fireEvent.click(within(citations).getByRole('button', { name: /Counterevidence \[2\].*Observation A/ }))
  expect(verify.mock.calls.map(call => call[0])).toEqual(report.evidence)
  fireEvent.click(screen.getByRole('tab', { name: /Evidence/ }))
  const first = screen.getAllByRole('article')[0]!
  const location = within(first).getByText(/p1 · /)
  expect(location).not.toBeVisible()
  fireEvent.click(location.closest('details')!.querySelector('summary')!)
  expect(location).toBeVisible()
  expect(verify).toHaveBeenCalledTimes(2)
  fireEvent.click(within(first).getByRole('button', { name: /Verify source/ }))
  expect(verify).toHaveBeenLastCalledWith(report.evidence[0])
})
