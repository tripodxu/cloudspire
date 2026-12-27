import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import type { RunInput, SelectionView } from '@/pages/research/brainstorm/client'
import { ScopeForm } from '@/pages/research/brainstorm/ScopeForm'
import { runInput } from '../../../../../src/server/services/research/brainstorm/contracts'

const selection: SelectionView = {
  version: 1, sessionId: 'session', revision: 'r1', recent: [], available: ['brainstorm', 'papers', 'github'],
  selection: { version: 1, memory: 'standard', insights: false, papers: true, github: true, brainstorm: true },
  model: { id: 'm1', label: 'Example model' },
  papers: { revision: 'p1', expectedPicks: [
    { id: 'b', revision: 'paper2', sourceId: 'same', sourceRevision: 'pdf2' },
    { id: 'a', revision: 'paper1', sourceId: 'other' },
  ] },
  github: { revision: 'g1', epoch: 'e1', subscriptions: [
    { id: 'same', label: 'Selected repo', private: true },
    { id: 'another', label: 'Public repo', private: false },
  ] },
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } })
const click = (label: string) => fireEvent.click(screen.getByRole('checkbox', { name: label }))
const submit = () => fireEvent.click(screen.getByRole('button', { name: /Confirm and compare|Start ·/ }))

beforeEach(() => useSettingsStore.setState({ locale: 'en' }))

it('puts usable sources before pasted material and keeps the draft focused when they go away', () => {
  const send = vi.fn<(value: RunInput) => void>()
  const form = render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  const title = screen.getByLabelText('Source 1 · Title and version')
  const identifier = screen.getByLabelText('Original source (optional)')
  const paper = () => screen.getByRole('checkbox', { name: 'Paper library' })
  const repository = screen.getByRole('checkbox', { name: 'Public repo' })
  const precedes = (first: Node, next: Node) => Boolean(first.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)
  expect(precedes(paper(), title)).toBe(true)
  expect(precedes(repository, title)).toBe(true)
  expect(paper()).not.toBeChecked()
  expect(repository).not.toBeChecked()
  expect(identifier).toHaveAttribute('placeholder', 'Identifier')
  expect(identifier).toHaveAccessibleDescription('Use the same identifier for reposts')

  change('Research question', 'Which evidence survives?')
  change('Source 1 · Title and version', 'Study')
  change('Source 1 · Original text', 'Methods')
  change('Original source', 'trial-1')
  identifier.focus()
  form.rerender(<ScopeForm busy={false} selection={{ ...selection, papers: undefined }} onSubmit={send} />)
  expect(precedes(repository, title)).toBe(true)
  expect(precedes(title, paper())).toBe(true)
  form.rerender(<ScopeForm busy={false} selection={{ ...selection, papers: undefined, github: undefined }} onSubmit={send} />)
  expect(screen.getByLabelText('Original source (optional)')).toHaveFocus()
  expect(precedes(title, screen.getByRole('checkbox', { name: 'GitHub subscriptions' }))).toBe(true)
  submit()
  expect(send.mock.calls[0]![0]).toMatchObject({
    chosen: { online: false }, materials: [{ title: 'Study', text: 'Methods', upstream: 'trial-1' }],
  })
})

it('preserves original UTF-16 text and reuses the request ID on an unchanged retry', () => {
  const send = vi.fn<(value: RunInput) => void>()
  render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  const text = '  🔍 Results\n  x  '
  change('Research question', 'What changed?')
  change('Source 1 · Title and version', 'Study v3')
  change('Source 1 · Original text', text)
  submit()
  submit()
  const first = runInput.parse(send.mock.calls[0]![0])
  expect(first).toMatchObject({
    chosen: { online: false }, materials: [{ title: 'Study v3', text }], budget: { calls: 0, tokens: 0 },
  })
  expect(first.model).toBeUndefined()
  expect(first.chosen.github).toBeUndefined()
  expect(first.chosen.papers).toBeUndefined()
  expect(send.mock.calls[1]![0].requestId).toBe(first.requestId)
  change('Source 1 · Original text', text + 'revision')
  submit()
  expect(send.mock.calls[2]![0].requestId).not.toBe(first.requestId)
})

it('blocks oversized pasted evidence and selections instead of silently clipping them', () => {
  const send = vi.fn()
  const subscriptions = Array.from({ length: 65 }, (_, i) => ({ id: 'id' + i, label: 'repo ' + i, private: false }))
  render(<ScopeForm busy={false} selection={{ ...selection, github: { ...selection.github!, subscriptions } }} onSubmit={send} />)
  change('Research question', 'What changed?')
  change('Source 1 · Title and version', 'Study v3')
  change('Source 1 · Original text', 'e'.repeat(65_537))
  expect(screen.getByLabelText('Source 1 · Original text')).not.toHaveAttribute('maxlength')
  expect(screen.getByRole('button', { name: /Confirm and compare/ })).toBeDisabled()
  change('Source 1 · Original text', 'Study result')
  const boxes = screen.getAllByRole('checkbox', { name: /^repo / })
  for (const box of boxes) fireEvent.click(box)
  expect(screen.getByRole('button', { name: /Confirm and compare/ })).toBeDisabled()
  fireEvent.click(boxes[64]!)
  submit()
  expect(runInput.parse(send.mock.calls[0]![0]).chosen.github?.sourceIds).toHaveLength(64)
})

