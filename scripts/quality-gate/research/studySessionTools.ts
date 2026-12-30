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
import { advanceDraft, reviseDraft, type Draft } from '../../../src/tools/ResearchStudyTool/drafts.js'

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
  | { kind: 'input'; text: string; contextText?: never }
  | { kind: 'context'; contextText: string; text?: never; canRevise?: true }
  | { kind: 'output'; outputText: string; text?: never; bytes: number; characters: number; length: number; executed: false }
)

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino
}

// Only fixed, actionable messages cross the writer boundary. Never echo a
// rejected path, draft id, file content or a filesystem diagnostic.
class FileIssue extends Error {}
const filenameRule = 'Use a simple filename without directories or an output/ prefix. ' +
  'Start with a letter or digit, keep the name short and end with .md .txt .json .csv .tsv .py or .r. Avoid reserved device names.'
const occupied = 'File already exists. Choose a new name. No overwriting.'
const tooLarge = 'Shorten the file to at most 128 KiB of UTF-8 text, including all draft parts.'
const nonblank = 'Provide nonblank text for the file or draft part.'
function contentBytes(text: string) {
  if (!text.trim()) throw new FileIssue(nonblank)
  if (text.includes('\0') || !text.isWellFormed()) throw new FileIssue('Use valid UTF-8 text without NUL characters.')
  return Buffer.byteLength(text)
}

