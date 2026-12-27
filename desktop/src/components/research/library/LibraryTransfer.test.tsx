import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { LibraryTransfer } from '@/components/research/library/LibraryTransfer'
import type { SourceSelection } from '@/components/research/library/libraryApi'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { attachment, button, change, deferred, label, language, pick, record, transport } from './catalog.testHelpers'

vi.mock('@/lib/sessionMarkdown', () => ({ downloadTextFile: vi.fn() }))

// The desktop forwards the archive unchanged. Integrity validation belongs
// to the server, which also reports external sources requiring reattachment.
const snapshot = {
  archive: {
    version: 1, scopeId: 'lab', files: [], parsed: [], merges: [],
    records: ['a', 'b', 'c'].map(id => ({
      ...record(id), version: 2, createdAt: '2025-03-04T00:00:00Z', provenance: {},
      notes: [], alternatives: [], futureField: 'preserved',
      attachments: id === 'a' ? [{ ...attachment('linked'), storage: 'external' }] : [],
    })),
  },
  digest: 'a'.repeat(64),
}

function load(text = JSON.stringify(snapshot), size?: number) {
  const file = new File([text], 'snapshot.json')
  const read = vi.fn().mockResolvedValue(text)
  Object.defineProperty(file, 'text', { value: read })
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size })
  fireEvent.change(screen.getByLabelText(label('restoreFile')), { target: { files: [file] } })
  return read
}

function setup(total: number | undefined, picks: SourceSelection[] = []) {
  const backend = transport()
  const onClose = vi.fn()
  const onUpdated = vi.fn()
  const onInspect = vi.fn()
  render(<LibraryTransfer api={backend.api} total={total} picks={picks} onClose={onClose} onUpdated={onUpdated} onInspect={onInspect} />)
  return { ...backend, onClose, onUpdated, onInspect }
}

