import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync,
  realpathSync, writeFileSync, type BigIntStats,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { computeColumn, table } from '../../../src/tools/ResearchStudyTool/columns.js'
import { advanceDraft, type Draft } from '../../../src/tools/ResearchStudyTool/drafts.js'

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

export function createStudyTools(sources: StudySource[], directory: string, allowDrafts = false) {
  if (sources.some(item => item.name.startsWith('output/'))) throw Error('Reserved output namespace')
  const root = resolve(directory)
  const owner = lstatSync(root, { bigint: true })
  if (!owner.isDirectory()) changed()
  const canonical = realpathSync(root)
  const outputs = new Map<string, Output>()
  const scope = allowDrafts ? randomUUID() : undefined
  const drafts = new Map<string, Draft>()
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
  function reserved(name: string) {
    if (outputs.size + drafts.size >= 12 || outputs.has('output/' + name) || drafts.has(name)) return true
    // A direct write must not claim a pending Windows filename under
    // different casing while the reserved path still has no directory entry.
    return process.platform === 'win32' &&
      [...drafts.keys()].some(key => key.toUpperCase() === name.toUpperCase())
  }
  function save(name: string, text: string) {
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
      if (scope && reserved(name)) {
        throw Error('Invalid file name, type or size, or output count exceeded')
      }
      return save(name, text)
    },
    stage(name: string, text: string, after?: string) {
      const previous = drafts.get(name)
      if (!scope || !validName(name) || (!previous && reserved(name)) ||
          lstatSync(target(name), { throwIfNoEntry: false })) throw Error('Draft target unavailable')
      const draft = advanceDraft(scope, name, text, after, previous)
      if (!draft) throw Error('Invalid draft part, size or continuation. Use the latest id for this name.')
      drafts.set(name, draft)
      return { kind: 'draft' as const, id: draft.id, parts: draft.parts, bytes: draft.bytes, saved: false }
    },
    commit(name: string, id: string) {
      const draft = drafts.get(name)
      if (!scope || !draft || draft.id !== id) throw Error('Use the latest draft id for this name.')
      // A draft already occupies its slot. Only a successful exclusive
      // creation replaces it with an output that can be read back.
      const output = save(name, draft.content)
      drafts.delete(name)
      return output
    },
  }
}

// Keep the model's result intact. Record only the source identity, one-based
// positions and measured values. Paired errors are compare minus column.
function summaryReceipt(sources: StudySource[], result: ReturnType<ReturnType<typeof createStudyTools>['summarize']>) {
  const { name, sha256, column, paired, rows, valid, missing, minimum, maximum, sum, mean } = result
  const source = sources.find(item => item.name === name && item.sha256 === sha256)
  if (!source) throw Error('Summary source unavailable')
  // computeColumn has validated every row. Reuse its header parser and
  // canonical selection without allocating another copy of all records.
  const end = source.text.indexOf('\n')
  if (end < 0) throw Error('Expected a table header')
  const { fields } = table(source.text.slice(0, end), paired ? [column, paired.compare] : [column])
  return {
    name, sha256, columnIndex: fields.indexOf(column) + 1, rows, valid, missing, minimum, maximum, sum, mean,
    ...(paired && { compareIndex: fields.indexOf(paired.compare) + 1, paired: {
      biasCompareMinusColumn: paired.biasCompareMinusColumn, mae: paired.mae, rmse: paired.rmse,
    } }),
  }
}

async function serve(directory: string, allowDrafts: boolean) {
  const sources: StudySource[] = JSON.parse(readFileSync(join(directory, 'sources.json'), 'utf8'))
  const tools = createStudyTools(sources, join(directory, 'generated'), allowDrafts)
  const server = new McpServer({ name: 'study', version: '1.0.0' })
  let calls = 0
  function perform(tool: string, action: () => unknown) {
    if (++calls > 80) throw Error('Tool budget exhausted')
    let result: unknown, summary: ReturnType<typeof summaryReceipt> | undefined
    let failed = false
    try {
      result = action()
      if (tool === 'summarize') summary = summaryReceipt(sources, result as ReturnType<typeof tools.summarize>)
    } catch (error) {
      failed = true
      result = error instanceof Error && !('code' in error) ? error.message : 'File operation failed'
    }
    const text = JSON.stringify(result)
    // The model needs the current draft id to continue. Never copy this
    // token, its input arguments or draft text to the evaluation log.
    const write = tool === 'write' && !failed ? result as ReturnType<typeof tools.write | typeof tools.stage> : undefined
    const metadata = tool === 'summarize' ? summary :
      tool === 'read' && !failed ? { ...result as object, text: undefined, outputText: undefined } :
      write?.kind === 'draft' ? { kind: write.kind, parts: write.parts, bytes: write.bytes, saved: false } :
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
  const description = 'Create one new UTF-8 file (simple name with .md .txt .json .csv .tsv .py .r). No overwriting or execution. Maximum 128 KiB per file. Use readAs to check the saved file.'
  const text = z.string().min(1).max(131072)
  if (!allowDrafts) {
    server.tool('write', description, { name, text },
      async input => perform('write', () => tools.write(input.name, input.text)))
  } else {
    const id = z.string().regex(/^[a-f0-9]{24}$/)
    server.registerTool('write', {
      description: description + ' Use name and text for a short file. For a long file start with a small part using name, stage:true and text. Send just one part per turn (8192 UTF-8 bytes max, 32 parts). Append with the same name, stage:true, text and after set to the previous id. Include separators in text. Drafts are unsaved. When complete, send only name and commit set to the latest id. Never print draft ids.',
      inputSchema: z.strictObject({ name, text: text.optional(), stage: z.literal(true).optional(), after: id.optional(), commit: id.optional() }),
    }, async input => perform('write', () => {
      if (input.commit !== undefined) {
        if (input.text === undefined && input.after === undefined && input.stage === undefined) {
          return tools.commit(input.name, input.commit)
        }
      } else if (input.text !== undefined) {
        if (input.stage === true) return tools.stage(input.name, input.text, input.after)
        if (input.after === undefined) return tools.write(input.name, input.text)
      }
      throw Error('Use a direct write, one draft part, or a commit by itself.')
    }))
  }
  await server.connect(new StdioServerTransport())
}

if (import.meta.main && (process.argv.length === 3 ||
    (process.argv.length === 4 && process.argv[3] === '--drafts'))) {
  await serve(process.argv[2]!, process.argv[3] === '--drafts')
}
