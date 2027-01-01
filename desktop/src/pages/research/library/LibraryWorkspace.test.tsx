import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { sessionsApi } from '@/api/sessions'
import {
  attachment, button, deferred, detailsFor, label, language, pick, record,
} from '@/components/research/library/catalog.testHelpers'
import type { Catalog, LibraryApi, Selection, SourceSelection } from '@/components/research/library/libraryApi'
import { translate } from '@/i18n'
import { useSessionStore } from '@/stores/sessionStore'
import { useUIStore } from '@/stores/uiStore'
import { LibraryWorkspace } from './LibraryWorkspace'

vi.mock('@/components/research/library/OriginalView', () => ({
  OriginalView: ({ sourceId, authorized }: { sourceId: string; authorized: boolean }) =>
    authorized ? <div role="dialog" aria-label={sourceId} /> : null,
}))

const pdf = pick('alpha')
const metadata = { id: 'beta', sourceId: 'beta', revision: 'beta-r1' }
const catalog: Catalog = {
  records: [record('alpha', [attachment('pdf-alpha')]), record('beta')],
  total: 2, indexed: true, incomplete: false,
}

function receipt(picks: SourceSelection[], chatId?: string): Selection {
  return {
    version: 1, sessionId: 'library', revision: 'grant-1', available: ['papers'], picks, chatId,
    paperScope: chatId && 'round-' + chatId,
    selection: { version: 1, papers: true, memory: 'standard', insights: false, github: false, brainstorm: false },
  }
}

function setup(selection = receipt([pdf])) {
  const grant = new AbortController()
  const create = vi.spyOn(sessionsApi, 'create').mockResolvedValue({ sessionId: 'new-chat' })
  const activate = vi.spyOn(useSessionStore.getState(), 'createSession').mockResolvedValue('not-staged')
  const hydrate = vi.spyOn(useSessionStore.getState(), 'hydrateHistoricalSessions').mockReturnValue([])
  const toast = vi.spyOn(useUIStore.getState(), 'addToast').mockImplementation(() => {})
  const api = {
    signal: grant.signal, get: vi.fn(), post: vi.fn().mockImplementation((route: string, body) =>
      Promise.resolve(route === 'review' ? body.expectedPicks.map(({ sourceId, id, sourceRevision }: SourceSelection) => ({
        sourceId, title: 'Study ' + id, file: sourceRevision ? sourceId + '.pdf' : undefined,
      })) : catalog)),
    update: vi.fn(), remove: vi.fn(), file: vi.fn(), locate: vi.fn(),
    state: vi.fn().mockResolvedValue(selection), choose: vi.fn(), chat: vi.fn(),
  } satisfies LibraryApi
  const props = {
    api, workDir: '/synthetic/project', onDisable: vi.fn(() => grant.abort()), onSelection: vi.fn(), onChat: vi.fn(),
  }
  const mount = () => render(<LibraryWorkspace {...props} />)
  return { mount, ...props, create, activate, hydrate, toast, grant }
}

const details = (index: 0 | 1) => detailsFor(catalog.records[index]!, index === 0 ? [attachment('pdf-alpha')] : [])
const ready = () => screen.findByText('Study alpha')
const checkbox = (name: string) => screen.getByRole('checkbox', { name: label('selectItem', { name }) })
const review = async () => {
  fireEvent.click(button('chat'))
  return screen.findByRole('dialog', { name: label('chat') })
}
const consent = () => screen.getByRole('dialog', { name: label('chat') })
const confirm = () => fireEvent.click(within(consent()).getByRole('button', { name: label('newChat') }))
const retry = () => fireEvent.click(screen.getByRole('button', { name: translate('en', 'common.retry') }))

