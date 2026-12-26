import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionsApi, type OversizedRecordSummary } from '@/api/sessions'
import { useSettingsStore } from '@/stores/settingsStore'
import { OversizedHistoryRecordsCard } from './OversizedHistoryRecordsCard'

const RECORD: OversizedRecordSummary = {
  byteStart: 120,
  byteEnd: 9_442_307,
  lineBytes: 9_442_187,
  uuid: 'rec-1',
  type: 'user',
  headPreview: 'AAAAA_HEAD',
  tailPreview: 'ZZZZZ_TAIL',
}
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('OversizedHistoryRecordsCard', () => {
  it('loads two tools from the same record independently', async () => {
    const records = ['a', 'b'].map(toolUseId => ({ ...RECORD, toolUseId, initialCursor: 'start-' + toolUseId }))
    vi.spyOn(sessionsApi, 'getOversizedRecordChunk').mockImplementation(async (_sid, { cursor }) => ({
      ...RECORD, sourceVersion: 'v1', offset: 0, chunk: cursor ?? 'missing', chunkBytes: 7,
      hasMore: false, nextOffset: null, nextCursor: null,
    }))
    render(<OversizedHistoryRecordsCard sessionId="tools" records={records} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Load chunk' })[1]!)
    await screen.findByText('start-b')
    fireEvent.click(screen.getByRole('button', { name: 'Load chunk' }))
    await screen.findByText('start-a')
    expect(screen.getByText('start-b')).toBeInTheDocument()
  })

  it('loads sequential chunks via nextCursor, copies loaded content, and collapses cleanly', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const chunkSpy = vi
      .spyOn(sessionsApi, 'getOversizedRecordChunk')
      .mockResolvedValueOnce({
        byteStart: RECORD.byteStart,
        byteEnd: RECORD.byteEnd,
        lineBytes: RECORD.lineBytes,
        sourceVersion: 'v1',
        offset: 0,
        chunk: 'FIRST_BLOCK_',
        chunkBytes: 12,
        hasMore: true,
        nextOffset: 12,
        nextCursor: 'cursor-chunk-2',
      })
      .mockResolvedValueOnce({
        byteStart: RECORD.byteStart,
        byteEnd: RECORD.byteEnd,
        lineBytes: RECORD.lineBytes,
        sourceVersion: 'v1',
        offset: 12,
        chunk: 'SECOND_BLOCK_END',
        chunkBytes: 16,
        hasMore: false,
        nextOffset: null,
        nextCursor: null,
      })

    render(
      <OversizedHistoryRecordsCard
        sessionId="sess-oversized"
        records={[RECORD]}
        sourceVersion="v1"
      />,
    )

    expect(screen.getByText('AAAAA_HEAD')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load chunk' }))

    await waitFor(() => {
      expect(screen.getByTestId('oversized-record-content')).toHaveTextContent('FIRST_BLOCK_')
    })
    expect(chunkSpy).toHaveBeenNthCalledWith(
      1,
      'sess-oversized',
      expect.objectContaining({ start: 120, end: 9_442_307, offset: 0, sourceVersion: 'v1' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Load next chunk' }))
    await waitFor(() => {
      expect(screen.getByTestId('oversized-record-content')).toHaveTextContent('FIRST_BLOCK_SECOND_BLOCK_END')
    })
    expect(chunkSpy).toHaveBeenNthCalledWith(
      2,
      'sess-oversized',
      expect.objectContaining({ cursor: 'cursor-chunk-2' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(screen.queryByRole('button', { name: 'Load next chunk' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('FIRST_BLOCK_SECOND_BLOCK_END')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(screen.queryByTestId('oversized-record-content')).toBeNull()
  })

  it('keeps an empty chunk copyable and retries its continuation without restarting the record', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const record = { ...RECORD, initialCursor: 'first' }
    const chunk = { ...RECORD, sourceVersion: 'v1', offset: 0 }
    const text = '  文件 🚀\n\tend  '
    const read = vi.spyOn(sessionsApi, 'getOversizedRecordChunk')
      .mockResolvedValueOnce({ ...chunk, chunk: '', chunkBytes: 0, hasMore: true, nextOffset: 0, nextCursor: 'second' })
      .mockRejectedValueOnce(new Error('retry continuation'))
      .mockResolvedValueOnce({
        ...chunk, chunk: text, chunkBytes: new TextEncoder().encode(text).length,
        hasMore: false, nextOffset: null, nextCursor: null,
      })
      .mockResolvedValueOnce({ ...chunk, chunk: '', chunkBytes: 0, hasMore: false, nextOffset: null, nextCursor: null })

    render(<OversizedHistoryRecordsCard sessionId="empty" records={[record]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Load chunk' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('')
    expect(screen.queryByTestId('oversized-record-content')).toBeNull()
    expect(screen.queryByText(RECORD.headPreview)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Load next chunk' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect((await screen.findByTestId('oversized-record-content')).textContent).toBe(text)
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(screen.getByText(RECORD.headPreview)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Load chunk' }))
    await screen.findByRole('button', { name: 'Copy' })
    expect(screen.queryByTestId('oversized-record-content')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load next chunk' })).toBeNull()
    expect(read.mock.calls.map(([, params]) => params.cursor)).toEqual(['first', 'second', 'second', 'first'])
  })

  it('supports cancelling an in-flight chunk request and retrying after failure', async () => {
    let capturedSignal: AbortSignal | undefined
    vi.spyOn(sessionsApi, 'getOversizedRecordChunk')
      .mockImplementationOnce((_sid, _params, opts) => {
        capturedSignal = opts?.signal
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      })
      .mockRejectedValueOnce(new Error('409 source changed'))
      .mockResolvedValueOnce({
        byteStart: RECORD.byteStart,
        byteEnd: RECORD.byteEnd,
        lineBytes: RECORD.lineBytes,
        sourceVersion: 'v1',
        offset: 0,
        chunk: 'RECOVERED_CHUNK',
        chunkBytes: 15,
        hasMore: false,
        nextOffset: null,
        nextCursor: null,
      })

    render(
      <OversizedHistoryRecordsCard
        sessionId="sess-retry"
        records={[RECORD]}
        sourceVersion="v1"
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Load chunk' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(capturedSignal?.aborted).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Load next chunk' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('409 source changed')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(screen.getByTestId('oversized-record-content')).toHaveTextContent('RECOVERED_CHUNK')
    })
  })
})
