import { createHmac, randomBytes } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { ResearchDatasetMetadata } from '../../src/lib/desktopHost/researchDataset'
import { isResearchDatasetPath, isResearchDirectoryPath, isResearchFilePath, isResearchTablePath } from '../ipc/researchPaths'
import { inspectResearchDatasetHeader } from './researchDataset'
import { resourceHints } from './researchHints'
import { parseBibliography } from '../../src/lib/desktopHost/researchBibliography'
import {
  isResearchResourceDirectory, isResourceRequest, isResourceSelection, readableResourceName, researchPreviewBytes,
  researchTableBytes as MAX_TABLE_BYTES, type ResearchResourceScope,
  resourceKind, resourceLimits, resourcePath, type LocalResearchResource, type ResearchResourceListing,
  type ResearchResourcePreview,
} from '../../src/lib/desktopHost/researchResources'

const MAX_PDF_BYTES = 32 * 1024 * 1024
const LIST_LIMIT = 65 // 64 accepted sources and one overflow signal
const DATA_LIST_LIMIT = 5 // four accepted data files and one overflow signal

// Only a successful listing hands a binding to the renderer. The key stays
// in this host instance, without retaining paths or a cache of file bodies.
type SelectionScope = { key: Buffer; root: string; directory: BigIntStats }
function resourceVersion({ key, root, directory }: SelectionScope, name: string, file: BigIntStats) {
  const identity = [directory.dev, directory.ino, file.dev, file.ino, file.size,
    file.birthtimeNs, file.ctimeNs, file.mtimeNs].map(String)
  return createHmac('sha256', key).update(JSON.stringify([root, name, ...identity])).digest('hex')
}

function resourceRoot(directory: string) {
  // Only called after isResourceRequest / isResourceSelection. Volume roots
  // are not eligible. Treat an optional trailing separator consistently.
  return path.normalize(directory).replace(/[\\/]$/, '')
}

// Reject non-native paths, links (including parent junctions), and drives
// which resolve to UNC shares. Never turn a relative request into an absolute
// one by implicitly picking a project or the Electron working directory.
async function localDirectory(directory: string) {
  if (!path.isAbsolute(directory)) return false
  const root = path.parse(directory).root
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]$/i.test(root) || (await fs.realpath(root)).startsWith('\\\\'))) return false
  let current = root
  for (const component of directory.slice(root.length).split(path.sep)) {
    if (!component) continue
    current = path.join(current, component)
    if (!(await fs.lstat(current)).isDirectory()) return false
  }
  if (path.relative(current, await fs.realpath(current)) !== '') return false
  if (process.platform === 'linux') {
    const type = (await fs.statfs(current)).type >>> 0
    if ([0x6969, 0x517b, 0xff534d42, 0xfe534d42].includes(type)) return false // NFS, SMB, CIFS, SMB2
  }
  return true
}

function decodeTable(bytes: Buffer, delimiter: string) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text) &&
    text.split(/[\r\n]/, 1)[0]?.includes(delimiter) ? text : null
}

function sameFile(stat: BigIntStats, before: BigIntStats) {
  return stat.isFile() && stat.dev === before.dev && stat.ino === before.ino && stat.birthtimeNs === before.birthtimeNs &&
    stat.nlink === 1n && stat.size === before.size && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs
}

// Keep the reader on the validated descriptor. Verify both the descriptor
// and named file before and after reading, even if the path was replaced.
async function withCheckedFile<T>(
  file: string, maxBytes: number, inspect: (source: FileHandle, size: number) => Promise<T | null>,
  matches?: (stat: BigIntStats) => boolean,
) {
  const before = await fs.lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > maxBytes ||
    (matches && !matches(before))) return null
  const flags = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK
  const source = await fs.open(file, constants.O_RDONLY | flags)
  try {
    const unchanged = async () => sameFile(await source.stat({ bigint: true }), before) &&
      sameFile(await fs.lstat(file, { bigint: true }), before) && path.relative(file, await fs.realpath(file)) === ''
    if (!await unchanged()) return null
    const result = await inspect(source, Number(before.size))
    return await unchanged() ? result : null
  } finally {
    await source.close()
  }
}

async function readPrefix(source: FileHandle, length: number) {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await source.read(bytes, offset, bytes.length - offset, offset)
    if (!bytesRead) return null
    offset += bytesRead
  }
  return bytes
}

