import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PaperAttachments } from '@/components/research/library/PaperAttachments'
import { attachment, button, client, pending, tr } from '@/components/research/library/details.testHelpers'
import type { Attachment } from '@/components/research/library/libraryApi'

function setup(files: Attachment[], selected?: string[]) {
  const { api, controller } = client()
  const props = {
    api, files, selected, busy: false, onAdd: vi.fn(), onRead: vi.fn(), onRevoke: vi.fn(),
    onReparse: vi.fn().mockResolvedValue(true),
  }
  return { props, api, controller, ...render(<PaperAttachments {...props} />) }
}

const reparse = () => tr('research.library.reparse')
const ocr = () => screen.getByRole('checkbox', { name: tr('research.library.ingest.ocr') })
const layout = () => screen.getByRole('checkbox', { name: tr('research.library.ingest.layout') })
const submit = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: reparse() }))

describe('PaperAttachments', () => {
  it('keeps the revision and parser details behind the disclosure while leaving reading controls visible', () => {
    const file = attachment()
    setup([file])
    expect(button(tr('research.library.selectRead'))).toBeVisible()
    expect(screen.getByText(file.parser)).not.toBeVisible()
    fireEvent.click(screen.getByText(tr('research.library.parser')))
    expect(screen.getByText(file.parser)).toBeVisible()
    expect(screen.getByText(new RegExp(file.revision))).toBeVisible()
  })

  it('distinguishes managed and linked copies and directs every action to the chosen attachment', () => {
    const managed = attachment()
    const linked = attachment({
      name: 'linked.pdf', storage: 'external', sourceId: 'linked', quality: 'partial', failedPages: [1, 4],
      warnings: ['ocr-review', 'ocr-failed', 'unknown private warning'],
    })
    const { api, props } = setup([managed, linked], [managed.sourceId])
    expect(screen.getByText(tr('research.library.storage.managed'))).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.storage.external'))).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.failedPages', { pages: '1, 4' }))).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.warning.ocr-review'))).toBeVisible()
    expect(screen.getByText(tr('research.library.warning.ocr-failed'))).toBeVisible()
    expect(document.body).not.toHaveTextContent('unknown private warning')
    fireEvent.click(button(tr('research.library.readingTab')))
    fireEvent.click(button(tr('research.library.selectPdf')))
    expect(props.onRead.mock.calls).toEqual([[managed, false], [linked, true]])
    fireEvent.click(screen.getAllByRole('button', { name: tr('research.library.revoke') })[1]!)
    expect(props.onRevoke).toHaveBeenCalledWith(linked)
    fireEvent.click(button(tr('research.library.addFile')))
    expect(props.onAdd).toHaveBeenCalledOnce()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('hides revoked controls, keeps scanned-page help reachable, and blocks empty parse results', () => {
    const revoked = attachment({ revoked: true })
    const { props, rerender } = setup([revoked])
    expect(screen.getByText(tr('research.library.metadataHint'))).toBeInTheDocument()
    expect(screen.getByText(tr('research.library.revoked'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: tr('research.library.relink') })).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(document.body).not.toHaveTextContent(revoked.fingerprint)
    const scan = attachment({ quality: 'scan', count: 0 })
    rerender(<PaperAttachments {...props} files={[scan]} />)
    fireEvent.click(button(tr('research.library.selectRead')))
    expect(props.onRead).toHaveBeenCalledWith(scan, false)
    const locked = attachment({ quality: 'encrypted', count: 0 })
    rerender(<PaperAttachments {...props} files={[locked]} />)
    expect(button(tr('research.library.selectRead'))).toBeDisabled()
    expect(button(tr('research.library.selectPdf'))).toBeEnabled()
    rerender(<PaperAttachments {...props} files={[locked]} busy />)
    expect(screen.getAllByRole('button').every(b => b.hasAttribute('disabled'))).toBe(true)
  })

  it('distinguishes an imported file waiting for authorization from a revoked link', () => {
    const file = attachment({ storage: 'external', revoked: true, pendingScope: 'previousSpace', options: { layout: true, ocr: false } })
    const { api, props } = setup([file])
    fireEvent.click(button(tr('research.library.relink')))
    expect(props.onAdd).toHaveBeenCalledExactlyOnceWith(file.sourceId)
    expect(screen.getByText(tr('research.library.pendingRelink'))).toBeVisible()
    expect(document.body).toHaveTextContent(tr('research.library.relinkHint'))
    expect(document.body).toHaveTextContent(tr('research.library.ingest.layout'))
    expect(document.body).not.toHaveTextContent('previousSpace')
    expect(screen.queryByRole('button', { name: tr('research.library.selectRead') })).toBeNull()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('requests capabilities only on demand and never reuses a previous OCR choice', async () => {
    const file = attachment({ options: { layout: true, ocr: true } })
    const { api, props } = setup([file])
    expect(api.get).not.toHaveBeenCalled()
    api.get.mockResolvedValue({ ocr: { available: true } })
    fireEvent.click(button(reparse()))
    expect(api.get).toHaveBeenCalledWith('capabilities', expect.any(AbortSignal))
    await waitFor(() => expect(ocr()).toBeEnabled())
    expect(ocr()).not.toBeChecked()
    expect(layout()).toBeChecked()
    fireEvent.click(layout())
    fireEvent.click(ocr())
    submit()
    expect(props.onReparse).toHaveBeenCalledWith(file, { layout: false, ocr: true })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(button(reparse()))
    await waitFor(() => expect(ocr()).toBeEnabled())
    expect(ocr()).not.toBeChecked()
  })

  it('keeps OCR unavailable when a superseded capabilities request resolves after the new one', async () => {
    const a = attachment()
    const b = attachment({ sourceId: 'second', name: 'Second.pdf' })
    const { api, props } = setup([a, b])
    const first = pending<{ ocr: { available: boolean } }>()
    api.get.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ocr: { available: false } })
    const triggers = screen.getAllByRole('button', { name: reparse() })
    fireEvent.click(triggers[0]!)
    const signal = api.get.mock.calls[0]![1] as AbortSignal
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(signal.aborted).toBe(true)
    fireEvent.click(triggers[1]!)
    await act(async () => first.resolve({ ocr: { available: true } }))
    expect(ocr()).toBeDisabled()
    expect(ocr()).toHaveAccessibleDescription(tr('research.library.ingest.noOcr'))
    submit()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(props.onReparse).toHaveBeenCalledWith(b, { layout: false, ocr: false })
  })

  it('keeps the panel open on reparse failure and disables submission after capability errors', async () => {
    const { api, props, rerender } = setup([attachment()])
    props.onReparse.mockResolvedValue(false)
    api.get.mockResolvedValueOnce({ ocr: { available: false } }).mockRejectedValueOnce(new Error('private'))
    await act(async () => fireEvent.click(button(reparse())))
    await act(async () => submit())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    rerender(<PaperAttachments {...props} error="research.library.keptRevision" />)
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(tr('research.library.keptRevision'))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(button(reparse()))
    expect(await screen.findByRole('alert')).toHaveTextContent(tr('research.library.error'))
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: reparse() })).toBeDisabled()
    expect(document.body).not.toHaveTextContent('private')
  })
})
