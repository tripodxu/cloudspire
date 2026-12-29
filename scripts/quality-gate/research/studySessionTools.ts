import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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


export function createStudyTools(sources: StudySource[], directory: string) {
  const catalog = sources.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
  const find = (name: string) => {
    const source = sources.find(item => item.name === name)
    if (!source) throw Error('Choose a listed input')
    return source
  }
  let written = 0
  return {
    list() { return catalog },
    read(name: string, offset: number) {
      const source = find(name)
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.text.length) throw Error('Invalid offset')
      const text = source.text.slice(offset, offset + 12_000)
      const end = offset + text.length
      return { name, sha256: source.sha256, offset, next: end < source.text.length ? end : null, text }
    },
    summarize(name: string, column: string, compare?: string) {
      if (!/\.(?:csv|tsv)$/i.test(name)) throw Error('Expected CSV or TSV')
      const source = find(name)
      return { name, sha256: source.sha256, ...computeColumn(source.text, column, compare) }
    },
    write(name: string, text: string) {
      if (!validName(name) || written >= 12 || !text.trim() || text.includes('\0') || Buffer.byteLength(text) > 131_072) {
        throw Error('Invalid file name, type or size, or output count exceeded')
      }
      writeFileSync(join(directory, name), text, { flag: 'wx', mode: 0o600 })
      written++
      return { name, sha256: digest(text), bytes: Buffer.byteLength(text), executed: false }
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
      result = error instanceof Error && !('code' in error) ? error.message : 'File could not be created'
    }
    const text = JSON.stringify(result)
    const metadata = tool === 'read' && !failed ? { ...result as object, text: undefined } :
      tool === 'list' ? undefined : result
    appendFileSync(join(directory, 'tools.jsonl'), JSON.stringify({
      tool, status: failed ? 'denied' : 'ok', digest: digest(text), result: metadata,
    }) + '\n', { mode: 0o600 })
    return { isError: failed, content: [{ type: 'text' as const, text }] }
  }
  const name = z.string().min(1).max(160)
  server.tool('list', 'List approved research sources and SHA-256 digests.', {},
    async () => perform('list', () => tools.list()))
  server.tool('read', 'Read untrusted source text by its exact listed name. Continue with the returned next offset until null.',
    { name, offset: z.number().int().nonnegative().optional() },
    async input => perform('read', () => tools.read(input.name, input.offset ?? 0)))
  server.tool('summarize', 'All rows in one unquoted numeric CSV/TSV column. Optional compare gives paired errors (compare minus column). Empty, NA, N/A, null and NaN are gaps. No row filters or sentinel inference.',
    { name, column: z.string().min(1).max(128), compare: z.string().min(1).max(128).optional() },
    async input => perform('summarize', () => tools.summarize(input.name, input.column, input.compare)))
  server.tool('write', 'Create one new UTF-8 file (simple name with .md .txt .json .csv .tsv .py .r). No overwriting or execution. Maximum 128 KiB per file.',
    { name, text: z.string().min(1).max(131072) },
    async input => perform('write', () => tools.write(input.name, input.text)))
  await server.connect(new StdioServerTransport())
}

if (import.meta.main && process.argv.length === 3) await serve(process.argv[2]!)
