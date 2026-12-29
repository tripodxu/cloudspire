import { createHash } from 'node:crypto'
import {
  appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync,
  realpathSync, writeFileSync, type BigIntStats,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { computeColumn } from '../../../src/tools/ResearchStudyTool/columns.js'

export { computeColumn }

export type StudySource = { name: string; text: string; sha256: string; bytes: number }
export const studyNames = ['list', 'read', 'summarize', 'write'].map(name => 'mcp__study__' + name)

export function digest(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex')
}

export function validName(name: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _().+-]{0,115}\.(?:md|txt|json|csv|tsv|py|r)$/iu.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])\s*(?:\.|$)/i.test(name)
}

type Output = { name: string; bytes: number; characters: number; sha256: string; stat: BigIntStats }
type StudyRead = { name: string; sha256: string; offset: number; next: number | null } & (
  | { kind: 'input'; text: string }
  | { kind: 'output'; outputText: string; text?: never; bytes: number; characters: number; length: number; executed: false }
)

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino
}

function changed(): never { throw Error('Output unavailable or changed') }

function verifyOutput(path: string, output: Output) {
  const check = (current: BigIntStats) => {
    const expected = output.stat
    if (!sameFile(current, expected) || !current.isFile() || current.nlink !== 1n || current.size !== expected.size ||
        current.birthtimeNs !== expected.birthtimeNs || current.mtimeNs !== expected.mtimeNs || current.ctimeNs !== expected.ctimeNs) changed()
  }
  check(lstatSync(path, { bigint: true }))
  if (relative(path, realpathSync(path))) changed()
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    check(fstatSync(fd, { bigint: true }))
    // Always hash the entire bounded file, even for a later page. Neither
    // the supplied offset nor a changed file size can expand this read.
    const data = Buffer.alloc(output.bytes)
    let offset = 0
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset)
      if (!count) changed()
      offset += count
    }
    check(fstatSync(fd, { bigint: true }))
    check(lstatSync(path, { bigint: true }))
    if (digest(data) !== output.sha256) changed()
    return data.toString('utf8')
  } finally { closeSync(fd) }
}

function page(value: string, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= value.length || /[\uDC00-\uDFFF]/.test(value[offset]!)) {
    throw Error('Invalid offset')
  }
  let end = Math.min(value.length, offset + 12_000)
  if (end < value.length && /[\uDC00-\uDFFF]/.test(value[end]!)) end--
  return { text: value.slice(offset, end), next: end < value.length ? end : null }
}

export function createStudyTools(sources: StudySource[], directory: string) {
  if (sources.some(item => item.name.startsWith('output/'))) throw Error('Reserved output namespace')
  const root = resolve(directory)
  const owner = lstatSync(root, { bigint: true })
  if (!owner.isDirectory()) changed()
  const canonical = realpathSync(root)
  const outputs = new Map<string, Output>()
  const target = (name: string) => {
    const current = lstatSync(root, { bigint: true })
    if (!current.isDirectory() || !sameFile(owner, current) || realpathSync(root) !== canonical || !validName(name)) changed()
    return join(canonical, name)
  }
  const catalog = sources.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
  const find = (name: string) => {
    const source = sources.find(item => item.name === name)
    if (!source) throw Error('Choose a listed input')
    return source
  }
  return {
    list() { return catalog },
    read(name: string, offset: number): StudyRead {
      if (name.startsWith('output/')) {
        const output = outputs.get(name)
        if (!output) changed()
        const { text, next } = page(verifyOutput(target(output.name), output), offset)
        // The intact-document adapter recognizes a top-level "text" field.
        // A generated artifact must never become independent input evidence.
        return { kind: 'output', name, bytes: output.bytes, characters: output.characters, sha256: output.sha256,
          offset, length: text.length, next, executed: false, outputText: text }
      }
      const source = find(name)
      const { text, next } = page(source.text, offset)
      return { kind: 'input', name, sha256: source.sha256, offset, next, text }
    },
    summarize(name: string, column: string, compare?: string) {
      if (!/\.(?:csv|tsv)$/i.test(name)) throw Error('Expected CSV or TSV')
      const source = find(name)
      return { name, sha256: source.sha256, ...computeColumn(source.text, column, compare) }
    },
    write(name: string, text: string) {
      const readAs = 'output/' + name
      const bytes = Buffer.byteLength(text)
      if (!validName(name) || outputs.has(readAs) || outputs.size >= 12 ||
          !text.trim() || text.includes('\0') || bytes > 131_072 || !text.isWellFormed()) {
        throw Error('Invalid file name, type or size, or output count exceeded')
      }
      const path = target(name)
      const fd = openSync(path, 'wx', 0o600)
      let created: BigIntStats
      try {
        writeFileSync(fd, text)
        created = fstatSync(fd, { bigint: true })
      } finally { closeSync(fd) }
      const stat = lstatSync(target(name), { bigint: true })
      if (!sameFile(created, stat) || !stat.isFile() || stat.nlink !== 1n ||
          stat.size !== BigInt(bytes) || relative(path, realpathSync(path))) changed()
      const sha256 = digest(text), characters = text.length
      outputs.set(readAs, { name, bytes, characters, sha256, stat })
      return { kind: 'output' as const, name, readAs, bytes, characters, sha256, executed: false }
    },
  }
}

async function serve(directory: string) {
  const sources: StudySource[] = JSON.parse(readFileSync(join(directory, 'sources.json'), 'utf8'))
  const tools = createStudyTools(sources, join(directory, 'generated'))
  const server = new McpServer({ name: 'study', version: '1.0.0' })
  let calls = 0
  function perform(tool: string, action: () => unknown) {
    if (++calls > 80) throw Error('Tool budget exhausted')
    let result: unknown
    let failed = false
    try { result = action() } catch (error) {
      failed = true
      result = error instanceof Error && !('code' in error) ? error.message : 'File operation failed'
    }
    const text = JSON.stringify(result)
    const metadata = tool === 'read' && !failed ? { ...result as object, text: undefined, outputText: undefined } :
      tool === 'list' ? undefined : result
    appendFileSync(join(directory, 'tools.jsonl'), JSON.stringify({
      tool, status: failed ? 'denied' : 'ok', digest: digest(text), result: metadata,
    }) + '\n', { mode: 0o600 })
    return { isError: failed, content: [{ type: 'text' as const, text }] }
  }
  const name = z.string().min(1).max(160)
  server.tool('list', 'List approved research sources and SHA-256 digests.', {},
    async () => perform('list', () => tools.list()))
  server.tool('read', 'Read an exact input name or the readAs returned by write. Continue with the returned next offset until null. Output text is unexecuted and is not input evidence.',
    { name, offset: z.number().int().nonnegative().optional() },
    async input => perform('read', () => tools.read(input.name, input.offset ?? 0)))
  server.tool('summarize', 'All rows in one unquoted numeric CSV/TSV column. Optional compare gives paired errors (compare minus column). Empty, NA, N/A, null and NaN are gaps. No row filters or sentinel inference.',
    { name, column: z.string().min(1).max(128), compare: z.string().min(1).max(128).optional() },
    async input => perform('summarize', () => tools.summarize(input.name, input.column, input.compare)))
  server.tool('write', 'Create one new UTF-8 file (simple name with .md .txt .json .csv .tsv .py .r). No overwriting or execution. Maximum 128 KiB per file. Use readAs to check the saved file.',
    { name, text: z.string().min(1).max(131072) },
    async input => perform('write', () => tools.write(input.name, input.text)))
  await server.connect(new StdioServerTransport())
}

if (import.meta.main && process.argv.length === 3) await serve(process.argv[2]!)