describe('LibraryTransfer', () => {
  it.each([
    ['bibtex', 'bib', 'text/plain;charset=utf-8'],
    ['ris', 'ris', 'text/plain;charset=utf-8'],
    ['zotero', 'json', 'application/json'],
  ])('exports each selected edition once as %s, without listing the rest of a large library', async (format, ext, type) => {
    const { post } = setup(1001, [pick('a', 'file1'), pick('a', 'file2'), pick('b')])
    post.mockResolvedValueOnce({ text: 'Synthetic references' })
    change('format', format)
    fireEvent.click(button('export'))
    expect(await screen.findByRole('status')).toHaveTextContent(label('exported', { count: 2 }))
    expect(post).toHaveBeenCalledExactlyOnceWith('export', { ids: ['a', 'b'], format })
    expect(downloadTextFile).toHaveBeenCalledExactlyOnceWith('Synthetic references', 'references.' + ext, type)
  })

  it.each([0, 1])('reports untitled files and downloads only %i exportable records', async count => {
    const { post, onInspect } = setup(2, count ? [pick('a'), pick('b')] : [pick('b')])
    post.mockResolvedValueOnce({ text: count ? 'valid entry' : '', count, omitted: [{ id: 'b', name: 'scan.pdf' }] })
    fireEvent.click(button('export'))
    await screen.findByText(label('exportOmitted', { count: 1 }))
    expect(downloadTextFile).toHaveBeenCalledTimes(count)
    if (count) expect(screen.getByRole('status')).toHaveTextContent(label('exported', { count }))
    fireEvent.click(screen.getByRole('button', { name: 'scan.pdf' }))
    expect(onInspect).toHaveBeenCalledWith('b')
  })

  it('recovers a lost JSON restore response by replaying the same receipt key', async () => {
    const { post, onUpdated } = setup(0)
    post.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ count: 3, rebind: [] })
    load()
    fireEvent.click(button('restore'))
    await screen.findByText(label('restored', { count: 3, files: 0 }))
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0])
    expect(onUpdated).toHaveBeenCalledOnce()
  })

  it('walks the entire catalog only when nothing is selected', async () => {
    const { post } = setup(101)
    const ids = Array.from({ length: 101 }, (_, i) => 'p' + i)
    post.mockResolvedValueOnce({ total: 101, records: ids.slice(0, 100).map(id => ({ id })), next: 100 })
      .mockResolvedValueOnce({ total: 101, records: [{ id: 'p100' }] })
      .mockResolvedValueOnce({ text: 'complete' })
    fireEvent.click(button('export'))
    await screen.findByText(label('exported', { count: 101 }))
    expect(post.mock.calls).toEqual([
      ['catalog', { offset: 0, limit: 100 }], ['catalog', { offset: 100, limit: 100 }],
      ['export', { ids, format: 'bibtex' }],
    ])
  })

  it.each([
    { total: 2, records: [], next: 0 },
    { total: 2, records: [record('a')], next: 0 },
    { total: 2, records: [record('a'), record('a')] },
    { total: 2, records: [record('a')] },
    { total: 3, records: [record('a'), record('b')] },
  ])('rejects a stalled, duplicate, incomplete or changed export page %#', async page => {
    const { post } = setup(2)
    post.mockResolvedValueOnce(page).mockRejectedValue(new Error('Unexpected request'))
    fireEvent.click(button('export'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('changed'))
    expect(post).toHaveBeenCalledOnce()
    expect(downloadTextFile).not.toHaveBeenCalled()
  })

  it('keeps full backup separate from reference export and blocks restore to a nonempty library', async () => {
    await language('zh')
    const { post } = setup(1001)
    expect(button('export')).toBeDisabled()
    expect(button('restoreFile')).toBeDisabled()
    post.mockResolvedValueOnce(snapshot)
    fireEvent.click(button('backup'))
    await screen.findByText(label('downloaded'))
    expect(post).toHaveBeenCalledExactlyOnceWith('backup', {})
    expect(downloadTextFile).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify(snapshot), expect.stringMatching(/^paper-library-\d{4}-\d{2}-\d{2}\.json$/), 'application/json')
  })

  it('checks size before reading and rejects invalid JSON or missing envelope data without sending anything', async () => {
    const { post } = setup(0)
    expect(button('backup')).toBeDisabled()
    expect(button('rebuild')).toBeDisabled()
    expect(button('export')).toBeDisabled()
    expect(button('restoreFile')).toBeEnabled()
    const read = load('oversized', 52 * 1024 * 1024 + 1)
    fireEvent.click(button('restore'))
    await screen.findByText(label('tooLarge'))
    expect(read).not.toHaveBeenCalled()
    for (const text of ['private archive bytes', '{"archive":{}}', '{"digest":"a"}']) {
      load(text)
      fireEvent.click(button('restore'))
      await screen.findByText(label('invalid'))
      expect(document.body.textContent).not.toContain(text)
    }
    expect(post).not.toHaveBeenCalled()
  })

  it('restores an opaque archive with a new request ID and shows the number of external files to reattach', async () => {
    const { post, onUpdated } = setup(0)
    post.mockResolvedValueOnce({ count: 3, rebind: ['private/path.pdf'] })
    load(JSON.stringify({ ...snapshot, requestId: 'not-trusted', overwrite: true }))
    fireEvent.click(button('restore'))
    await screen.findByText(label('restored', { count: 3, files: 1 }))
    expect(post).toHaveBeenCalledExactlyOnceWith('restore', { ...snapshot, requestId: expect.any(String) })
    expect(post.mock.calls[0]![1].requestId).not.toBe('not-trusted')
    expect(onUpdated).toHaveBeenCalledOnce()
    expect(screen.queryByText('snapshot.json')).toBeNull()
    expect(document.body.textContent).not.toContain('private/path.pdf')
  })

  it('does not dispatch a restore if the library is disabled during the local file read', async () => {
    const { post, grant } = setup(0)
    const pending = deferred<string>()
    const read = load().mockReturnValueOnce(pending.promise)
    fireEvent.click(button('restore'))
    expect(read).toHaveBeenCalledOnce()
    await act(async () => {
      grant.abort()
      pending.resolve(JSON.stringify(snapshot))
    })
    expect(post).not.toHaveBeenCalled()
  })

  it('preserves the restore input on a rejected digest without exposing server details', async () => {
    const { post, onUpdated } = setup(0)
    post.mockRejectedValueOnce(new ApiError(400, { message: 'private restore diagnostic' }))
    load()
    fireEvent.click(button('restore'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('invalid'))
    expect(document.body.textContent).not.toContain('private restore diagnostic')
    expect(button('restore')).toBeEnabled()
    expect(onUpdated).not.toHaveBeenCalled()
  })

  it.each([true, false])('reports the actual projection state after rebuilding, indexed=%s', async indexed => {
    const { post, onUpdated } = setup(1)
    post.mockResolvedValueOnce({ indexed, count: indexed ? 42 : 0 })
    fireEvent.click(button('rebuild'))
    await screen.findByText(indexed ? label('rebuilt', { count: 42 }) : label('noIndex'))
    expect(post).toHaveBeenCalledExactlyOnceWith('rebuild', { requestId: expect.any(String) })
    expect(onUpdated).toHaveBeenCalledOnce()
  })

  it.each(['backup', 'restore', 'rebuild'] as const)('ignores a late %s receipt after revocation', async action => {
    const { post, grant, onClose, onUpdated } = setup(action === 'restore' ? 0 : 1)
    const pending = deferred<unknown>()
    post.mockReturnValueOnce(pending.promise)
    if (action === 'restore') load()
    fireEvent.click(button(action))
    await waitFor(() => expect(post).toHaveBeenCalledOnce())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => {
      grant.abort()
      pending.resolve({ count: 1, rebind: [], indexed: true })
    })
    expect(onUpdated).not.toHaveBeenCalled()
    expect(downloadTextFile).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('large library transfer', () => {
  const header = { kind: 'start', version: 2, count: 1, scopeId: 'original', merges: [] }
  const finish = { kind: 'finish', digest: 'f'.repeat(64) }
  const text = (parts: unknown[]) => parts.map(value => JSON.stringify(value) + '\n').join('')
  function select(contents: string) {
    const data = new TextEncoder().encode(contents)
    const file = new File([contents], 'snapshot.jsonl')
    Object.defineProperty(file, 'slice', {
      value: (start: number, end: number) => ({ arrayBuffer: async () => data.slice(start, end).buffer }),
    })
    fireEvent.change(screen.getByLabelText(label('restoreFile')), { target: { files: [file] } })
  }

  it('switches to revision-bound pages when the JSON transport limit is reached and downloads only the final blob', async () => {
    const { post } = setup(3)
    const cursor = { digest: 'x'.repeat(64), offset: 0 }
    const last = deferred<unknown>()
    post.mockRejectedValueOnce(new ApiError(413, 'large'))
      .mockResolvedValueOnce({ frame: header, cursor })
      .mockReturnValueOnce(last.promise)
    fireEvent.click(button('backup'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    expect(post).toHaveBeenLastCalledWith('backup-part', { cursor }, expect.any(AbortSignal))
    expect(downloadTextFile).not.toHaveBeenCalled()
    await act(async () => last.resolve({ frame: finish }))
    expect(downloadTextFile).toHaveBeenCalledExactlyOnceWith(expect.any(Blob),
      expect.stringMatching(/\.jsonl$/), 'application/x-ndjson')
    const reader = new FileReader()
    const contents = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
    reader.readAsText(vi.mocked(downloadTextFile).mock.calls[0]![0] as Blob)
    expect(await contents).toBe(text([header, finish]))
  })

  it('decodes a CJK character split at the one MiB boundary and commits only after the final line', async () => {
    const { post, onUpdated } = setup(0)
    const prefix = text([header]) + '{"kind":"records","title":"'
    const title = 'a'.repeat(1024 ** 2 - prefix.length - 1) + '甲🧭'
    const record = { kind: 'records', title }
    select(text([header, record, finish]))
    post.mockResolvedValueOnce({ next: 1 }).mockResolvedValueOnce({ next: 2 })
      .mockResolvedValueOnce({ count: 1, rebind: [] })
    fireEvent.click(button('restore'))
    await screen.findByText(label('restored', { count: 1, files: 0 }))
    const id = post.mock.calls[0]![1].requestId
    expect(post.mock.calls.map(([path, body]) => [path, body.requestId, body.index, body.frame.kind])).toEqual([
      ['restore-part', id, 0, 'start'], ['restore-part', id, 1, 'records'], ['restore-part', id, 2, 'finish'],
    ])
    expect(post.mock.calls[1]![1].frame.title.slice(-3)).toBe('甲🧭')
    expect(onUpdated).toHaveBeenCalledOnce()
  })

  it('bounds backup frames by UTF-8 bytes before parsing even when all text is multibyte', async () => {
    const { post } = setup(0)
    const block = new TextEncoder().encode('甲'.repeat(349525) + ' ')
    const file = new File([], 'oversize.jsonl')
    const slice = vi.fn(() => ({ arrayBuffer: async () => block.buffer }))
    Object.defineProperties(file, { size: { value: 50 * 1024 ** 2 }, slice: { value: slice } })
    fireEvent.change(screen.getByLabelText(label('restoreFile')), { target: { files: [file] } })
    fireEvent.click(button('restore'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('tooLarge'))
    expect(slice).toHaveBeenCalledTimes(49)
    expect(post).not.toHaveBeenCalled()
  })

  it('rejects an invalid UTF-8 sequence as damaged archive data and cancels the pending restore', async () => {
    const { post } = setup(0)
    post.mockResolvedValueOnce({ next: 1 }).mockResolvedValueOnce({ cancelled: true })
    const bytes = new Uint8Array([...new TextEncoder().encode(text([header])), 0x80, 10])
    const file = new File([bytes], 'invalid.jsonl')
    Object.defineProperty(file, 'slice', { value: () => ({ arrayBuffer: async () => bytes.buffer }) })
    fireEvent.change(screen.getByLabelText(label('restoreFile')), { target: { files: [file] } })
    fireEvent.click(button('restore'))
    expect(await screen.findByRole('alert')).toHaveTextContent(label('invalid'))
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenLastCalledWith('restore-part', { requestId: post.mock.calls[0]![1].requestId, cancel: true })
  })

  it('disables cancellation during final commit and retries a lost receipt with the same request', async () => {
    const { post, onUpdated } = setup(0)
    const last = deferred<unknown>()
    post.mockResolvedValueOnce({ next: 1 }).mockReturnValueOnce(last.promise)
      .mockResolvedValueOnce({ count: 1, rebind: [] })
    select(text([header, finish]))
    fireEvent.click(button('restore'))
    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    })
    await act(async () => last.reject(new TypeError('Failed to fetch')))
    await screen.findByText(label('restored', { count: 1, files: 0 }))
    expect(post.mock.calls[2]).toEqual(post.mock.calls[1])
    expect(onUpdated).toHaveBeenCalledOnce()
  })

  it.each([text([header]), text([header, finish, finish]), text([header, finish]) + 'tail'])(
    'rolls back a truncated or concatenated archive %# without sending the commit frame', async contents => {
      const { post, onUpdated } = setup(0)
      post.mockResolvedValueOnce({ next: 1 }).mockResolvedValueOnce({ cancelled: true })
      select(contents)
      fireEvent.click(button('restore'))
      expect(await screen.findByRole('alert')).toHaveTextContent(label('invalid'))
      expect(post).toHaveBeenCalledTimes(2)
      expect(post).toHaveBeenLastCalledWith('restore-part', { requestId: post.mock.calls[0]![1].requestId, cancel: true })
      expect(onUpdated).not.toHaveBeenCalled()
    })

  it('aborts the active request and asks the owner to discard unfinished parts on explicit cancellation', async () => {
    const { post, onUpdated } = setup(0)
    const pending = deferred<{ next: number }>()
    post.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ cancelled: true })
    select(text([header, finish]))
    fireEvent.click(button('restore'))
    await waitFor(() => expect(post).toHaveBeenCalledOnce())
    const [path, command, signal] = post.mock.calls[0]!
    expect(path).toBe('restore-part')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve({ next: 1 }))
    expect(post).toHaveBeenLastCalledWith(path, { requestId: command.requestId, cancel: true })
    expect(onUpdated).not.toHaveBeenCalled()
    expect(await screen.findByRole('status')).toHaveTextContent(label('transferCancelled'))
  })
})
