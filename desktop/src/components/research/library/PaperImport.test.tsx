import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { PaperImport } from '@/components/research/library/PaperImport'
import type { Detail, Job, LibraryApi } from '@/components/research/library/libraryApi'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, number>) =>
    params ? key + ' ' + JSON.stringify(params) : key,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const key = (name: string) => 'research.library.ingest.' + name
const button = (name: string) => screen.getByRole('button', { name })
const submit = () => fireEvent.click(button('research.library.import'))
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText(key('choose')), { target: { files } })
const pdf = (name = 'one.pdf') => new File(['%PDF'], name, { type: 'application/pdf' })
const metadata = (name: string, text: string) => {
  const file = new File([text], name)
  // jsdom lacks File.arrayBuffer(). Return fresh bytes as the browser does.
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(text).buffer })
  return file
}

const success = (id: string) => ({ items: [{ id, outcome: 'created' }] })
const active: Job = { id: 'job1', status: 'running', total: 1, results: [] }
const complete = (id: string) => ({
  ...active, status: 'completed', results: [{ index: 0, ...success(id) }],
})

function setup(ocr = false, target?: Detail) {
  const controller = new AbortController()
  const poll = vi.fn()
  const get = vi.fn((route: string, signal?: AbortSignal) =>
    route === 'capabilities' ? Promise.resolve({ ocr: { available: ocr } }) : poll(route, signal))
  const post = vi.fn()
  const remove = vi.fn().mockResolvedValue({})
  const choose = vi.fn()
  const api = { signal: controller.signal, get, post, remove, choose } as unknown as LibraryApi
  const onImported = vi.fn()
  const onClose = vi.fn()
  const view = render(<PaperImport api={api} target={target} onClose={onClose} onImported={onImported} />)
  return { ...view, controller, get, poll, post, remove, choose, onImported, onClose }
}

