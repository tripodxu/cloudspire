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

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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
