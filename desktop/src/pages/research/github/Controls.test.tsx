import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { AccessDialog, FollowDialog, ReviewDialog, ScheduleDialog } from '@/pages/research/github/Controls'
import type { ConnectionState } from '@/pages/research/github/client'

const state: ConnectionState = {
  epoch: 'test', mode: 'offline', host: 'github.com',
  preferences: { auto: 'off', digest: 'daily', notify: 'off', zone: 'UTC', hour: 9, quietStart: 22, quietEnd: 8 },
}
const dialogs = () => ({ close: vi.fn(), busy: false, submit: vi.fn() })
beforeEach(() => useSettingsStore.setState({ locale: 'en' }))

it('requires a specific path and never carries it into a topic subscription', () => {
  const props = dialogs()
  render(<FollowDialog {...props} mode="offline" />)
  const kind = screen.getByRole('combobox', { name: 'Follow by' })
  expect(kind.querySelectorAll('option')).toHaveLength(13)
  fireEvent.change(kind, { target: { value: 'file' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^Repository\s*\*?$/ }), { target: { value: 'a/b' } })
  expect((screen.getByRole('button', { name: 'Follow' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText(/^Repository path/), { target: { value: 'src/change.ts' } })
  fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
  expect(props.submit).toHaveBeenCalledWith({ kind: 'file', value: 'a/b', detail: 'src/change.ts' })
  fireEvent.change(kind, { target: { value: 'topic' } })
  const topic = screen.getByLabelText(/^Topic/)
  expect((topic as HTMLInputElement).value).toBe('')
  fireEvent.change(topic, { target: { value: 'nlp' } })
  fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
  expect(props.submit).toHaveBeenLastCalledWith({ kind: 'topic', value: 'nlp' })
})

it('allows only named repositories in private mode', () => {
  render(<FollowDialog {...dialogs()} mode="private" />)
  expect(screen.queryByRole('option', { name: 'Developer' })).toBeNull()
  expect(screen.queryByRole('option', { name: 'Topic' })).toBeNull()
})

it.each(['https://github.com/Lab/Repo/', 'https://github.com/Lab/Repo.git', 'git@github.com:Lab/Repo.git', 'Lab/Repo'])(
  'recognizes a complete repository locator without expanding the follow scope: %s', input => {
    const props = dialogs()
    const refresh = vi.fn()
    render(<FollowDialog {...props} mode="offline" refresh={refresh} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: input } })
    fireEvent.click(screen.getByRole('button', { name: 'Follow locally' }))
    expect(props.submit).toHaveBeenCalledWith({ kind: 'repository', value: 'Lab/Repo' })
    expect(refresh).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Follow and refresh' }))
    expect(refresh).toHaveBeenCalledWith({ kind: 'repository', value: 'Lab/Repo' })
  },
)

it('refuses a different host, nested paths, credential-bearing URLs, and relative segments', () => {
  const props = dialogs()
  render(<FollowDialog {...props} mode="private" host="github.example.org" />)
  const input = screen.getByRole('textbox')
  for (const value of [
    'https://github.com/lab/repo', 'https://github.example.org/lab/repo/pull/4',
    'https://github.example.org/a/../lab/repo', 'https://x@github.example.org/lab/repo',
    'https://github.example.org/lab/repo?token=hidden', 'https://github.example.org/lab/repo#fork',
    'git@github.com:lab/repo.git', 'lab/..', 'a/b/c', 'a/ b',
  ]) {
    fireEvent.change(input, { target: { value } })
    fireEvent.submit(input.closest('form')!)
    expect(screen.getByRole('alert').textContent).toContain('github.example.org')
  }
  expect(props.submit).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: 'https://github.example.org/lab/Repo' } })
  fireEvent.submit(input.closest('form')!)
  expect(props.submit).toHaveBeenCalledWith({ kind: 'repository', value: 'lab/Repo' })
})

it('sends one explicit access choice and never asks for a token', () => {
  const props = dialogs()
  render(<AccessDialog {...props} state={state} />)
  expect(screen.getAllByRole('textbox')).toHaveLength(1)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'private' } })
  expect(props.submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  expect(props.submit).toHaveBeenCalledWith('private', 'github.com')
})

it('offline schedules have no collection and alert changes require Apply', () => {
  const props = dialogs()
  render(<ScheduleDialog {...props} state={state} />)
  expect((screen.getByLabelText('Automatic refresh') as HTMLSelectElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Desktop alerts'), { target: { value: 'important' } })
  fireEvent.change(screen.getByLabelText('Quiet from'), { target: { value: '23' } })
  expect(props.submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  expect(props.submit).toHaveBeenCalledWith({ ...state.preferences, notify: 'important', quietStart: 23 })
})

it('requires a second opt-in before a private review', () => {
  const props = dialogs()
  render(<ReviewDialog {...props} choices={[{ id: 'a', label: 'lab/a' }]} privateMode />)
  const start = screen.getByRole('button', { name: 'Start a temporary review' })
  fireEvent.click(start)
  expect(props.submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(start)
  expect(props.submit).toHaveBeenCalledWith(['a'], true, { maxModelCalls: 6, maxModelTokens: 524288, maxContextTokens: 262144 })
})

it('shares only the selected repositories and resets private consent when the selection changes', () => {
  const props = dialogs()
  const choices = [{ id: 'a', label: 'lab/a' }, { id: 'b', label: 'lab/b' }, { id: 'c', label: 'lab/c' }]
  render(<ReviewDialog {...props} choices={choices} privateMode />)
  const start = screen.getByRole('button', { name: 'Start a temporary review' })
  const consent = screen.getByRole('checkbox', { name: /I agree/ })
  fireEvent.click(consent)
  fireEvent.click(screen.getByRole('checkbox', { name: 'lab/b' }))
  fireEvent.click(start)
  expect(props.submit).not.toHaveBeenCalled()
  fireEvent.click(consent)
  fireEvent.click(start)
  expect(props.submit).toHaveBeenCalledWith(['a', 'b'], true, expect.objectContaining({ maxModelCalls: 6 }))
})