it('preserves paper order and GitHub epoch, with separate checkboxes for online reads and private model sharing', () => {
  const send = vi.fn<(value: RunInput) => void>()
  render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  change('Research question', 'How does size matter?')
  click('Paper library')
  click('Selected repo')
  submit()
  expect(send.mock.calls[0]![0].chosen).toEqual({
    online: false, papers: selection.papers, github: { revision: 'g1', epoch: 'e1', sourceIds: ['same'] },
  })
  click('Allow online access checks for selected private repositories')
  submit()
  expect(send.mock.calls[1]![0].model).toBeUndefined()
  change('Max model calls', '3')
  change('Total token limit', '24000')
  click('GitHub subscriptions')
  expect(screen.getByRole('button', { name: /Start ·/ })).toBeDisabled()
  click('Also share selected private GitHub evidence for this run')
  submit()
  const reviewed = runInput.parse(send.mock.calls[2]![0])
  expect(reviewed.model).toEqual({ id: 'm1', kinds: ['github'], allowPrivate: true })
  expect(reviewed.chosen.online).toBe(true)
  click('Public repo')
  expect(screen.getByRole('checkbox', { name: 'GitHub subscriptions' })).not.toBeChecked()
  expect(screen.getByRole('checkbox', { name: /online access/ })).not.toBeChecked()
  click('GitHub subscriptions')
  submit()
  expect(send.mock.calls[3]![0].model?.allowPrivate).toBe(false)
})

it('does not expose disabled modules based on a stray catalog or grant a new budget during restoration', () => {
  const source = { ...selection, selection: { ...selection.selection, papers: false, github: false }, model: undefined }
  render(<ScopeForm busy={false} restore={{ calls: 0, tokens: 0, concurrency: 1, seconds: 90 }}
    selection={source} onSubmit={vi.fn()} />)
  expect(screen.getByRole('checkbox', { name: 'Paper library' })).toBeDisabled()
  expect(screen.getByRole('checkbox', { name: 'GitHub subscriptions' })).toBeDisabled()
  expect(screen.queryByText('Selected repo')).toBeNull()
  expect(screen.queryByText(/pdf2/)).toBeNull()
  expect(screen.getByLabelText('Time limit (s)')).toBeDisabled()
  expect(screen.getByLabelText('Time limit (s)')).toHaveValue(90)
})

it('removes withdrawn library access without losing the question or a separately selected public repository', () => {
  const send = vi.fn<(value: RunInput) => void>()
  const form = render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  change('Research question', 'How does size matter?')
  click('Paper library')
  click('Public repo')
  form.rerender(<ScopeForm busy={false} selection={{ ...selection, papers: undefined }} onSubmit={send} />)
  const papers = screen.getByRole('checkbox', { name: 'Paper library' })
  expect(papers).toBeDisabled()
  expect(papers).not.toBeChecked()
  submit()
  expect(send.mock.calls[0]![0].chosen).toEqual({
    online: false, github: { revision: 'g1', epoch: 'e1', sourceIds: ['another'] },
  })
})

it('moves focus to the added or remaining material while keeping the question intact', () => {
  render(<ScopeForm busy={false} selection={selection} onSubmit={vi.fn()} />)
  change('Research question', 'How much?')
  fireEvent.click(screen.getByRole('button', { name: 'Add material' }))
  expect(screen.getByLabelText('Source 2 · Title and version')).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: 'Remove source 2' }))
  expect(screen.getByLabelText('Source 1 · Title and version')).toHaveFocus()
  expect(screen.getByDisplayValue('How much?')).toBeVisible()
})

it('discloses paper revisions without selecting a source or consenting to model use', () => {
  const send = vi.fn()
  render(<ScopeForm busy={false} selection={selection} onSubmit={send} />)
  change('Research question', 'How much?')
  const revision = screen.getByText(/pdf2/)
  expect(revision).not.toBeVisible()
  fireEvent.click(revision.closest('details')!.querySelector('summary')!)
  expect(revision).toBeVisible()
  expect(screen.getByRole('checkbox', { name: 'Paper library' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: 'Confirm and compare' })).toBeDisabled()
  expect(screen.queryByLabelText('Review strategy')).toBeNull()
  expect(screen.getByRole('group', { name: 'Budget and permissions' })).toHaveTextContent('Offline by default')
  click('Public repo')
  change('Max model calls', '1')
  const calls = screen.getByLabelText('Max model calls')
  expect(calls).toHaveAccessibleDescription(/Set calls, tokens and sharing together/)
  change('Total token limit', '10000')
  expect(screen.getByLabelText('Review strategy')).toBeVisible()
  expect(screen.getByRole('checkbox', { name: 'GitHub subscriptions' })).not.toBeChecked()
  click('GitHub subscriptions')
  change('Research question', 'How fast?')
  expect(screen.getByRole('checkbox', { name: 'GitHub subscriptions' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: /Start ·/ })).toBeDisabled()
  expect(send).not.toHaveBeenCalled()
})
