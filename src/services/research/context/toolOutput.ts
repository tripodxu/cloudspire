import { isAscii } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  MAX_EVIDENCE_CHARS,
  researchIdSchema,
  type EvidenceRef,
  type ReadResearchUnit,
  type ResearchUnit,
} from '../../../shared/research.js'
import { buildLargeToolResultMessage, generatePreview, PREVIEW_SIZE_BYTES } from '../../../utils/toolResultStorage.js'
import { createEvidenceRef } from '../evidence.js'

type Options = {
  scopeId: string
  /** Trusted host directory, never a path extracted from tool_result content. */
  directory: string
  visible: (toolUseId: string) => boolean
  identity?: (toolUseId: string) => string | undefined
  notice?: (toolUseId: string) => string | undefined
  retained?: (modified: Date) => boolean
  /** Only the structured, paired toolUseResult of a host-owned shell call. */
  shellResult?: (toolUseId: string) => { name: string; result: unknown } | undefined
  taskDirectory?: string
}

type Failure = { status: 'unavailable' | 'cancelled' | 'stale' }
type Loaded = {
  status: 'ok'
  unit: ResearchUnit
  totalBytes: number
  truncated: boolean
}

export type ToolOutputPage = Failure | {
  status: 'ok'
  ref: EvidenceRef
  quote: string
  nextByteOffset: number | null
  bytes: number
  totalBytes: number
  truncated: boolean
  preview: string
  pageDigest: string
  duplicate: boolean
}

// BashTool and PowerShellTool cap the *file*, unlike persistToolResult.
const SHELL_FILE_CAP = 64 * 1024 * 1024
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const readFlags = constants.O_RDONLY | (process.platform === 'win32'
  ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))

function shellBinding(options: Options, sourceId: string) {
  const shell = options.shellResult?.(sourceId)
  if (!shell || (shell.name !== 'Bash' && shell.name !== 'PowerShell')) return
  const data = shell.result as Record<string, unknown> | null
  if (data?.persistedOutputPath === undefined) return
  const { persistedOutputPath, persistedOutputSize } = data
  if (
    typeof persistedOutputPath !== 'string' || typeof persistedOutputSize !== 'number' ||
    !Number.isSafeInteger(persistedOutputSize) || persistedOutputSize <= 0 ||
    typeof data.stdout !== 'string' || typeof data.stderr !== 'string' ||
    typeof data.interrupted !== 'boolean'
  ) throw new Error('Invalid shell result')
  const filename = basename(persistedOutputPath)
  if (!/^b[a-z0-9]{8}\.txt$/.test(filename) || join(options.directory, filename) !== persistedOutputPath) {
    throw new Error('Invalid shell task')
  }
  return { taskId: filename.slice(0, -4), originalBytes: persistedOutputSize }
}

function snapshot(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.nlink, s.birthtimeNs, s.mtimeNs, s.ctimeNs].join(':')
}

