import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaperPdf } from '@/components/research/library/PaperPdf'
import { defaultPdfEngine, PdfError } from '@/components/workspace/surfaces/document/pdfEngine'
import { PDF_PAGE_GAP, PDF_PAGE_PADDING } from '@/components/workspace/surfaces/document/pdfLayout'
import { useSettingsStore } from '@/stores/settingsStore'
import { blobWithBytes } from '@/test/blobs'
import { createControllablePdfEngine, createFakePdfDocument, LETTER } from '@/test/fakePdfEngine'

const name = 'Study.pdf'
const pdf = (id: number) => blobWithBytes([37, 80, 68, 70, id], 'application/pdf')
const page = (i: number) => screen.getByRole('group', { name: 'Page ' + i + ' of 40' })
const viewer = () => screen.getByRole('group', { name })
const pageNumber = () => screen.getByRole('textbox', { name: 'Page number' })
const marks = (i: number) => page(i).parentElement!.querySelectorAll('svg rect')
const anchor = {
  page: 37, pageWidth: 612, pageHeight: 792,
  boxes: [{ x: 55, y: 600, width: 120, height: 12 }, { x: 55, y: 616, width: 82, height: 12 }],
}

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(LETTER.width + 2 * PDF_PAGE_PADDING)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PaperPdf', () => {
  it('opens the first page without granting any system-open action, even for a path-like name', async () => {
    const doc = createFakePdfDocument({ pages: 40, autoFinish: true })
    vi.spyOn(defaultPdfEngine, 'open').mockResolvedValue(doc)
    render(<PaperPdf blob={pdf(1)} name={'C:\\private\\' + name} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    await screen.findByText('text of page 1')
    expect(viewer().scrollTop).toBe(0)
    expect(pageNumber()).toHaveValue('1')
    expect(viewer().querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open in system app' })).toBeNull()
    expect(document.body.innerHTML).not.toContain('private')
  })

  it('jumps inside a distant page, scales its boxes, and follows a new anchor without reopening', async () => {
    const blob = pdf(1)
    const doc = createFakePdfDocument({ pages: 40, autoFinish: true })
    const open = vi.spyOn(defaultPdfEngine, 'open').mockResolvedValue(doc)
    const view = render(<PaperPdf blob={blob} name={name} anchor={anchor} />)
    await screen.findByText('text of page 37')
    const top = PDF_PAGE_PADDING + 36 * (LETTER.height + PDF_PAGE_GAP)
    expect(viewer().scrollTop).toBeCloseTo(top + 606 * LETTER.height / 792 - 200)
    expect(pageNumber()).toHaveValue('37')
    expect(doc.renders.some(r => r.pageNumber === 1)).toBe(false)
    expect(marks(37)).toHaveLength(2)
    expect(marks(37)[0]).toHaveAttribute('y', '600')
    expect(marks(37)[1]).toHaveAttribute('width', '82')
    const svg = marks(37)[0]!.closest('svg')!
    expect(svg).toHaveAttribute('viewBox', '0 0 612 792')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveClass('pointer-events-none', 'w-full', 'h-full')
    expect(viewer().querySelectorAll('svg rect')).toHaveLength(2)
    const containingPage = svg.parentElement!
    const width = parseFloat(containingPage.style.width)
    fireEvent.keyDown(viewer(), { key: '+' })
    expect(parseFloat(containingPage.style.width)).toBeGreaterThan(width)
    expect(marks(37)[0]!.closest('svg')).toBe(svg)
    expect(marks(37)[0]).toHaveAttribute('x', '55')

    const next = { page: 4, boxes: [anchor.boxes[0]!] }
    view.rerender(<PaperPdf blob={blob} name={name} anchor={next} />)
    expect(pageNumber()).toHaveValue('4')
    expect(marks(4)).toHaveLength(1)
    expect(marks(4)[0]!.closest('svg')).toHaveAttribute('viewBox', '0 0 612 792')
    expect(viewer().querySelectorAll('svg rect')).toHaveLength(1)
    view.rerender(<PaperPdf blob={blob} name={name} anchor={{ page: 10, boxes: [] }} />)
    expect(pageNumber()).toHaveValue('10')
    expect(viewer().querySelector('svg')).toBeNull()
    view.rerender(<PaperPdf blob={blob} name={name} />)
    expect(pageNumber()).toHaveValue('1')
    expect(viewer().scrollTop).toBe(0)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('does not redirect an expired page to a different page or display invalid rectangles', async () => {
    const blob = pdf(1)
    vi.spyOn(defaultPdfEngine, 'open').mockResolvedValue(createFakePdfDocument({ pages: 40, autoFinish: true }))
    const view = render(<PaperPdf blob={blob} name={name} anchor={{ ...anchor, page: 41 }} />)
    await screen.findByRole('alert')
    expect(screen.queryByRole('textbox')).toBeNull()
    const invalid = { x: NaN, y: -8, width: 1, height: 1 }
    view.rerender(<PaperPdf blob={blob} name={name} anchor={{ page: 2, boxes: [invalid] }} />)
    expect(pageNumber()).toHaveValue('2')
    expect(viewer().querySelector('svg')).toBeNull()
  })

  it('clears the old sheet before another blob with the same name and size finishes or fails', async () => {
    const { engine, opens } = createControllablePdfEngine()
    vi.spyOn(defaultPdfEngine, 'open').mockImplementation(engine.open)
    const view = render(<PaperPdf blob={pdf(1)} name={name} anchor={anchor} />)
    await waitFor(() => expect(opens).toHaveLength(1))
    const first = createFakePdfDocument({ pages: 40, autoFinish: true })
    await act(async () => opens[0]!.resolve(first))
    await screen.findByText('text of page 37')
    const second = pdf(2)
    view.rerender(<PaperPdf blob={second} name={name} />)
    expect(screen.queryByText('text of page 37')).toBeNull()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(first.destroy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(opens).toHaveLength(2))
    await act(async () => opens[1]!.reject(new PdfError('unavailable', 'private details')))
    expect(screen.getByRole('alert')).not.toHaveTextContent('private details')
    expect(screen.queryByRole('button', { name: 'Open in system app' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(opens).toHaveLength(3))
    expect(opens[2]!.data).toEqual(opens[1]!.data)
    await act(async () => opens[2]!.resolve(createFakePdfDocument({ pages: 40, autoFinish: true })))
    expect(pageNumber()).toHaveValue('1')
    expect(viewer().querySelector('svg')).toBeNull()
  })

  it('discards a superseded open even when it resolves after the new attachment', async () => {
    const { engine, opens } = createControllablePdfEngine()
    vi.spyOn(defaultPdfEngine, 'open').mockImplementation(engine.open)
    const view = render(<PaperPdf blob={pdf(1)} name={name} anchor={anchor} />)
    await waitFor(() => expect(opens).toHaveLength(1))
    view.rerender(<PaperPdf blob={pdf(2)} name={name} />)
    await waitFor(() => expect(opens).toHaveLength(2))
    const current = createFakePdfDocument({ pages: 2, autoFinish: true })
    const stale = createFakePdfDocument({ pages: 40, autoFinish: true })
    await act(async () => opens[1]!.resolve(current))
    await act(async () => opens[0]!.resolve(stale))
    expect(stale.destroy).toHaveBeenCalledTimes(1)
    expect(stale.renderPage).not.toHaveBeenCalled()
    expect(current.destroy).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Page 1 of 2' })).toBeInTheDocument()
    expect(viewer().querySelector('svg')).toBeNull()
  })

  it('never offers to send a password-protected blob to another application', async () => {
    vi.spyOn(defaultPdfEngine, 'open').mockRejectedValue(new PdfError('password', 'private details'))
    render(<PaperPdf blob={pdf(1)} name={name} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('password protected')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