describe('LibraryWorkspace navigation', () => {
  it('opens only the first result of the latest submitted search without changing access', async () => {
    const { api, mount } = setup()
    mount()
    await ready()
    const slow = deferred<Catalog>()
    api.post.mockReturnValueOnce(slow.promise)
    api.post.mockResolvedValueOnce({ ...catalog, records: [catalog.records[1]], total: 1 })
    api.get.mockResolvedValue(details(1))
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'alpha' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(api.get).not.toHaveBeenCalled()
    fireEvent.change(search, { target: { value: ' beta ' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(api.get).toHaveBeenCalledExactlyOnceWith('beta', expect.any(AbortSignal)))
    await act(async () => slow.resolve(catalog))
    expect(api.get).toHaveBeenCalledOnce()
    expect(checkbox('Study beta')).not.toBeChecked()
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
  })

  it('opens the compared edition on its notes tab without choosing or sharing it again', async () => {
    const { api, mount, create } = setup(receipt([pdf, metadata]))
    mount()
    await ready()
    api.post.mockResolvedValueOnce({
      timeline: [metadata, pdf].map(p => ({
        sourceId: p.sourceId, title: 'Column ' + p.id, extracts: [], citations: [], missing: [],
        annotations: { methods: [], datasets: [], repositories: [], topics: [], experiments: [], questions: [] },
      })),
      metric: 'jaccard', similar: [], gaps: [], incomplete: false,
    })
    api.get.mockResolvedValue(details(1))
    fireEvent.click(button('compare'))
    const heading = await screen.findByRole('columnheader', { name: /Column beta/ })
    fireEvent.click(within(heading).getByRole('button', { name: label('openNotes') }))
    expect(await screen.findByRole('radio', { name: label('notes', { count: 0 }) })).toHaveAttribute('aria-checked', 'true')
    expect(api.get).toHaveBeenCalledExactlyOnceWith('beta', expect.any(AbortSignal))
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('returns to the same research chat from an empty project without a second toggle or a new session', async () => {
    const { api, workDir, create } = setup(receipt([]))
    const onBack = vi.fn()
    api.post.mockResolvedValue({ ...catalog, records: [], total: 0 })
    render(<LibraryWorkspace api={api} workDir={workDir} onBack={onBack} />)
    expect(await screen.findByText(label('researchHint'))).toBeVisible()
    expect(screen.queryByRole('button', { name: label('disable') })).toBeNull()
    fireEvent.click(button('backToResearch'))
    expect(onBack).toHaveBeenCalledOnce()
    expect(api.choose).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('refreshes a project already open when the agent makes its selection, then stages only its verified picks', async () => {
    const { api, workDir, create, onSelection } = setup(receipt([]))
    const onUseSelection = vi.fn()
    let notify!: () => void
    const dispose = vi.fn()
    const subscribe = (listener: () => void) => { notify = listener; return dispose }
    api.post.mockResolvedValueOnce({ ...catalog, total: 0, records: [] })
    const { unmount } = render(<LibraryWorkspace api={api} workDir={workDir} subscribe={subscribe}
      onSelection={onSelection} onUseSelection={onUseSelection} />)
    await screen.findByText(label('researchHint'))
    api.state.mockResolvedValue(receipt([pdf]))
    act(() => notify())
    await ready()
    expect(checkbox('Study alpha')).toBeChecked()
    expect(onSelection).toHaveBeenLastCalledWith(receipt([pdf]))
    expect(onUseSelection).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: label('chat') })).toBeNull()
    fireEvent.click(button('useSelection'))
    await waitFor(() => expect(onUseSelection).toHaveBeenCalledExactlyOnceWith(receipt([pdf])))
    expect(api.post).toHaveBeenLastCalledWith('review', { expectedPicks: [pdf] })
    expect(api.chat).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    unmount()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('will not stage a selection changed between review and return to the composer', async () => {
    const { api, workDir, toast, create } = setup()
    const onUseSelection = vi.fn()
    render(<LibraryWorkspace api={api} workDir={workDir} onUseSelection={onUseSelection} />)
    await ready()
    api.state.mockResolvedValue(receipt([metadata]))
    fireEvent.click(button('useSelection'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') }))
    expect(onUseSelection).not.toHaveBeenCalled()
    expect(checkbox('Study beta')).toBeChecked()
    expect(create).not.toHaveBeenCalled()
  })

  it('discards a label review that returns after the agent replaced the selection', async () => {
    const { api, workDir } = setup()
    let notify!: () => void
    const old = deferred<{ sourceId: string; title: string }[]>()
    render(<LibraryWorkspace api={api} workDir={workDir} subscribe={listener => { notify = listener; return () => {} }} />)
    await ready()
    api.post.mockReturnValueOnce(old.promise)
    fireEvent.click(screen.getByRole('button', { name: label('selected', { count: 1 }) }))
    api.state.mockResolvedValue(receipt([metadata]))
    act(() => notify())
    await waitFor(() => expect(checkbox('Study beta')).toBeChecked())
    await act(async () => old.resolve([{ sourceId: pdf.sourceId, title: 'Old edition' }]))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(checkbox('Study beta')).toBeChecked()
  })

  it('keeps an older pending selection response from replacing a newer agent selection', async () => {
    const { api, workDir, onSelection } = setup()
    let notify!: () => void
    const old = deferred<Selection>()
    render(<LibraryWorkspace api={api} workDir={workDir} onSelection={onSelection}
      subscribe={listener => { notify = listener; return () => {} }} />)
    await ready()
    api.choose.mockReturnValueOnce(old.promise)
    fireEvent.click(button('clearSelection'))
    api.state.mockResolvedValue(receipt([metadata]))
    act(() => notify())
    await waitFor(() => expect(checkbox('Study beta')).toBeChecked())
    await act(async () => old.resolve(receipt([])))
    await waitFor(() => expect(checkbox('Study beta')).toBeChecked())
    expect(onSelection).toHaveBeenLastCalledWith(receipt([metadata]))
  })

  it('automatically previews a picked paper on wide screens without mutating the selection or reading a PDF', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1080)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(680)
    const { api, mount } = setup(receipt([metadata]))
    api.get.mockImplementation(async (id: string) => id === 'navigation'
      ? { total: 2, scanned: 2, counts: { unread: 2 }, groups: [] } : details(1))
    mount()
    await screen.findByRole('navigation', { name: label('navigator') })
    expect(await screen.findByRole('heading', { name: 'Study beta' })).toBeVisible()
    expect(api.get.mock.calls.map(call => call[0]).sort()).toEqual(['beta', 'navigation'])
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.file).not.toHaveBeenCalled()
    fireEvent.click(button('expand'))
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('navigation')).toBeNull()
    fireEvent.click(button('showList'))
    expect(screen.getByRole('searchbox')).toBeVisible()
    expect(screen.getByRole('navigation')).toBeVisible()
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('shows an existing edition brought back by the agent even when a duplicate import did not move it to page one', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(850)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(680)
    const original = record('older', [attachment('pdf-older')])
    const { api, workDir } = setup(receipt([pick('older')]))
    api.post.mockResolvedValue({ ...catalog, total: 75, next: 2 })
    api.get.mockImplementation(async (id: string) => id === 'older'
      ? detailsFor(original, [attachment('pdf-older')]) : details(0))
    render(<LibraryWorkspace api={api} workDir={workDir} onBack={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Study older' })).toBeVisible()
    expect(api.get).toHaveBeenCalledExactlyOnceWith('older', expect.any(AbortSignal))
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.file).not.toHaveBeenCalled()
  })

  it('opens a compact project directory on narrow screens and applies the filter without changing the selection', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(425)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(680)
    const { api, mount } = setup()
    api.get.mockResolvedValue({ total: 2, scanned: 2, counts: { unread: 2 }, groups: [
      { field: 'folder', items: [{ name: 'Station', count: 2 }] },
    ] })
    mount()
    await ready()
    expect(api.get).not.toHaveBeenCalled()
    fireEvent.click(button('navigator'))
    const directory = within(await screen.findByRole('navigation'))
    fireEvent.click(directory.getByTitle('Station'))
    await ready()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.post).toHaveBeenLastCalledWith('catalog', { folder: 'Station', offset: 0 }, expect.any(AbortSignal))
    expect(api.choose).not.toHaveBeenCalled()
  })

  it('stages a dropped file in the import dialog without reading it or sending it to a model', async () => {
    const { api, mount } = setup(receipt([]))
    api.post.mockResolvedValue({ ...catalog, records: [], total: 0 })
    api.get.mockResolvedValue({ ocr: { available: false } })
    mount()
    const empty = await screen.findByRole('heading', { name: label('empty') })
    const file = new File(['%PDF'], 'review-me.pdf', { type: 'application/pdf' })
    const transfer = { dataTransfer: { types: ['Files'], files: [file], dropEffect: '' } }
    fireEvent.dragOver(empty, transfer)
    expect(screen.getByText(label('ingest.drop'))).toBeVisible()
    fireEvent.dragLeave(empty)
    expect(screen.queryByText(label('ingest.drop'))).toBeNull()
    fireEvent.drop(empty, transfer)
    const dialog = within(await screen.findByRole('dialog', { name: label('import') }))
    expect(dialog.getByText('review-me.pdf')).toBeVisible()
    expect(dialog.getByRole('button', { name: label('import') })).toBeEnabled()
    expect(api.post).toHaveBeenCalledOnce()
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
  })

  it('reviews off-page records and removes only a specific source from the selection', async () => {
    const other = pick('other')
    const { api, mount } = setup(receipt([pdf, other]))
    api.choose.mockResolvedValue(receipt([pdf]))
    mount()
    await ready()
    fireEvent.click(screen.getByRole('button', { name: label('selected', { count: 2 }) }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText(/Study other/)).toBeVisible()
    const labelText = dialog.getByText(/Study other/).textContent!
    fireEvent.click(dialog.getByRole('button', { name: label('unselectItem', { name: labelText }) }))
    await waitFor(() => expect(api.choose).toHaveBeenCalledExactlyOnceWith([pdf]))
    expect(api.chat).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows one empty workspace and keeps import, data management, refresh and power available', async () => {
    const { mount, api, onDisable } = setup(receipt([]))
    api.post.mockResolvedValue({ ...catalog, records: [], total: 0 })
    mount()
    await screen.findByRole('heading', { name: label('empty') })
    expect(screen.getByTitle('library · /synthetic/project')).toBeVisible()
    expect(screen.queryByText(label('chooseItem'))).toBeNull()
    expect(button('import')).toBeEnabled()
    expect(button('refresh')).toBeEnabled()
    fireEvent.click(button('data'))
    expect(await screen.findByRole('dialog', { name: label('data') })).toBeVisible()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(button('disable'))
    expect(onDisable).toHaveBeenCalledOnce()
    expect(api.choose).not.toHaveBeenCalled()
  })

  it('offers one import action and a reset when the full-text catalog has no results', async () => {
    const { mount, api } = setup(receipt([]))
    mount()
    await ready()
    api.post.mockResolvedValue({ ...catalog, records: [], total: 0 })
    fireEvent.click(screen.getByRole('checkbox', { name: label('fullText') }))
    expect(await screen.findByRole('heading', { name: label('noResults') })).toBeVisible()
    expect(screen.queryByText(label('chooseItem'))).toBeNull()
    expect(button('import')).toBeEnabled()
    fireEvent.click(button('reset'))
    expect(await screen.findByRole('heading', { name: label('empty') })).toBeVisible()
    expect(button('import')).toBeEnabled()
  })

  it('returns focus to the opened paper and preserves the search draft on a narrow screen', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(420)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(680)
    const { mount, api } = setup(receipt([]))
    api.get.mockResolvedValue(details(0))
    mount()
    const entry = (await ready()).closest('button')!
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'draft query' } })
    entry.focus()
    fireEvent.click(entry)
    const back = await screen.findByRole('button', { name: label('back') })
    await screen.findByRole('heading', { name: 'Study alpha' })
    expect(back).toHaveFocus()
    expect(screen.queryByRole('searchbox')).toBeNull()
    fireEvent.click(back)
    expect(entry).toHaveFocus()
    expect(screen.getByRole('searchbox')).toHaveValue('draft query')
    expect(api.choose).not.toHaveBeenCalled()
  })
})

