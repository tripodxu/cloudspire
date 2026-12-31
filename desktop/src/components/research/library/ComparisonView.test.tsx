import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { ComparisonView } from '@/components/research/library/ComparisonView'
import type { Comparison, EvidenceRef } from '@/components/research/library/libraryApi'
import { deferred, label, language, pick, transport } from './catalog.testHelpers'

const passage = 'The trial used a fixed baseline.'
function ref(page: number, quote: string): EvidenceRef {
  return {
    version: 1, kind: 'paper', scopeId: 'lab', sourceId: 'pdf-a', revision: 'b'.repeat(64),
    unitId: 'page.' + page + '.part.2', start: 0, end: quote.length, digest: String(page).padStart(64, 'a'),
  }
}

const methodRef = ref(2, passage)
const citationRef = ref(5, '10.1234/b')
const question = 'Does the result transfer to a new corpus?'
const blank = { methods: [], datasets: [], experiments: [], repositories: [], topics: [], questions: [] }
const comparison: Comparison = {
  timeline: [
    {
      sourceId: 'pdf-a', title: 'First report', authors: ['Li, Ming', '林予'], year: 2020,
      annotations: { ...blank, methods: ['Ablation'], datasets: ['Test set'], questions: [question] },
      extracts: [{ ref: methodRef, page: 2, section: 'methods', quote: passage, method: 'ocr' }],
      missing: ['results'],
      citations: [
        { identifier: '10.1234/b', to: 'pdf-b', method: 'ocr', ref: citationRef },
        { identifier: '10.1234/unread', ref: ref(6, '10.1234/unread') },
      ],
    },
    {
      sourceId: 'pdf-b', doi: '10.1234/b', year: 2023, annotations: blank, extracts: [], missing: [], citations: [],
    },
  ],
  metric: 'jaccard', incomplete: true,
  gaps: [{ sourceId: 'pdf-a', question }],
  similar: [{ from: 'pdf-a', to: 'pdf-b', common: ['segmentation'], score: 0.418 }],
}

function setup() {
  const backend = transport()
  const props = { api: backend.api, picks: [pick('a'), pick('b')], onOriginal: vi.fn(), onClose: vi.fn() }
  return { ...backend, props }
}

function view(name: 'network' | 'similar' | 'gaps' | 'timeline') {
  fireEvent.click(screen.getByRole('radio', { name: label(name) }))
}