describe('PaperImport', () => {
  it('validates drag and drop exactly like the picker, and does not read a staged file before confirmation', async () => {
    const ui = setup()
    await screen.findByText(key('noOcr'))
    const stage = screen.getByText(key('drop'))
    const invalid = { dataTransfer: { types: ['Files'], files: [pdf('wrong.exe')], dropEffect: '' } }
    fireEvent.dragOver(stage, invalid)
    expect(invalid.dataTransfer.dropEffect).toBe('copy')
    fireEvent.drop(stage, invalid)
    expect(screen.getByRole('alert')).toHaveTextContent(key('unsupported'))
    expect(button('research.library.import')).toBeDisabled()
    fireEvent.drop(stage, { dataTransfer: { files: [pdf('valid.pdf')] } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('valid.pdf')).toBeVisible()
    expect(button('research.library.import')).toBeEnabled()
    expect(ui.post).not.toHaveBeenCalled()
    expect(ui.choose).not.toHaveBeenCalled()
  })

  it('imports mixed local files one at a time without remote enrichment or automatic selection', async () => {
    const ui = setup()
    expect(button('research.library.import')).toBeDisabled()
    await screen.findByText(key('noOcr'))
    expect(screen.getByRole('checkbox', { name: key('ocr') })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: key('layout') })).not.toBeChecked()
    const bib = '@article{test,title={中文}}'
    const ris = 'TY  - JOUR\nTI  - Trial\nER  -'
    const json = '[{"title":"Trial"}]'
    choose(pdf(), metadata('test.BIB', bib), metadata('study.ris', ris), metadata('zotero.json', json))
    expect(screen.queryByLabelText(key('link'))).toBeNull()
    ui.post.mockResolvedValueOnce(active)
      .mockResolvedValueOnce(success('bib')).mockResolvedValueOnce(success('ris')).mockResolvedValueOnce(success('json'))
    ui.poll.mockResolvedValueOnce(complete('pdf'))
    submit()
    await screen.findByRole('progressbar')
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith(undefined))
    expect(ui.post.mock.calls.map(call => call[0])).toEqual(['import', 'import', 'import', 'import'])
    expect(ui.post.mock.calls[0]![1].items).toEqual([{
      requestId: expect.any(String), options: { ocr: false, layout: false },
      pdf: { storage: 'managed', name: 'one.pdf', data: 'JVBERg==' },
    }])
    expect(ui.post.mock.calls.slice(1).map(call => call[1])).toEqual([
      { requestId: expect.any(String), input: bib, format: 'bibtex' },
      { requestId: expect.any(String), input: ris, format: 'ris' },
      { requestId: expect.any(String), input: json, format: 'zotero' },
    ])
    expect(ui.get.mock.calls.map(call => call[0])).toEqual(['capabilities', 'jobs/job1'])
    expect(ui.choose).not.toHaveBeenCalled()
    expect(ui.onClose).not.toHaveBeenCalled()
  })

  it('allows keyboard entry of identifiers and replays a lost receipt without disclosing diagnostics', async () => {
    const ui = setup()
    const files = screen.getByRole('radio', { name: key('files') })
    files.focus()
    fireEvent.keyDown(files, { key: 'ArrowRight' })
    const input = '10.1234/example\n2401.12345v2\nhttps://example.org/paper'
    fireEvent.change(screen.getByLabelText(key('text')), { target: { value: input } })
    fireEvent.click(screen.getByRole('radio', { name: key('project') }))
    expect(screen.getByLabelText(key('link'))).toHaveValue('')
    fireEvent.click(screen.getByRole('radio', { name: key('paste') }))
    expect(screen.getByLabelText(key('text'))).toHaveValue(input)
    ui.post.mockRejectedValueOnce(new ApiError(503, { message: 'Private server diagnostic' }))
      .mockResolvedValueOnce(success('record'))
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('research.library.error')
    expect(document.body.textContent).not.toContain('Private server diagnostic')
    expect(document.body.textContent).not.toContain('10.1234/example')
    fireEvent.click(button('common.retry'))
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('record'))
    expect(ui.post.mock.calls[0]![1]).toEqual({ requestId: expect.any(String), input })
    expect(ui.post.mock.calls[1]![1]).toEqual(ui.post.mock.calls[0]![1])
    expect(ui.poll).not.toHaveBeenCalled()
  })

  it('requires a project-relative PDF and sends only the chosen options and matching citation', async () => {
    const ui = setup(true)
    fireEvent.click(screen.getByRole('radio', { name: key('project') }))
    const path = screen.getByLabelText(key('path'))
    for (const value of ['../other.pdf', 'C:\\report.pdf', '/outside.pdf', 'papers/readme.txt']) {
      fireEvent.change(path, { target: { value } })
      expect(button('research.library.import')).toBeDisabled()
      expect(path).toHaveAccessibleDescription(key('invalidPath'))
    }
    expect(ui.post).not.toHaveBeenCalled()
    fireEvent.change(path, { target: { value: 'papers/study.pdf' } })
    fireEvent.change(screen.getByLabelText(key('link')), { target: { value: '10.1234/local' } })
    await screen.findByText(key('ocrHint'))
    fireEvent.click(screen.getByRole('checkbox', { name: key('ocr') }))
    fireEvent.click(screen.getByRole('checkbox', { name: key('layout') }))
    ui.post.mockResolvedValue({ ...active, status: 'completed', results: [
      { index: 0, items: [{ id: 'local', outcome: 'conflict', quality: 'partial', reparseSuggested: true }] },
    ] })
    submit()
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('local'))
    expect(ui.post.mock.calls[0]![1].items).toEqual([{
      requestId: expect.any(String), options: { layout: true, ocr: true },
      input: '10.1234/local', pdf: { storage: 'external', relative: 'papers/study.pdf' },
    }])
    expect(screen.getByText(/ingest\.conflicts/)).toBeInTheDocument()
    expect(screen.getByText(/ingest\.incomplete/)).toBeInTheDocument()
    expect(screen.getByText(key('reuse'))).toBeVisible()
  })

  it('relinks only the specified source and keeps optional parsing under user control', async () => {
    const file = {
      storage: 'external', revoked: true, pendingScope: 'unshared', name: 'original.pdf',
      options: { layout: true, ocr: true },
    }
    const target = {
      id: 'version', revision: 'r5', citation: { title: 'Edition' }, relinkSourceId: 'second',
      attachments: [{ ...file, sourceId: 'first' }, { ...file, sourceId: 'second' }],
    } as unknown as Detail
    const ui = setup(true, target)
    await screen.findByText(key('ocrHint'))
    expect(screen.queryByRole('radio', { name: key('files') })).toBeNull()
    expect(document.body).not.toHaveTextContent('unshared')
    expect(document.body).toHaveTextContent('original.pdf')
    const submit = button('research.library.relink')
    fireEvent.change(screen.getByLabelText(key('path')), { target: { value: 'new/location.pdf' } })
    expect(submit).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: key('layout') }))
    expect(submit).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: key('ocr') }))
    ui.post.mockResolvedValueOnce({ ...active, status: 'completed', results: [{ index: 0, error: 'RELINK_MISMATCH' }] })
    fireEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('research.library.relinkMismatch')
    expect(ui.post.mock.calls[0]![1].items[0]).toMatchObject({
      target: { id: 'version', expectedRevision: 'r5', sourceId: 'second' },
      pdf: { storage: 'external', relative: 'new/location.pdf' }, options: { layout: true, ocr: true },
    })
    expect(ui.onImported).not.toHaveBeenCalled()
  })

  it('pins an attachment to one edition revision and suppresses bibliography controls', async () => {
    const target = { id: 'version', revision: 'r5', citation: { title: 'Edition' }, attachments: [] } as unknown as Detail
    const ui = setup(false, target)
    const picker = screen.getByLabelText(key('choosePdf'))
    expect(picker).not.toHaveAttribute('multiple')
    expect(picker).toHaveAttribute('accept', '.pdf')
    expect(screen.queryByRole('radio', { name: key('paste') })).toBeNull()
    fireEvent.change(picker, { target: { files: [pdf()] } })
    expect(screen.queryByLabelText(key('link'))).toBeNull()
    ui.post.mockResolvedValueOnce(complete('version'))
    fireEvent.click(button(key('attach')))
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('version'))
    const item = ui.post.mock.calls[0]![1].items[0]
    expect(item.target).toEqual({ id: 'version', expectedRevision: 'r5' })
    expect(item).not.toHaveProperty('input')
  })

  it('resumes a disconnected job before retrying failed files and never repeats a success', async () => {
    const ui = setup()
    choose(pdf('ok.pdf'), pdf('fail.pdf'), pdf('interrupted.pdf'))
    ui.post.mockResolvedValueOnce(complete('ok'))
      .mockResolvedValueOnce({ ...active, status: 'completed', results: [{ index: 0, error: 'Private content' }] })
      .mockResolvedValueOnce(active).mockResolvedValueOnce(complete('retried'))
    ui.poll.mockRejectedValueOnce(new Error('Private content')).mockResolvedValueOnce(complete('interrupted'))
    submit()
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('ok'))
    expect(screen.getAllByRole('alert')).toHaveLength(2)
    expect(document.body.textContent).not.toContain('Private content')
    fireEvent.click(button('common.retry'))
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledTimes(2))
    expect(ui.poll).toHaveBeenCalledTimes(2)
    expect(ui.post).toHaveBeenCalledTimes(4)
    const failed = ui.post.mock.calls[1]![1]
    const retried = ui.post.mock.calls[3]![1]
    expect(retried.items).toEqual(failed.items)
    expect(retried.requestId).not.toBe(failed.requestId)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button('common.close')).toBeEnabled()
  })

  it('cancels the known job on Escape and never sends the next file', async () => {
    const ui = setup()
    choose(pdf(), pdf('second.pdf'))
    ui.post.mockResolvedValueOnce(active)
    ui.poll.mockImplementation(() => new Promise(() => {}))
    submit()
    await waitFor(() => expect(ui.poll).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(ui.onClose).toHaveBeenCalledTimes(1)
    expect(ui.remove).toHaveBeenCalledWith('jobs/job1')
    expect(ui.poll.mock.calls[0]![1].aborted).toBe(true)
    expect(ui.post).toHaveBeenCalledTimes(1)
    ui.unmount()
    expect(ui.remove).toHaveBeenCalledTimes(1)
  })

  it('cancels a launch receipt arriving after unmount without calling parent callbacks', async () => {
    const ui = setup()
    let resolve!: (job: Job) => void
    ui.post.mockImplementationOnce(() => new Promise<Job>(accept => { resolve = accept }))
    choose(pdf())
    submit()
    await waitFor(() => expect(ui.post).toHaveBeenCalledTimes(1))
    ui.unmount()
    await act(async () => resolve(active))
    expect(ui.remove).toHaveBeenCalledWith('jobs/job1')
    expect(ui.poll).not.toHaveBeenCalled()
    expect(ui.onImported).not.toHaveBeenCalled()
    expect(ui.onClose).not.toHaveBeenCalled()
  })

  it('drops a rejected file, links one managed PDF and permits correction after a failed job', async () => {
    const ui = setup()
    choose(pdf(), new File(['text'], 'notes.txt'))
    expect(button('research.library.import')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /attachments\.remove.*notes\.txt/ }))
    expect(button('research.library.import')).toBeEnabled()
    fireEvent.change(screen.getByLabelText(key('link')), { target: { value: '10.1234/offline' } })
    ui.post.mockResolvedValueOnce({ ...active, status: 'failed' }).mockResolvedValueOnce(complete('ok'))
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(key('stopped'))
    expect(ui.post.mock.calls[0]![1].items[0].input).toBe('10.1234/offline')
    fireEvent.click(button(key('edit')))
    fireEvent.change(screen.getByLabelText(key('link')), { target: { value: '10.1234/corrected' } })
    submit()
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('ok'))
    const first = ui.post.mock.calls[0]![1].items[0]
    const second = ui.post.mock.calls[1]![1].items[0]
    expect(second.input).toBe('10.1234/corrected')
    expect(second.requestId).not.toBe(first.requestId)
  })

  it('isolates an unreadable bibliography file and continues the remaining queue', async () => {
    const ui = setup()
    const unreadable = new File([new Uint8Array([0xff])], 'bad.bib')
    Object.defineProperty(unreadable, 'arrayBuffer', { value: async () => new Uint8Array([0xff]).buffer })
    choose(unreadable, metadata('ok.bib', '@article{ok,title={OK}}'))
    ui.post.mockResolvedValueOnce(success('second'))
    submit()
    await waitFor(() => expect(ui.onImported).toHaveBeenCalledWith('second'))
    expect(ui.post).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('research.library.invalid')
  })

  it('stops the queue on lost authorization even if the host abort signal has not arrived', async () => {
    const ui = setup()
    choose(pdf(), pdf('second.pdf'))
    ui.post.mockRejectedValueOnce(new ApiError(403, { message: 'Private path' }))
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('research.library.unauthorized')
    expect(document.body.textContent).not.toContain('Private path')
    expect(ui.post).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull()
    expect(ui.onImported).not.toHaveBeenCalled()
  })

  it('rejects unsupported or oversized files before uploading and clears the form on revocation', async () => {
    const ui = setup()
    choose(new File(['text'], 'not-a-paper.txt'))
    expect(screen.getByRole('alert')).toHaveTextContent(key('unsupported'))
    const big = pdf()
    Object.defineProperty(big, 'size', { value: 32 * 1024 * 1024 + 1 })
    choose(big)
    expect(screen.getByRole('alert')).toHaveTextContent('research.library.tooLarge')
    expect(button('research.library.import')).toBeDisabled()
    act(() => ui.controller.abort())
    expect(screen.getByRole('alert')).toHaveTextContent('research.library.unauthorized')
    expect(screen.queryByText('one.pdf')).toBeNull()
    expect(ui.post).not.toHaveBeenCalled()
  })
})