describe('LibraryWorkspace selection receipts', () => {
  it.each(['current', 'edition', 'file', 'revoked'])('carries only a submitted, current full-text match to an explicitly selected PDF (%s)', async state => {
    const { mount, api } = setup(receipt([]))
    const first = attachment('other')
    const second = attachment('matching')
    const item = {
      ...record('alpha', [first, second]),
      match: { sourceId: second.sourceId, revision: second.revision, page: 3 },
    }
    const detail = detailsFor(item, [first, { ...second, revoked: state === 'revoked', revision: state === 'file' ? 'new' : second.revision }])
    if (state === 'edition') detail.revision = 'new'
    api.get.mockResolvedValue(detail)
    api.post.mockImplementation(async (route, filter) => {
      if (route === 'catalog') return filter.fullText ? { ...catalog, records: [item] } : catalog
      if (route === 'search') return { status: 'ok', page: { refs: [], incomplete: false } }
      throw Error('Unexpected call ' + route)
    })
    const selected = pick('alpha', second.sourceId)
    api.choose.mockResolvedValue(receipt([selected]))
    mount()
    await ready()
    const search = () => screen.getByRole('searchbox', { name: label('search') })
    expect(search()).toHaveAttribute('title', label('searchMeta'))
    fireEvent.change(search(), { target: { value: '  deep study  ' } })
    fireEvent.click(screen.getByRole('checkbox', { name: label('fullText') }))
    const badge = label('matchPage', { page: 3 })
    await screen.findByText(badge)
    expect(search()).toHaveAttribute('title', label('searchText'))
    fireEvent.change(search(), { target: { value: 'unsubmitted' } })
    fireEvent.click(screen.getByText('Study alpha'))
    await screen.findByRole('heading', { name: 'Study alpha' })
    expect(api.choose).not.toHaveBeenCalled()
    expect(api.post.mock.calls.map(call => call[0])).toEqual(['catalog', 'catalog'])
    const matches = screen.getAllByText(badge)
    if (state !== 'current') {
      expect(matches).toHaveLength(1)
      return
    }
    expect(matches).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: label('selectRead') })[0]!)
    await waitFor(() => expect(api.choose).toHaveBeenCalledWith([selected]))
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('search',
      expect.objectContaining({ query: 'deep study', sourceIds: ['matching'] }), expect.any(AbortSignal)))
    expect(api.post.mock.calls.map(call => call[0])).toEqual(['catalog', 'catalog', 'search'])
    expect(screen.getByPlaceholderText(label('reader.query'))).toHaveValue('deep study')
  })

  it('keeps the newly acknowledged picks when an earlier catalog refresh finishes last', async () => {
    const { mount, api, onSelection } = setup()
    const save = deferred<Selection>()
    const slow = deferred<Catalog>()
    api.choose.mockReturnValueOnce(save.promise)
    mount()
    await ready()
    fireEvent.click(checkbox('Study beta'))
    expect(api.choose).toHaveBeenCalledWith([pdf, metadata])
    expect(checkbox('Study alpha')).toBeDisabled()
    expect(button('chat')).toBeDisabled()

    api.post.mockReturnValueOnce(slow.promise)
    fireEvent.click(button('refresh'))
    expect(api.state).toHaveBeenCalledTimes(2)
    const updated = receipt([pdf, metadata])
    await act(async () => save.resolve(updated))
    expect(onSelection).toHaveBeenLastCalledWith(updated)
    await act(async () => slow.resolve(catalog))
    expect(checkbox('Study beta')).toBeChecked()
    expect(screen.getByText(label('selected', { count: 2 }))).toBeVisible()
    expect(onSelection).toHaveBeenLastCalledWith(updated)
  })

  it('allows cancelling a selection change without ending a chat shared across catalog pages', async () => {
    const shared = receipt([pdf, pick('off-page')], 'existing-chat')
    const { mount, api, onSelection } = setup(shared)
    mount()
    await ready()
    fireEvent.click(checkbox('Study beta'))
    const warning = screen.getByRole('dialog', { name: label('endSharingTitle') })
    expect(warning).toHaveTextContent(label('endSharingBody'))
    expect(api.choose).not.toHaveBeenCalled()
    fireEvent.click(within(warning).getByRole('button', { name: translate('en', 'common.cancel') }))
    await waitFor(() => expect(button('return')).toBeEnabled())
    expect(onSelection).toHaveBeenLastCalledWith(shared)
    expect(checkbox('Study beta')).not.toBeChecked()
    expect(api.choose).not.toHaveBeenCalled()

    api.choose.mockResolvedValueOnce(receipt([...shared.picks, metadata]))
    fireEvent.click(checkbox('Study beta'))
    fireEvent.click(button('endSharing'))
    await waitFor(() => expect(button('chat')).toBeEnabled())
    expect(api.choose).toHaveBeenCalledExactlyOnceWith([...shared.picks, metadata])
    expect(checkbox('Study beta')).toBeChecked()
  })

  it('withdraws a pending sharing decision when a refresh changes the grant', async () => {
    const { mount, api } = setup(receipt([pdf], 'existing-chat'))
    const pending = deferred<Selection>()
    mount()
    await ready()
    api.state.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('refresh'))
    fireEvent.click(button('clearSelection'))
    expect(button('endSharing')).toBeEnabled()
    await act(async () => pending.resolve(receipt([metadata])))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.choose).not.toHaveBeenCalled()
    expect(checkbox('Study beta')).toBeChecked()
    expect(checkbox('Study alpha')).not.toBeChecked()
  })

  it('requires confirmation before a note verification can change a shared selection', async () => {
    const { mount, api } = setup(receipt([metadata], 'existing-chat'))
    const ref = { sourceId: pdf.sourceId, revision: pdf.sourceRevision, digest: 'd'.repeat(64) }
    api.get.mockResolvedValueOnce({
      ...details(0), notes: [{
        id: 'note', author: 'user', kind: 'claim', text: 'A finding', createdAt: '2026-01-02T03:04:05Z',
        links: [{ ref, relation: 'supports' }],
      }],
    })
    mount()
    fireEvent.click(await ready())
    fireEvent.click(await screen.findByRole('radio', { name: label('notes', { count: 1 }) }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(label('relation.supports')) }))
    expect(api.choose).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: pdf.sourceId })).toBeNull()
    api.choose.mockResolvedValueOnce(receipt([metadata, pdf]))
    fireEvent.click(button('endSharing'))
    await screen.findByRole('dialog', { name: pdf.sourceId })
    expect(api.choose).toHaveBeenCalledExactlyOnceWith([metadata, pdf])
  })

  it('recovers from a failed catalog after clearing the shared selection during refresh', async () => {
    const { mount, api, onSelection } = setup(receipt([pdf], 'existing-chat'))
    const slow = deferred<void>()
    mount()
    await ready()
    api.post.mockReturnValueOnce(slow.promise.then(() => { throw new ApiError(429, 'limited') }))
    fireEvent.click(button('refresh'))
    api.choose.mockResolvedValueOnce(receipt([]))
    api.state.mockResolvedValue(receipt([]))
    fireEvent.click(button('clearSelection'))
    expect(api.choose).not.toHaveBeenCalled()
    fireEvent.click(button('endSharing'))
    await waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(receipt([])))
    expect(api.choose).toHaveBeenCalledWith([])
    await act(async () => slow.resolve())
    expect(screen.getByRole('alert')).toHaveTextContent(label('limited'))
    retry()
    await ready()
    expect(checkbox('Study alpha')).not.toBeChecked()
    expect(screen.queryByText(label('return'))).not.toBeInTheDocument()
    expect(onSelection).toHaveBeenLastCalledWith(receipt([]))
  })

  it('aborts superseded catalog reads and ignores late results even if the transport still resolves', async () => {
    const { mount, api } = setup()
    const first = deferred<Catalog>()
    api.post.mockReturnValueOnce(first.promise)
    const view = mount()
    expect(api.post).toHaveBeenCalledWith('catalog', {}, expect.any(AbortSignal))
    const initial = api.post.mock.calls[0]?.[2] as AbortSignal
    fireEvent.click(button('refresh'))
    expect(initial.aborted).toBe(true)
    await ready()
    await act(async () => first.resolve({ ...catalog, records: [record('old')] }))
    expect(screen.queryByText('Study old')).not.toBeInTheDocument()
    expect(checkbox('Study alpha')).toBeChecked()
    const current = api.post.mock.calls[1]?.[2] as AbortSignal
    view.unmount()
    expect(current.aborted).toBe(true)
  })

  it('hides inaccessible records after an authorization error and refetches the selection on retry', async () => {
    const { mount, api } = setup()
    mount()
    await ready()
    api.state.mockRejectedValueOnce(new ApiError(403, 'denied')).mockResolvedValue(receipt([metadata]))
    fireEvent.click(button('refresh'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('unauthorized'))
    expect(screen.queryByText('Study alpha')).not.toBeInTheDocument()
    expect(screen.queryByText(label('chat'))).not.toBeInTheDocument()
    expect(button('import')).toBeDisabled()
    retry()
    await ready()
    expect(checkbox('Study alpha')).not.toBeChecked()
    expect(checkbox('Study beta')).toBeChecked()
  })

  it('can abandon a failing search and restore the catalog without closing the library', async () => {
    const { mount, api, onDisable } = setup()
    mount()
    await ready()
    api.post.mockRejectedValueOnce(new ApiError(413, 'too many results'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'large' } })
    fireEvent.click(button('search'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('tooLarge'))
    fireEvent.click(button('reset'))
    await ready()
    expect(api.post).toHaveBeenLastCalledWith('catalog', {}, expect.any(AbortSignal))
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(onDisable).not.toHaveBeenCalled()
  })

  it('recovers the first page if the final match disappears during pagination', async () => {
    const { mount, api } = setup()
    api.post.mockResolvedValueOnce({ ...catalog, next: 2, total: 3 })
      .mockResolvedValueOnce({ ...catalog, records: [] })
    mount()
    await ready()
    fireEvent.click(button('next'))
    await ready()
    expect(api.post).toHaveBeenNthCalledWith(2, 'catalog', { offset: 2 }, expect.any(AbortSignal))
    expect(api.post).toHaveBeenLastCalledWith('catalog', { offset: 0 }, expect.any(AbortSignal))
    expect(screen.queryByText(label('noResults'))).toBeNull()
  })

  it('opens the omitted edition from the export receipt and reconnects only the chosen external file', async () => {
    const { mount, api } = setup(receipt([metadata]))
    const attachments = ['first', 'second'].map(name => ({
      ...attachment(name, true), storage: 'external', pendingScope: 'old-library',
    }))
    api.get.mockResolvedValueOnce({ ...details(1), attachments }).mockResolvedValueOnce({ ocr: { available: false } })
    mount()
    await ready()
    api.post.mockResolvedValueOnce({ count: 0, text: '', omitted: [{ id: 'beta', name: 'untitled.pdf' }] })
    fireEvent.click(button('data'))
    fireEvent.click(button('export'))
    fireEvent.click(await screen.findByRole('button', { name: 'untitled.pdf' }))
    await screen.findByRole('heading', { name: 'Study beta' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.get).toHaveBeenCalledWith('beta', expect.any(AbortSignal))
    const actions = screen.getAllByRole('button', { name: label('relink') })
    fireEvent.click(actions[1]!)
    const reconnect = await screen.findByRole('dialog', { name: label('relink') })
    expect(reconnect).toHaveTextContent('second.pdf')
    expect(reconnect).not.toHaveTextContent('first.pdf')
    expect(api.choose).not.toHaveBeenCalled()
  })

  it('keeps the new paper draft when a previous paper finishes saving', async () => {
    const { mount, api } = setup()
    const saving = deferred<{ id: string; revision: string }>()
    api.update.mockReturnValueOnce(saving.promise)
    api.get.mockResolvedValueOnce(details(0)).mockResolvedValue(details(1))
    mount()
    fireEvent.click(await ready())
    fireEvent.click(await screen.findByRole('button', { name: label('favorite') }))
    expect(api.update).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByText('Study beta'))
    await screen.findByRole('heading', { name: 'Study beta' })
    fireEvent.click(screen.getByRole('radio', { name: label('edit') }))
    const title = screen.getByLabelText(label('citationTitle'))
    fireEvent.change(title, { target: { value: 'Unsaved beta edit' } })
    await act(async () => saving.resolve({ id: 'alpha', revision: 'alpha-r2' }))
    expect(api.state).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Unsaved beta edit')
  })

  it('withdraws an open PDF if a pending refresh returns a different attachment revision', async () => {
    const { mount, api } = setup()
    const pending = deferred<Selection>()
    api.get.mockResolvedValue(details(0))
    mount()
    fireEvent.click(await ready())
    await screen.findByRole('button', { name: label('original') })
    api.state.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('refresh'))
    fireEvent.click(await screen.findByRole('button', { name: label('original') }))
    expect(screen.getByRole('dialog', { name: pdf.sourceId })).toBeInTheDocument()
    await act(async () => pending.resolve(receipt([{ ...pdf, sourceRevision: 'f'.repeat(64) }])))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('discards a late selection receipt after the user turns off access', async () => {
    const { mount, api, grant, onDisable, onSelection } = setup()
    const save = deferred<Selection>()
    api.choose.mockReturnValueOnce(save.promise)
    const view = mount()
    await ready()
    fireEvent.click(checkbox('Study beta'))
    expect(api.choose).toHaveBeenCalledOnce()
    fireEvent.click(button('disable'))
    expect(onDisable).toHaveBeenCalledOnce()
    expect(grant.signal.aborted).toBe(true)
    await act(async () => save.resolve(receipt([pdf, metadata])))
    expect(onSelection).toHaveBeenLastCalledWith(receipt([pdf]))
    expect(checkbox('Study beta')).not.toBeChecked()
    view.unmount()
  })

  it('restores authoritative picks and reports a failed selection update without sharing', async () => {
    const { mount, api, toast, create } = setup()
    api.choose.mockRejectedValueOnce(new ApiError(409, 'changed'))
    mount()
    await ready()
    fireEvent.click(checkbox('Study beta'))
    await waitFor(() => expect(api.state).toHaveBeenCalledTimes(2))
    await ready()
    expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') })
    expect(checkbox('Study beta')).not.toBeChecked()
    expect(checkbox('Study alpha')).toBeChecked()
    expect(create).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
  })
})