describe('ComparisonView', () => {
  it('compares in selection order, hides empty fields and opens the exact source or its local notes', async () => {
    const { props, post } = setup()
    const onOpen = vi.fn()
    post.mockResolvedValue(comparison)
    render(<ComparisonView {...props} picks={[pick('b'), pick('a')]} onOpen={onOpen} />)
    const matrix = await screen.findByRole('table', { name: label('matrix') })
    const columns = within(matrix).getAllByRole('columnheader')
    expect(columns[1]).toHaveTextContent('10.1234/b')
    expect(columns[2]).toHaveTextContent('First report')
    expect(within(matrix).queryByText(label('experiments'))).toBeNull()
    expect(within(matrix).getByText('Ablation')).toBeVisible()
    expect(within(matrix).getByText(passage)).toBeVisible()
    expect(within(matrix).getByText(label('reader.ocr'))).toBeVisible()
    expect(within(matrix).getByText(label('missing', { list: label('reader.results') }))).toBeVisible()
    fireEvent.click(within(columns[2]!).getByRole('button', { name: label('openNotes') }))
    expect(onOpen).toHaveBeenCalledWith(pick('a'), 'notes')
    fireEvent.click(within(columns[1]!).getByRole('button', { name: label('openPaper') }))
    expect(onOpen).toHaveBeenCalledWith(pick('b'), 'overview')
    fireEvent.click(within(matrix).getByRole('button', { name: label('reader.methods') + ' · 2' }))
    expect(props.onOriginal).toHaveBeenCalledWith(methodRef)
    view('timeline')
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('First report')
    expect(post).toHaveBeenCalledOnce()
  })

  it('binds original passages and citation verification to different evidence refs, and marks open questions as hypotheses', async () => {
    await language('jp')
    const { props, post } = setup()
    post.mockResolvedValue(comparison)
    render(<ComparisonView {...props} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    view('timeline')
    await screen.findByText(passage)
    expect(post).toHaveBeenCalledExactlyOnceWith('compare',
      { sourceIds: ['pdf-a', 'pdf-b'], embedding: false }, expect.anything())
    expect(screen.getByRole('status')).toHaveTextContent(label('incomplete'))
    expect(screen.getByText(label('missing', { list: label('reader.results') }))).toBeVisible()
    const articles = screen.getAllByRole('article')
    expect(within(articles[0]!).getByRole('heading')).toHaveTextContent('First report')
    expect(articles[0]).toHaveTextContent('Li, Ming · 林予')
    expect(articles[0]).toHaveTextContent('Ablation')
    expect(within(articles[0]!).getByText(label('reader.ocr'))).toBeVisible()
    expect(articles[0]).toHaveTextContent('Test set')
    expect(within(articles[1]!).getByRole('heading')).toHaveTextContent('10.1234/b')
    fireEvent.click(screen.getByRole('button', { name: label('reader.methods') + ' · 2' }))
    expect(props.onOriginal).toHaveBeenCalledExactlyOnceWith(methodRef)

    view('network')
    expect(screen.getByText(label('unmatched'))).toBeVisible()
    expect(screen.getByText('10.1234/unread')).toBeVisible()
    expect(screen.getByText(label('reader.ocr'))).toBeVisible()
    const verify = screen.getAllByRole('button', { name: label('verify') })
    expect(verify).toHaveLength(2)
    fireEvent.click(verify[0]!)
    expect(props.onOriginal).toHaveBeenLastCalledWith(citationRef)

    view('gaps')
    expect(screen.getByText(label('kind.hypothesis'))).toBeVisible()
    expect(screen.getByText(question)).toBeVisible()
    expect(screen.queryByText(passage)).toBeNull()
    expect(post).toHaveBeenCalledOnce()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('uses the original pick order to continue across an empty reference page and verify a later citation', async () => {
    await language('zh-TW')
    const { props, post } = setup()
    const later = ref(12, '10.1234/later')
    const middle = { references: [], nextCursor: 'last', incomplete: false }
    post.mockResolvedValueOnce({ ...comparison, timeline: [...comparison.timeline].reverse(), nextCursor: 'second' })
      .mockResolvedValueOnce(middle)
      .mockResolvedValueOnce({
        references: [{ sourceId: 'pdf-a', citations: [{ identifier: '10.1234/later', ref: later }] }],
        incomplete: false,
      })
      .mockResolvedValueOnce(middle)
    render(<ComparisonView {...props} />)
    await screen.findByText(passage)
    view('network')
    const next = () => screen.getByRole('button', { name: label('next') })
    const previous = () => screen.getByRole('button', { name: label('previous') })
    expect(previous()).toBeDisabled()
    fireEvent.click(next())
    await screen.findByText(label('noLinks'))
    expect(post).toHaveBeenLastCalledWith('references', {
      sourceIds: ['pdf-a', 'pdf-b'], cursor: 'second',
    }, expect.anything())
    expect(screen.queryByText('10.1234/unread')).toBeNull()
    fireEvent.click(next())
    await screen.findByText('10.1234/later')
    expect(next()).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: label('verify') }))
    expect(props.onOriginal).toHaveBeenCalledWith(later)
    fireEvent.click(previous())
    await screen.findByText(label('noLinks'))
    fireEvent.click(previous())
    expect(await screen.findByText('10.1234/unread')).toBeVisible()
    expect(post).toHaveBeenCalledTimes(4)
  })

  it('shows a localized continuation failure and cancels a retry on leaving the network', async () => {
    const { props, post } = setup()
    const pending = deferred<unknown>()
    post.mockResolvedValueOnce({ ...comparison, nextCursor: 'next' })
      .mockRejectedValueOnce(new ApiError(409, 'Private selection'))
      .mockReturnValueOnce(pending.promise)
    render(<ComparisonView {...props} />)
    await screen.findByText(passage)
    view('network')
    fireEvent.click(screen.getByRole('button', { name: label('next') }))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('changed'))
    expect(document.body.textContent).not.toContain('Private selection')
    expect(screen.queryByText('10.1234/unread')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(post).toHaveBeenCalledTimes(3)
    view('timeline')
    expect(post.mock.calls[2]![2].aborted).toBe(true)
    await act(async () => pending.resolve({ references: [], incomplete: false }))
    expect(screen.getByText(passage)).toBeVisible()
  })

  it('computes lexical similarity by default and requests local vectors only after an explicit toggle', async () => {
    await language('kr')
    const { props, post } = setup()
    post.mockResolvedValueOnce(comparison).mockResolvedValueOnce({
      ...comparison, metric: 'feature-hash-cosine', similar: [{ ...comparison.similar[0]!, score: 0.649 }],
    })
    render(<ComparisonView {...props} />)
    await screen.findByText(passage)
    view('similar')
    const embedding = screen.getByRole('checkbox', { name: label('embedding') })
    expect(embedding).not.toBeChecked()
    expect(screen.getByText('41.8%')).toBeVisible()
    expect(screen.getByText('segmentation')).toBeVisible()
    expect(post).toHaveBeenCalledOnce()
    fireEvent.click(embedding)
    await screen.findByText('64.9%')
    expect(post).toHaveBeenLastCalledWith('compare',
      { sourceIds: ['pdf-a', 'pdf-b'], embedding: true }, expect.anything())
    expect(screen.queryByText('41.8%')).toBeNull()
    expect(props.onOriginal).not.toHaveBeenCalled()
  })

  it('shows explicit no-result states without synthesizing citations, similarities or hypotheses', async () => {
    const { props, post } = setup()
    post.mockResolvedValue({
      ...comparison, similar: [], gaps: [], timeline: comparison.timeline.map(row => ({ ...row, citations: [] })),
    })
    render(<ComparisonView {...props} />)
    await screen.findByText(passage)
    for (const name of ['network', 'similar', 'gaps'] as const) {
      view(name)
      expect(screen.getByText(label('noLinks'))).toBeVisible()
      expect(screen.queryByRole('button', { name: label('verify') })).toBeNull()
    }
    expect(screen.queryByText(label('kind.hypothesis'))).toBeNull()
    expect(post).toHaveBeenCalledOnce()
  })

  it.each([true, false])('handles a source denial without leaking diagnostics, synchronous=%s', async synchronous => {
    const { props, post } = setup()
    const error = new ApiError(403, { message: 'Private source text' })
    if (synchronous) post.mockImplementationOnce(() => { throw error })
    else post.mockRejectedValueOnce(error)
    render(<ComparisonView {...props} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(label('unauthorized'))
    expect(document.body.textContent).not.toContain('Private source text')
    expect(props.onOriginal).not.toHaveBeenCalled()
  })

  it('aborts the prior selection on replacement and ignores late replies after grant loss', async () => {
    const { props, post, grant } = setup()
    const previous = deferred<Comparison>()
    const current = deferred<Comparison>()
    post.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise)
    const { rerender, unmount } = render(<ComparisonView {...props} />)
    rerender(<ComparisonView {...props} picks={[pick('c'), pick('d')]} />)
    expect(post.mock.calls[0]![2].aborted).toBe(true)
    expect(post.mock.calls[1]![1].sourceIds).toEqual(['pdf-c', 'pdf-d'])
    await act(async () => previous.resolve(comparison))
    expect(screen.queryByText(passage)).toBeNull()
    await act(async () => {
      grant.abort()
      current.resolve(comparison)
    })
    expect(screen.queryByText(passage)).toBeNull()
    expect(screen.queryByText('First report')).toBeNull()
    unmount()
    expect(post.mock.calls[1]![2].aborted).toBe(true)
  })
})
