import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PaperReader, sectionLabel } from '@/components/research/library/PaperReader'
import { SourceExcerpts } from '@/components/research/library/ComparisonMatrix'
import type { Attachment, EvidenceRef, LibraryApi, Verified } from '@/components/research/library/libraryApi'
import { preloadAllLocales, translate } from '@/i18n'

vi.mock('@/i18n', async importOriginal => ({
  ...await importOriginal<typeof import('@/i18n')>(),
  useTranslation: () => (key: string) => key,
}))

const file: Attachment = {
  sourceId: 'author-copy', revision: 'a'.repeat(64), fingerprint: 'b'.repeat(64), name: 'Study.pdf',
  parser: 'pdfjs', storage: 'managed', options: { layout: false, ocr: false }, size: 1000,
  pageCount: 20, count: 22, failedPages: [], warnings: [], quality: 'text', revoked: false,
  sections: ['abstract', 'methods'], importedAt: '2026-01-02',
}

function passage(quote: string, page = 3, start = 0) {
  const ref: EvidenceRef = {
    version: 1, kind: 'paper', scopeId: 'lab', sourceId: file.sourceId, revision: file.revision,
    unitId: 'page.' + page + '.part.1', start, end: start + quote.length,
    digest: page.toString(16).padStart(64, 'a'),
  }
  return { ref, quote, page, paragraph: 1, section: 'methods', method: 'text' as const, truncated: false }
}

function verified(row: ReturnType<typeof passage>, start = row.ref.start, end = row.ref.end): Verified {
  return {
    status: 'verified', ref: { ...row.ref, start, end },
    quote: row.quote.slice(start - row.ref.start, end - row.ref.start),
    anchor: { page: row.page, paragraph: row.paragraph, section: row.section, boxes: [] },
  }
}

function fixture() {
  const grant = new AbortController()
  const post = vi.fn()
  const locate = vi.fn()
  const api = { post, locate, signal: grant.signal } as unknown as LibraryApi
  const props = { api, file, onOpen: vi.fn(), onAnnotate: vi.fn() }
  return { props, post, locate, grant }
}

const key = (name: string) => 'research.library.reader.' + name
const button = (name: string) => screen.getByRole('button', { name: key(name) })
const click = (name: string) => fireEvent.click(button(name))
function find(query: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } })
  click('search')
}

function select(start: Node, startOffset: number, end: Node, endOffset: number) {
  const range = document.createRange()
  range.setStart(start, startOffset)
  range.setEnd(end, endOffset)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
}

afterEach(() => {
  cleanup()
  document.getSelection()?.removeAllRanges()
})