describe('LibraryWorkspace organization', () => {
  const organize = async () => {
    fireEvent.click(button('organize'))
    return screen.findByRole('dialog', { name: label('organize') })
  }

  it('reviews all pages and organizes the reviewed editions without granting chat or selecting again', async () => {
    const offPage = pick('off-page')
    const selection = receipt([pdf, metadata, offPage], 'linked')
    const { mount, api, create, toast, onChat, onSelection } = setup(selection)
    mount()
    await ready()
    const modal = await organize()
    expect(api.post).toHaveBeenCalledWith('review', { expectedPicks: selection.picks })
    expect(modal).toHaveTextContent('Study alpha · pdf-alpha.pdf · bbbbbbbbbb')
    expect(modal).toHaveTextContent('Study beta · ' + label('metadata') + ' · beta-r1')
    expect(modal).toHaveTextContent('Study off-page · pdf-off-page.pdf · bbbbbbbbbb')
    expect(modal).toHaveTextContent(label('linked'))
    expect(button('organizeApply')).toBeDisabled()
    fireEvent.change(within(modal).getByLabelText(label('tags')), { target: { value: '  Evidence  ' } })
    const remaining = receipt([metadata])
    api.state.mockResolvedValue(remaining)
    api.post.mockResolvedValueOnce({ total: 3, changedIds: ['alpha', 'off-page'] })
    fireEvent.click(button('organizeApply'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.post).toHaveBeenCalledWith('organize', {
      requestId: expect.any(String), expectedPicks: selection.picks, mode: 'add', changes: { tags: ['Evidence'] },
    })
    expect(toast).toHaveBeenCalledWith({ type: 'success', message: label('organized', { changed: 2, count: 3 }) })
    expect(api.state).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenLastCalledWith('catalog', {}, expect.any(AbortSignal))
    await ready()
    expect(onSelection).toHaveBeenLastCalledWith(remaining)
    expect(checkbox('Study beta')).toBeChecked()
    expect(checkbox('Study alpha')).not.toBeChecked()
    expect(button('chat')).toBeEnabled()
    expect(onChat).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
    expect(api.choose).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('requires a fresh review after a concurrent attachment change and never edits an unreviewed source', async () => {
    const { mount, api } = setup()
    mount()
    await ready()
    const next = deferred<Selection>()
    api.state.mockReturnValueOnce(next.promise)
    fireEvent.click(button('refresh'))
    const modal = await organize()
    fireEvent.change(within(modal).getByLabelText(label('folder')), { target: { value: 'Methods' } })
    await act(async () => next.resolve(receipt([{ ...pdf, sourceRevision: 'f'.repeat(64) }])))
    expect(within(modal).getByRole('alert')).toHaveTextContent(label('changed'))
    expect(button('organizeApply')).toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(api.post.mock.calls.some(([route]) => route === 'organize')).toBe(false)
    expect(await organize()).toHaveTextContent('ffffffffff')
    expect(screen.getByLabelText(label('folder'))).toHaveValue('')
  })

  it('keeps an active chat when the server reports that no edition needed an update', async () => {
    const active = receipt([pdf], 'linked')
    const { mount, api, toast, onChat, onSelection } = setup(active)
    mount()
    await ready()
    await organize()
    fireEvent.change(screen.getByLabelText(label('status')), { target: { value: 'unread' } })
    api.post.mockResolvedValueOnce({ total: 1, changedIds: [] })
    fireEvent.click(button('organizeApply'))
    await waitFor(() => expect(api.state).toHaveBeenCalledTimes(2))
    await ready()
    expect(toast).toHaveBeenCalledWith({ type: 'success', message: label('organized', { changed: 0, count: 1 }) })
    expect(onSelection).toHaveBeenLastCalledWith(active)
    expect(checkbox('Study alpha')).toBeChecked()
    fireEvent.click(button('return'))
    await waitFor(() => expect(onChat).toHaveBeenCalledExactlyOnceWith(active))
    expect(api.chat).not.toHaveBeenCalled()
  })

  it('refreshes the focused edition and removes changed records from the selection', async () => {
    const { mount, api } = setup()
    api.get.mockResolvedValueOnce(details(0)).mockResolvedValueOnce({
      ...details(0), revision: 'updated', labels: { ...details(0).labels, tags: ['Revised'] },
    })
    mount()
    fireEvent.click(await ready())
    await screen.findByRole('heading', { name: 'Study alpha' })
    await organize()
    fireEvent.change(screen.getByLabelText(label('tags')), { target: { value: 'Revised' } })
    api.state.mockResolvedValue(receipt([]))
    api.post.mockResolvedValueOnce({ total: 1, changedIds: ['alpha'] })
    fireEvent.click(button('organizeApply'))
    await screen.findByText('Revised')
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: label('organize') })).toBeNull()
  })

  it('does not restore a failed grant’s draft or retry identifier in a different project', async () => {
    const first = setup()
    const { rerender } = first.mount()
    await ready()
    await organize()
    fireEvent.change(screen.getByLabelText(label('tags')), { target: { value: 'Private' } })
    first.api.post.mockRejectedValueOnce(new Error('Offline'))
    fireEvent.click(button('organizeApply'))
    await screen.findByRole('alert')
    const prior = first.api.post.mock.calls.find(([path]) => path === 'organize')![1]
    const second = setup({ ...receipt([metadata]), sessionId: 'second', revision: 'new-grant' })
    rerender(<LibraryWorkspace {...second} workDir="/synthetic/another-project" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(checkbox('Study beta')).toBeChecked())
    const modal = await organize()
    expect(modal).not.toHaveTextContent('Study alpha')
    expect(within(modal).getByLabelText(label('tags'))).toHaveValue('')
    fireEvent.change(within(modal).getByLabelText(label('tags')), { target: { value: 'Private' } })
    second.api.post.mockResolvedValueOnce({ total: 1, changedIds: [] })
    fireEvent.click(button('organizeApply'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const next = second.api.post.mock.calls.find(([path]) => path === 'organize')![1]
    expect(next.expectedPicks).toEqual([metadata])
    expect(next.requestId).not.toBe(prior.requestId)
  })

  it('does not let a mismatched label review reach the bulk editor', async () => {
    const { mount, api, toast } = setup()
    mount()
    await ready()
    api.post.mockResolvedValueOnce([{ sourceId: 'wrong-id', title: 'Wrong project' }])
    fireEvent.click(button('organize'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.post.mock.calls.some(([route]) => route === 'organize')).toBe(false)
  })

  it('closes a revoked organizer and ignores any late success receipt', async () => {
    const { mount, api, grant, toast } = setup()
    mount()
    await ready()
    const modal = await organize()
    fireEvent.change(within(modal).getByLabelText(label('tags')), { target: { value: 'Local' } })
    const pending = deferred<{ total: number; changedIds: string[] }>()
    api.post.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('organizeApply'))
    act(() => grant.abort())
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => pending.resolve({ total: 1, changedIds: ['alpha'] }))
    expect(toast).not.toHaveBeenCalled()
    expect(api.state).toHaveBeenCalledOnce()
  })
})

describe('LibraryWorkspace selection chat', () => {
  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('reviews scope in %s and cancels before creating a session', async locale => {
    await language(locale)
    const { mount, api, create, onChat } = setup(receipt([pdf, metadata, pick('off-page')]))
    mount()
    await ready()
    const dialog = await review()
    expect(dialog).toHaveTextContent(label('chatConsent', { count: 3 }))
    expect(dialog).toHaveTextContent('Study alpha · pdf-alpha.pdf · bbbbbbbbbb')
    expect(dialog).toHaveTextContent('Study beta · ' + label('metadata') + ' · beta-r1')
    expect(dialog).toHaveTextContent('Study off-page · pdf-off-page.pdf · bbbbbbbbbb')
    expect(api.post).toHaveBeenCalledWith('review', { expectedPicks: [pdf, metadata, pick('off-page')] })
    fireEvent.click(within(dialog).getByRole('button', { name: translate(locale, 'common.cancel') }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
    expect(onChat).not.toHaveBeenCalled()
  })

  it('does not open consent for an unavailable or mismatched off-page selection', async () => {
    const { mount, toast, api, create } = setup(receipt([pdf, pick('off-page')]))
    mount()
    await ready()
    api.post.mockResolvedValueOnce([{ sourceId: pdf.sourceId, title: 'Study alpha' }])
    fireEvent.click(button('chat'))
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') }))
    expect(create).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await ready()
    api.post.mockRejectedValueOnce(new ApiError(409, 'stale'))
    fireEvent.click(button('chat'))
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.chat).not.toHaveBeenCalled()
  })

  it('shares only the reviewed record and attachment revisions with a new default-permission session', async () => {
    const picks = [{ ...pdf }, { ...metadata }]
    const { mount, api, create, onChat, workDir, activate, hydrate } = setup(receipt(picks))
    const link = deferred<Selection>()
    api.chat.mockReturnValueOnce(link.promise)
    mount()
    await ready()
    await review()
    expect(create).not.toHaveBeenCalled()
    confirm()
    await waitFor(() => expect(api.chat).toHaveBeenCalledWith('new-chat', [pdf, metadata]))
    expect(create).toHaveBeenCalledWith({ workDir, agentProfile: 'standard', permissionMode: 'default' }, { pinServer: true, signal: expect.anything() })
    expect(activate).not.toHaveBeenCalled()
    expect(hydrate).not.toHaveBeenCalled()
    expect(onChat).not.toHaveBeenCalled()
    expect(button('newChat')).toBeDisabled()
    fireEvent.click(button('newChat'))
    const linked = receipt(picks, 'new-chat')
    await act(async () => link.resolve(linked))
    expect(create).toHaveBeenCalledOnce()
    expect(api.chat).toHaveBeenCalledOnce()
    expect(hydrate).toHaveBeenCalledWith([expect.objectContaining({ id: 'new-chat', workDir, permissionMode: 'default' })])
    expect(onChat).toHaveBeenCalledExactlyOnceWith(linked)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('requires a new review if a pending refresh changes the revision during consent', async () => {
    const { mount, api, create, toast, onChat } = setup()
    const pending = deferred<Selection>()
    mount()
    await ready()
    api.state.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('refresh'))
    await review()
    expect(consent()).toHaveTextContent('bbbbbbbbbb')
    await act(async () => pending.resolve(receipt([{ ...pdf, sourceRevision: 'd'.repeat(64) }])))
    confirm()
    expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') })
    expect(create).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
    expect(onChat).not.toHaveBeenCalled()
    await review()
    expect(consent()).toHaveTextContent('dddddddddd')
  })

  it.each(['create', 'link'])('requires explicit confirmation to retry a failed %s', async stage => {
    const { mount, api, create, toast, onChat } = setup()
    if (stage === 'create') create.mockRejectedValueOnce(new Error('offline'))
    else api.chat.mockRejectedValueOnce(new ApiError(409, 'selection changed'))
    mount()
    await ready()
    await review()
    confirm()
    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      type: 'error', message: label(stage === 'create' ? 'error' : 'changed'),
    }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(create).toHaveBeenCalledOnce()
    expect(api.chat).toHaveBeenCalledTimes(stage === 'create' ? 0 : 1)
    expect(onChat).not.toHaveBeenCalled()

    const expectedId = stage === 'create' ? 'retry-chat' : 'new-chat'
    const linked = receipt([pdf], expectedId)
    create.mockResolvedValueOnce({ sessionId: 'retry-chat' })
    api.chat.mockResolvedValueOnce(linked)
    await review()
    expect(create).toHaveBeenCalledOnce()
    confirm()
    await waitFor(() => expect(onChat).toHaveBeenCalledExactlyOnceWith(linked))
    expect(api.chat).toHaveBeenLastCalledWith(expectedId, [pdf])
    expect(create).toHaveBeenCalledTimes(stage === 'create' ? 2 : 1)
  })

  it('checks a lost chat receipt against the target and picks before opening the tab', async () => {
    const { mount, create, api, onChat, hydrate } = setup()
    const linked = receipt([pdf], 'new-chat')
    api.chat.mockImplementationOnce(async () => {
      api.state.mockResolvedValue(linked)
      throw new Error('Lost response')
    })
    mount()
    await ready()
    await review()
    confirm()
    await waitFor(() => expect(onChat).toHaveBeenCalledExactlyOnceWith(linked))
    expect(create).toHaveBeenCalledOnce()
    expect(hydrate).toHaveBeenCalledOnce()
    expect(api.chat).toHaveBeenCalledOnce()
  })

  it.each(['target', 'picks'])('rejects a different %s while reconciling a lost receipt', async mismatch => {
    const { mount, api, onChat, hydrate, toast } = setup()
    api.chat.mockImplementationOnce(async () => {
      api.state.mockResolvedValue(mismatch === 'target'
        ? receipt([pdf], 'another-chat') : receipt([metadata], 'new-chat'))
      throw new Error('Lost response')
    })
    mount()
    await ready()
    await review()
    confirm()
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') }))
    expect(onChat).not.toHaveBeenCalled()
    expect(hydrate).not.toHaveBeenCalled()
    expect(api.chat).toHaveBeenCalledOnce()
  })

  it('does not bind or activate a second session while a previous receipt cannot be checked', async () => {
    const { mount, api, create, hydrate, onChat, toast } = setup()
    api.chat.mockImplementationOnce(async () => {
      api.state.mockRejectedValue(new Error('Still offline'))
      throw new Error('No response')
    })
    mount()
    await ready()
    await review()
    confirm()
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
    expect(onChat).not.toHaveBeenCalled()
    expect(hydrate).not.toHaveBeenCalled()
    await review()
    confirm()
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2))
    expect(create).toHaveBeenCalledOnce()
    expect(api.chat).toHaveBeenCalledOnce()
    expect(onChat).not.toHaveBeenCalled()
  })

  it.each(['create', 'link'])('stops callbacks after closing during %s', async stage => {
    const { mount, api, create, grant, onChat, activate, hydrate } = setup()
    const session = deferred<{ sessionId: string }>()
    const link = deferred<Selection>()
    if (stage === 'create') create.mockReturnValueOnce(session.promise)
    api.chat.mockReturnValueOnce(link.promise)
    const view = mount()
    await ready()
    await review()
    confirm()
    await waitFor(() => expect(create).toHaveBeenCalledOnce())
    if (stage === 'link') await waitFor(() => expect(api.chat).toHaveBeenCalledOnce())
    act(() => grant.abort())
    view.unmount()
    await act(async () => {
      session.resolve({ sessionId: 'new-chat' })
      link.resolve(receipt([pdf], 'new-chat'))
    })
    expect(api.chat).toHaveBeenCalledTimes(stage === 'link' ? 1 : 0)
    expect(onChat).not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    expect(hydrate).not.toHaveBeenCalled()
  })

  it.each([
    ['stopped or deleted', receipt([pdf])],
    ['replaced', receipt([pdf], 'new-chat')],
    ['revised', receipt([{ ...pdf, sourceRevision: 'f'.repeat(64) }], 'existing-chat')],
  ] as const)('refuses to reopen a %s pairing and adopts the current receipt', async (_, current) => {
    const { mount, api, onChat, onSelection, create, toast } = setup(receipt([pdf], 'existing-chat'))
    mount()
    await ready()
    api.state.mockResolvedValueOnce(current)
    fireEvent.click(button('return'))
    await waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(current))
    expect(onChat).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith({ type: 'error', message: label('changed') })
    expect(button(current.chatId ? 'return' : 'chat')).toBeEnabled()
  })

  it('ignores a late return receipt after a newer refresh removes the pairing', async () => {
    const linked = receipt([pdf], 'existing-chat')
    const { mount, api, onChat, onSelection } = setup(linked)
    const pending = deferred<Selection>()
    mount()
    await ready()
    const current = receipt([metadata])
    api.state.mockReturnValueOnce(pending.promise).mockResolvedValue(current)
    fireEvent.click(button('return'))
    fireEvent.click(button('refresh'))
    await waitFor(() => expect(onSelection).toHaveBeenLastCalledWith(current))
    await act(async () => pending.resolve(linked))
    expect(onChat).not.toHaveBeenCalled()
    expect(button('chat')).toBeEnabled()
    expect(onSelection).toHaveBeenLastCalledWith(current)
  })

  it('disregards a return receipt after disabling the library without starting another read', async () => {
    const linked = receipt([pdf], 'existing-chat')
    const { mount, api, onChat, toast } = setup(linked)
    const pending = deferred<Selection>()
    mount()
    await ready()
    api.state.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('return'))
    fireEvent.click(button('disable'))
    await act(async () => pending.resolve(linked))
    expect(onChat).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(api.state).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenCalledOnce()
  })

  it('rechecks an existing pairing before returning without creating a session or asking to reshare', async () => {
    const linked = receipt([pdf], 'existing-chat')
    const { mount, create, api, onChat } = setup(linked)
    const pending = deferred<Selection>()
    mount()
    await ready()
    api.state.mockReturnValueOnce(pending.promise)
    fireEvent.click(button('return'))
    expect(onChat).not.toHaveBeenCalled()
    expect(button('return')).toBeDisabled()
    await act(async () => pending.resolve(linked))
    expect(api.state).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenCalledOnce()
    expect(onChat).toHaveBeenCalledExactlyOnceWith(linked)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
    expect(api.chat).not.toHaveBeenCalled()
  })
})