async function readChecked(file: string, headerOnly = false, matches?: (stat: BigIntStats) => boolean) {
  const pdf = /\.pdf$/i.test(file)
  return withCheckedFile(file, pdf ? MAX_PDF_BYTES : MAX_TABLE_BYTES, async (source, size) => {
    const bytes = await readPrefix(source, headerOnly ? 8 : size)
    if (!bytes) return null
    if (pdf) return /^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8)) ? bytes : null
    return decodeTable(bytes, /\.tsv$/i.test(file) ? '\t' : ',') ? bytes : null
  }, matches)
}

async function resourceFile(file: string, name: string, kind: LocalResearchResource['kind'], scope: SelectionScope, namesOnly: boolean) {
  const before = await fs.lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > Number.MAX_SAFE_INTEGER ||
    path.relative(file, await fs.realpath(file)) !== '') return null
  const item = { name, kind, size: Number(before.size), version: resourceVersion(scope, name, before) }
  if (namesOnly || kind === 'dataset' || kind === 'table') return item
  return withCheckedFile(file, kind === 'paper' ? MAX_PDF_BYTES : Number.MAX_SAFE_INTEGER, async source => {
    const hints = await resourceHints(source, item)
    return hints && { ...item, ...hints }
  }, stat => sameFile(stat, before))
}

function listedKind(root: string, name: string, scope?: ResearchResourceScope) {
  const kind = resourceKind(name)
  if (!kind) return
  const data = kind === 'table' || kind === 'dataset'
  if (scope === 'citations') {
    // Include the entire data inventory in a joint check. Never silently
    // narrow a mixed group to tables, or open scripts to collect hints.
    if (!data && !/\.(?:txt|md|markdown|json)$/i.test(name)) return
    return readableResourceName(root, name) ? kind : undefined
  }
  if ((scope === 'data' && !data) || /\.json$/i.test(name)) return
  return resourcePath(root, name) ? kind : undefined
}

async function discoverLocal(root: string, local: () => boolean, scope: ResearchResourceScope | undefined, key: Buffer): Promise<ResearchResourceListing | null> {
  const resources: LocalResearchResource[] = []
  const coverage = { directories: 0, scanned: 0, candidates: 0, skipped: 0, truncated: false }
  const queue = [{ directory: root, prefix: '', depth: 0 }]
  const inspected = new Map<string, BigIntStats>()
  const stable = async (directory: string, before: BigIntStats) => {
    if (!local() || !await localDirectory(directory)) return false
    const after = await fs.lstat(directory, { bigint: true })
    return after.isDirectory() && after.dev === before.dev && after.ino === before.ino &&
      after.ctimeNs === before.ctimeNs && after.mtimeNs === before.mtimeNs
  }
  // Breadth first, no recursive readdir and no unbounded array of children.
  directories: for (const { directory, prefix, depth } of queue) {
    if (!local() || !await localDirectory(directory)) return null
    const before = await fs.lstat(directory, { bigint: true })
    if (!before.isDirectory()) return null
    if (depth && before.dev !== inspected.get(root)!.dev) {
      coverage.skipped++
      continue
    }
    const handle = await fs.opendir(directory)
    if (!await stable(directory, before).catch(() => false)) {
      await handle.close()
      return null
    }
    inspected.set(directory, before)
    coverage.directories++
    for await (const entry of handle) {
      if (!local()) return null
      if (coverage.scanned >= resourceLimits.scanned) {
        coverage.truncated = true
        break directories
      }
      coverage.scanned++
      const name = prefix + entry.name
      const file = path.join(directory, entry.name)
      if (entry.isDirectory() && !entry.isSymbolicLink() && isResearchResourceDirectory(file)) {
        if (depth >= resourceLimits.depth || queue.length >= resourceLimits.directories) {
          coverage.truncated = true
          coverage.skipped++
        } else {
          queue.push({ directory: file, prefix: name + '/', depth: depth + 1 })
        }
        continue
      }
      const kind = entry.isFile() && !entry.isSymbolicLink() && listedKind(root, name, scope)
      if (!kind) {
        coverage.skipped++
        continue
      }
      if (resources.length >= resourceLimits.candidates) {
        coverage.truncated = true
        break directories
      }
      const item = await resourceFile(file, name, kind, { key, root, directory: inspected.get(root)! }, scope === 'citations').catch(() => null)
      if (item) resources.push(item)
      else coverage.skipped++
    }
  }
  // A parent could have been replaced while an already queued child was
  // being read. Discard the whole selection instead of mixing identities.
  for (const [directory, before] of inspected) if (!await stable(directory, before)) return null
  coverage.candidates = resources.length
  return { resources, coverage }
}

