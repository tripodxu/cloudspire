import { ApiError } from '@/api/client'
import { requestId, type LibraryApi } from './libraryApi'

const MiB = 1024 ** 2
const maxArchive = 2 * 1024 * MiB
type Frame = { kind: string }
type ExportPart = { frame: Frame; cursor?: { digest: string } }
type Progress = (bytes: number) => void
export type Restored = { count: number; rebind: string[] }

function checkSize(bytes: number, limit = maxArchive) {
  if (bytes > limit) throw new ApiError(413, 'Archive too large')
}

export async function exportArchive(api: LibraryApi, signal: AbortSignal, progress: Progress) {
  const parts: Blob[] = []
  let size = 0
  let cursor: ExportPart['cursor']
  do {
    signal.throwIfAborted()
    const part: ExportPart = await api.post('backup-part', { cursor }, signal)
    signal.throwIfAborted()
    if (!part?.frame || (part.frame.kind === 'start') !== !parts.length ||
      (part.frame.kind === 'finish') !== !part.cursor || (cursor && part.cursor?.digest === cursor.digest)) {
      throw new ApiError(409, 'Incomplete backup')
    }
    // Keep each completed part in a browser-managed blob instead of a
    // growing JS string or one large array of decoded PDF bytes.
    const blob = new Blob([JSON.stringify(part.frame), '\n'])
    size += blob.size
    checkSize(size)
    parts.push(blob)
    checkSize(parts.length, 32002)
    progress(size)
    cursor = part.cursor
  } while (cursor)
  return new Blob(parts, { type: 'application/x-ndjson' })
}

// Decode UTF-8 incrementally: line breaks, CJK characters and surrogate
// pairs can fall on any file slice boundary.
async function* frames(file: File, signal: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const tail: string[] = []
  let length = 0
  for (let at = 0; at < file.size; at += MiB) {
    signal.throwIfAborted()
    const bytes = new Uint8Array(await file.slice(at, at + MiB).arrayBuffer())
    signal.throwIfAborted()
    // LF cannot occur inside a multibyte sequence. Limit each frame by
    // bytes before decoding it, including a code point split across slices.
    let from = 0
    while (from < bytes.length) {
      const newline = bytes.indexOf(10, from)
      const end = newline < 0 ? bytes.length : newline
      length += end - from
      checkSize(length, 48 * MiB)
      try {
        tail.push(decoder.decode(bytes.subarray(from, end), { stream: newline < 0 && at + MiB < file.size }))
      } catch {
        throw new ApiError(400, 'Invalid UTF-8')
      }
      if (newline < 0) break
      from = end + 1
      let frame: Frame
      try { frame = JSON.parse(tail.join('')) } catch { throw new ApiError(400, 'Invalid archive') }
      if (!frame || typeof frame.kind !== 'string') throw new ApiError(400, 'Invalid frame')
      tail.length = 0
      length = 0
      yield { frame, bytes: Math.min(at + MiB, file.size) }
    }
  }
  if (length) throw new ApiError(400, 'Truncated archive')
}

// A response can be lost just after SQLite commits. Retry the exact same
// actor, request ID and payload on the pinned server once. Never retry an
// explicit rejection, a cancellation or a failure after the grant is closed.
export async function commitArchive(api: LibraryApi, path: 'restore' | 'restore-part', body: unknown, signal?: AbortSignal) {
  const send = () => signal ? api.post<Restored>(path, body, signal) : api.post<Restored>(path, body)
  try {
    return await send()
  } catch (error) {
    if (!(error instanceof TypeError) || signal?.aborted || api.signal.aborted) throw error
    return send()
  }
}

export async function importArchive(
  api: LibraryApi, file: File, signal: AbortSignal, progress: Progress, onCommit: () => void,
) {
  checkSize(file.size)
  const id = requestId()
  let index = 0
  let finish: Frame | undefined
  let started = false
  try {
    for await (const { frame, bytes } of frames(file, signal)) {
      signal.throwIfAborted()
      if (finish || (frame.kind === 'start') !== (index === 0)) throw new ApiError(400, 'Invalid order')
      if (frame.kind === 'finish') {
        // Commit only after reaching EOF, never on a prefix of a corrupt file.
        finish = frame
        continue
      }
      started = true
      const result = await api.post<{ next: number }>('restore-part', { requestId: id, index, frame, cancel: false }, signal)
      if (result.next !== ++index) throw new ApiError(409, 'Invalid acknowledgement')
      progress(bytes)
    }
    signal.throwIfAborted()
    if (!finish) throw new ApiError(400, 'Truncated archive')
    onCommit()
    const body = { requestId: id, index, frame: finish, cancel: false }
    return await commitArchive(api, 'restore-part', body, signal)
  } catch (error) {
    if (started && !api.signal.aborted) {
      await api.post('restore-part', { requestId: id, cancel: true }).catch(() => {})
    }
    throw error
  }
}
