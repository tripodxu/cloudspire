import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import './abortSignalAny.testHelpers'
import { ApiError } from '@/api/client'
import { OriginalView } from '@/components/research/library/OriginalView'
import { client, pending, tr, verified } from '@/components/research/library/details.testHelpers'
import type { EvidenceRef, Located } from '@/components/research/library/libraryApi'
import { defaultPdfEngine } from '@/components/workspace/surfaces/document/pdfEngine'
import { blobWithBytes } from '@/test/blobs'
import { createFakePdfDocument, LETTER } from '@/test/fakePdfEngine'

const pdf = () => blobWithBytes([37, 80, 68, 70], 'application/pdf')

function setup(evidence?: EvidenceRef) {
  const { api, controller } = client()
  const doc = createFakePdfDocument({ pages: 10, autoFinish: true })
  const open = vi.spyOn(defaultPdfEngine, 'open').mockResolvedValue(doc)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(LETTER.width + 32)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
  const props = { sourceId: 'attachment', authorized: true, api, evidence, onClose: vi.fn() }
  return { api, controller, doc, open, props }
}

describe('OriginalView', () => {
  it('waits for verification and the granted file before rendering the quoted page and highlight', async () => {
    const mark = verified()
    const { api, props, doc } = setup(mark.ref)
    const verification = pending<Located>()
    const download = pending<Blob>()
    api.locate.mockReturnValue(verification.promise)
    api.file.mockReturnValue(download.promise)
    const view = render(<OriginalView {...props} />)
    expect(screen.getByRole('dialog', { name: tr('research.library.original') })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(tr('common.loading'))
    expect(api.locate).toHaveBeenCalledWith(mark.ref, expect.any(AbortSignal))
    expect(api.file).not.toHaveBeenCalled()
    await act(async () => verification.resolve(mark))
    expect(api.file).toHaveBeenCalledWith(mark.ref.sourceId, api.locate.mock.calls[0]![1])
    expect(screen.queryByText(mark.quote)).toBeNull()
    await act(async () => download.resolve(pdf()))
    await screen.findByText('text of page 7')
    expect(screen.getByText(mark.quote)).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.verified', { page: 7, paragraph: 3 }))).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: tr('workspace.pdf.pageNumber') })).toHaveValue('7')
    const page = screen.getByRole('group', { name: tr('workspace.pdf.pageOfTotal', { page: 7, total: 10 }) })
    expect(page.parentElement!.querySelector('svg rect')).toHaveAttribute('y', '500')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
    view.unmount()
    expect(doc.destroy).toHaveBeenCalledOnce()
  })

  it('prompts for a visual check instead of certifying a recognized quote', async () => {
    const mark = verified()
    mark.anchor.method = 'ocr'
    mark.anchor.minOcrConfidence = 0
    const { api, props } = setup(mark.ref)
    api.locate.mockResolvedValue(mark)
    api.file.mockResolvedValue(pdf())
    render(<OriginalView {...props} />)
    await screen.findByText('text of page 7')
    expect(screen.getByText(mark.quote)).toBeVisible()
    expect(screen.getByText(tr('research.library.reader.ocr'), { exact: false })).toBeVisible()
    expect(screen.getByText(tr('research.library.reader.ocrScore', { score: 0 }), { exact: false })).toBeVisible()
    expect(screen.queryByText(tr('research.library.verified', { page: 7, paragraph: 3 }))).toBeNull()
  })

  it('opens an unanchored PDF at the first page without claiming verification', async () => {
    const { api, props } = setup()
    api.file.mockResolvedValue(pdf())
    render(<OriginalView {...props} />)
    await screen.findByText('text of page 1')
    expect(api.locate).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('1')
    expect(document.querySelector('blockquote')).toBeNull()
    expect(screen.queryByRole('button', { name: tr('workspace.openInSystemApp') })).toBeNull()
  })

  it.each(['stale', 'unavailable', 'cancelled'] as const)('stops before fetching the PDF for a %s result', async status => {
    const mark = verified()
    const { api, props, open } = setup(mark.ref)
    api.locate.mockResolvedValue({ status })
    render(<OriginalView {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      tr(status === 'stale' ? 'research.library.stale' : 'research.library.unavailable'),
    )
    expect(api.file).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(screen.queryByText(mark.quote)).toBeNull()
  })

  it.each([
    ['source', { sourceId: 'outside' }],
    ['revision', { revision: 'd'.repeat(64) }],
    ['digest', { digest: 'e'.repeat(64) }],
  ] as const)('rejects a verification reply for a different %s', async (_, override) => {
    const mark = verified()
    const { api, props } = setup(mark.ref)
    api.locate.mockResolvedValue({ ...mark, ref: { ...mark.ref, ...override } })
    await act(async () => { render(<OriginalView {...props} />) })
    expect(api.file).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(mark.quote)).toBeNull()
  })

  it('suppresses verified quotes when the original has since become inaccessible', async () => {
    const mark = verified()
    const { api, props, open } = setup(mark.ref)
    api.locate.mockResolvedValue(mark)
    api.file.mockRejectedValue(new ApiError(403, { message: 'private diagnostic' }))
    render(<OriginalView {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.unauthorized'))
    expect(document.body).not.toHaveTextContent('private diagnostic')
    expect(document.body).not.toHaveTextContent(mark.quote)
    expect(open).not.toHaveBeenCalled()
  })

  it('aborts outstanding verification on close and discards the late response', async () => {
    const mark = verified()
    const { api, props } = setup(mark.ref)
    const verification = pending<Located>()
    api.locate.mockReturnValue(verification.promise)
    const { unmount } = render(<OriginalView {...props} />)
    const signal = api.locate.mock.calls[0]![1] as AbortSignal
    unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => verification.resolve(mark))
    expect(api.file).not.toHaveBeenCalled()
  })

  it('drops an in-flight file if the library grant ends before the modal closes', async () => {
    const { api, open, controller, props } = setup()
    const download = pending<Blob>()
    api.file.mockReturnValue(download.promise)
    render(<OriginalView {...props} />)
    const signal = api.file.mock.calls[0]![1] as AbortSignal
    act(() => controller.abort())
    expect(signal.aborted).toBe(true)
    await act(async () => download.resolve(pdf()))
    expect(open).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('destroys rendered pages and quotes when the library grant ends', async () => {
    const mark = verified()
    const { api, controller, props, doc } = setup(mark.ref)
    api.locate.mockResolvedValue(mark)
    api.file.mockResolvedValue(pdf())
    render(<OriginalView {...props} />)
    await screen.findByText('text of page 7')
    act(() => controller.abort())
    expect(screen.queryByText(mark.quote)).toBeNull()
    expect(screen.queryByText('text of page 7')).toBeNull()
    expect(doc.destroy).toHaveBeenCalledOnce()
  })

  it('hides an already open original when its source leaves the selection', async () => {
    const { api, props, doc } = setup()
    api.file.mockResolvedValue(pdf())
    const view = render(<OriginalView {...props} />)
    await screen.findByText('text of page 1')
    view.rerender(<OriginalView {...props} authorized={false} />)
    expect(screen.getByRole('alert')).toHaveTextContent(tr('research.library.unavailable'))
    expect(screen.queryByText('text of page 1')).toBeNull()
    expect(api.file).toHaveBeenCalledOnce()
    expect(doc.destroy).toHaveBeenCalledOnce()
  })

  it('does not treat an absent verification reply as permission to open the whole file', async () => {
    const { api, props } = setup(verified().ref)
    api.locate.mockResolvedValue(undefined)
    await act(async () => { render(<OriginalView {...props} />) })
    expect(api.file).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(tr('research.library.unavailable'))
  })

  it('never paints a late file under the next source', async () => {
    const mark = verified()
    const { api, open, props } = setup(mark.ref)
    const first = pending<Blob>()
    api.locate.mockResolvedValue(mark)
    api.file.mockReturnValueOnce(first.promise).mockResolvedValueOnce(pdf())
    const view = render(<OriginalView {...props} />)
    await waitFor(() => expect(api.file).toHaveBeenCalledOnce())
    const signal = api.file.mock.calls[0]![1] as AbortSignal
    view.rerender(<OriginalView {...props} sourceId="second" evidence={undefined} />)
    await screen.findByText('text of page 1')
    expect(signal.aborted).toBe(true)
    await act(async () => first.resolve(pdf()))
    expect(open).toHaveBeenCalledOnce()
    expect(screen.queryByText(mark.quote)).toBeNull()
  })
})