describe('PaperReader', () => {
  it('names appendices and supplements in every reader language and keeps the fallback for unknown sections', async () => {
    await preloadAllLocales()
    for (const [locale, label] of [
      ['en', 'Appendix and supplementary material'], ['zh', '附录与补充材料'], ['zh-TW', '附錄與補充資料'],
      ['jp', '付録・補足資料'], ['kr', '부록 및 보충 자료'],
    ] as const) {
      expect(sectionLabel(key => translate(locale, key), 'appendix')).toBe(label)
    }
    expect(sectionLabel(key => key, 'other-section')).toBe(key('body'))
  })

  it('filters by the original appendix key and labels both reading and comparison excerpts', async () => {
    const { props, post } = fixture()
    const appendix = { ...passage('Additional measurements', 19), section: 'appendix' }
    post.mockImplementation(async (_action, { section }) => ({
      records: [section === 'appendix' ? appendix : passage('Main methods')], incomplete: false,
    }))
    render(<PaperReader {...props} file={{ ...file, sections: [...file.sections, 'appendix'] }} />)
    await screen.findByText('Main methods')
    expect(screen.getByRole('option', { name: key('appendix') })).toHaveValue('appendix')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'appendix' } })
    click('apply')
    await screen.findByText(appendix.quote)
    expect(screen.getByRole('article')).toHaveTextContent(key('appendix'))
    expect(post).toHaveBeenLastCalledWith('read', expect.objectContaining({ section: 'appendix' }), expect.anything())
    render(<SourceExcerpts work={{
      sourceId: file.sourceId, extracts: [appendix], missing: [], citations: [],
      annotations: { methods: [], datasets: [], experiments: [], repositories: [], topics: [], questions: [] },
    }} onOriginal={props.onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: key('appendix') + ' · 19' }))
    expect(props.onOpen).toHaveBeenCalledWith(appendix.ref)
  })

  it('opens the verified hit in its page context and returns to the same query without opening a PDF', async () => {
    const { props, post, locate } = fixture()
    const row = { ...passage('Matched text', 6), paragraph: 4 }
    const before = passage('Earlier paragraph', 6)
    const context = 'Matched text and explanation'
    const records = [
      { ...before, paragraph: 3, ref: { ...before.ref, unitId: 'prev', digest: '1'.repeat(64) } },
      { ...row, quote: context, ref: { ...row.ref, end: context.length } },
    ]
    post.mockImplementation(async action => action === 'search'
      ? { status: 'ok', page: { refs: [row.ref], incomplete: false } }
      : { records, incomplete: false })
    locate.mockResolvedValue(verified(row))
    render(<PaperReader {...props} initialQuery="Matched" />)
    await screen.findByText('Matched')
    click('context')
    await screen.findByText('Earlier paragraph')
    expect(screen.getByRole('spinbutton')).toHaveValue(6)
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.getByText('Matched').closest('p')).toHaveTextContent('Matched text and explanation')
    expect(post).toHaveBeenLastCalledWith('read', expect.objectContaining({ page: 6, offset: 2, sourceId: file.sourceId }), expect.anything())
    click('backToMatches')
    await waitFor(() => expect(locate).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('searchbox')).toHaveValue('Matched')
    expect(screen.queryByText('Earlier paragraph')).toBeNull()
    expect(props.onOpen).not.toHaveBeenCalled()
  })

  it('reads around a verified hit deep in a long paragraph and goes back to the exact cursor', async () => {
    const { props, post, locate } = fixture()
    const row = { ...passage('Evidence', 6, 8_777), paragraph: 4 }
    const expanded = { ...passage('Evidence with additional context.', 6, 8_777), paragraph: 4 }
    post.mockImplementation(async action => action === 'search'
      ? { status: 'ok', page: { refs: [row.ref], incomplete: false } }
      : { records: [expanded], incomplete: false })
    locate.mockResolvedValue(verified(row))
    const query = 'Evidence'
    render(<PaperReader {...props} history={[{ query }, { query, cursor: 'second' }]} />)
    await screen.findByText('Evidence')
    click('context')
    await waitFor(() => expect(screen.getByText('Evidence').closest('p')).toHaveTextContent(expanded.quote))
    expect(post).toHaveBeenLastCalledWith('read',
      expect.objectContaining({ sourceId: file.sourceId, page: 6, offset: 3, limit: 1, charOffset: 8_777 }), expect.anything())
    click('backToMatches')
    await waitFor(() => expect(locate).toHaveBeenCalledTimes(2))
    expect(post).toHaveBeenLastCalledWith('search', expect.objectContaining({ query, cursor: 'second' }), expect.anything())
  })

  it.each(['wrong page', 'wrong unit', 'wrong scope', 'wrong paragraph', 'short excerpt'])('withholds a context page for a %s and allows a return to verified matches', async mismatch => {
    const { props, post, locate } = fixture()
    const row = passage('Match', 6)
    post.mockImplementation(async action => action === 'search'
      ? { status: 'ok', page: { refs: [row.ref], incomplete: false } }
      : { records: [{
        ...row, page: mismatch === 'wrong page' ? 7 : 6, paragraph: mismatch === 'wrong paragraph' ? 2 : 1,
        quote: mismatch === 'short excerpt' ? 'Ma' : row.quote,
        ref: {
          ...row.ref, unitId: mismatch === 'wrong unit' ? 'foreign' : row.ref.unitId,
          scopeId: mismatch === 'wrong scope' ? 'other' : row.ref.scopeId,
          end: mismatch === 'short excerpt' ? 2 : row.ref.end,
        },
      }], incomplete: false })
    locate.mockResolvedValue(verified(row))
    render(<PaperReader {...props} initialQuery="Match" />)
    await screen.findByText('Match')
    click('context')
    expect(await screen.findByRole('alert')).toHaveTextContent(key('failed'))
    expect(screen.queryByText('Match')).toBeNull()
    click('backToMatches')
    await screen.findByText('Match')
    expect(locate).toHaveBeenCalledTimes(2)
  })

  it('does not render an out-of-range search locator even if the excerpt itself matches', async () => {
    const { props, post, locate } = fixture()
    const row = passage('Match', file.pageCount + 1)
    post.mockResolvedValue({ status: 'ok', page: { refs: [row.ref], incomplete: false } })
    locate.mockResolvedValue(verified(row))
    render(<PaperReader {...props} initialQuery="Match" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(key('failed'))
    expect(screen.queryByRole('article')).toBeNull()
    expect(props.onOpen).not.toHaveBeenCalled()
  })

  it('scopes reading to one file, filters and pages both ways, clears, and opens verified locations', async () => {
    const { props, post } = fixture()
    const filtered = passage('Filtered', 6)
    post.mockImplementation(async (_action, { page, offset }) => ({
      records: [offset ? passage('Next result', 6) : page ? filtered : passage('Front')],
      next: offset ? undefined : 12, incomplete: false,
    }))
    render(<PaperReader {...props} />)
    expect(screen.getByRole('status')).toHaveTextContent('common.loading')
    await screen.findByText('Front')
    expect(post).toHaveBeenCalledWith('read', expect.objectContaining({ sourceId: file.sourceId, offset: 0 }), expect.anything())
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'methods' } })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '6' } })
    click('apply')
    await screen.findByText('Filtered')
    click('next')
    await screen.findByText('Next result')
    expect(post).toHaveBeenLastCalledWith('read',
      expect.objectContaining({ sourceId: file.sourceId, offset: 12, section: 'methods', page: 6 }), expect.anything())
    click('previous')
    await screen.findByText('Filtered')
    click('verify')
    expect(props.onOpen).toHaveBeenCalledWith(filtered.ref)
    click('fullPdf')
    expect(props.onOpen).toHaveBeenLastCalledWith()
    click('clear')
    await screen.findByText('Front')
    expect(screen.getByRole('combobox')).toHaveValue('')
    expect(screen.getByRole('spinbutton')).toHaveValue(null)
  })

  it('locates every hit before display and keeps absolute UTF-16 offsets across a highlight', async () => {
    const { props, post, locate } = fixture()
    const match = passage('🧪 这是关键词和结果', 4, 715)
    const found = verified(match)
    const start = match.ref.start + 3
    const end = start + 6
    const mark = verified(match, start, end)
    post.mockImplementation(async (action, body) => {
      if (action === 'read') return { records: [passage('Intro')] }
      if (action === 'annotate') return mark
      return body.cursor ? { status: 'ok', page: { refs: [], incomplete: true } }
        : { status: 'ok', page: { refs: [match.ref], nextCursor: 'bound-cursor', incomplete: false } }
    })
    let release!: (value: Verified) => void
    locate.mockReturnValue(new Promise<Verified>(resolve => { release = resolve }))
    render(<PaperReader {...props} />)
    await screen.findByText('Intro')
    find('关键词')
    await waitFor(() => expect(locate).toHaveBeenCalledWith(match.ref, expect.anything()))
    expect(post).toHaveBeenLastCalledWith('search',
      expect.objectContaining({ query: '关键词', sourceIds: [file.sourceId] }), expect.anything())
    expect(screen.queryByText('关键词')).toBeNull()
    await act(async () => release(found))
    const text = screen.getByText('关键词').closest('p')!
    expect(text.textContent).toBe(match.quote)
    select(text.firstChild!, 3, text.lastChild!, 1)
    click('selection')
    await waitFor(() => expect(props.onAnnotate).toHaveBeenCalledWith(mark))
    expect(post).toHaveBeenLastCalledWith('annotate',
      { sourceId: file.sourceId, unitId: match.ref.unitId, start, end }, expect.anything())
    click('next')
    await screen.findByText(key('empty'))
    expect(screen.getByText(key('incomplete'))).toBeInTheDocument()
    expect(post).toHaveBeenLastCalledWith('search',
      expect.objectContaining({ sourceIds: [file.sourceId], cursor: 'bound-cursor', query: '关键词' }), expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'common.clearSearch' }))
    await screen.findByText('Intro')
  })

  it('distinguishes repeated strings, preserves selected whitespace and rejects a split surrogate', async () => {
    const { props, post } = fixture()
    const row = passage('A 重复 🧪 重复 B')
    post.mockImplementation(async (action, data) => action === 'read'
      ? { records: [row] } : verified(row, data.start, data.end))
    render(<PaperReader {...props} />)
    const text = (await screen.findByText(row.quote)).firstChild!
    select(text, 5, text, 6)
    expect(screen.queryByRole('button', { name: key('selection') })).toBeNull()
    const at = row.quote.lastIndexOf(' 重复 ')
    select(text, at, text, at + 4)
    click('selection')
    await waitFor(() => expect(props.onAnnotate).toHaveBeenCalledWith(verified(row, at, at + 4)))
    expect(props.onAnnotate.mock.calls[0]![0].quote).toBe(' 重复 ')
    click('annotate')
    await waitFor(() => expect(props.onAnnotate).toHaveBeenLastCalledWith(verified(row)))
  })

  it('continues at the actual end of the first fragment and annotates only the displayed excerpt', async () => {
    const { props, post } = fixture()
    const first = { ...passage('a'.repeat(4095), 5), truncated: true }
    const following = passage('🧪 tail', 5, 4095)
    post.mockResolvedValueOnce({ records: [passage('Before'), first] })
      .mockResolvedValueOnce({ records: [following] }).mockResolvedValueOnce(verified(following))
    render(<PaperReader {...props} />)
    await screen.findByText('Before')
    click('nextPart')
    await screen.findByText(following.quote)
    expect(post).toHaveBeenLastCalledWith('read',
      expect.objectContaining({ sourceId: file.sourceId, offset: 1, limit: 1, charOffset: 4095 }), expect.anything())
    click('excerpt')
    await waitFor(() => expect(props.onAnnotate).toHaveBeenCalledWith(verified(following)))
  })

  it('discards stale or foreign search results and never locates another source', async () => {
    const { props, post, locate } = fixture()
    const hit = passage('Private')
    const foreign = { ...hit.ref, sourceId: 'not-selected' }
    post.mockResolvedValueOnce({ records: [passage('Start')] })
      .mockResolvedValueOnce({ status: 'ok', page: { refs: [foreign] } })
      .mockResolvedValueOnce({ status: 'ok', page: { refs: [hit.ref] } })
    locate.mockResolvedValue({ status: 'stale' })
    render(<PaperReader {...props} />)
    await screen.findByText('Start')
    find('paper')
    await screen.findByRole('alert')
    expect(locate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    await waitFor(() => expect(locate).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toHaveTextContent(key('failed'))
    expect(screen.queryByText(hit.quote)).toBeNull()
  })

  it('refuses a changed annotation and removes the original excerpt', async () => {
    const { props, post } = fixture()
    const row = passage('Existing')
    post.mockResolvedValueOnce({ records: [row] }).mockResolvedValueOnce({ ...verified(row), quote: 'Changed' })
    render(<PaperReader {...props} />)
    await screen.findByText(row.quote)
    click('annotate')
    expect(await screen.findByRole('alert')).toHaveTextContent(key('failed'))
    expect(screen.queryByText(row.quote)).toBeNull()
    expect(props.onAnnotate).not.toHaveBeenCalled()
  })

  it('aborts outstanding reads on source change and closes immediately when the grant expires', async () => {
    const { props, post, grant } = fixture()
    const next = { ...file, sourceId: 'next' }
    const row = passage('Current')
    const current = { ...row, ref: { ...row.ref, sourceId: next.sourceId } }
    let release!: () => void
    post.mockReturnValueOnce(new Promise(resolve => {
      release = () => resolve({ records: [passage('Old')] })
    })).mockResolvedValueOnce({ records: [current] })
    const view = render(<PaperReader {...props} />)
    const signal = post.mock.calls[0]![2] as AbortSignal
    view.rerender(<PaperReader {...props} file={next} />)
    expect(signal.aborted).toBe(true)
    await screen.findByText('Current')
    await act(async () => release())
    expect(screen.queryByText('Old')).toBeNull()
    act(() => grant.abort())
    expect(screen.queryByText('Current')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('research.library.unavailable')
  })

  it('stops verification and annotation callbacks on unmount', async () => {
    const { props, post } = fixture()
    const row = passage('First')
    let finish!: () => void
    post.mockResolvedValueOnce({ records: [row] }).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve(verified(row))
    }))
    const view = render(<PaperReader {...props} />)
    await screen.findByText(row.quote)
    click('annotate')
    const signal = post.mock.calls[1]![2] as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => finish())
    expect(props.onAnnotate).not.toHaveBeenCalled()
  })

  it('marks OCR text and rejects a selection spanning multiple paragraphs', async () => {
    const { props, post } = fixture()
    post.mockResolvedValue({
      records: [{ ...passage('OCR text', 1), method: 'ocr' }, passage('Next page', 3)], incomplete: true,
    })
    render(<PaperReader {...props} file={{ ...file, quality: 'partial', failedPages: [2] }} />)
    const first = (await screen.findByText('OCR text')).firstChild!
    const second = screen.getByText('Next page').firstChild!
    expect(screen.getByText(key('ocr'))).toBeInTheDocument()
    expect(screen.getByText(key('incomplete'))).toBeInTheDocument()
    select(first, 1, second, 3)
    expect(screen.queryByRole('button', { name: key('selection') })).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('highlights the exact glyphs across soft line breaks after checking the attachment', async () => {
    const { props, post, locate } = fixture()
    const row = passage('🧪实证\n研究 A  ﬁnding on retriev-\nal.', 4, 721)
    post.mockResolvedValueOnce({ records: [passage('Intro')] })
      .mockResolvedValueOnce({ status: 'ok', page: { refs: [row.ref], incomplete: false } })
    const hit = verified(row)
    locate.mockResolvedValue({ ...hit, anchor: { ...hit.anchor, method: 'ocr', minOcrConfidence: 44 } })
    const view = render(<PaperReader {...props} />)
    await screen.findByText('Intro')
    find('实证研究 A finding on retrieval')
    await screen.findByText(key('ocr'))
    const mark = view.container.querySelector('mark')
    expect(mark?.textContent).toBe('实证\n研究 A  ﬁnding on retriev-\nal')
    expect(mark?.closest('p')?.textContent).toBe(row.quote)
    expect(screen.getByText(key('ocrScore'))).toBeInTheDocument()
  })

  it('keeps letter case and treats search punctuation as literal original text', async () => {
    const { props, post, locate } = fixture()
    const row = passage('The formula X[A]+(B) appears in the appendix.')
    post.mockResolvedValueOnce({ records: [passage('Intro')] })
      .mockResolvedValueOnce({ status: 'ok', page: { refs: [row.ref], incomplete: false } })
    locate.mockResolvedValue(verified(row))
    render(<PaperReader {...props} />)
    await screen.findByText('Intro')
    find('x[a]+(b)')
    const hit = await screen.findByText('X[A]+(B)')
    expect(hit.tagName).toBe('MARK')
    expect(hit.closest('p')?.textContent).toBe(row.quote)
  })

  it('aborts a pending multi-hit lookup when cleared and drops all late excerpts', async () => {
    const { props, post, locate } = fixture()
    const first = passage('Match 1', 3)
    const second = passage('Match 2', 4)
    const refs = [first.ref, second.ref]
    let finish!: () => void
    post.mockResolvedValueOnce({ records: [passage('Intro')] })
      .mockResolvedValueOnce({ status: 'ok', page: { refs, incomplete: false } })
      .mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ status: 'verified', records: [verified(first), verified(second)] })
      }))
      .mockResolvedValueOnce({ records: [passage('Intro')] })
    render(<PaperReader {...props} />)
    await screen.findByText('Intro')
    find('Match')
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    const signal = post.mock.calls[2]![2] as AbortSignal
    expect(post.mock.calls[2]!.slice(0, 2)).toEqual(['locate', { refs }])
    click('clear')
    expect(signal.aborted).toBe(true)
    await screen.findByText('Intro')
    await act(async () => finish())
    expect(locate).not.toHaveBeenCalled()
    expect(screen.queryByText('Match 1')).toBeNull()
    expect(screen.getByText('Intro')).toBeInTheDocument()
  })

  it('verifies a complete hit page in one call and keeps every link on its matching passage', async () => {
    const { props, post, locate } = fixture()
    const rows = [passage('Match one', 3), passage('Match two', 4)]
    const refs = rows.map(hit => hit.ref)
    post.mockResolvedValueOnce({ status: 'ok', page: { refs, incomplete: false } })
      .mockResolvedValueOnce({ status: 'verified', records: rows.map(hit => verified(hit)) })
    render(<PaperReader {...props} initialQuery="Match" />)
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))
    expect(screen.getAllByRole('article').map(article => article.querySelector('[data-paper-quote]')?.textContent))
      .toEqual(['Match one', 'Match two'])
    fireEvent.click(screen.getAllByRole('article')[1]!.querySelector('button')!)
    expect(props.onOpen).toHaveBeenCalledWith(refs[1])
    expect(post).toHaveBeenCalledTimes(2)
    expect(locate).not.toHaveBeenCalled()
  })

  it.each(['stale', 'missing', 'swapped', 'foreign', 'excess'])('discards the entire %s hit page', async reason => {
    const { props, post, locate } = fixture()
    const first = passage('Match ONE', 3)
    const second = passage('Match TWO', 4)
    const refs = reason === 'excess' ? Array(7).fill(first.ref)
      : [first.ref, reason === 'foreign' ? { ...second.ref, sourceId: 'other' } : second.ref]
    post.mockResolvedValueOnce({ status: 'ok', page: { refs, incomplete: false } })
      .mockResolvedValueOnce(reason === 'stale' ? { status: 'stale' } : {
        status: 'verified', records: reason === 'missing' ? [verified(first)] : [verified(second), verified(first)],
      })
    render(<PaperReader {...props} initialQuery="Match" />)
    await screen.findByRole('alert')
    expect(screen.queryAllByRole('article')).toHaveLength(0)
    expect(post).toHaveBeenCalledTimes(reason === 'excess' || reason === 'foreign' ? 1 : 2)
    expect(locate).not.toHaveBeenCalled()
  })

  it('shows scanned and failed page notices, never reads a revoked or textless file', async () => {
    const { props, post } = fixture()
    const scanned: Attachment = { ...file, count: 0, quality: 'scan', failedPages: [1, 2] }
    const view = render(<PaperReader {...props} file={scanned} />)
    expect(screen.getByText(key('scan'))).toBeInTheDocument()
    expect(screen.getByText('1, 2')).toBeInTheDocument()
    click('fullPdf')
    expect(props.onOpen).toHaveBeenLastCalledWith()
    view.rerender(<PaperReader {...props} file={{ ...file, revoked: true }} />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
})

it('lets a reader recover a rejected cursor without resending it or revealing an unverified match', async () => {
  const { props, post, locate } = fixture()
  post.mockResolvedValueOnce({ status: 'ok', page: { refs: [], incomplete: false, nextCursor: 'old' } })
    .mockResolvedValueOnce({ status: 'unavailable' })
    .mockResolvedValueOnce({ status: 'ok', page: { refs: [], incomplete: false } })
  render(<PaperReader {...props} initialQuery="study" />)
  await screen.findByText(key('empty'))
  click('next')
  await screen.findByRole('alert')
  expect(post).toHaveBeenCalledTimes(2)
  click('restart')
  await screen.findByText(key('empty'))
  expect(post.mock.calls[2]![1]).toEqual(post.mock.calls[0]![1])
  expect(post.mock.calls[1]![1].cursor).toBe('old')
  expect(locate).not.toHaveBeenCalled()
})