async function inspectFile(path: string) {
  let stat: BigIntStats
  try {
    stat = await lstat(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  // A user may relocate the config root, but the managed project/session
  // hierarchy must not be redirected, including via a Windows junction.
  const projectParent = resolve(dirname(path), '../../..')
  const base = basename(projectParent) === 'projects' ? dirname(projectParent) : projectParent
  const canonical = await realpath(path)
  if (
    !stat.isFile() || stat.isSymbolicLink() || stat.size > BigInt(Number.MAX_SAFE_INTEGER) ||
    relative(join(await realpath(base), relative(base, path)), canonical) !== '' ||
    basename(canonical) !== basename(path)
  ) throw new Error('Invalid tool result file')
  return { path, stat }
}

async function locate(options: Options, sourceId: string) {
  const { directory, taskDirectory } = options
  const shell = shellBinding(options, sourceId)
  const text = await inspectFile(join(directory, (shell?.taskId ?? sourceId) + '.txt'))
  const json = shell ? null : await inspectFile(join(directory, sourceId + '.json'))
  const found = text ?? json
  if (!found || (text && json)) return null
  const { stat } = found
  if (shell && Number(stat.size) !== Math.min(shell.originalBytes, SHELL_FILE_CAP)) return null
  if (stat.nlink !== 1n) {
    // The only supported second name is the shell's own per-session task file.
    if (!shell || stat.nlink !== 2n || !taskDirectory || !isAbsolute(taskDirectory) ||
        basename(dirname(taskDirectory)) !== basename(dirname(directory)) || !stat.ino) return null
    const task = await inspectFile(join(taskDirectory, shell.taskId + '.output'))
    if (!task || snapshot(task.stat) !== snapshot(stat)) return null
  }
  return { ...found, shell: Boolean(shell), originalBytes: shell?.originalBytes ?? Number(stat.size) }
}

async function chunk(file: FileHandle, offset: number, size: number, signal: AbortSignal) {
  const buffer = Buffer.allocUnsafe(Math.min(MAX_EVIDENCE_CHARS, size - offset))
  let done = 0
  while (done < buffer.length) {
    signal.throwIfAborted()
    const { bytesRead } = await file.read(buffer, done, buffer.length - done, offset + done)
    if (!bytesRead) throw new Error('Short tool result')
    done += bytesRead
  }
  return buffer
}

// The ordinary writer keeps an existing file on EEXIST. Rebuild the native
// preview from the host-owned file, ignoring the path in the message. Shell
// previews come from trimmed stdout and have their own task/size binding.
async function matchesNotice(
  notice: string, first: Buffer, file: FileHandle, size: number, units: number, signal: AbortSignal,
) {
  let content = first.toString('utf8')
  // generatePreview uses UTF-16 indices. CJK text may need a second byte page.
  if (first.length < size && content.length <= PREVIEW_SIZE_BYTES + 1) {
    const extra = await chunk(file, first.length, size, signal)
    content = Buffer.concat([first, extra]).toString('utf8')
  }
  const expected = buildLargeToolResultMessage({
    filepath: '', originalSize: units, isJson: false, ...generatePreview(content, PREVIEW_SIZE_BYTES),
  })
  const split = expected.indexOf('\n\n')
  // The path is display text only. Never resolve it or use it to select a file.
  const display = notice.slice(split, notice.length - (expected.length - split))
  return display.length > 0 && !/[\r\n\0]/.test(display) &&
    notice.startsWith(expected.slice(0, split)) && notice.endsWith(expected.slice(split))
}

// The revision identifies every stored byte, even when a tool only asks for
// the first page. Hash once per open result version without retaining its body.
async function contentDigest(
  file: FileHandle, head: Buffer, size: number, current: () => boolean, checkNotice: boolean,
) {
  const hash = createHash('sha256')
  // persistToolResult reports JS string length, not byte count. Reuse this
  // bounded pass, preserving UTF-8 sequences split across read boundaries.
  let decoder: TextDecoder | undefined
  let units = 0
  function add(bytes: Buffer) {
    hash.update(bytes)
    if (!checkNotice) return
    if (!decoder && !isAscii(bytes)) decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    units += decoder ? decoder.decode(bytes, { stream: true }).length : bytes.length
  }
  add(head)
  const buffer = Buffer.allocUnsafe(Math.min(size - head.length, 256 * 1024))
  let offset = head.length
  while (offset < size) {
    if (!current()) throw new Error('Tool result no longer visible')
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset)
    if (!bytesRead) throw new Error('Short tool result')
    add(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  if (decoder) units += decoder.decode().length
  return { hash: hash.digest('hex'), units }
}

function pageText(bytes: Buffer, remaining: number, truncated: boolean) {
  // An upstream shell cap may end inside the final code point. Keep all
  // complete text, never synthesize U+FFFD or offer a cursor past that cut.
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes, { stream: bytes.length < remaining || truncated })
  if (bytes.length === remaining) return text
  // A whitespace-only fragment cannot carry an EvidenceRef. For a short final
  // page leave one complete non-blank code point with its trailing newlines.
  const tail = remaining - Buffer.byteLength(text)
  if (tail >= MAX_EVIDENCE_CHARS) return text
  const end = text.trimEnd().length
  const cut = end - (/[\uDC00-\uDFFF]/.test(text[end - 1]!) ? 2 : 1)
  if (cut > 0 && text.slice(0, cut).trim() && tail + Buffer.byteLength(text.slice(cut)) <= MAX_EVIDENCE_CHARS) {
    return text.slice(0, cut)
  }
  return text
}

export function createToolOutputReader(host: Options) {
  const options = { ...host }
  const { scopeId, directory } = options
  // Content fingerprints are hints for de-duplication, never grants or source IDs.
  const seen = new Set<string>()
  const digests = new Map<string, Awaited<ReturnType<typeof contentDigest>>>()

  function owner(sourceId: string, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!options.visible(sourceId)) return
    return options.identity ? options.identity(sourceId) : sourceId
  }

  async function load(sourceId: string, offset: number, signal: AbortSignal): Promise<Loaded | Failure> {
    try {
      if (
        !isAbsolute(directory) || !researchIdSchema.safeParse(scopeId).success ||
        !researchIdSchema.safeParse(sourceId).success || deviceName.test(sourceId) ||
        sourceId.endsWith('.') || !Number.isSafeInteger(offset) || offset < 0
      ) return { status: 'unavailable' }
      const binding = owner(sourceId, signal)
      if (!binding) return { status: 'unavailable' }
      const found = await locate(options, sourceId)
      if (!found || Number(found.stat.size) <= offset || owner(sourceId, signal) !== binding) {
        return { status: 'unavailable' }
      }
      const { path, stat, originalBytes } = found
      if (options.retained && !options.retained(stat.mtime)) return { status: 'unavailable' }
      const totalBytes = Number(stat.size)
      const identity = snapshot(stat)
      let unit: ResearchUnit
      {
        await using file = await open(path, readFlags)
        if (snapshot(await file.stat({ bigint: true })) !== identity || owner(sourceId, signal) !== binding) {
          return { status: 'unavailable' }
        }
        // A cached digest never replaces the permission, handle, page or path
        // checks. Re-read the first page even on identical file metadata.
        const bytes = await chunk(file, offset, totalBytes, signal)
        const first = offset === 0 ? bytes : await chunk(file, 0, totalBytes, signal)
        const notice = !found.shell && options.notice?.(sourceId)
        if (!found.shell && options.notice && !notice) return { status: 'unavailable' }
        const version = createHash('sha256')
          .update(JSON.stringify([path, binding, identity, originalBytes]))
          .update(first).digest('hex')
        const text = pageText(bytes, totalBytes - offset, totalBytes < originalBytes)
        if (!text.trim()) return { status: 'unavailable' }
        // On Windows distinct writes routinely share sub-second stat times.
        // Do not memoize a hash until the timestamp can distinguish a later
        // write. Whole-second timestamps may be on a two-second filesystem.
        const modified = Math.max(stat.mtime.getTime(), stat.ctime.getTime())
        const stable = Date.now() - modified > (modified % 1000 === 0 ? 2000 : 100)
        const digest = (stable ? digests.get(version) : undefined) ??
          await contentDigest(file, first, totalBytes, () => owner(sourceId, signal) === binding, Boolean(notice))
        if (notice && !await matchesNotice(notice, first, file, totalBytes, digest.units, signal)) {
          return { status: 'stale' }
        }
        const revision = 'utf8.' + digest.hash + '.' + version
        unit = { scopeId, kind: 'tool-result', sourceId, revision, unitId: 'byte.' + offset, text }
        const after = await locate(options, sourceId)
        if (!after || after.path !== path || after.originalBytes !== originalBytes ||
            snapshot(after.stat) !== identity || snapshot(await file.stat({ bigint: true })) !== identity) {
          return { status: 'stale' }
        }
        if (stable) digests.set(version, digest)
        if (digests.size > 128) digests.delete(digests.keys().next().value!)
      }
      if (owner(sourceId, signal) !== binding || options.retained && !options.retained(stat.mtime)) {
        return { status: 'unavailable' }
      }
      return { status: 'ok', unit, totalBytes, truncated: totalBytes < originalBytes }
    } catch {
      return { status: signal.aborted ? 'cancelled' : 'unavailable' }
    }
  }

  const readUnit: ReadResearchUnit = async (key, signal) => {
    if (key.scopeId !== scopeId || key.kind !== 'tool-result' || !/^byte\.(0|[1-9]\d*)$/.test(key.unitId)) {
      return null
    }
    const result = await load(key.sourceId, Number(key.unitId.slice(5)), signal)
    return result.status === 'ok' && !signal.aborted ? result.unit : null
  }

  async function page(
    toolUseId: string,
    byteOffset: number,
    signal: AbortSignal,
    expectedRevision?: string,
  ): Promise<ToolOutputPage> {
    const result = await load(toolUseId, byteOffset, signal)
    if (signal.aborted) return { status: 'cancelled' }
    if (result.status !== 'ok') return result
    const { unit, totalBytes, truncated } = result
    if (expectedRevision !== undefined && unit.revision !== expectedRevision) return { status: 'stale' }
    const quote = unit.text
    const bytes = Buffer.byteLength(quote)
    const pageDigest = createHash('sha256').update(quote).digest('hex')
    const duplicate = seen.has(pageDigest)
    seen.add(pageDigest)
    if (seen.size > 256) seen.delete(seen.values().next().value!)
    const { preview } = generatePreview(quote, 240)
    return {
      status: 'ok', ref: createEvidenceRef(unit, 0, quote.length), quote,
      nextByteOffset: totalBytes - byteOffset > MAX_EVIDENCE_CHARS ? byteOffset + bytes : null,
      bytes, totalBytes, truncated, pageDigest, duplicate,
      preview: preview.isWellFormed() ? preview : preview.slice(0, -1),
    }
  }

  return { page, readUnit }
}