function sensitivePreview(text: string) {
  // "Basic statistics" is an ordinary heading. HTTP Basic credentials
  // encode a colon separating the identity and password.
  for (const match of text.matchAll(/\bbasic[ \t]+([a-z\d+/]{4,}={0,2})/gi)) {
    if (Buffer.from(match[1]!, 'base64').includes(':')) return true
  }
  return /-----BEGIN [A-Z0-9 -]{0,48}PRIVATE KEY(?: BLOCK)?-----/i.test(text) ||
    /(?:\bbearer\s+[a-z\d+._~\/-]{6,}|[a-z][\w+.-]{0,24}:\/\/[^\s/:@]+:[^\s/@]+@)/i.test(text) ||
    /\b(?:machine\s+\S+|default)\s+(?:login\s+\S+\s+)?password\s+\S+/i.test(text) ||
    /(?:\b|_)(?:gh[opusr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA|AIza)[a-z\d_-]{12,}/i.test(text) ||
    /(?:^|[^\p{L}\d])(?:api[ _-]?key|(?:secret[ _-]?)?access[ _-]?key(?:[ _-]?id)?|(?:auth|access|refresh|session)?[ _-]?token|passwd|password|(?:client[ _-]?)?secret(?:[ _-]?key)?|authorization|cookie|private[ _-]?key|密钥|密码|令牌)["']?\s*[:=：]/iu.test(text)
}

async function preview(source: FileHandle, size: number, version: string): Promise<ResearchResourcePreview | null> {
  const bytes = await readPrefix(source, Math.min(size, researchPreviewBytes))
  if (!bytes) return null
  const truncated = bytes.length < size
  // Do not read past the limit to complete a split UTF-8 code point.
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
  if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text) ||
    sensitivePreview(text)) return null
  return { text, truncated, version }
}

