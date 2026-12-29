import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isResearchDirectoryPath, isResearchFilePath } from '../ipc/researchPaths'

const MAX_PDF_BYTES = 32 * 1024 * 1024
const MAX_TABLE_BYTES = 12 * 1024
const LIST_LIMIT = 65 // 64 accepted sources and one overflow signal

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

function validTable(bytes: Buffer, delimiter: string) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text) &&
    !!text.split(/[\r\n]/, 1)[0]?.includes(delimiter)
}

// Open the same regular file we inspected. A growing file must not turn a
// size check followed by readFile() into an unbounded allocation.
async function readChecked(file: string, headerOnly = false) {
  const pdf = /\.pdf$/i.test(file)
  const before = await fs.lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n ||
      before.size > (pdf ? MAX_PDF_BYTES : MAX_TABLE_BYTES)) return null
  const flags = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK
  const source = await fs.open(file, constants.O_RDONLY | flags)
  try {
    const unchanged = async () => {
      const stat = await source.stat({ bigint: true })
      return stat.isFile() && stat.dev === before.dev && stat.ino === before.ino && stat.nlink === 1n &&
        stat.size === before.size && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs
    }
    if (!await unchanged() || path.relative(file, await fs.realpath(file)) !== '') return null
    const bytes = Buffer.allocUnsafe(headerOnly ? 8 : Number(before.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await source.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) return null
      offset += bytesRead
    }
    if (!await unchanged()) return null
    if (pdf) return /^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8)) ? bytes : null
    return validTable(bytes, /\.tsv$/i.test(file) ? '\t' : ',') ? bytes : null
  } finally {
    await source.close()
  }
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
  }
}
