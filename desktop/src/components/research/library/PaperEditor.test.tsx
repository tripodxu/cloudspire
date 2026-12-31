import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PaperEditor } from '@/components/research/library/PaperEditor'
import type { Detail } from '@/components/research/library/libraryApi'
import { change, deferred, detailsFor, label, language, record } from './catalog.testHelpers'

function setup(busy = false, labels: Partial<Detail['labels']> = {}) {
  const entry = detailsFor(record('alpha'))
  const paper: Detail = {
    ...entry,
    citation: { ...entry.citation, abstract: 'Prior abstract', source: 'bibtex' },
    provenance: { doi: 'user', authors: 'bibtex' },
    labels: { ...entry.labels, tags: ['existing'], review: 'Read methods', ...labels },
  }
  const onSave = vi.fn().mockResolvedValue(false)
  const onCancel = vi.fn()
  const grant = new AbortController()
  const props = { paper, busy, signal: grant.signal, onSave, onCancel }
  return { ...render(<PaperEditor {...props} />), paper, onSave, onCancel, props, grant }
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))

describe('PaperEditor', () => {
  it('keeps common tags and topics visible while retaining advanced study fields across a disclosure', () => {
    const { onSave } = setup()
    expect(screen.getByLabelText(label('tags'))).toBeVisible()
    expect(screen.getByLabelText(label('topics'))).toBeVisible()
    expect(screen.getByLabelText(label('methods'))).not.toBeVisible()
    fireEvent.click(screen.getByText(label('classification')))
    expect(screen.getByLabelText(label('methods'))).toBeVisible()
    change('methods', 'Verification')
    fireEvent.click(screen.getByText(label('classification')))
    save()
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      labels: expect.objectContaining({ methods: ['Verification'] }),
    }))
  })

  it('sends only modified bibliographic fields with the visible revision and ordered author names', () => {
    const { paper, onSave } = setup()
    expect(screen.getByLabelText(label('authors'))).toHaveValue('Chen, Li\n林予')
    change('citationTitle', '  Revised title  ')
    change('year', '2025')
    change('authors', '吴洋；Chen, Li\n  Taylor, Jo ;  ')
    change('keywords', ' 检测;retrieval；评估')
    change('edition', 'preprint')
    change('doi', '  10.1234/alpha  ')
    save()
    expect(onSave).toHaveBeenCalledOnce()
    expect(onSave).toHaveBeenCalledWith({
      requestId: expect.any(String), expectedRevision: paper.revision, edition: 'preprint', clear: [],
      citation: {
        title: 'Revised title', year: 2025, authors: ['吴洋', 'Chen, Li', 'Taylor, Jo'],
        keywords: ['检测', 'retrieval', '评估'],
      },
      labels: paper.labels,
    })
    expect(paper.citation.title).toBe('Study alpha')
    expect(paper.citation.authors).toEqual(['Chen, Li', '林予'])
  })

  it('does not split punctuation inside saved questions or repository URLs when only a title changes', () => {
    const labels = {
      questions: ['是否泛化；不同数据集是否一致？'],
      repositories: ['https://example.invalid/repo;v=2'],
    }
    const { onSave } = setup(false, labels)
    change('citationTitle', 'Corrected')
    save()
    expect(onSave.mock.calls[0]![0]).toMatchObject({ citation: { title: 'Corrected' }, labels })
  })

  it('distinguishes explicit clears from untouched fields so later enrichment respects the human edit', () => {
    const { onSave } = setup()
    change('doi', '  ')
    change('authors', '')
    change('abstract', '\n')
    change('year', '')
    change('url', ' ')
    change('keywords', 'signal；检测')
    save()
    const payload = onSave.mock.calls[0]![0]
    expect(payload.citation).toEqual({})
    expect(payload.clear.sort()).toEqual(['abstract', 'authors', 'doi', 'year'])
    expect(payload).not.toHaveProperty('edition')
    expect(payload).not.toHaveProperty('provenance')
  })

  it('keeps classification edits separate from citation metadata, including zero ratings and a cleared tag list', () => {
    const { paper, onSave } = setup()
    change('folder', '  项目/第一章  ')
    change('collections', 'baseline;  follow-up ')
    change('tags', '')
    change('categories', '理论；样本')
    change('methods', 'retrieval\nrerank')
    change('datasets', 'Set A')
    change('experiments', 'replication')
    change('repositories', 'local/repo')
    change('topics', '检索')
    change('questions', 'What changes?\nWhat is missing?')
    change('review', 'Needs replication')
    change('rating', '5')
    change('rating', '0')
    change('importance', '4')
    change('status', 'paused')
    fireEvent.click(screen.getByRole('checkbox', { name: label('favorite') }))
    save()
    expect(onSave.mock.calls[0]![0]).toMatchObject({
      citation: {}, clear: [],
      labels: {
        folder: '项目/第一章', collections: ['baseline', 'follow-up'], tags: [], categories: ['理论', '样本'],
        methods: ['retrieval', 'rerank'], datasets: ['Set A'], experiments: ['replication'],
        repositories: ['local/repo'], topics: ['检索'], questions: ['What changes?', 'What is missing?'],
        review: 'Needs replication', rating: 0, importance: 4, status: 'paused', favorite: true,
      },
    })
    expect(paper.labels.tags).toEqual(['existing'])
  })

  it('enforces numerical bounds before submit, and cancel does not save a draft', () => {
    const { onCancel, onSave } = setup()
    change('year', '10000')
    change('importance', '6')
    expect(screen.getByLabelText(label('year'))).toBeInvalid()
    expect(screen.getByLabelText(label('importance'))).toBeInvalid()
    save()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('restores only edited values after remount and keeps each edition and grant separate', () => {
    const { props, unmount } = setup()
    change('citationTitle', 'Private title')
    change('doi', '')
    change('tags', 'data；signal')
    change('rating', '4')
    change('status', 'reading')
    change('edition', 'preprint')
    fireEvent.click(screen.getByRole('checkbox', { name: label('favorite') }))
    unmount()
    const view = render(<PaperEditor {...props} paper={detailsFor(record('beta'))} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Study beta')
    change('citationTitle', 'Second draft')
    const updated = { ...props.paper, citation: { ...props.paper.citation, journal: 'Reloaded journal' } }
    view.rerender(<PaperEditor {...props} paper={updated} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Private title')
    expect(screen.getByLabelText(label('journal'))).toHaveValue('Reloaded journal')
    expect(screen.getByLabelText(label('doi'))).toHaveValue('')
    expect(screen.getByLabelText(label('tags'))).toHaveValue('data；signal')
    expect(screen.getByLabelText(label('rating'))).toHaveValue(4)
    expect(screen.getByLabelText(label('status'))).toHaveValue('reading')
    expect(screen.getByLabelText(label('edition'))).toHaveValue('preprint')
    expect(screen.getByRole('checkbox', { name: label('favorite') })).toBeChecked()
    view.rerender(<PaperEditor {...props} signal={new AbortController().signal} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Study alpha')
    view.rerender(<PaperEditor {...props} paper={detailsFor(record('beta'))} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Second draft')
    expect(props.onSave).not.toHaveBeenCalled()
  })

  it('reuses the same request after a lost receipt even across unmounts, then clears after a successful retry', async () => {
    const { props, onSave, unmount } = setup()
    change('citationTitle', 'Corrected')
    change('tags', 'corrected; under review')
    await act(async () => { save() })
    const original = onSave.mock.calls[0]![0]
    await act(async () => { save() })
    expect(onSave.mock.calls[1]![0]).toEqual(original)
    unmount()
    const retry = render(<PaperEditor {...props} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Corrected')
    change('tags', 'corrected\nunder review')
    await act(async () => { save() })
    expect(onSave.mock.calls[2]![0]).toEqual(original)
    change('review', 'Changed review')
    onSave.mockResolvedValueOnce(true)
    await act(async () => { save() })
    expect(onSave.mock.calls[3]![0].requestId).not.toBe(original.requestId)
    retry.unmount()
    render(<PaperEditor {...props} />)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Study alpha')
    expect(screen.getByLabelText(label('review'))).toHaveValue('Read methods')
  })

  it('discards revoked, cancelled and superseded drafts before they can be saved', () => {
    const { props, onSave, onCancel, grant, rerender } = setup()
    change('review', 'Old revision')
    rerender(<PaperEditor {...props} paper={{ ...props.paper, revision: 'new' }} />)
    expect(screen.getByLabelText(label('review'))).toHaveValue('Read methods')
    rerender(<PaperEditor {...props} />)
    expect(screen.getByLabelText(label('review'))).toHaveValue('Read methods')
    change('review', 'Cancel this')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(screen.getByLabelText(label('review'))).toHaveValue('Read methods')
    change('review', 'Expires with grant')
    act(() => grant.abort())
    expect(screen.getByLabelText(label('review'))).toHaveValue('Read methods')
    expect(screen.getByLabelText(label('review'))).toBeDisabled()
    fireEvent.submit(screen.getByLabelText(label('review')).closest('form')!)
    expect(onSave).not.toHaveBeenCalled()
  })

  it.each(['same', 'new'])('keeps later edits when a save succeeds after reopening the %s revision', async version => {
    const { props, onSave, unmount } = setup()
    const delayed = deferred<boolean>()
    onSave.mockReturnValueOnce(delayed.promise)
    change('review', 'Sending')
    save()
    unmount()
    const revision = version === 'same' ? props.paper.revision : 'new'
    render(<PaperEditor {...props} paper={{ ...props.paper, revision }} />)
    expect(screen.getByLabelText(label('review'))).toHaveValue(version === 'same' ? 'Sending' : 'Read methods')
    change('review', 'More recent text')
    await act(async () => delayed.resolve(true))
    expect(screen.getByLabelText(label('review'))).toHaveValue('More recent text')
    await act(async () => { save() })
    expect(onSave.mock.calls[1]![0]).toMatchObject({ expectedRevision: revision, labels: { review: 'More recent text' } })
    expect(onSave.mock.calls[1]![0].requestId).not.toBe(onSave.mock.calls[0]![0].requestId)
  })

  it('applies keyboard saves to valid forms only and leaves an IME composition untouched', async () => {
    const { onSave, onCancel } = setup()
    const field = screen.getByLabelText(label('review'))
    change('review', 'Check title')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(onCancel).not.toHaveBeenCalled()
    change('year', '10000')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(onSave).not.toHaveBeenCalled()
    change('year', '2025')
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter', metaKey: true }) })
    expect(onSave).toHaveBeenCalledOnce()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledOnce()
    expect(field).toHaveValue('Read methods')
  })

  it('keeps both actions disabled while a save is pending', async () => {
    await language('zh-TW')
    setup(true)
    expect(screen.getByLabelText(label('citationTitle'))).toHaveValue('Study alpha')
    const actions = screen.getAllByRole('button')
    expect(actions).toHaveLength(2)
    for (const action of actions) expect(action).toBeDisabled()
  })
})
