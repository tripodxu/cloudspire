import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { PaperNotes } from '@/components/research/library/PaperNotes'
import { button, client, detail, note, pending, tr, verified } from '@/components/research/library/details.testHelpers'
import type { Note, Verified } from '@/components/research/library/libraryApi'
import { preloadAllLocales } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

beforeAll(async () => { await preloadAllLocales() }, 60_000)

function setup(mark?: Verified, notes: Note[] = []) {
  const paper = detail({ notes })
  const props = {
    paper, mark, busy: false, selected: 'attachment', api: client().api,
    onClear: vi.fn(), onSave: vi.fn().mockResolvedValue(false), onEdit: vi.fn().mockResolvedValue(false),
    onRemove: vi.fn(), onVerify: vi.fn(),
  }
  return { props, ...render(<PaperNotes {...props} />) }
}

const choose = (kind: Note['kind']) => fireEvent.change(screen.getByRole('combobox'), { target: { value: kind } })
const write = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
const save = () => button(tr('research.library.saveNote'))
const edit = () => button(tr('research.library.editNote'))
const saveEdit = () => button(tr('common.save'))
const editor = () => within(screen.getAllByRole('listitem')[0]!).getByRole('textbox')
const changeEdit = (value: string) => fireEvent.change(editor(), { target: { value } })

