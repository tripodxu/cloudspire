import { constants, type BigIntStats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { ResearchDatasetMetadata } from '../../src/lib/desktopHost/researchDataset'
import { isResearchDatasetPath, isResearchDirectoryPath, isResearchFilePath, isResearchTablePath } from '../ipc/researchPaths'
import { inspectResearchDatasetHeader } from './researchDataset'
import { resourceHints } from './researchHints'
import {
  isResearchResourceDirectory, isResourceRequest, resourceKind, resourceLimits, resourcePath,
  type LocalResearchResource, type ResearchResourceListing,
} from '../../src/lib/desktopHost/researchResources'

const MAX_PDF_BYTES = 32 * 1024 * 1024
const MAX_TABLE_BYTES = 12 * 1024
const LIST_LIMIT = 65 // 64 accepted sources and one overflow signal
const DATA_LIST_LIMIT = 5 // four accepted data files and one overflow signal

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

// Keep the reader on the validated descriptor. Verify both the descriptor
// and named file before and after reading, even if the path was replaced.
async function withCheckedFile<T>(
  file: string, maxBytes: number, inspect: (source: FileHandle, size: number) => Promise<T | null>,
) {
  const before = await fs.lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > maxBytes) return null
  const flags = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK
  const source = await fs.open(file, constants.O_RDONLY | flags)
  try {
    const same = (stat: BigIntStats) => stat.isFile() && stat.dev === before.dev && stat.ino === before.ino &&
      stat.nlink === 1n && stat.size === before.size && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs
    const unchanged = async () => same(await source.stat({ bigint: true })) &&
      same(await fs.lstat(file, { bigint: true })) && path.relative(file, await fs.realpath(file)) === ''
    if (!await unchanged()) return null
    const result = await inspect(source, Number(before.size))
    return await unchanged() ? result : null
  } finally {
    await source.close()
  }
}

async function readChecked(file: string, headerOnly = false) {
  const pdf = /\.pdf$/i.test(file)
  return withCheckedFile(file, pdf ? MAX_PDF_BYTES : MAX_TABLE_BYTES, async (source, size) => {
    const bytes = Buffer.allocUnsafe(headerOnly ? 8 : size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await source.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) return null
      offset += bytesRead
    }
    if (pdf) return /^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8)) ? bytes : null
    return decodeTable(bytes, /\.tsv$/i.test(file) ? '\t' : ',') ? bytes : null
  })
}

async function resourceFile(file: string, name: string, kind: LocalResearchResource['kind']) {
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || stat.size <= 0n || stat.size > Number.MAX_SAFE_INTEGER ||
    path.relative(file, await fs.realpath(file)) !== '') return null
  const item = { name, kind, size: Number(stat.size) }
  if (kind === 'dataset' || kind === 'table') return item
  return withCheckedFile(file, kind === 'paper' ? MAX_PDF_BYTES : Number.MAX_SAFE_INTEGER, async (source, size) => {
    if (size !== item.size) return null
    const hints = await resourceHints(source, item)
    return hints && { ...item, ...hints }
  })
}

async function discoverLocal(root: string, local: () => boolean, dataOnly: boolean): Promise<ResearchResourceListing | null> {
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
      const kind = entry.isFile() && !entry.isSymbolicLink() && resourceKind(name)
      if (!kind || dataOnly && kind !== 'dataset' && kind !== 'table' || !resourcePath(root, name)) {
        coverage.skipped++
        continue
      }
      if (resources.length >= resourceLimits.candidates) {
        coverage.truncated = true
        break directories
      }
      const item = await resourceFile(file, name, kind).catch(() => null)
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

export function createResearchFiles(local: () => boolean) {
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
  return {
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
        return discoverLocal(path.normalize(directory), local, typeof input !== 'string')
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