export function createResearchFiles(local: () => boolean) {
  const key = randomBytes(32)
  // Keep at most one PDF buffer in this process. Neither a profile switch
  // during a read nor a queued request can deliver local data to a remote host.
  let tail = Promise.resolve()
  let pending = 0
  function submit<T>(action: () => Promise<T | null>) {
    if (!local() || pending >= LIST_LIMIT) return Promise.resolve(null)
    pending++
    const result = tail.then(async () => {
      if (!local()) return null
      const value = await action()
      return local() ? value : null
    }).catch(() => null)
    tail = result.then(() => { pending-- })
    return result
  }
  function selected<T>(input: unknown, paper: boolean,
    read: (file: string, matches: (stat: BigIntStats) => boolean, version: string) => Promise<T | null>) {
    return submit(async () => {
      if (!isResourceSelection(input, paper)) return null
      const { directory, name, version } = input
      const root = resourceRoot(directory)
      const file = resourcePath(root, name)
      if (!file || !await localDirectory(path.dirname(file))) return null
      const scope = { key, root, directory: await fs.lstat(root, { bigint: true }) }
      if (!scope.directory.isDirectory() || !local()) return null
      return read(file, stat => resourceVersion(scope, name, stat) === version, version)
    })
  }
  return {
    readResearchResource(input: unknown) {
      return selected(input, false, async (file, matches, version) => {
        if (isResearchTablePath(file)) {
          const bytes = await readChecked(file, false, matches)
          return bytes && { version, text: bytes.toString('utf8').replace(/^\ufeff/u, ''), truncated: false }
        }
        const index = /\.json$/i.test(file)
        return withCheckedFile(file, index ? researchPreviewBytes : Number.MAX_SAFE_INTEGER, async (source, size) => {
          const item = await preview(source, size, version)
          if (!item || !index) return item
          const entries = parseBibliography(path.dirname(file), item.text)
          if (!entries) return null
          const text = JSON.stringify(entries)
          return !sensitivePreview(text) && Buffer.byteLength(text) <= researchPreviewBytes ? { ...item, text } : null
        }, matches)
      })
    },
    readResearchPaper(input: unknown) {
      return selected(input, true, async (file, matches) => {
        const bytes = await readChecked(file, false, matches)
        return bytes && { name: path.basename(file), data: bytes.toString('base64') }
      })
    },
    readResearchFile(absolutePath: unknown) {
      return submit(async () => {
        if (!isResearchFilePath(absolutePath)) return null
        const file = path.normalize(absolutePath)
        if (!await localDirectory(path.dirname(file))) return null
        const bytes = await readChecked(file)
        return bytes && { name: path.basename(file), data: bytes.toString('base64') }
      })
    },
    readResearchTableHeader(absolutePath: unknown) {
      return submit(async () => {
        if (!isResearchTablePath(absolutePath)) return null
        const file = path.normalize(absolutePath)
        if (!await localDirectory(path.dirname(file))) return null
        return withCheckedFile(file, Number.MAX_SAFE_INTEGER, async (source, size) => {
          // A buffered stream can read ahead into records. For explicit
          // header-only requests stop on the first CR or LF, even in CRLF.
          // Probe one byte past a full-length header to distinguish its
          // terminator from an overlong field. Never allocate for the table.
          const bytes = Buffer.alloc(MAX_TABLE_BYTES + 1)
          const limit = Math.min(size, bytes.length)
          let end = 0
          for (; end < limit; end++) {
            if (!local() || (await source.read(bytes, end, 1, end)).bytesRead !== 1) return null
            if (bytes[end] === 13 || bytes[end] === 10) break
          }
          if (end > MAX_TABLE_BYTES) return null
          const tsv = /\.tsv$/i.test(file)
          const header = decodeTable(bytes.subarray(0, end), tsv ? '\t' : ',')
          return !tsv && header?.includes('\t') ? null : header
        })
      })
    },
    async inspectResearchDataset(absolutePath: unknown): Promise<ResearchDatasetMetadata> {
      try {
        const summary = await submit(async () => {
          if (!isResearchDatasetPath(absolutePath)) return null
          const file = path.normalize(absolutePath)
          if (!await localDirectory(path.dirname(file))) return null
          // File size bounds the reader's offsets, never a buffer allocation.
          return withCheckedFile(file, Number.MAX_SAFE_INTEGER, async (source, size) =>
            local() ? inspectResearchDatasetHeader(source, size) : null,
          )
        })
        if (summary) return summary
      } catch {
        // A profile lookup can itself fail during shutdown.
      }
      throw new Error('Research dataset unavailable')
    },
    listResearchResources(input: unknown) {
      return submit(async () => {
        if (!isResourceRequest(input)) return null
        const directory = typeof input === 'string' ? input : input.directory
        return discoverLocal(resourceRoot(directory), local, typeof input === 'string' ? undefined : input.scope, key)
      })
    },
    listResearchPapers(absoluteDirectory: unknown) {
      return submit(async () => {
        if (!isResearchDirectoryPath(absoluteDirectory)) return null
        const directory = path.normalize(absoluteDirectory)
        if (!await localDirectory(directory)) return null
        const paths: string[] = []
        for await (const entry of await fs.opendir(directory)) {
          if (!local()) return null
          if (!entry.isFile() || !/\.pdf$/i.test(entry.name)) continue
          const file = path.join(directory, entry.name)
          if (!isResearchFilePath(file) || (paths.length === LIST_LIMIT && file >= paths[LIST_LIMIT - 1]!)) continue
          if (!await readChecked(file, true).catch(() => null)) continue
          paths.push(file)
          paths.sort()
          if (paths.length > LIST_LIMIT) paths.pop()
        }
        return paths
      })
    },
    listResearchData(absoluteDirectory: unknown) {
      return submit(async () => {
        if (!isResearchDirectoryPath(absoluteDirectory)) return null
        const directory = path.normalize(absoluteDirectory)
        if (!await localDirectory(directory)) return null
        const before = await fs.lstat(directory, { bigint: true })
        if (!before.isDirectory()) return null
        const paths: string[] = []
        for await (const entry of await fs.opendir(directory)) {
          if (!local()) return null
          if (!entry.isFile()) continue
          const file = path.join(directory, entry.name)
          if (!isResearchTablePath(file) && !isResearchDatasetPath(file)) continue
          if (paths.length === DATA_LIST_LIMIT && file >= paths[DATA_LIST_LIMIT - 1]!) continue
          // Only inventory names. Large tables can still expose a bounded header.
          // Each reader separately checks the file identity when it is requested.
          const stat = await fs.lstat(file, { bigint: true }).catch(() => null)
          if (!stat?.isFile() || stat.nlink !== 1n || stat.size <= 0n || stat.size > Number.MAX_SAFE_INTEGER) continue
          paths.push(file)
          paths.sort()
          if (paths.length > DATA_LIST_LIMIT) paths.pop()
        }
        if (!local() || !await localDirectory(directory)) return null
        const after = await fs.lstat(directory, { bigint: true })
        return after.isDirectory() && after.dev === before.dev && after.ino === before.ino &&
          after.ctimeNs === before.ctimeNs && after.mtimeNs === before.mtimeNs ? paths : null
      })
    },
  }
}