describe('PaperNotes', () => {
  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('uses real %s labels for note types, verification and removal', locale => {
    useSettingsStore.setState({ locale })
    const mark = verified()
    const { props } = setup(mark, [note({ userEditedAt: '2026-06-21T14:00:00.000Z' })])
    expect(screen.getByRole('combobox', { name: tr('research.library.noteKind') })).toBeEnabled()
    expect(screen.getAllByRole('option')).toHaveLength(5)
    expect(screen.getByRole('textbox')).toBeRequired()
    expect(screen.getByText(mark.quote)).toBeInTheDocument()
    const location = tr('research.library.verified', { page: 7, paragraph: 3 })
    expect(location).not.toMatch(/[{}]/)
    fireEvent.click(button(location))
    expect(props.onVerify).toHaveBeenCalledWith(mark.ref)
    fireEvent.click(button(tr('research.library.clearMark')))
    expect(props.onClear).toHaveBeenCalledOnce()
    expect(props.onSave).not.toHaveBeenCalled()
    fireEvent.click(edit())
    expect(editor()).toHaveAccessibleDescription(tr('research.library.editNoteHint'))
    expect(document.body).not.toHaveTextContent('research.library.')
    expect(document.body).not.toHaveTextContent('{date}')
  })

  it('keeps the scan review warning when a recognized excerpt becomes a note', () => {
    const mark = verified()
    mark.anchor.method = 'ocr'
    const { props } = setup(mark)
    fireEvent.click(screen.getByText(tr('research.library.reader.ocr'), { exact: false }))
    expect(props.onVerify).toHaveBeenCalledWith(mark.ref)
    expect(screen.queryByText(tr('research.library.verified', { page: 7, paragraph: 3 }))).toBeNull()
  })

  it.each([
    ['claim', 'supports'], ['counterevidence', 'contradicts'],
    ['inference', 'background'], ['hypothesis', 'background'], ['note', 'background'],
  ] as const)('records a %s as %s with the original immutable anchor and expected edition revision', (kind, relation) => {
    const mark = verified()
    const { props } = setup(mark)
    choose(kind)
    write('A reader comment')
    fireEvent.click(save())
    expect(props.onSave).toHaveBeenCalledOnce()
    const body = props.onSave.mock.calls[0]![0]
    expect(body).toEqual({
      requestId: expect.any(String), expectedRevision: props.paper.revision, text: 'A reader comment', kind,
      links: [{ claimId: body.requestId, relation, ref: mark.ref }],
    })
    expect(JSON.stringify(body)).not.toContain(mark.quote)
  })

  it('preserves a draft when its citation is cleared and blocks unsupported claims and counterevidence', () => {
    const { props, rerender } = setup(verified())
    expect(save()).toBeDisabled()
    write('   ')
    expect(save()).toBeDisabled()
    write('Draft')
    choose('claim')
    expect(save()).toBeEnabled()
    rerender(<PaperNotes {...props} mark={undefined} />)
    expect(screen.getByRole('textbox')).toHaveValue('Draft')
    expect(screen.getByText(tr('research.library.needsEvidence'))).toBeInTheDocument()
    expect(save()).toBeDisabled()
    choose('counterevidence')
    expect(save()).toBeDisabled()
    fireEvent.submit(save().closest('form')!)
    expect(props.onSave).not.toHaveBeenCalled()
    choose('hypothesis')
    fireEvent.click(save())
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ text: 'Draft', kind: 'hypothesis', links: [] }))
  })

  it('reuses the exact save request after failure, but creates a new ID for each change of intent', async () => {
    const mark = verified()
    const { props, rerender } = setup(mark)
    const send = () => act(async () => { fireEvent.click(save()) })
    write('Support')
    choose('claim')
    await send()
    await send()
    const saved = props.onSave.mock.calls
    expect(saved[1]![0]).toEqual(saved[0]![0])
    expect(saved[0]![0].requestId).toBe(saved[0]![0].links[0].claimId)
    write('Revised')
    await send()
    choose('counterevidence')
    await send()
    const next = { ...mark, ref: { ...mark.ref, unitId: 'p8' } }
    rerender(<PaperNotes {...props} mark={next} />)
    await send()
    rerender(<PaperNotes {...props} mark={next} paper={{ ...props.paper, revision: 'rev2' }} />)
    await send()
    expect(new Set(saved.map(([body]) => body.requestId)).size).toBe(4)
    expect(saved[5]![0]).toEqual(saved[4]![0])
    const last = saved[saved.length - 1]![0]
    expect(last).toEqual(expect.objectContaining({ expectedRevision: 'rev1', text: 'Revised' }))
    expect(last.links[0]).toEqual(expect.objectContaining({ relation: 'contradicts', ref: next.ref }))
  })

  it.each(['note', 'claim'] as const)('replays the original %s request after a revision refresh without restoring a quote', async kind => {
    const mark = kind === 'claim' ? verified() : undefined
    if (mark) Object.assign(mark.ref, { excerpt: mark.quote, pageBoxes: mark.anchor.boxes })
    const { props, unmount } = setup(mark)
    choose(kind)
    write('Do not duplicate')
    await act(async () => { fireEvent.click(save()) })
    const original = props.onSave.mock.calls[0]![0]
    unmount()
    const refreshed = detail({ revision: 'rev2' })
    render(<PaperNotes {...props} paper={refreshed} selected={undefined} mark={undefined} />)
    expect(screen.getByRole('textbox')).toHaveValue('Do not duplicate')
    expect(screen.queryByText(verified().quote)).toBeNull()
    expect(save()).toBeEnabled()
    props.onSave.mockResolvedValueOnce(true)
    await act(async () => { fireEvent.click(save()) })
    expect(props.onSave.mock.calls[1]![0]).toEqual(original)
    expect(original.expectedRevision).toBe('rev1')
    expect(original.links).toEqual(mark ? [{ claimId: original.requestId, relation: 'supports', ref: verified().ref }] : [])
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByText(tr('research.library.pendingNoteHint'))).toBeNull()
    expect(props.api.locate).not.toHaveBeenCalled()
    expect(props.api.file).not.toHaveBeenCalled()
  })

  it('retains the citation when explicitly starting a new draft and requires selection before a new write', async () => {
    const mark = verified()
    const { props, rerender } = setup(mark)
    write('An observation')
    await act(async () => { fireEvent.click(save()) })
    const original = props.onSave.mock.calls[0]![0]
    const current = { ...props, paper: detail({ revision: 'rev2' }), mark: undefined }
    rerender(<PaperNotes {...current} key="again" selected={undefined} />)
    expect(screen.getByText(tr('research.library.pendingNoteHint'))).toBeVisible()
    fireEvent.click(button(tr('research.library.newNoteDraft')))
    expect(screen.queryByText(tr('research.library.pendingNoteHint'))).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('An observation')
    expect(save()).toBeDisabled()
    fireEvent.submit(save().closest('form')!)
    expect(props.onSave).toHaveBeenCalledOnce()
    fireEvent.click(button(tr('research.library.verifySelect')))
    expect(props.onVerify).toHaveBeenCalledWith(mark.ref)
    rerender(<PaperNotes {...current} key="again" />)
    expect(screen.queryByText(mark.quote)).toBeNull()
    await act(async () => { fireEvent.click(save()) })
    const second = props.onSave.mock.calls[1]![0]
    expect(second.requestId).not.toBe(original.requestId)
    expect(second).toMatchObject({
      expectedRevision: 'rev2', text: original.text, links: [{ claimId: second.requestId, relation: 'background', ref: mark.ref }],
    })
  })

  it('blocks a changed note with an unavailable citation until the user explicitly removes the reference', async () => {
    const mark = verified()
    const { props, rerender } = setup(mark)
    write('Check source')
    await act(async () => { fireEvent.click(save()) })
    const changed = detail({ revision: 'rev2', attachments: [{ ...props.paper.attachments[0]!, revoked: true }] })
    rerender(<PaperNotes {...props} key="refresh" paper={changed} selected={undefined} mark={undefined} />)
    write('Changed observation')
    expect(save()).toBeDisabled()
    expect(screen.getByText(tr('research.library.stale'))).toBeVisible()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true })
    expect(props.onSave).toHaveBeenCalledOnce()
    fireEvent.click(button(tr('research.library.clearMark')))
    expect(props.onClear).toHaveBeenCalledOnce()
    expect(screen.queryByText(tr('research.library.stale'))).toBeNull()
    await act(async () => { fireEvent.click(save()) })
    const next = props.onSave.mock.calls[1]![0]
    expect(next).toMatchObject({ text: 'Changed observation', expectedRevision: 'rev2', links: [] })
    expect(next.requestId).not.toBe(props.onSave.mock.calls[0]![0].requestId)
  })

  it('discards the old request on explicit clear, deliberate edits and grant revocation', async () => {
    const { props, rerender } = setup(verified())
    const { api, controller } = client()
    rerender(<PaperNotes {...props} api={api} />)
    write('Private draft')
    choose('claim')
    await act(async () => { fireEvent.click(save()) })
    const current = { ...props, api, paper: detail({ revision: 'rev2' }), mark: undefined }
    rerender(<PaperNotes {...current} key="again" />)
    fireEvent.click(button(tr('research.library.clearMark')))
    expect(save()).toBeDisabled()
    choose('note')
    await act(async () => { fireEvent.click(save()) })
    const updated = props.onSave.mock.calls[1]![0]
    expect(updated.requestId).not.toBe(props.onSave.mock.calls[0]![0].requestId)
    expect(updated).toMatchObject({ kind: 'note', expectedRevision: 'rev2', links: [] })
    act(() => controller.abort())
    expect(screen.queryByText(tr('research.library.pendingNoteHint'))).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(save()).toBeDisabled()
    rerender(<PaperNotes {...current} key="new-grant" api={client().api} />)
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByText(tr('research.library.pendingNoteHint'))).toBeNull()
    expect(props.onSave).toHaveBeenCalledTimes(2)
  })

  it.each(['edited', 'revoked'] as const)('ignores a delayed success after the pending draft is %s', async action => {
    const mark = verified()
    const { api, controller } = client()
    const { props, rerender } = setup()
    const result = pending<boolean>()
    props.onSave.mockReturnValueOnce(result.promise)
    rerender(<PaperNotes {...props} api={api} mark={mark} />)
    write('Pending')
    fireEvent.click(save())
    const initial = props.onSave.mock.calls[0]![0]
    rerender(<PaperNotes {...props} key="reopen" api={api} paper={detail({ revision: 'rev2' })} />)
    expect(screen.queryByText(mark.quote)).toBeNull()
    if (action === 'edited') write('Keep my changes')
    else act(() => controller.abort())
    await act(async () => result.resolve(true))
    expect(props.onClear).not.toHaveBeenCalled()
    expect(props.onVerify).not.toHaveBeenCalled()
    if (action === 'edited') {
      expect(screen.getByRole('textbox')).toHaveValue('Keep my changes')
      await act(async () => { fireEvent.click(save()) })
      const updated = props.onSave.mock.calls[1]![0]
      expect(updated).toMatchObject({ expectedRevision: 'rev2', text: 'Keep my changes', links: [{ ref: mark.ref }] })
      expect(updated.requestId).not.toBe(initial.requestId)
    } else {
      expect(screen.getByRole('textbox')).toHaveValue('')
      expect(screen.queryByRole('button', { name: tr('research.library.verify') })).toBeNull()
      expect(screen.queryByRole('button', { name: tr('research.library.clearMark') })).toBeNull()
      expect(save()).toBeDisabled()
    }
  })

  it.each(['user', 'agent'] as const)('edits only the body of a %s note and keeps the original after cancel', author => {
    const original = note({ author, userEditedAt: '2026-06-21T14:00:00.000Z' })
    const { props } = setup(verified(), [original])
    write('Separate new note')
    fireEvent.click(edit())
    expect(editor()).toHaveFocus()
    expect(editor()).toHaveValue(original.text)
    expect(editor()).toHaveAccessibleDescription(tr('research.library.editNoteHint'))
    expect(saveEdit()).toBeDisabled()
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(button(tr('research.library.clearMark'))).toBeDisabled()
    changeEdit('Revised finding')
    expect(saveEdit()).toBeEnabled()
    fireEvent.keyDown(editor(), { key: 'Escape' })
    expect(screen.getByText(original.text)).toBeVisible()
    expect(screen.getByText(tr(author === 'user' ? 'research.library.readerName' : 'research.library.agent'))).toBeVisible()
    expect(screen.getByText(tr('research.library.editedNote', {
      date: new Date('2026-06-21T14:00:00.000Z').toLocaleString(),
    }))).toBeVisible()
    expect(screen.getByRole('textbox')).toHaveValue('Separate new note')
    expect(edit()).toHaveFocus()
    fireEvent.click(edit())
    expect(editor()).toHaveValue(original.text)
    fireEvent.click(button(tr('common.cancel')))
    expect(props.onEdit).not.toHaveBeenCalled()
    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onClear).not.toHaveBeenCalled()
  })

  it('requires the exact cited source revision, keeps the draft while busy and sends no replacement evidence', async () => {
    const original = note({ author: 'agent' })
    const { props, rerender } = setup(verified(), [original])
    rerender(<PaperNotes {...props} selected={undefined} />)
    fireEvent.click(edit())
    changeEdit('Clarification')
    expect(saveEdit()).toBeDisabled()
    fireEvent.submit(editor().closest('form')!)
    expect(props.onEdit).not.toHaveBeenCalled()
    const other = detail({ notes: [original], attachments: [{ ...props.paper.attachments[0]!, revision: 'stale' }] })
    rerender(<PaperNotes {...props} paper={other} />)
    expect(saveEdit()).toBeDisabled()
    rerender(<PaperNotes {...props} busy />)
    expect(editor()).toBeDisabled()
    expect(saveEdit()).toBeDisabled()
    expect(button(tr('common.cancel'))).toBeDisabled()
    expect(button(tr('research.library.removeNote'))).toBeDisabled()
    rerender(<PaperNotes {...props} />)
    expect(editor()).toHaveValue('Clarification')
    const key = { key: 'Enter', ctrlKey: true }
    await act(async () => { fireEvent.keyDown(editor(), key) })
    await act(async () => { fireEvent.click(saveEdit()) })
    const first = props.onEdit.mock.calls[0]!
    expect(first).toEqual([original.id, {
      text: 'Clarification', expectedRevision: props.paper.revision, requestId: expect.any(String),
    }])
    expect(props.onEdit.mock.calls[1]).toEqual(first)
    expect(props.onClear).not.toHaveBeenCalled()
    expect(props.onSave).not.toHaveBeenCalled()
    changeEdit('Correction')
    props.onEdit.mockResolvedValueOnce(true)
    fireEvent.keyDown(editor(), { key: 'Enter', metaKey: true })
    await waitFor(() => expect(edit()).toBeEnabled())
    expect(props.onEdit.mock.calls[2]![1].requestId).not.toBe(first[1].requestId)
    expect(original).toEqual(note({ author: 'agent' }))
  })

  it('restores an older inline draft after changing papers and clears it on revocation', () => {
    const notes = Array.from({ length: 21 }, (_, i) => note({ id: 'n' + i, text: 'Note ' + i }))
    const { controller: owner, api } = client()
    const { props, rerender } = setup(undefined, notes)
    rerender(<PaperNotes {...props} api={api} />)
    fireEvent.click(button(tr('research.library.more')))
    fireEvent.click(screen.getAllByRole('button', { name: tr('research.library.editNote') })[20]!)
    fireEvent.change(screen.getByDisplayValue('Note 0'), { target: { value: 'Private draft' } })
    rerender(<PaperNotes {...props} api={api} paper={{ ...props.paper, id: 'other' }} />)
    expect(screen.queryByDisplayValue('Private draft')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('')
    rerender(<PaperNotes {...props} key="back" api={api} />)
    expect(screen.getByDisplayValue('Private draft')).toBeVisible()
    fireEvent.click(button(tr('common.cancel')))
    expect(screen.getByText('Note 0')).toBeVisible()
    write('Still private')
    act(() => owner.abort())
    expect(screen.queryByDisplayValue('Still private')).toBeNull()
    expect(save()).toBeDisabled()
    expect(props.onEdit).not.toHaveBeenCalled()
  })

  it('restores a distant inline draft without fetching intermediate pages or changing the next offset', async () => {
    const { api, controller } = client()
    const newest = note({ id: 'latest', text: 'Latest note' })
    const older = note({ id: 'older', text: 'Older note' })
    const oldest = note({ id: 'oldest', text: 'Oldest note' })
    const { props, rerender } = setup()
    const paper = detail({ notes: [newest], noteCount: 3 })
    const open = (key: string) => rerender(<PaperNotes {...props} key={key} api={api} paper={paper} />)
    open('first')
    const page = { id: paper.id, revision: paper.revision, kind: 'notes', total: 3 }
    const first = { ...page, offset: 1, items: [older] }
    const second = { ...page, offset: 2, items: [oldest] }
    api.post.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
      .mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const more = () => act(async () => { fireEvent.click(button(tr('research.library.more'))) })
    write('New draft')
    await more()
    await more()
    expect(screen.getAllByRole('listitem').map(row => row.querySelector('p')?.textContent))
      .toEqual(['Latest note', 'Older note', 'Oldest note'])
    const item = screen.getByText('Oldest note').closest('li')!
    fireEvent.click(within(item).getByRole('button', { name: tr('research.library.editNote') }))
    fireEvent.change(within(item).getByRole('textbox'), { target: { value: 'Private edit' } })
    rerender(<PaperNotes {...props} key="other" api={api} paper={detail({ id: 'other' })} />)
    expect(screen.queryByDisplayValue('Private edit')).toBeNull()
    open('again')
    expect(screen.getByDisplayValue('Private edit')).toBeVisible()
    expect(screen.getByDisplayValue('New draft')).toBeDisabled()
    expect(screen.queryByText('Older note')).toBeNull()
    expect(api.post).toHaveBeenCalledTimes(2)
    await more()
    expect(api.post).toHaveBeenLastCalledWith('edition/history',
      { expectedRevision: 'rev1', kind: 'notes', offset: 1 }, expect.any(AbortSignal))
    await more()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getAllByDisplayValue('Private edit')).toHaveLength(1)
    await act(async () => { fireEvent.click(saveEdit()) })
    expect(props.onEdit).toHaveBeenCalledWith('oldest', expect.objectContaining({
      expectedRevision: 'rev1', text: 'Private edit',
    }))
    act(() => controller.abort())
    expect(screen.queryByDisplayValue('Private edit')).toBeNull()
    expect(screen.queryByDisplayValue('New draft')).toBeNull()
    expect(screen.queryByText('Older note')).toBeNull()
  })

  it('retries a lost page without exposing the failure body and blocks history after revocation', async () => {
    const { api, controller } = client()
    const { props, rerender } = setup()
    const paper = detail({ notes: [], noteCount: 3 })
    rerender(<PaperNotes {...props} api={api} paper={paper} />)
    expect(screen.queryByText(tr('research.library.noNotes'))).toBeNull()
    const receipt = pending<unknown>()
    api.post.mockRejectedValueOnce(new TypeError('Private failure')).mockResolvedValueOnce({
      id: paper.id, revision: paper.revision, kind: 'notes', total: 3, offset: 0, items: [note()],
    }).mockReturnValueOnce(receipt.promise)
    const more = tr('research.library.more')
    fireEvent.click(button(more))
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.error'))
    expect(document.body).not.toHaveTextContent('Private failure')
    fireEvent.click(button(tr('common.retry')))
    await screen.findByText(note().text)
    expect(api.post.mock.calls[1]![1]).toEqual(api.post.mock.calls[0]![1])
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(button(more))
    const signal = api.post.mock.calls[2]![2] as AbortSignal
    expect(button(more)).toBeDisabled()
    act(() => controller.abort())
    expect(signal.aborted).toBe(true)
    await act(async () => receipt.resolve({
      id: paper.id, revision: paper.revision, kind: 'notes', total: 3, offset: 1,
      items: [note({ id: 'old', text: 'Late note' })],
    }))
    expect(screen.queryByText('Late note')).toBeNull()
    expect(api.post).toHaveBeenCalledTimes(3)
  })

  it('checks all selected paper revisions for a multi-source note without copying references into the edit', async () => {
    const linked = note().links[0]!
    const other = { ...linked, ref: { ...linked.ref, sourceId: 'second' } }
    const { props, rerender } = setup(undefined, [note({ links: [linked, other] })])
    fireEvent.click(edit())
    changeEdit('Two cited papers')
    expect(saveEdit()).toBeDisabled()
    const pick = { id: 'edition-2', sourceId: 'second', revision: 'rev2', sourceRevision: 'old' }
    rerender(<PaperNotes {...props} picks={[pick]} />)
    expect(saveEdit()).toBeDisabled()
    rerender(<PaperNotes {...props} picks={[{ ...pick, sourceRevision: other.ref.revision }]} />)
    expect(saveEdit()).toBeEnabled()
    await act(async () => { fireEvent.click(saveEdit()) })
    expect(props.onEdit).toHaveBeenCalledExactlyOnceWith('note1', {
      expectedRevision: props.paper.revision, text: 'Two cited papers', requestId: expect.any(String),
    })
  })

  it('never submits an edit to a different note or a superseding revision', () => {
    const { props, rerender } = setup(undefined, [note({ id: 'a' }), note({ id: 'b' })])
    const actions = screen.getAllByRole('button', { name: tr('research.library.editNote') })
    fireEvent.click(actions[0]!)
    changeEdit('Only for the second note')
    expect(actions[1]).toBeDisabled()
    rerender(<PaperNotes {...props} paper={{ ...props.paper, revision: 'rev2' }} />)
    expect(screen.queryByDisplayValue('Only for the second note')).toBeNull()
    expect(props.onEdit).not.toHaveBeenCalled()
  })

  it('shows recent notes first, verifies the saved reference, and requests deletion by note ID', () => {
    const notes = Array.from({ length: 21 }, (_, i) => note({ id: 'n' + i, text: 'Note ' + i, author: i ? 'agent' : 'user' }))
    const { props, rerender } = setup(undefined, notes)
    expect(screen.getAllByRole('listitem')).toHaveLength(20)
    expect(screen.queryByText('Note 0')).toBeNull()
    const latest = within(screen.getAllByRole('listitem')[0]!)
    expect(latest.getByText('Note 20')).toBeInTheDocument()
    expect(latest.getByText(tr('research.library.agent'))).toBeInTheDocument()
    const label = tr('research.library.relation.supports') + ' · ' + tr('research.library.verify')
    fireEvent.click(latest.getByRole('button', { name: label }))
    expect(props.onVerify).toHaveBeenCalledWith(notes[20]!.links[0]!.ref)
    fireEvent.click(latest.getByRole('button', { name: tr('research.library.removeNote') }))
    expect(props.onRemove).toHaveBeenCalledWith('n20')
    fireEvent.click(button(tr('research.library.more')))
    expect(screen.getAllByRole('listitem')).toHaveLength(21)
    expect(screen.getByText('Note 0')).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.readerName'))).toBeInTheDocument()
    write('Draft')
    rerender(<PaperNotes {...props} busy />)
    expect(save()).toBeDisabled()
    expect(latest.getByRole('button', { name: tr('research.library.removeNote') })).toBeDisabled()
  })
})