function changed(): never { throw new FileIssue('Output unavailable or changed') }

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
  const contextual = (name: string) => name.startsWith('review/')
  const catalog = sources.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256,
    ...(contextual(name) && { kind: 'context' as const }) }))
  const find = (name: string) => {
    const source = sources.find(item => item.name === name)
    if (!source) throw Error('Choose a listed input')
    return source
  }
  // Bind each read to the selected in-memory snapshot, never to a path
  // provided by the model. Identical files under other names have no credit.
  const reviews = new Map<string, { sha256: string, next?: number | null }>()
  function intact(source: StudySource) {
    const { text, bytes, sha256, name } = source
    return text.length <= 131072 && bytes <= 131072 && bytes === Buffer.byteLength(text) &&
      !!text.trim() && text.isWellFormed() && !text.includes('\0') && digest(text) === sha256 &&
      sources.filter(item => item.name === name).length === 1
  }
  if (scope) for (const source of sources) {
    if (contextual(source.name) && validName(source.name.slice('review/'.length)) && intact(source)) {
      reviews.set(source.name, { sha256: source.sha256 })
    }
  }
  function reviewSnapshot(source: StudySource) {
    const snapshot = reviews.get(source.name)
    if (!snapshot) return
    if (source.sha256 === snapshot.sha256 && intact(source)) return snapshot
    reviews.delete(source.name)
  }
  function rememberDraft(name: string, draft: Draft) {
    drafts.set(name, draft)
    return { kind: 'draft' as const, id: draft.id, parts: draft.parts, bytes: draft.bytes, saved: false }
  }
  function checkName(name: string, ownDraft = false) {
    if (!validName(name)) throw new FileIssue(filenameRule)
    if (outputs.has('output/' + name)) throw new FileIssue(occupied)
    if (ownDraft) return // A continuation or commit already owns one slot.
    // A direct write must not claim a pending Windows filename under
    // different casing while the reserved path still has no directory entry.
    if (drafts.has(name) || (process.platform === 'win32' &&
        [...drafts.keys()].some(key => key.toUpperCase() === name.toUpperCase()))) {
      throw new FileIssue('A draft reserves this name. Continue or commit it with its latest id, or choose a new name.')
    }
    if (outputs.size + drafts.size >= 12) {
      throw new FileIssue('Limit of 12 files including pending drafts reached. No new files can be created.')
    }
  }
  function save(name: string, text: string, committing = false) {
    checkName(name, committing)
    const readAs = 'output/' + name
    const bytes = contentBytes(text)
    if (bytes > 131_072) throw new FileIssue(tooLarge)
    const path = target(name)
    let fd: number
    try { fd = openSync(path, 'wx', 0o600) } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw new FileIssue(occupied)
      throw error
    }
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
    canRevise: reviews.size > 0,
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
      const snapshot = reviewSnapshot(source)
      // A gap or overlapping page invalidates an incomplete traversal.
      // After a complete read, revisiting an unchanged excerpt is harmless.
      if (snapshot && snapshot.next !== null && offset !== snapshot.next) snapshot.next = undefined
      const { text, next } = page(source.text, offset)
      if (snapshot && snapshot.next !== null && (offset === 0 || offset === snapshot.next)) snapshot.next = next
      // Preserve the content for debugging, without presenting a prior
      // report, program or execution log as an independently observed input.
      if (contextual(name)) return {
        kind: 'context', name, sha256: source.sha256, offset, next, contextText: text,
        ...(next === null && snapshot?.next === null && { canRevise: true as const }),
      }
      return { kind: 'input', name, sha256: source.sha256, offset, next, text }
    },
    summarize(name: string, column: string, compare?: string) {
      if (contextual(name)) throw Error('Prior material is context only. Summarize original inputs instead.')
      if (!/\.(?:csv|tsv)$/i.test(name)) throw Error('Expected CSV or TSV')
      const source = find(name)
      return { name, sha256: source.sha256, ...computeColumn(source.text, column, compare) }
    },
    write(name: string, text: string) {
      return save(name, text)
    },
    stage(name: string, text: string, after?: string) {
      if (!scope) throw new FileIssue('Drafts are disabled. Write one complete file using name and text.')
      const previous = drafts.get(name)
      checkName(name, !!previous)
      if (lstatSync(target(name), { throwIfNoEntry: false })) throw new FileIssue(occupied)
      const draft = advanceDraft(scope, name, text, after, previous)
      if (!draft) {
        if (after !== previous?.id) throw new FileIssue('Omit after on the first part. For later parts set after to the latest id for this name.')
        const bytes = contentBytes(text)
        if (bytes > 8192) throw new FileIssue('Shorten this draft part to at most 8192 UTF-8 bytes.')
        if (previous && previous.parts >= 32) throw new FileIssue('Draft limit of 32 parts reached. Commit only if complete.')
        if (previous && previous.bytes + bytes > 131_072) throw new FileIssue(tooLarge)
        throw new FileIssue('Draft continuity could not be verified. Do not commit this draft.')
      }
      return rememberDraft(name, draft)
    },
    revise(name: string, source: string, edits: Parameters<typeof reviseDraft>[3]) {
      const prior = sources.find(item => item.name === source)
      if (!scope || !prior || reviewSnapshot(prior)?.next !== null) {
        throw new FileIssue('Read one listed review/ text up to 128 KiB from offset 0 through next:null before revising it.')
      }
      checkName(name)
      if (lstatSync(target(name), { throwIfNoEntry: false })) throw new FileIssue(occupied)
      const draft = reviseDraft(scope, name, prior.text, edits)
      if (!draft) throw new FileIssue('Use 1–12 unique non-overlapping exact replacements in the original, at most 8192 UTF-8 bytes combined. Keep the revised file nonblank and within 128 KiB.')
      return rememberDraft(name, draft)
    },
    commit(name: string, id: string) {
      if (!validName(name)) throw new FileIssue(filenameRule)
      const draft = drafts.get(name)
      if (!scope || !draft || draft.id !== id) throw new FileIssue('Use the latest draft id for this name.')
      // A draft already occupies its slot. Only a successful exclusive
      // creation replaces it with an output that can be read back.
      const output = save(name, draft.content, true)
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
      result = error instanceof Error && !('code' in error) && (tool !== 'write' || error instanceof FileIssue)
        ? error.message : 'File operation failed'
    }
    const text = JSON.stringify(result)
    // The model needs the current draft id to continue. Never copy this
    // token, its input arguments or draft text to the evaluation log.
    const write = tool === 'write' && !failed ? result as ReturnType<typeof tools.write | typeof tools.stage> : undefined
    const metadata = tool === 'summarize' ? summary :
      tool === 'read' && !failed ? { ...result as object, text: undefined, contextText: undefined, outputText: undefined } :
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
  server.tool('read', 'Read an exact input name or the readAs returned by write. Continue with the returned next offset until null. Prior results in contextText guide revision only. They are not observations or current runs. Output text is unexecuted and is not input evidence.',
    { name, offset: z.number().int().nonnegative().optional() },
    async input => perform('read', () => tools.read(input.name, input.offset ?? 0)))
  server.tool('summarize', 'All rows in one unquoted numeric CSV/TSV column. Optional compare gives paired errors (compare minus column). Empty, NA, N/A, null and NaN are gaps. No row filters or sentinel inference.',
    { name, column: z.string().min(1).max(128), compare: z.string().min(1).max(128).optional() },
    async input => perform('summarize', () => tools.summarize(input.name, input.column, input.compare)))
  const description = 'Create a new file. ' + filenameRule +
    ' Nonblank UTF-8 text only, up to 128 KiB per file and 12 files total. No overwriting or execution.' +
    ' After saving, call read with the returned readAs name and follow next until null.'
  const filename = z.string().min(1, filenameRule).max(160, filenameRule)
  const text = z.string().min(1, nonblank).max(131072, tooLarge)
  if (!allowDrafts) {
    // Dropping an unexpected stage flag would turn a draft into a saved file.
    server.registerTool('write', { description, inputSchema: z.strictObject({ name: filename, text }) },
      async input => perform('write', () => tools.write(input.name, input.text)))
  } else {
    const id = z.string().regex(/^[a-f0-9]{24}$/)
    const parts = z.strictObject({ name: filename, text: text.optional(), stage: z.literal(true).optional(), after: id.optional(), commit: id.optional() })
    const revision = parts.extend({
      source: name.optional(),
      edits: z.array(z.strictObject({ old_string: z.string().min(1).max(8192), new_string: z.string().max(8192) }))
        .min(1).max(12).optional(),
    })
    const instructions = tools.canRevise
      ? ' To revise a review/ file, first read it from 0 through next:null. Send only a new name, stage:true, source (exact review/ name) and edits (1–12 unique non-overlapping old_string/new_string replacements in the original, 8192 UTF-8 bytes total). Commit the returned draft separately.'
      : ''
    server.registerTool('write', {
      description: description + ' Use name and text for a short file. For a long file start with a small part using name, stage:true and text. Send just one part per turn (8192 UTF-8 bytes max, 32 parts). Append with the same name, stage:true, text and after set to the previous id. Include separators in text. Drafts are unsaved. When complete, send only name and commit set to the latest id. Never print draft ids.' + instructions,
      inputSchema: tools.canRevise ? revision : parts,
    }, async (input: z.infer<typeof revision>) => perform('write', () => {
      if (input.source !== undefined || input.edits !== undefined) {
        if (input.stage === true && input.source !== undefined && input.edits !== undefined &&
            input.text === undefined && input.after === undefined && input.commit === undefined) {
          return tools.revise(input.name, input.source, input.edits)
        }
        throw new FileIssue('For a revision send only name, stage:true, source and edits.')
      } else if (input.commit !== undefined) {
        if (input.text === undefined && input.after === undefined && input.stage === undefined) {
          return tools.commit(input.name, input.commit)
        }
      } else if (input.text !== undefined) {
        if (input.stage === true) return tools.stage(input.name, input.text, input.after)
        if (input.after === undefined) return tools.write(input.name, input.text)
      }
      throw new FileIssue('Use a direct write, one draft part, or a commit by itself.')
    }))
  }
  await server.connect(new StdioServerTransport())
}

if (import.meta.main && (process.argv.length === 3 ||
    (process.argv.length === 4 && process.argv[3] === '--drafts'))) {
  await serve(process.argv[2]!, process.argv[3] === '--drafts')
}
