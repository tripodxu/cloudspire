import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { PaperDetails } from '@/components/research/library/PaperDetails'
import { attachment, button, client, detail, note, pending, tr, verified } from '@/components/research/library/details.testHelpers'
import { pickOf, type Detail, type SourceSelection } from '@/components/research/library/libraryApi'
import { useUIStore } from '@/stores/uiStore'

function setup(paper: Detail = detail(), picks: SourceSelection[] = []) {
  const { controller, api } = client()
  const toast = vi.spyOn(useUIStore.getState(), 'addToast').mockImplementation(() => {})
  const props = {
    api, paper, picks, busy: false, onChange: vi.fn().mockResolvedValue(true),
    onUpdated: vi.fn(), onRemove: vi.fn(), onOriginal: vi.fn(), onNavigate: vi.fn(), onAttach: vi.fn(),
  }
  return { ...render(<PaperDetails {...props} />), api, props, toast, controller }
}

const radio = (name: string) => screen.getByRole('radio', { name })
const click = (name: string) => fireEvent.click(button(name))
const dialog = () => within(screen.getByRole('dialog'))
const confirm = (name: string) => fireEvent.click(dialog().getByRole('button', { name }))
const cancel = () => confirm(tr('common.cancel'))
const intent = { requestId: expect.any(String), expectedRevision: 'rev1' }

