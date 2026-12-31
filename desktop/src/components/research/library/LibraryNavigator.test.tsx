import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { translate } from '@/i18n'
import { LibraryNavigator } from './LibraryNavigator'
import type { LibraryApi, LibraryNavigation } from './libraryApi'
import { deferred, label, language, transport } from './catalog.testHelpers'

const data: LibraryNavigation = {
  total: 9, scanned: 9, incomplete: false,
  counts: { unread: 4, reading: 3, read: 1, paused: 1, favorite: 2 },
  groups: [
    { field: 'folder', items: [{ name: 'Weather', count: 5 }, { name: 'Weather/Rain', count: 2 }] },
    { field: 'tag', items: [{ name: 'Observations', count: 1 }] },
    { field: 'topic', items: [] },
  ],
}

function setup() {
  const { api } = transport()
  const get = vi.fn().mockResolvedValue(data)
  return {
    props: { api: { ...api, get } as LibraryApi, filter: {}, revision: 0, onFilter: vi.fn() },
    get,
  }
}

describe('project library navigator', () => {
  it.each(['en', 'zh', 'zh-TW', 'jp', 'kr'] as const)('filters the whole project by path, status and labels in %s', async locale => {
    await language(locale)
    const { props, get } = setup()
    const filter = { offset: 180, status: 'reading' as const, author: 'Li', tag: 'observations' }
    render(<LibraryNavigator {...props} filter={filter} />)
    expect(await screen.findByRole('navigation', { name: label('navigator') })).toBeVisible()
    expect(get).toHaveBeenCalledExactlyOnceWith('navigation', expect.any(AbortSignal))
    const row = (name: string) => screen.getByTitle(name)
    expect(row(label('reading'))).toHaveAttribute('aria-pressed', 'true')
    expect(row(label('favorite'))).toHaveTextContent('2')
    expect(row('Observations')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(row('Weather/Rain'))
    expect(props.onFilter).toHaveBeenLastCalledWith({ ...filter, offset: 0, folder: 'Weather/Rain' })
    fireEvent.click(row('Observations'))
    expect(props.onFilter).toHaveBeenLastCalledWith({ ...filter, offset: 0, tag: undefined })
    fireEvent.click(row(label('reading')))
    expect(props.onFilter).toHaveBeenLastCalledWith({ ...filter, offset: 0, status: undefined })
    fireEvent.click(row(label('read')))
    expect(props.onFilter).toHaveBeenLastCalledWith({ ...filter, offset: 0, status: 'read' })
    fireEvent.click(row(label('favorite')))
    expect(props.onFilter).toHaveBeenLastCalledWith({ ...filter, offset: 0, favorite: true })
    fireEvent.click(row(label('allPapers')))
    expect(props.onFilter).toHaveBeenLastCalledWith({})
    expect(get).toHaveBeenCalledOnce()
  })

  it('discards a late navigation page and explains a partial directory without exposing private diagnostics', async () => {
    const { props, get } = setup()
    const first = deferred<LibraryNavigation>()
    get.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('private diagnostic'))
      .mockResolvedValueOnce({ ...data, incomplete: true, scanned: 6 })
    const { rerender, unmount } = render(<LibraryNavigator {...props} />)
    rerender(<LibraryNavigator {...props} revision={1} />)
    expect(get.mock.calls[0]?.[1].aborted).toBe(true)
    expect(await screen.findByRole('alert')).toHaveTextContent(label('error'))
    expect(document.body.textContent).not.toContain('private diagnostic')
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'common.retry') }))
    await screen.findByText(label('navigationLimited', { count: 6 }))
    await act(async () => first.resolve(data))
    expect(screen.getByRole('status')).toHaveTextContent(label('navigationLimited', { count: 6 }))
    unmount()
    expect(get.mock.calls[2]?.[1].aborted).toBe(true)
  })
})
