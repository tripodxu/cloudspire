import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CatalogPane } from '@/components/research/library/CatalogPane'
import type { Catalog, CatalogFilter, SourceSelection } from '@/components/research/library/libraryApi'
import { attachment, button, change, label, language, pick, record } from './catalog.testHelpers'

function props(filter: CatalogFilter = {}, picks: SourceSelection[] = []) {
  return {
    filter, picks, busy: false, onFilter: vi.fn(), onChange: vi.fn().mockResolvedValue(true),
    onImport: vi.fn(), onOpen: vi.fn(),
  }
}

const catalog: Catalog = { records: [record('a')], total: 1, indexed: true, incomplete: false }
const select = (name: string) => screen.getByRole('checkbox', { name: label('selectItem', { name }) })

describe('CatalogPane', () => {
  it('focuses local search, opens an applied result and selects only with a separate space press', () => {
    const p = props({ query: 'Study' })
    const row = record('a', [attachment('pdf-a')])
    render(<CatalogPane {...p} catalog={{ ...catalog, records: [row] }} />)
    const search = screen.getByRole('searchbox')
    fireEvent.keyDown(document, { key: '/' })
    expect(search).toHaveFocus()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(p.onOpen).toHaveBeenCalledWith('a')
    expect(p.onFilter).not.toHaveBeenCalled()
    expect(p.onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const result = screen.getByTitle('Study a')
    expect(result).toHaveFocus()
    fireEvent.keyDown(result, { key: ' ', repeat: true })
    expect(p.onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(result, { key: ' ' })
    expect(p.onChange).toHaveBeenCalledExactlyOnceWith([pick('a')])
  })

  it('leaves composing input, local editors and modal dialogs in control of their shortcuts', () => {
    const p = props({ query: '学习' })
    render(<div data-library-workspace=""><CatalogPane {...p} catalog={catalog} /><textarea /></div>)
    const editor = screen.getByRole('textbox')
    editor.focus()
    fireEvent.keyDown(editor, { key: '/' })
    expect(editor).toHaveFocus()
    const search = screen.getByRole('searchbox')
    search.focus()
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'ArrowDown', keyCode: 229 })
    expect(search).toHaveFocus()
    fireEvent.click(button('filters'))
    expect(screen.getByRole('dialog')).toBeVisible()
    fireEvent.keyDown(document, { key: '/' })
    expect(search).not.toHaveFocus()
    expect(p.onOpen).not.toHaveBeenCalled()
    expect(p.onFilter).not.toHaveBeenCalled()
    expect(p.onChange).not.toHaveBeenCalled()
  })

  it('makes active filters removable without accidentally submitting pending search text', () => {
    const p = props({ query: 'applied', offset: 50, status: 'read', topic: 'storms' })
    render(<CatalogPane {...p} catalog={catalog} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'draft' } })
    fireEvent.click(screen.getByRole('button', { name: label('removeFilter', { value: label('read') }) }))
    expect(p.onFilter).toHaveBeenLastCalledWith({ query: 'applied', offset: 0, topic: 'storms' })
  })

  it('does not mark an outdated file as selected or duplicate it when reselecting the latest version', () => {
    const p = props({}, [{ ...pick('a'), sourceRevision: 'old' }, pick('other')])
    const row = { ...record('a', [attachment('pdf-a')]), noteCount: 7 }
    render(<CatalogPane {...p} catalog={{ ...catalog, records: [row] }} />)
    expect(select('Study a')).not.toBeChecked()
    expect(screen.getByLabelText(label('notes', { count: 7 }))).toHaveTextContent('7')
    fireEvent.click(select('Study a'))
    expect(p.onChange).toHaveBeenCalledWith([pick('other'), pick('a')])
  })

  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('names the search and empty-library import in %s', async locale => {
    await language(locale)
    const p = props()
    const { rerender } = render(<CatalogPane {...p} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    rerender(<CatalogPane {...p} catalog={{ ...catalog, total: 0, records: [] }} />)
    const search = screen.getByRole('searchbox', { name: label('search') })
    expect(search).toHaveAttribute('placeholder', label('searchMeta'))
    expect(search).toHaveAccessibleDescription(label('searchMeta'))
    expect(screen.getByText(label('empty'))).toBeVisible()
    fireEvent.click(button('import'))
    expect(p.onImport).toHaveBeenCalledOnce()
    expect(p.onFilter).not.toHaveBeenCalled()
  })

  it('moves keyboard focus between papers without changing the active or selected paper', () => {
    const p = props()
    const records = ['a', 'b', 'c'].map(id => record(id))
    render(<CatalogPane {...p} currentId="a" catalog={{ ...catalog, records, total: 3 }} />)
    const rows = within(screen.getByRole('list')).getAllByRole('button')
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
    expect(rows[1]).toHaveFocus()
    fireEvent.keyDown(rows[1]!, { key: 'End' })
    expect(rows[2]).toHaveFocus()
    fireEvent.keyDown(rows[2]!, { key: 'ArrowUp' })
    expect(rows[1]).toHaveFocus()
    fireEvent.keyDown(rows[1]!, { key: 'Home' })
    expect(rows[0]).toHaveFocus()
    expect(rows[0]).toHaveAttribute('aria-current', 'true')
    expect(p.onOpen).not.toHaveBeenCalled()
    expect(p.onChange).not.toHaveBeenCalled()
  })

  it('keeps the reset action when a filter has zero results and zero total', () => {
    const p = props({ query: 'no result' })
    render(<CatalogPane {...p} catalog={{ ...catalog, total: 0, records: [] }} />)
    expect(screen.getByText(label('noResults'))).toBeVisible()
    expect(screen.queryByText(label('empty'))).toBeNull()
    fireEvent.click(button('reset'))
    expect(p.onFilter).toHaveBeenCalledWith({})
    expect(p.onImport).not.toHaveBeenCalled()
  })

  it('applies the submitted query and combined filters from the first page, discarding a cancelled draft', () => {
    const p = props({ offset: 100, limit: 25, fullText: true, author: 'Chen' })
    render(<CatalogPane {...p} catalog={catalog} />)
    const search = screen.getByRole('searchbox')
    expect(search).toHaveAttribute('placeholder', label('searchText'))
    expect(search).toHaveAccessibleDescription(label('searchText'))
    fireEvent.change(search, { target: { value: '  双盲  ' } })
    fireEvent.click(button('filters'))
    change('tag', 'discard this')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(p.onFilter).not.toHaveBeenCalled()
    fireEvent.click(button('filters'))
    expect(screen.getByLabelText(label('tag'))).toHaveValue('')
    change('tag', 'multimodal')
    change('collection', 'thesis')
    change('folder', 'vision/graphs')
    change('year', '2024')
    change('min.rating', '4')
    change('min.importance', '2')
    change('status', 'reading')
    fireEvent.click(screen.getByRole('checkbox', { name: label('favorite') }))
    fireEvent.click(button('apply'))
    expect(p.onFilter).toHaveBeenCalledWith({
      ...p.filter, offset: 0, query: '双盲', collection: 'thesis', tag: 'multimodal',
      folder: 'vision/graphs', year: 2024, rating: 4, importance: 2, status: 'reading', favorite: true,
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: label('fullText') }))
    expect(p.onFilter).toHaveBeenLastCalledWith({ ...p.filter, offset: 0, query: '双盲', fullText: false })
  })

  it('clears whitespace-only filters before sending a catalog request', () => {
    const p = props({ author: 'previous', offset: 50 })
    render(<CatalogPane {...p} catalog={catalog} />)
    fireEvent.click(button('filters'))
    change('author', '   ')
    change('folder', '　')
    change('topic', '  imaging  ')
    fireEvent.click(button('apply'))
    expect(p.onFilter).toHaveBeenCalledWith({ offset: 0, topic: 'imaging' })
  })

  it('uses the actual previous byte-bounded page even when the pane was remounted', () => {
    const p = props({ query: 'dense', limit: 50, offset: 29 })
    render(<CatalogPane {...p} catalog={{ ...catalog, previous: 17, total: 30 }} />)
    fireEvent.click(button('previous'))
    expect(p.onFilter).toHaveBeenLastCalledWith({ ...p.filter, offset: 17 })
  })

  it('keeps applied filters on page navigation and clears a stale query after an external reset', () => {
    const p = props({ query: 'old', limit: 20, offset: 20, topic: 'measurement', fullText: true })
    const { rerender } = render(<CatalogPane {...p} catalog={{ ...catalog, next: 40, total: 50 }} />)
    fireEvent.click(button('next'))
    expect(p.onFilter).toHaveBeenLastCalledWith({ ...p.filter, offset: 40 })
    fireEvent.click(button('previous'))
    expect(p.onFilter).toHaveBeenLastCalledWith({ ...p.filter, offset: 0 })
    rerender(<CatalogPane {...p} filter={{}} catalog={catalog} />)
    expect(screen.getByRole('searchbox')).toHaveValue('')
    fireEvent.click(button('search'))
    expect(p.onFilter).toHaveBeenLastCalledWith({ query: undefined, offset: 0 })
  })

  it('distinguishes no matches from an empty library and identifies incomplete, unindexed searches', () => {
    const p = props({ query: 'unknown', fullText: true })
    const page = { ...catalog, records: [], incomplete: true, indexed: false }
    render(<CatalogPane {...p} catalog={page} />)
    expect(screen.getByText(label('noResults'))).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(label('noIndex'))
    expect(screen.getByRole('status')).toHaveTextContent(label('incomplete'))
    const resets = screen.getAllByRole('button', { name: label('reset') })
    fireEvent.click(resets[resets.length - 1]!)
    expect(p.onFilter).toHaveBeenCalledWith({})
    expect(p.onImport).not.toHaveBeenCalled()
    expect(screen.getByRole('searchbox')).toHaveValue('')
  })

  it('grants only a single live attachment, leaves ambiguous editions at metadata, and preserves off-page picks', () => {
    const other = pick('other')
    const p = props({}, [other])
    const page = { ...catalog, total: 3, records: [
      record('a', [attachment('revoked', true), attachment('current')]),
      record('b', [attachment('first'), attachment('second')]),
      record('c', [attachment('hidden', true)]),
    ] }
    const { rerender } = render(<CatalogPane {...p} catalog={page} currentId="a" />)
    const list = within(screen.getByRole('list'))
    const open = list.getByRole('button', { current: true })
    fireEvent.click(open)
    expect(p.onOpen).toHaveBeenCalledWith('a')
    expect(p.onChange).not.toHaveBeenCalled()
    fireEvent.click(select('Study a'))
    expect(p.onChange).toHaveBeenLastCalledWith([other, pick('a', 'current')])
    for (const id of ['b', 'c']) {
      fireEvent.click(select('Study ' + id))
      expect(p.onChange).toHaveBeenLastCalledWith([other, { id, revision: id + '-r1', sourceId: id }])
    }
    const selected = [other, pick('b', 'first'), pick('b', 'second')]
    rerender(<CatalogPane {...p} catalog={page} picks={selected} />)
    expect(select('Study b')).toBeChecked()
    fireEvent.click(select('Study b'))
    expect(p.onChange).toHaveBeenLastCalledWith([other])
    rerender(<CatalogPane {...p} catalog={page} busy />)
    expect(select('Study a')).toBeDisabled()
  })
})