describe('PaperDetails', () => {
  it('distinguishes an index abstract and opens an existing source-linked note from the overview', () => {
    const paper = detail({ notes: [note()], citation: { title: 'Article', abstract: 'A bibliographic lead', source: 'crossref' } })
    const { props, api } = setup(paper, [pickOf(paper, paper.attachments[0])])
    expect(screen.getByText(tr('research.library.abstractLead'))).toBeVisible()
    const notes = screen.getByRole('region', { name: tr('research.library.linkedNotes') })
    expect(notes).toHaveTextContent('A claim')
    expect(notes).toHaveTextContent(tr('research.library.kind.claim'))
    expect(notes).toHaveTextContent(tr('research.library.readerName'))
    fireEvent.click(within(notes).getByText(tr('research.library.jumpPage', { page: 7 })))
    expect(props.onOriginal).toHaveBeenCalledExactlyOnceWith('attachment', verified().ref)
    expect(props.onChange).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('marks agent hypotheses and never displays the former PDF page as a jump into its replacement', () => {
    const paper = detail({
      attachments: [attachment({ revision: 'e'.repeat(64) })],
      notes: [note({ author: 'agent', kind: 'hypothesis', text: 'An open question' })],
    })
    const { props, api } = setup(paper)
    const notes = screen.getByRole('region', { name: tr('research.library.linkedNotes') })
    expect(notes).toHaveTextContent(tr('research.library.kind.hypothesis'))
    expect(notes).toHaveTextContent(tr('research.library.agent'))
    expect(within(notes).queryByText(tr('research.library.jumpPage', { page: 7 }))).toBeNull()
    fireEvent.click(within(notes).getByRole('button', {
      name: tr('research.library.relation.supports') + ' · ' + tr('research.library.verify'),
    }))
    expect(props.onOriginal).toHaveBeenCalledExactlyOnceWith('attachment', verified().ref)
    expect(props.onChange).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('keeps the compared PDF as the reading target when several files share one edition', async () => {
    const first = attachment()
    const second = attachment({ sourceId: 'second', revision: 'e'.repeat(64), name: 'Another copy.pdf' })
    const paper = detail({ attachments: [first, second] })
    const pick = pickOf(paper, second)
    const { props, api, rerender } = setup(paper, [pickOf(paper, first), pick])
    rerender(<PaperDetails {...props} openView={{ tab: 'overview', pick }} />)
    rerender(<PaperDetails {...props} />)
    expect(api.post).not.toHaveBeenCalled()
    const hit = verified(second)
    api.post.mockResolvedValue({ records: [{ ...hit.anchor, ref: hit.ref, quote: hit.quote }], incomplete: false })
    fireEvent.click(radio(tr('research.library.readingTab')))
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('read', expect.objectContaining({ sourceId: 'second' }), expect.anything()))
    expect(props.onChange).not.toHaveBeenCalled()
  })

  it('opens a single available PDF from the reading tab only on an explicit selection', async () => {
    const paper = detail()
    const { props, api } = setup(paper)
    expect(props.onChange).not.toHaveBeenCalled()
    props.onChange.mockResolvedValueOnce(false)
    await act(async () => { fireEvent.click(radio(tr('research.library.selectRead'))) })
    expect(props.onChange).toHaveBeenCalledWith([pickOf(paper, paper.attachments[0])])
    expect(api.post).not.toHaveBeenCalled()
    expect(radio(tr('research.library.details'))).toHaveAttribute('aria-checked', 'true')
  })

  it('shows the abstract, filters by an existing tag and saves only reading status from the overview', async () => {
    const paper = detail({ citation: { ...detail().citation, abstract: 'Study abstract' } })
    const { props, rerender, api } = setup(paper)
    const onFilter = vi.fn()
    rerender(<PaperDetails {...props} onFilter={onFilter} />)
    expect(screen.getByText('Study abstract')).toBeVisible()
    click(tr('research.library.filterBy', { field: tr('research.library.tag'), value: 'Tag A' }))
    expect(onFilter).toHaveBeenLastCalledWith({ tag: 'Tag A' })
    api.update.mockResolvedValue({ id: paper.id, revision: 'new' })
    fireEvent.change(screen.getByRole('combobox', { name: tr('research.library.status') }), { target: { value: 'reading' } })
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledWith(paper.id, { ...intent, labels: { status: 'reading' } })
  })

  it('replaces only this edition in the selection and never opens a denied pick', async () => {
    const paper = detail()
    const file = paper.attachments[0]!
    const other = { id: 'other', sourceId: 'other', revision: 'revision' }
    const old = { ...pickOf(paper, file), sourceRevision: 'f'.repeat(64) }
    const { props, api } = setup(paper, [old, other])
    expect(radio(tr('research.library.readingTab'))).toBeDisabled()
    props.onChange.mockResolvedValueOnce(false)
    await act(async () => { click(tr('research.library.selectPdf')) })
    expect(props.onChange).toHaveBeenCalledWith([other, {
      id: paper.id, revision: paper.revision, sourceId: file.sourceId, sourceRevision: file.revision,
    }])
    expect(props.onOriginal).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    await act(async () => { click(tr('research.library.selectPdf')) })
    expect(props.onOriginal).toHaveBeenCalledWith(file.sourceId, undefined)
  })

  it('ignores a late selection receipt if the grant ended while choosing the file', async () => {
    const { props, controller } = setup()
    const choice = pending<boolean>()
    props.onChange.mockReturnValue(choice.promise)
    click(tr('research.library.selectPdf'))
    controller.abort()
    await act(async () => choice.resolve(true))
    expect(props.onOriginal).not.toHaveBeenCalled()
  })

  it.each(['unmount', 'tab', 'revision'])('ignores a late PDF selection after a change of %s', async change => {
    const { props, unmount, rerender } = setup()
    const choice = pending<boolean>()
    props.onChange.mockReturnValue(choice.promise)
    click(tr('research.library.selectPdf'))
    if (change === 'unmount') unmount()
    if (change === 'tab') fireEvent.click(radio(tr('research.library.edit')))
    if (change === 'revision') rerender(<PaperDetails {...props} paper={detail({ revision: 'rev2' })} />)
    await act(async () => choice.resolve(true))
    expect(props.onOriginal).not.toHaveBeenCalled()
  })

  it('does not let an outdated edition or attachment revision activate the reader', () => {
    const paper = detail()
    const pick = pickOf(paper, paper.attachments[0])
    const { props, api, rerender } = setup(paper, [{ ...pick, revision: 'old' }])
    expect(radio(tr('research.library.readingTab'))).toBeDisabled()
    rerender(<PaperDetails {...props} picks={[{ ...pick, sourceRevision: 'old' }]} />)
    expect(radio(tr('research.library.readingTab'))).toBeDisabled()
    rerender(<PaperDetails {...props} picks={[pick]} />)
    expect(radio(tr('research.library.readingTab'))).toBeEnabled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('reads either already selected PDF for the same edition without replacing the agent selection', async () => {
    const first = attachment()
    const second = attachment({ sourceId: 'second', revision: 'e'.repeat(64), name: 'Another copy.pdf' })
    const paper = detail({ attachments: [first, second] })
    const picks = [pickOf(paper, first), pickOf(paper, second)]
    const { props, api, rerender } = setup(paper, picks)
    const hit = verified(second)
    api.post.mockResolvedValue({ records: [{ ...hit.anchor, ref: hit.ref, quote: hit.quote }], incomplete: false })
    const readers = screen.getAllByRole('button', { name: tr('research.library.readingTab') })
    expect(readers).toHaveLength(2)
    fireEvent.click(readers[1]!)
    expect(await screen.findByText(hit.quote)).toBeVisible()
    expect(api.post).toHaveBeenCalledWith('read', expect.objectContaining({ sourceId: 'second' }), expect.anything())
    expect(props.onChange).not.toHaveBeenCalled()
    click(tr('research.library.reader.verify'))
    expect(props.onOriginal).toHaveBeenCalledWith('second', hit.ref)
    // Removing the active copy cannot silently redirect its quotes to the other PDF.
    rerender(<PaperDetails {...props} picks={[picks[0]!]} />)
    expect(screen.queryByText(hit.quote)).toBeNull()
    expect(radio(tr('research.library.details'))).toHaveAttribute('aria-checked', 'true')
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it.each(['clear selection', 'change revision'] as const)('drops the excerpt on %s while preserving the user draft', async change => {
    const paper = detail()
    const mark = verified()
    const { props, api, rerender } = setup(paper, [pickOf(paper, paper.attachments[0])])
    api.post.mockResolvedValueOnce({
      records: [{ ...mark.anchor, ref: mark.ref, quote: mark.quote, truncated: false }], incomplete: false,
    }).mockResolvedValueOnce(mark)
    const overview = radio(tr('research.library.details'))
    overview.focus()
    fireEvent.keyDown(overview, { key: 'ArrowRight' })
    await screen.findByText(mark.quote)
    click(tr('research.library.reader.verify'))
    expect(props.onOriginal).toHaveBeenCalledWith(mark.ref.sourceId, mark.ref)
    click(tr('research.library.reader.annotate'))
    await screen.findByRole('combobox', { name: tr('research.library.noteKind') })
    expect(screen.getByText(mark.quote)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'claim' } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Reader draft' } })
    expect(button(tr('research.library.saveNote'))).toBeEnabled()
    const next = detail({ attachments: [attachment({ revision: 'e'.repeat(64) })] })
    rerender(change === 'clear selection' ? <PaperDetails {...props} picks={[]} />
      : <PaperDetails {...props} paper={next} picks={[pickOf(next, next.attachments[0])]} />)
    expect(screen.queryByText(mark.quote)).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('Reader draft')
    expect(button(tr('research.library.saveNote'))).toBeDisabled()
    rerender(<PaperDetails {...props} />)
    expect(screen.queryByText(mark.quote)).toBeNull()
  })

  it('selects the cited attachment for a saved note and confirms removal of only that note', async () => {
    const paper = detail({ notes: [note()] })
    const { props, api } = setup(paper)
    fireEvent.click(radio(tr('research.library.notes', { count: 1 })))
    click(tr('research.library.relation.supports') + ' · ' + tr('research.library.verifySelect'))
    await waitFor(() => expect(props.onOriginal).toHaveBeenCalledWith('attachment', verified().ref))
    expect(props.onChange).toHaveBeenCalledWith([pickOf(paper, paper.attachments[0])])
    const remove = tr('research.library.removeNote')
    click(remove)
    expect(dialog().getByText(tr('research.library.removeNoteHint'))).toBeInTheDocument()
    cancel()
    expect(api.post).not.toHaveBeenCalled()
    click(remove)
    confirm(remove)
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledWith('edition/notes/note1', intent)
    expect(api.remove).not.toHaveBeenCalled()
  })

  it('retries a lost edit receipt using the same PATCH key and never rewrites attribution or links', async () => {
    const paper = detail({ notes: [note({ author: 'agent' })] })
    const { api, props, toast } = setup(paper, [pickOf(paper, paper.attachments[0])])
    api.update.mockRejectedValueOnce(new TypeError('Disconnected')).mockResolvedValueOnce({
      id: paper.id, revision: 'rev2', noteId: 'note1',
    })
    fireEvent.click(radio(tr('research.library.notes', { count: 1 })))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New note draft' } })
    click(tr('research.library.editNote'))
    const row = within(screen.getByRole('listitem'))
    fireEvent.change(row.getByRole('textbox'), { target: { value: 'Edited by reader' } })
    click(tr('common.save'))
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.error'))
    expect(row.getByRole('textbox')).toHaveValue('Edited by reader')
    expect(props.onUpdated).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(api.update).toHaveBeenCalledExactlyOnceWith('edition/notes/note1', { ...intent, text: 'Edited by reader' })
    click(tr('common.save'))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.update.mock.calls[1]).toEqual(api.update.mock.calls[0])
    expect(api.post).not.toHaveBeenCalled()
    expect(api.remove).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('New note draft')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('preserves a failed new-note draft and its retry key only for this edition and live grant', async () => {
    const { api, props, controller, rerender } = setup()
    api.post.mockRejectedValueOnce(new TypeError('Offline')).mockResolvedValueOnce({
      id: props.paper.id, revision: 'rev2', noteId: 'created',
    })
    const notes = () => fireEvent.click(radio(tr('research.library.notes', { count: 0 })))
    notes()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'For this edition only' } })
    click(tr('research.library.saveNote'))
    await screen.findByRole('alert')
    fireEvent.click(radio(tr('research.library.details')))
    notes()
    expect(screen.getByRole('textbox')).toHaveValue('For this edition only')
    rerender(<PaperDetails {...props} key="other" paper={detail({ id: 'other' })} />)
    notes()
    expect(screen.getByRole('textbox')).toHaveValue('')
    rerender(<PaperDetails {...props} key="back" />)
    notes()
    expect(screen.getByRole('textbox')).toHaveValue('For this edition only')
    click(tr('research.library.saveNote'))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0])
    expect(api.post).toHaveBeenCalledWith('edition/notes', { ...intent, kind: 'note', text: 'For this edition only', links: [] })
    expect(screen.getByRole('textbox')).toHaveValue('')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Private' } })
    act(() => controller.abort())
    rerender(<PaperDetails {...props} key="reopened" api={client().api} />)
    notes()
    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  it('does not discard the edited text on a mismatched receipt', async () => {
    const paper = detail({ notes: [note({ kind: 'note', links: [] })] })
    const { api, props } = setup(paper)
    api.update.mockResolvedValue({ id: 'edition', revision: 'rev2', noteId: 'another-note' })
    fireEvent.click(radio(tr('research.library.notes', { count: 1 })))
    click(tr('research.library.editNote'))
    const field = within(screen.getByRole('listitem')).getByRole('textbox')
    fireEvent.change(field, { target: { value: 'Retain after a wrong receipt' } })
    click(tr('common.save'))
    await screen.findByRole('alert')
    expect(field).toHaveValue('Retain after a wrong receipt')
    expect(props.onUpdated).not.toHaveBeenCalled()
    click(tr('common.cancel'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('cannot switch notes or lose an unrelated new draft while an edit is saving', async () => {
    const paper = detail({ notes: [note({ links: [], kind: 'note' })] })
    const { api, props, rerender } = setup(paper)
    const save = pending<unknown>()
    api.update.mockReturnValueOnce(save.promise)
    const notes = () => fireEvent.click(radio(tr('research.library.notes', { count: 1 })))
    notes()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My other draft' } })
    click(tr('research.library.editNote'))
    const editor = within(screen.getByRole('listitem')).getByRole('textbox')
    fireEvent.change(editor, { target: { value: 'Another thought' } })
    click(tr('common.save'))
    expect(button(tr('common.save'))).toBeDisabled()
    expect(button(tr('common.cancel'))).toBeDisabled()
    fireEvent.submit(editor.closest('form')!)
    expect(api.update).toHaveBeenCalledOnce()
    await act(async () => save.resolve({ id: 'edition', revision: 'rev2', noteId: 'note1' }))
    rerender(<PaperDetails {...props} key="after" paper={{ ...paper, revision: 'rev2' }} />)
    notes()
    expect(screen.getByRole('textbox')).toHaveValue('My other draft')
    expect(api.update).toHaveBeenCalledOnce()
  })

  it('keeps the reparse dialog open with the translated write error, then closes after a successful retry', async () => {
    const { props, api } = setup()
    const reparse = tr('research.library.reparse')
    api.get.mockResolvedValueOnce({ ocr: { available: false } })
    api.post.mockRejectedValueOnce(new ApiError(409, { message: 'Private reparse diagnostic' })).mockResolvedValueOnce({})
    await act(async () => { click(reparse) })
    confirm(reparse)
    expect(await dialog().findByRole('alert')).toHaveTextContent(tr('research.library.changed'))
    expect(document.body).not.toHaveTextContent('Private reparse diagnostic')
    expect(props.onUpdated).not.toHaveBeenCalled()
    confirm(reparse)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(props.onUpdated).toHaveBeenCalledOnce()
  })

  it('confirms linked attachment revocation without sending any path or deleting the edition', async () => {
    const linked = attachment({ sourceId: 'linked', storage: 'external' })
    const { props, api } = setup(detail({ attachments: [linked] }))
    const label = tr('research.library.revoke')
    click(label)
    expect(dialog().getByText(tr('research.library.revokeHint'))).toBeInTheDocument()
    cancel()
    expect(api.post).not.toHaveBeenCalled()
    click(label)
    confirm(label)
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledWith('edition/revoke/linked', intent)
    expect(api.remove).not.toHaveBeenCalled()
    expect(props.onRemove).not.toHaveBeenCalled()
  })

  it('pages metadata history and keeps raw and unknown extension fields out of the view', () => {
    const alternatives = Array.from({ length: 21 }, (_, i) => ({
      origin: 'previous', at: '2026-01-02T12:00:00.000Z',
      citation: { title: 'Prior ' + i, raw: 'Hidden input', extension: { nested: 'Private' } },
    }))
    setup(detail({ alternatives }))
    fireEvent.click(screen.getByText(tr('research.library.provenance', { count: 21 })))
    const title = tr('research.library.citationTitle')
    expect(screen.getByText(title + ' · ' + tr('research.library.source.user'))).toBeVisible()
    expect(screen.getByText(title + ' · Prior 20')).toBeVisible()
    expect(screen.queryByText(title + ' · Prior 0')).toBeNull()
    expect(document.body).not.toHaveTextContent('Hidden input')
    expect(document.body).not.toHaveTextContent('Private')
    click(tr('research.library.more'))
    expect(screen.getByText(title + ' · Prior 0')).toBeVisible()
    expect(screen.queryByRole('button', { name: tr('research.library.more') })).toBeNull()
  })

  it('keeps history behind the notes tab and stops offering more pages after an access denial', async () => {
    const { api } = setup(detail({ noteCount: 2, notes: [note()] }))
    api.post.mockRejectedValueOnce(new ApiError(403, { message: 'Private denial' }))
    fireEvent.click(radio(tr('research.library.notes', { count: 2 })))
    expect(api.post).not.toHaveBeenCalled()
    click(tr('research.library.more'))
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.unauthorized'))
    expect(api.post).toHaveBeenCalledExactlyOnceWith('edition/history',
      { expectedRevision: 'rev1', kind: 'notes', offset: 1 }, expect.any(AbortSignal))
    expect(document.body).not.toHaveTextContent('Private denial')
    expect(screen.queryByRole('button', { name: tr('research.library.more') })).toBeNull()
    expect(screen.queryByRole('button', { name: tr('common.retry') })).toBeNull()
  })

  it('uses the full counts and fetches exactly one earlier page of candidates per click, newest first', async () => {
    const candidate = (title: string) => ({ origin: 'previous', citation: { title }, at: '2026-01-02' })
    const { api } = setup(detail({ noteCount: 500, alternativeCount: 4, alternatives: [candidate('Fourth')] }))
    expect(radio(tr('research.library.notes', { count: 500 }))).toBeEnabled()
    fireEvent.click(screen.getByText(tr('research.library.provenance', { count: 4 })))
    expect(api.post).not.toHaveBeenCalled()
    const page = { id: 'edition', revision: 'rev1', kind: 'alternatives', total: 4 }
    const receipt = pending<unknown>()
    api.post.mockReturnValueOnce(receipt.promise)
      .mockResolvedValueOnce({ ...page, offset: 3, items: [candidate('First')] })
    const more = tr('research.library.more')
    click(more)
    expect(button(more)).toBeDisabled()
    expect(api.post).toHaveBeenCalledExactlyOnceWith('edition/history',
      { expectedRevision: 'rev1', kind: 'alternatives', offset: 1 }, expect.any(AbortSignal))
    await act(async () => receipt.resolve({ ...page, offset: 1, items: [candidate('Second'), candidate('Third')] }))
    expect(api.post).toHaveBeenCalledOnce()
    await act(async () => { click(more) })
    expect(api.post).toHaveBeenLastCalledWith('edition/history',
      { expectedRevision: 'rev1', kind: 'alternatives', offset: 3 }, expect.any(AbortSignal))
    const title = tr('research.library.citationTitle') + ' · '
    const entries = screen.getAllByText(/ · (First|Second|Third|Fourth)$/u)
    expect(entries.map(node => node.textContent)).toEqual(['Fourth', 'Third', 'Second', 'First'].map(item => title + item))
    expect(screen.queryByRole('button', { name: more })).toBeNull()
  })

  it.each([
    { id: 'different' }, { revision: 'rev0' }, { kind: 'notes' }, { offset: 0 }, { total: 3 }, { items: [] },
    { items: [{ citation: { title: 'Rejected candidate' } }, { citation: { title: 'Overflow' } }] },
  ])('rejects a mismatched or non-advancing candidate page %j and keeps its offset for retry', async invalid => {
    const candidate = { origin: 'previous', citation: { title: 'Rejected candidate' }, at: '2026-01-02' }
    const { api } = setup(detail({ alternativeCount: 2, alternatives: [{ ...candidate, citation: { title: 'Current' } }] }))
    fireEvent.click(screen.getByText(tr('research.library.provenance', { count: 2 })))
    const page = { id: 'edition', revision: 'rev1', kind: 'alternatives', offset: 1, total: 2 }
    api.post.mockResolvedValueOnce({ ...page, items: [candidate], ...invalid })
      .mockResolvedValueOnce({ ...page, items: [{ ...candidate, citation: { title: 'Accepted candidate' } }] })
    click(tr('research.library.more'))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(document.body).not.toHaveTextContent('Rejected candidate')
    click(tr('common.retry'))
    await screen.findByText(/ · Accepted candidate$/u)
    expect(api.post.mock.calls[1]![1]).toEqual(api.post.mock.calls[0]![1])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['revision', 'edition', 'grant', 'unmount'] as const)('discards a delayed history response after a change of %s', async change => {
    const candidate = { origin: 'previous', citation: { title: 'Visible' }, at: '2026-01-02' }
    const paper = detail({ alternativeCount: 2, alternatives: [candidate] })
    const { api, props, controller, rerender, unmount } = setup(paper)
    const receipt = pending<unknown>()
    api.post.mockReturnValueOnce(receipt.promise)
    fireEvent.click(screen.getByText(tr('research.library.provenance', { count: 2 })))
    click(tr('research.library.more'))
    const signal = api.post.mock.calls[0]![2] as AbortSignal
    if (change === 'grant') act(() => controller.abort())
    else if (change === 'unmount') unmount()
    else {
      const update = change === 'edition' ? { id: 'second' } : { revision: 'rev2' }
      rerender(<PaperDetails {...props} paper={{ ...paper, ...update }} />)
    }
    expect(signal.aborted).toBe(true)
    await act(async () => receipt.resolve({
      id: 'edition', revision: 'rev1', kind: 'alternatives', offset: 1, total: 2,
      items: [{ ...candidate, citation: { title: 'Late private data' } }],
    }))
    expect(document.body).not.toHaveTextContent('Late private data')
    expect(api.post).toHaveBeenCalledOnce()
  })

  it.each([undefined, {}, { id: 'other', revision: 'new' }, { id: 'edition', revision: '' }])(
    'preserves the editor and retry id when the service returns an invalid save receipt %#', async wrong => {
      const { props, api } = setup()
      api.update.mockResolvedValueOnce(wrong).mockResolvedValueOnce({ id: 'edition', revision: 'next' })
      fireEvent.click(radio(tr('research.library.edit')))
      const label = tr('research.library.citationTitle')
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'Private working title' } })
      await act(async () => { click(tr('common.save')) })
      expect(props.onUpdated).not.toHaveBeenCalled()
      fireEvent.click(radio(tr('research.library.details')))
      fireEvent.click(radio(tr('research.library.edit')))
      expect(screen.getByLabelText(label)).toHaveValue('Private working title')
      await act(async () => { click(tr('common.save')) })
      expect(api.update.mock.calls[1]).toEqual(api.update.mock.calls[0])
      expect(props.onUpdated).toHaveBeenCalledOnce()
    },
  )

  it('restores the last submitted query across notes by re-reading, and forgets it when the file leaves the selection', async () => {
    const paper = detail()
    const pick = pickOf(paper, paper.attachments[0])
    const { api, props, rerender } = setup(paper, [pick])
    api.post.mockImplementation(async path => path === 'search'
      ? { status: 'ok', page: { refs: [], incomplete: false } } : { records: [], incomplete: false })
    const read = () => fireEvent.click(radio(tr('research.library.readingTab')))
    const notes = () => fireEvent.click(radio(tr('research.library.notes', { count: 0 })))
    const field = () => screen.getByPlaceholderText(tr('research.library.reader.query'))
    read()
    fireEvent.change(field(), { target: { value: 'local finding' } })
    await act(async () => click(tr('research.library.reader.search')))
    fireEvent.change(field(), { target: { value: 'unsubmitted' } })
    notes()
    expect(api.post.mock.calls[1]![2].aborted).toBe(true)
    await act(async () => { read() })
    expect(field()).toHaveValue('local finding')
    expect(api.post.mock.calls[2]!.slice(0, 2)).toEqual(api.post.mock.calls[1]!.slice(0, 2))
    notes()
    rerender(<PaperDetails {...props} picks={[]} />)
    rerender(<PaperDetails {...props} />)
    await act(async () => { read() })
    expect(field()).toHaveValue('')
    expect(api.post.mock.calls.at(-1)?.[0]).toBe('read')
  })

  it('updates only the favorite flag and leaves unsaved metadata alone', async () => {
    const { props, api } = setup()
    api.update.mockResolvedValue({ id: props.paper.id, revision: 'rev2' })
    fireEvent.click(radio(tr('research.library.edit')))
    expect(button(tr('research.library.favorite'))).toBeDisabled()
    fireEvent.click(radio(tr('research.library.details')))
    await act(async () => { click(tr('research.library.favorite')) })
    expect(api.update).toHaveBeenCalledExactlyOnceWith(props.paper.id, { ...intent, labels: { favorite: true } })
    expect(props.onUpdated).toHaveBeenCalledOnce()
  })

  it('requires confirmation to delete an edition, prevents duplicate requests and waits for its receipt', async () => {
    const { api, props } = setup()
    const label = tr('research.library.delete')
    const deletion = pending<void>()
    api.remove.mockReturnValue(deletion.promise)
    click(label)
    expect(dialog().getByText(tr('research.library.deleteHint'))).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(api.remove).not.toHaveBeenCalled()
    click(label)
    confirm(label)
    expect(api.remove).toHaveBeenCalledWith('edition', intent)
    expect(dialog().getByRole('button', { name: label })).toBeDisabled()
    expect(props.onRemove).not.toHaveBeenCalled()
    await act(async () => deletion.resolve())
    expect(props.onRemove).toHaveBeenCalledOnce()
    expect(props.onUpdated).not.toHaveBeenCalled()
    expect(api.remove).toHaveBeenCalledOnce()
  })

  it('shows stale-revision errors instead of reporting a failed delete as successful', async () => {
    const { api, props, toast } = setup()
    const label = tr('research.library.delete')
    api.remove.mockRejectedValue(new ApiError(409, { message: 'private diagnostic' }))
    click(label)
    confirm(label)
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.changed'))
    expect(document.body).not.toHaveTextContent('private diagnostic')
    expect(props.onRemove).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('navigates related editions, requires consent for a weak match, and undoes a specific group link', async () => {
    const paper = detail({
      versions: [
        { id: 'preprint', arxiv: '2401.12345v2', revision: 'rev2', sameWork: true, edition: 'preprint' },
        { id: 'candidate', title: 'Similar paper', revision: 'rev3', sameWork: false, edition: 'other' },
      ],
      merges: [{ id: 'link123', at: '2026-01-02', undone: 0 }, { id: 'oldLink', at: '2025-01-01', undone: 1 }],
    })
    const { props, api } = setup(paper)
    click('2401.12345v2')
    expect(props.onNavigate).toHaveBeenCalledWith('preprint')
    expect(api.post).not.toHaveBeenCalled()
    const merge = tr('research.library.merge')
    click(merge)
    expect(dialog().getByText(tr('research.library.mergeHint'))).toBeInTheDocument()
    cancel()
    expect(api.post).not.toHaveBeenCalled()
    click(merge)
    confirm(merge)
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledWith('merge', {
      ...intent, id: paper.id, targetId: 'candidate', targetRevision: 'rev3',
    })
    click(tr('common.undo'))
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledTimes(2))
    expect(api.post).toHaveBeenLastCalledWith('undo', { mergeId: 'link123', requestId: expect.any(String) })
  })

  it('reports candidate metadata without suggesting it replaced the current version', async () => {
    const { api, props, toast } = setup()
    const lookup = tr('research.library.enrich', { remote: 'Crossref' })
    api.post.mockResolvedValue({ status: 'ok', conflict: true })
    click(lookup)
    confirm(lookup)
    await waitFor(() => expect(props.onUpdated).toHaveBeenCalledOnce())
    expect(toast).toHaveBeenCalledExactlyOnceWith({ type: 'info', message: tr('research.library.lookupConflict') })
  })

  it('keeps metadata lookup opt-in and presents the retry delay without sending a PDF or note', async () => {
    const { api, props, toast } = setup()
    const lookup = tr('research.library.enrich', { remote: 'Crossref' })
    click(lookup)
    expect(screen.getByRole('dialog')).toHaveTextContent('10.1234/fixture')
    cancel()
    expect(api.post).not.toHaveBeenCalled()
    api.post.mockRejectedValue(new ApiError(429, { retryAfterMs: 2500 }))
    click(lookup)
    confirm(lookup)
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.limited'))
    expect(api.post).toHaveBeenCalledWith('edition/enrich', { ...intent, provider: 'crossref', network: true })
    expect(toast).toHaveBeenCalledWith({ type: 'error', message: tr('research.library.retryIn', { seconds: 3 }) })
    expect(props.onUpdated).not.toHaveBeenCalled()
  })
})

describe('Reader selection changes', () => {
  it('drops a previous search cursor even when viewing the page surrounding a match', async () => {
    const paper = detail()
    const hit = verified(paper.attachments[0])
    const pick = pickOf(paper, paper.attachments[0])
    const { api, props, rerender } = setup(paper, [pick])
    api.locate.mockResolvedValue(hit)
    api.post.mockImplementation(async (path, data) => {
      if (path === 'search') return { status: 'ok', page: data.cursor
        ? { refs: [hit.ref], incomplete: false } : { refs: [], incomplete: false, nextCursor: 'first-selection' } }
      return { records: data.page ? [{ ...hit.anchor, ref: hit.ref, quote: hit.quote }] : [], incomplete: false }
    })
    await act(async () => { fireEvent.click(radio(tr('research.library.readingTab'))) })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'result' } })
    await act(async () => click(tr('research.library.reader.search')))
    await act(async () => click(tr('research.library.reader.next')))
    await act(async () => click(tr('research.library.reader.context')))
    expect(button(tr('research.library.reader.backToMatches'))).toBeVisible()
    await act(async () => rerender(<PaperDetails {...props} picks={[pick, { id: 'other', sourceId: 'other', revision: 'rev' }]} />))
    expect(api.post).toHaveBeenLastCalledWith('search', expect.objectContaining({ query: 'result', cursor: undefined }), expect.anything())
    expect(button(tr('research.library.reader.previous'))).toBeDisabled()
  })

  it.each([false, true])('starts a fresh result page after the selection changes, including on tab return (%s)', async leave => {
    const paper = detail()
    const pick = pickOf(paper, paper.attachments[0])
    const { api, props, rerender } = setup(paper, [pick])
    api.post.mockImplementation(async (path, data) => path === 'search'
      ? { status: 'ok', page: { refs: [], incomplete: false, nextCursor: data.cursor ? undefined : 'cursor-for-A' } }
      : { records: [], incomplete: false })
    const read = () => fireEvent.click(radio(tr('research.library.readingTab')))
    read()
    fireEvent.change(screen.getByPlaceholderText(tr('research.library.reader.query')), { target: { value: 'Sample' } })
    await act(async () => click(tr('research.library.reader.search')))
    await act(async () => click(tr('research.library.reader.next')))
    expect(api.post.mock.calls.at(-1)?.[1].cursor).toBe('cursor-for-A')
    if (leave) fireEvent.click(radio(tr('research.library.notes', { count: 0 })))
    const extra = { id: 'other', sourceId: 'other', revision: 'rev' }
    await act(async () => rerender(<PaperDetails {...props} picks={[pick, extra]} />))
    if (leave) await act(async () => { read() })
    expect(api.post.mock.calls).toHaveLength(4)
    expect(api.post.mock.calls.at(-1)?.[1]).toMatchObject({ query: 'Sample', sourceIds: [pick.sourceId] })
    expect(api.post.mock.calls.at(-1)?.[1].cursor).toBeUndefined()
    expect(api.post.mock.calls[2]![2].aborted).toBe(true)
    expect(button(tr('research.library.reader.previous'))).toBeDisabled()
  })
})
