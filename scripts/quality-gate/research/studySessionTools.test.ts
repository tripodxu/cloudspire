import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { studySources, usable } from '../../../src/tools/ResearchStudyTool/sources'
import { removeTestSandbox } from '../../pr/test-environment'
import { createStudyTools, digest, studyNames } from './studySessionTools'

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cs-study-readback-')))
  const directory = join(root, 'generated')
  mkdirSync(directory)
  const sources = ['input', 'review'].map((folder, index) => {
    const text = 'a,b\n1,' + index
    return { name: folder + '/same.csv', text, bytes: Buffer.byteLength(text), sha256: digest(text) }
  })
  return { root, directory, sources, tools: createStudyTools(sources, directory),
    cleanup: () => removeTestSandbox(root, 'study-readback') }
}

test('readback is session-owned, distinct from equally named inputs and never an observation', () => {
  const f = fixture()
  try {
    const { tools, sources, directory } = f
    writeFileSync(join(directory, 'untracked.md'), 'pre-existing')
    expect(() => tools.read('output/untracked.md', 0)).toThrow()
    expect(() => tools.read('output/same.csv', 0)).toThrow()
    const text = 'a,b\n1,7'
    const write = tools.write('same.csv', text)
    expect(write).toMatchObject({ name: 'same.csv', readAs: 'output/same.csv', sha256: digest(text), executed: false })
    const [original, prior] = sources
    expect(tools.read(original!.name, 0)).toMatchObject({ kind: 'input', text: original!.text })
    const context = tools.read(prior!.name, 0)
    expect(context).toMatchObject({ kind: 'context', contextText: prior!.text, sha256: prior!.sha256, next: null })
    expect(context).not.toHaveProperty('text')
    expect(() => tools.summarize(prior!.name, 'a')).toThrow(/context/i)
    const output = tools.read(write.readAs, 0)
    expect(output).toMatchObject({
      kind: 'output', name: 'output/same.csv', sha256: write.sha256, bytes: write.bytes, outputText: text, executed: false,
    })
    expect(output).not.toHaveProperty('text')
    expect(tools.list().map(item => item.name)).toEqual(sources.map(item => item.name))
    expect(() => tools.summarize(write.readAs, 'a')).toThrow()
    expect(() => createStudyTools(sources, directory).read(write.readAs, 0)).toThrow()
    for (const name of ['same.csv', 'output/../same.csv', 'output/./same.csv', 'output\\same.csv', 'output/SAME.csv',
      'output/same.csv:stream', 'output/input/same.csv', join(directory, 'same.csv')]) {
      expect(() => tools.read(name, 0)).toThrow()
    }
  } finally { f.cleanup() }
})

test('the evidence adapter accepts an original input but not a generated copy of the input envelope', () => {
  const f = fixture()
  try {
    const input = f.tools.read('input/same.csv', 0)
    const copy = f.tools.write('copy.json', JSON.stringify(input))
    const output = f.tools.read(copy.readAs, 0)
    function recognized(read: typeof input) {
      const text = JSON.stringify(read)
      const id = digest(text).slice(0, 24)
      return usable(studySources([{
        id, started: 1, index: 2, tool: 'mcp__study__read', kind: 'other', state: 'ok',
        digest: digest(text), requestDigest: digest(read.name), text,
      }]).get(id))
    }
    expect(recognized(input)).toBe(true)
    expect(recognized(f.tools.read('review/same.csv', 0))).toBe(false)
    expect(recognized(output)).toBe(false)
    expect(() => createStudyTools([{ ...f.sources[0]!, name: copy.readAs }], f.directory)).toThrow()
  } finally { f.cleanup() }
})

test('each read verifies the full output and advances by UTF-16 units without splitting surrogate pairs', () => {
  const f = fixture()
  try {
    const text = '甲'.repeat(11999) + '🔬' + 'B'.repeat(12002)
    const write = f.tools.write('笔记.md', text)
    expect(write.characters).toBe(text.length)
    const chunks: string[] = []
    let offset = 0
    for (let i = 0; i < 3; i++) {
      const result = f.tools.read(write.readAs, offset)
      if (result.kind !== 'output') throw Error('Expected an output receipt')
      expect(result.sha256).toBe(digest(text))
      expect(result.bytes).toBe(Buffer.byteLength(text))
      expect(result.characters).toBe(text.length)
      expect(result.offset).toBe(offset)
      expect(result.length).toBe(result.outputText.length)
      expect(result.outputText.isWellFormed()).toBe(true)
      expect(result.length).toBeLessThanOrEqual(12_000)
      offset += result.length
      expect(result.next).toBe(offset === text.length ? null : offset)
      chunks.push(result.outputText)
    }
    expect(chunks.join('')).toEqual(text)
    const header = f.tools.write('header.txt', '\uFEFFheader')
    expect(f.tools.read(header.readAs, 0)).toMatchObject({ outputText: '\uFEFFheader', sha256: digest('\uFEFFheader') })
    for (const invalid of [-1, 0.5, Number.NaN, 12_000, text.length, Number.MAX_SAFE_INTEGER]) {
      expect(() => f.tools.read(write.readAs, invalid)).toThrow()
    }
    writeFileSync(join(f.directory, write.name), '乙' + text.slice(1))
    expect(() => f.tools.read(write.readAs, 12_001)).toThrow()
  } finally { f.cleanup() }
})

test('rejects links, a replaced directory and external changes even to equal-sized files', () => {
  const f = fixture()
  try {
    const target = join(f.root, 'unrelated')
    mkdirSync(target)
    for (const edit of ['change', 'replace', 'hardlink', 'touch', 'link']) {
      const entry = f.tools.write(edit + '.md', 'original')
      const path = join(f.directory, entry.name)
      const outside = join(f.root, entry.name)
      if (edit === 'change') writeFileSync(path, 'modified')
      if (edit === 'touch') utimesSync(path, 1, 1)
      if (edit === 'hardlink') linkSync(path, outside)
      if (edit === 'replace' || edit === 'link') {
        renameSync(path, outside)
        if (edit === 'replace') writeFileSync(path, 'original')
        else if (process.platform === 'win32') symlinkSync(target, path, 'junction')
        else symlinkSync(outside, path)
      }
      expect(() => f.tools.read(entry.readAs, 0)).toThrow()
      expect(() => f.tools.write(entry.name, 'again')).toThrow()
    }
    const original = f.tools.write('report.md', 'summary')
    const moved = join(f.root, 'moved')
    renameSync(f.directory, moved)
    symlinkSync(moved, f.directory, 'junction')
    expect(() => f.tools.read(original.readAs, 0)).toThrow()
    expect(() => f.tools.write('blocked.md', 'x')).toThrow()
  } finally { f.cleanup() }
})

test('preserves the creation limits and never executes generated programs', () => {
  const f = fixture()
  try {
    const { tools } = f
    for (const text of ['', '   ', 'x\0', '文'.repeat(43_691), 'broken\ud800']) expect(() => tools.write('a.md', text)).toThrow()
    for (const name of ['../a.md', 'output/a.md', 'x.exe', 'nul.txt', 'C:\\test.py']) {
      expect(() => tools.write(name, 'x')).toThrow()
    }
    tools.write('limit.txt', 'a'.repeat(131_072))
    for (let i = 0; i < 11; i++) {
      const entry = tools.write('program' + i + '.py', 'raise SystemExit(1)')
      expect(tools.read(entry.readAs, 0)).toMatchObject({ executed: false, outputText: 'raise SystemExit(1)' })
    }
    expect(() => tools.write('extra.md', 'x')).toThrow(/12.*limit|limit.*12/i)
  } finally { f.cleanup() }
})

test('write feedback separates invalid paths, content and collisions without replacing files', () => {
  const f = fixture()
  try {
    const tools = createStudyTools(f.sources, f.directory, true)
    for (const writer of [f.tools.write, tools.write, tools.stage]) {
      for (const name of ['output/private.py', 'nested\\private.md', 'private.exe', 'CON.txt']) {
        expect(() => writer(name, 'private text')).toThrow(/simple filename.*output\//i)
      }
      expect(() => writer('private.txt', '   ')).toThrow(/nonblank/i)
      for (const text of ['secret\0', 'secret\ud800']) {
        expect(() => writer('private.txt', text)).toThrow(/UTF-8.*NUL/)
      }
    }
    expect(() => tools.write('private.txt', '文'.repeat(43691))).toThrow(/128 KiB/)
    expect(() => tools.stage('private.txt', '文'.repeat(2731))).toThrow(/8192 UTF-8 bytes/)
    expect(readdirSync(f.directory)).toEqual([])
    const first = tools.stage('private.txt', 'first')
    expect(() => tools.write('private.txt', 'replacement')).toThrow(/draft.*latest/i)
    expect(() => tools.stage('private.txt', 'second')).toThrow(/after.*latest/i)
    const second = tools.stage('private.txt', 'second', first.id)
    expect(() => tools.commit('private.txt', first.id)).toThrow(/latest.*id/i)
    const saved = tools.commit('private.txt', second.id)
    expect(() => tools.write('private.txt', 'replacement')).toThrow(/already.*new name/i)
    expect(() => f.tools.write('private.txt', 'replacement')).toThrow(/already.*new name/i)
    expect(tools.read(saved.readAs, 0)).toMatchObject({ outputText: 'firstsecond', executed: false })
  } finally { f.cleanup() }
})

test('drafts are opt-in, in-memory only, exact and tied to the session, name and latest part', () => {
  const f = fixture()
  try {
    const { sources, directory } = f
    const name = 'report.md'
    const tools = createStudyTools(sources, directory, true)
    const other = createStudyTools(sources, directory, true)
    const start = '第一段\n', end = '\n🔬 results'
    const first = tools.stage(name, start)
    expect(first).toEqual({ kind: 'draft', id: expect.stringMatching(/^[a-f0-9]{24}$/),
      parts: 1, bytes: Buffer.byteLength(start), saved: false })
    const unrelated = other.stage(name, start)
    expect(first.id).not.toBe(unrelated.id)
    expect(() => f.tools.stage(name, start)).toThrow()
    expect(() => f.tools.commit(name, first.id)).toThrow()
    expect(() => tools.stage(name, end)).toThrow()
    expect(() => tools.stage('other.md', end, first.id)).toThrow()
    expect(() => tools.commit('other.md', first.id)).toThrow()
    expect(() => tools.stage(name, end, unrelated.id)).toThrow()
    expect(() => tools.commit(name, unrelated.id)).toThrow()
    expect(() => tools.write(name, 'bypass')).toThrow()
    if (process.platform === 'win32') expect(() => tools.write(name.toUpperCase(), 'alias')).toThrow()
    const second = tools.stage(name, end, first.id)
    expect(second).toMatchObject({ parts: 2, bytes: Buffer.byteLength(start + end), saved: false })
    expect(second.id).not.toBe(first.id)
    expect(() => tools.stage(name, 'stale append', first.id)).toThrow()
    expect(() => tools.commit(name, first.id)).toThrow()
    expect(() => tools.read('output/' + name, 0)).toThrow()
    expect(tools.list()).toEqual(f.tools.list())
    expect(readdirSync(directory)).toEqual([])
    const saved = tools.commit(name, second.id)
    expect(saved).toEqual({ kind: 'output', name, readAs: 'output/' + name, bytes: second.bytes,
      characters: (start + end).length, sha256: digest(start + end), executed: false })
    expect(tools.read(saved.readAs, 0)).toMatchObject({ outputText: start + end, executed: false })
    expect(() => tools.commit(name, second.id)).toThrow()
    expect(() => tools.stage(name, 'replacement')).toThrow()
    expect(() => tools.write(name, 'replacement')).toThrow()
    expect(() => other.commit(name, unrelated.id)).toThrow()
    expect(readFileSync(join(directory, name), 'utf8')).toBe(start + end)
  } finally { f.cleanup() }
})

test('drafts obey byte and count limits without consuming a second slot on commit', () => {
  const f = fixture()
  try {
    const tools = createStudyTools(f.sources, f.directory, true)
    for (const name of ['../a.md', 'output/b.csv', 'C:\\bad.py', 'NUL.md', 'script.exe']) {
      expect(() => tools.stage(name, 'bad')).toThrow()
    }
    const part = '🔬'.repeat(2048)
    for (const text of ['', 'x\0', 'broken\ud800', part + 'x']) {
      expect(() => tools.stage('bad.md', text)).toThrow()
    }
    let full = tools.stage('full.txt', part)
    for (let i = 1; i < 16; i++) full = tools.stage('full.txt', part, full.id)
    expect(full.bytes).toBe(131_072)
    expect(() => tools.stage('full.txt', 'x', full.id)).toThrow(/128 KiB/)
    let many = tools.stage('many.md', '1')
    for (let i = 1; i < 32; i++) many = tools.stage('many.md', '1', many.id)
    expect(many.parts).toBe(32)
    expect(() => tools.stage('many.md', 'x', many.id)).toThrow(/32 parts/)
    for (let i = 0; i < 10; i++) tools.write('direct' + i + '.txt', 'x')
    expect(() => tools.write('overflow.txt', 'x')).toThrow(/12.*limit|limit.*12/i)
    expect(() => tools.stage('overflow.txt', 'x')).toThrow(/12.*limit|limit.*12/i)
    expect(tools.commit('many.md', many.id).sha256).toBe(digest('1'.repeat(32)))
    expect(tools.commit('full.txt', full.id).sha256).toBe(digest(part.repeat(16)))
    expect(readdirSync(f.directory)).toHaveLength(12)
    expect(() => tools.stage('overflow.txt', 'x')).toThrow()
  } finally { f.cleanup() }
})

test('a staged program cannot replace a file or escape a replaced output directory', () => {
  const f = fixture()
  try {
    const tools = createStudyTools(f.sources, f.directory, true)
    const pending = tools.stage('program.py', 'raise SystemExit(1)')
    const existing = join(f.directory, 'program.py')
    writeFileSync(existing, 'unrelated')
    expect(() => tools.commit('program.py', pending.id)).toThrow()
    expect(readFileSync(existing, 'utf8')).toBe('unrelated')
    expect(() => tools.read('output/program.py', 0)).toThrow()
    const next = tools.stage('report.md', 'data')
    const moved = join(f.root, 'moved')
    renameSync(f.directory, moved)
    symlinkSync(moved, f.directory, 'junction')
    expect(() => tools.commit('report.md', next.id)).toThrow()
    expect(readdirSync(moved)).toEqual(['program.py'])
  } finally { f.cleanup() }
})

async function connect(client: Client, f: ReturnType<typeof fixture>, flags: string[] = []) {
  writeFileSync(join(f.root, 'sources.json'), JSON.stringify(f.sources))
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['--no-env-file', join(import.meta.dir, 'studySessionTools.ts'), f.root, ...flags],
    cwd: f.root, env: { HOME: f.root, USERPROFILE: f.root, BUN_CONFIG_AUTO_INSTALL: 'disable', CLOUDSPIRE_SKIP_DOTENV: '1' },
  }))
}

test('real MCP stdio keeps the same four tools and logs hash-bound receipts without output text', async () => {
  const f = fixture()
  const client = new Client({ name: 'offline-readback', version: '1' })
  try {
    await connect(client, f)
    const advertised = await client.listTools()
    expect(advertised.tools.map(t => 'mcp__study__' + t.name).sort()).toEqual([...studyNames].sort())
    const writer = advertised.tools.find(t => t.name === 'write')!
    expect(Object.keys(writer.inputSchema.properties!).sort()).toEqual(['name', 'text'])
    expect(writer.inputSchema.required?.sort()).toEqual(['name', 'text'])
    expect(writer.inputSchema.additionalProperties).toBe(false)
    expect(writer.description).toMatch(/simple filename.*output\/.*128 KiB.*readAs.*next.*null/i)
    expect(writer.description).toContain('No overwriting or execution')
    expect(writer.description).not.toContain('stage:true')
    const text = 'untrusted report text'
    for (const extra of [{ stage: true }, { source: 'review/same.csv', edits: [] }, { commit: 'd'.repeat(24) }]) {
      const denied = await client.callTool({ name: 'write', arguments: { name: 'unintended.md', text, ...extra } })
      expect(denied.isError).toBe(true)
      expect(readdirSync(f.directory)).toEqual([])
    }
    for (const name of ['', 'hidden'.repeat(28) + '.md']) {
      const denied = await client.callTool({ name: 'write', arguments: { name, text } })
      expect(denied.isError).toBe(true)
      const feedback = JSON.stringify(denied.content)
      expect(feedback).toContain('simple filename')
      expect(feedback).not.toContain('hidden')
      expect(feedback).not.toContain(text)
    }
    const early = await client.callTool({ name: 'read', arguments: { name: 'output/result.md' } })
    expect(early.isError).toBe(true)
    const write = await client.callTool({ name: 'write', arguments: { name: 'result.md', text } })
    expect(write.isError).toBe(false)
    const read = await client.callTool({ name: 'read', arguments: { name: 'output/result.md', offset: 0 } })
    expect(read.isError).toBe(false)
    const log = readFileSync(join(f.root, 'tools.jsonl'), 'utf8')
    expect(log).not.toContain(text)
    const calls = log.trim().split('\n').map(row => JSON.parse(row))
    expect(calls.map(call => [call.tool, call.status])).toEqual([['read', 'denied'], ['write', 'ok'], ['read', 'ok']])
    const receipt = calls[2].result
    expect(receipt).toMatchObject({ kind: 'output', sha256: digest(text), offset: 0, length: text.length, next: null })
    const expected = JSON.stringify({ ...receipt, outputText: text })
    expect(calls[2].digest).toBe(digest(expected))
    expect(read.content).toEqual([{ type: 'text', text: expected }])
  } finally {
    try { await client.close() } finally { f.cleanup() }
  }
})

test('paged previous results remain contextual and never expose their text to the evaluation log', async () => {
  const f = fixture()
  const client = new Client({ name: 'prior-receipts', version: '1' })
  try {
    const text = 'x'.repeat(11999) + '🧪unverified observation'
    const name = 'review/external-run.txt'
    f.sources.push({ name, text, bytes: Buffer.byteLength(text), sha256: digest(text) })
    await connect(client, f)
    const read = async (offset: number) => {
      const result = await client.callTool({ name: 'read', arguments: { name, offset } })
      const [block] = result.content as { type: string, text: string }[]
      if (result.isError || block?.type !== 'text') throw Error('Expected a prior result page')
      return JSON.parse(block.text)
    }
    const first = await read(0)
    expect(first).toMatchObject({ kind: 'context', next: 11999 })
    const last = await read(first.next)
    expect(last.next).toBeNull()
    expect(first.contextText + last.contextText).toBe(text)
    const log = readFileSync(join(f.root, 'tools.jsonl'), 'utf8')
    expect(log).not.toMatch(/xxxxx|unverified observation|contextText/)
    expect(log.trim().split('\n').map(line => JSON.parse(line).digest)).toEqual(
      [first, last].map(page => digest(JSON.stringify(page))))
  } finally {
    try { await client.close() } finally { f.cleanup() }
  }
})

test('summarize logs one-based column positions and direction without changing model-visible statistics', async () => {
  const f = fixture()
  const client = new Client({ name: 'offline-column-receipts', version: '1' })
  try {
    const add = (name: string, text: string) => {
      const source = { name, text, bytes: Buffer.byteLength(text), sha256: digest(text) }
      f.sources.push(source)
      return { name, sha256: source.sha256 }
    }
    const file = add('input/pairs.tsv', '\uFEFFkey\t Secret-B \t Secret-A \r\nprivate-row\t5\t2\r\nother\t8\t5\r\nthird\tNA\t90\r\n')
    const single = add('input/single.csv', 'key, Secret-C \nprivate-row,7')
    const duplicate = add('input/duplicate.csv', 'Secret-A, Secret-A ,Secret-B\n1,2,3')
    await connect(client, f)
    const summarize = (name: string, column: string, compare?: string) =>
      client.callTool({ name: 'summarize', arguments: { name, column, compare } })
    const forward = await summarize(file.name, '  Secret-A ', 'Secret-B')
    const reverse = await summarize(file.name, 'Secret-B', ' Secret-A ')
    const plain = await summarize(single.name, 'Secret-C')
    const stats = { rows: 3, valid: 2, missing: 1, minimum: 2, maximum: 5, sum: 7, mean: 3.5 }
    const errors = { biasCompareMinusColumn: 3, mae: 3, rmse: 3 }
    const expected = JSON.stringify({ ...file, column: 'Secret-A', ...stats, paired: { compare: 'Secret-B', ...errors } })
    expect(forward.content).toEqual([{ type: 'text', text: expected }])
    expect([forward, reverse, plain].every(row => row.isError === false)).toBe(true)
    for (const result of [
      await summarize(file.name, 'Not-Present'), await summarize(file.name, 'Secret-A', 'Secret-A'),
      await summarize(duplicate.name, 'Secret-A', 'Secret-B'), await summarize(file.name, 'Secret-A', 'Not-Present'),
    ]) expect(result.isError).toBe(true)

    const log = readFileSync(join(f.root, 'tools.jsonl'), 'utf8')
    const receipts = log.trim().split('\n').map(row => JSON.parse(row))
    expect(receipts[0]).toEqual({ tool: 'summarize', status: 'ok', digest: digest(expected),
      result: { ...file, columnIndex: 3, compareIndex: 2, ...stats, paired: errors } })
    expect(receipts[1].result).toEqual({ ...file, columnIndex: 2, compareIndex: 3, ...stats,
      minimum: 5, maximum: 8, sum: 13, mean: 6.5, paired: { ...errors, biasCompareMinusColumn: -3 } })
    expect(receipts[2].result).toEqual({ ...single, columnIndex: 2, rows: 1, valid: 1, missing: 0,
      minimum: 7, maximum: 7, sum: 7, mean: 7 })
    expect(receipts).toHaveLength(7)
    for (const row of receipts.slice(3)) {
      expect(row.status).toBe('denied')
      expect(row).not.toHaveProperty('result')
    }
    for (const value of ['Secret-', 'Not-Present', 'private-row']) expect(log).not.toContain(value)
  } finally {
    try { await client.close() } finally { f.cleanup() }
  }
})

test('review drafts require a continuous full read of the named immutable context in this session', () => {
  const f = fixture()
  try {
    const text = '甲'.repeat(11999) + '🔬' + 'b'.repeat(12000) + 'old ending'
    const source = { name: 'review/script.py', text, sha256: digest(text), bytes: Buffer.byteLength(text) }
    const sources = [...f.sources, source, { ...source, name: 'review/twin.py' }]
    const tools = createStudyTools(sources, f.directory, true)
    const name = 'script.py'
    const edits = [{ old_string: 'old ending', new_string: 'changed' }]
    const stage = () => tools.revise(name, source.name, edits)
    const rejected = () => expect(stage).toThrow(/read.*review\//i)
    rejected()
    tools.read(source.name, 12001)
    rejected()
    const first = tools.read(source.name, 0)
    expect(first.next).toBe(11999)
    expect(first).not.toHaveProperty('canRevise')
    tools.read(source.name, 24001)
    rejected()
    tools.read(source.name, 0)
    tools.read(source.name, 1)
    tools.read(source.name, first.next!)
    tools.read(source.name, 23999)
    rejected()
    tools.read(source.name, 0)
    const middle = tools.read(source.name, first.next!)
    expect(middle.next).toBe(23999)
    rejected()
    expect(tools.read(source.name, middle.next!)).toMatchObject({ next: null, kind: 'context', canRevise: true })
    expect(createStudyTools(sources, f.directory, true).read(source.name, middle.next!)).not.toHaveProperty('canRevise')
    expect(() => tools.revise(name, 'review/twin.py', edits)).toThrow()
    expect(() => createStudyTools(sources, f.directory, true).revise(name, source.name, edits)).toThrow()
    expect(() => tools.revise('../script.py', source.name, edits)).toThrow()
    expect(() => tools.revise(name, source.name, [{ old_string: '甲', new_string: 'ambiguous' }])).toThrow()
    const draft = stage()
    const updated = text.replace('old ending', 'changed')
    expect(draft).toEqual({ kind: 'draft', id: expect.stringMatching(/^[a-f0-9]{24}$/),
      saved: false, parts: 1, bytes: Buffer.byteLength(updated) })
    expect(readdirSync(f.directory)).toEqual([])
    expect(() => tools.write(name, 'collision')).toThrow()
    expect(() => tools.read('output/' + name, 0)).toThrow()
    expect(stage).toThrow()
    for (let i = 0; i < 11; i++) tools.write('copy' + i + '.txt', 'x')
    expect(() => tools.revise('extra.py', source.name, edits)).toThrow(/12 files/i)
    const saved = tools.commit(name, draft.id)
    expect(saved).toMatchObject({ sha256: digest(updated), executed: false })
    expect(readFileSync(join(f.directory, name), 'utf8')).toBe(updated)
    expect(source.text).toBe(text)
  } finally { f.cleanup() }
})

test('review drafts fail closed on changed or ambiguous snapshots and cannot use inputs or outputs', () => {
  const f = fixture()
  try {
    const source = { ...f.sources[1]! }
    const edits = [{ old_string: 'a,b', new_string: 'x,y' }]
    const name = 'new.csv'
    const tools = createStudyTools([f.sources[0]!, source], f.directory, true)
    const output = tools.write('same.csv', source.text)
    for (const origin of [f.sources[0]!.name, output.readAs]) {
      tools.read(origin, 0)
      expect(() => tools.revise(name, origin, edits)).toThrow()
    }
    for (const group of [[source, { ...source }], [{ ...source, sha256: digest('not this') }],
      [{ ...source, bytes: 1 }], [{ ...source, name: 'review/../private.csv' }]]) {
      const invalid = createStudyTools(group, f.directory, true)
      invalid.read(group[0]!.name, 0)
      expect(() => invalid.revise(name, group[0]!.name, edits)).toThrow()
    }
    f.tools.read(source.name, 0)
    expect(() => f.tools.revise(name, source.name, edits)).toThrow()
    tools.read(source.name, 0)
    source.text = source.text.replace('1,1', '1,8')
    expect(() => tools.revise(name, source.name, edits)).toThrow()
    source.sha256 = digest(source.text)
    tools.read(source.name, 0)
    expect(() => tools.revise(name, source.name, edits)).toThrow()
    expect(readdirSync(f.directory)).toEqual(['same.csv'])
  } finally { f.cleanup() }
})

test('MCP review drafts accept only isolated replacements, keep them private and require commit before readback', async () => {
  const f = fixture()
  const client = new Client({ name: 'offline-revisions', version: '1' })
  try {
    const source = 'review/notes.py', name = 'revised.py'
    const text = '# private original\nraise SystemExit(1)\n'
    const edits = [{ old_string: 'private original', new_string: 'private revision' }]
    const revised = text.replace('private original', 'private revision')
    f.sources.push({ name: source, text, bytes: Buffer.byteLength(text), sha256: digest(text) })
    await connect(client, f, ['--drafts'])
    const writer = (await client.listTools()).tools.find(t => t.name === 'write')!
    expect(Object.keys(writer.inputSchema.properties!).sort()).toEqual(['after', 'commit', 'edits', 'name', 'source', 'stage', 'text'])
    expect(writer.inputSchema.required).toEqual(['name'])
    expect(writer.description).toMatch(/review\/.*old_string.*new_string/i)
    const write = (args: object) => client.callTool({ name: 'write', arguments: { name, ...args } })
    const request = { stage: true, source, edits }
    expect((await write(request)).isError).toBe(true)
    const read = (name: string) => client.callTool({ name: 'read', arguments: { name } })
    expect((await read(source)).isError).toBe(false)
    for (const args of [
      { ...request, text: 'extra content' }, { ...request, after: 'a'.repeat(24) },
      { ...request, commit: 'b'.repeat(24) }, { source, edits }, { stage: true, edits }, { stage: true, source },
      { ...request, edits: [] }, { ...request, edits: [{ ...edits[0], extra: 'private' }] },
      { ...request, edits: [{ old_string: 'not in source', new_string: 'unexpected' }] },
    ]) expect((await write(args)).isError).toBe(true)
    const parse = async (result: Awaited<ReturnType<typeof write>>) => {
      expect(result.isError).toBe(false)
      return JSON.parse((result.content as { text: string }[])[0]!.text)
    }
    const draft = await parse(await write(request))
    expect(draft).toMatchObject({ kind: 'draft', saved: false, bytes: Buffer.byteLength(revised) })
    expect((await read('output/' + name)).isError).toBe(true)
    expect(readdirSync(f.directory)).toEqual([])
    const saved = await parse(await write({ commit: draft.id }))
    expect(saved).toMatchObject({ kind: 'output', executed: false, sha256: digest(revised) })
    const page = await parse(await read(saved.readAs))
    expect(page).toMatchObject({ outputText: revised, next: null, executed: false, sha256: digest(revised) })
    expect(page).not.toHaveProperty('text')
    const log = readFileSync(join(f.root, 'tools.jsonl'), 'utf8')
    for (const hidden of [draft.id, 'private original', 'private revision', 'not in source', 'extra content', 'old_string', 'new_string']) {
      expect(log).not.toContain(hidden)
    }
    const rows = log.trim().split('\n').map(line => JSON.parse(line))
    expect(rows.filter(row => row.tool === 'write' && row.status === 'ok').map(row => row.result)).toEqual([
      { kind: 'draft', parts: 1, bytes: draft.bytes, saved: false }, saved,
    ])
  } finally {
    try { await client.close() } finally { f.cleanup() }
  }
})

test('MCP draft mode rejects mixed writes and logs neither draft content nor chain tokens', async () => {
  const f = fixture()
  const client = new Client({ name: 'offline-drafts', version: '1' })
  try {
    f.sources = f.sources.filter(item => item.name.startsWith('input/'))
    await connect(client, f, ['--drafts'])
    const advertised = await client.listTools()
    expect(advertised.tools.map(t => 'mcp__study__' + t.name).sort()).toEqual([...studyNames].sort())
    const writer = advertised.tools.find(t => t.name === 'write')!
    expect(Object.keys(writer.inputSchema.properties!).sort()).toEqual(['after', 'commit', 'name', 'stage', 'text'])
    expect(writer.inputSchema.required).toEqual(['name'])
    expect(writer.description).toMatch(/simple filename.*output\/.*readAs.*stage:true/i)
    expect(writer.description).not.toContain('review/')
    const name = 'result.md', a = 'private beginning\n', b = 'private ending'
    const write = (args: object) => client.callTool({ name: 'write', arguments: { name, ...args } })
    expect((await write({ text: a, source: 'review/same.csv', edits: [] })).isError).toBe(true)
    expect(readdirSync(f.directory)).toEqual([])
    async function success(args: object) {
      const response = await write(args)
      expect(response.isError).toBe(false)
      const [block] = response.content as { type: string, text: string }[]
      expect(block?.type).toBe('text')
      return JSON.parse(block!.text)
    }
    const first = await success({ stage: true, text: a })
    expect(first).toMatchObject({ kind: 'draft', saved: false, parts: 1, id: expect.stringMatching(/^[a-f0-9]{24}$/) })
    const denied = await write({ name: 'output/hidden.py', stage: true, text: b, after: first.id })
    expect(denied.isError).toBe(true)
    expect(denied.content).toEqual([{ type: 'text', text: expect.stringMatching(/simple filename.*output\//i) }])
    for (const value of ['hidden.py', first.id, b]) expect(JSON.stringify(denied)).not.toContain(value)
    for (const args of [
      { text: b }, { text: b, after: first.id }, { stage: true, text: b },
      { stage: true, text: b, after: first.id, commit: first.id }, { commit: first.id, text: b },
      { commit: first.id, after: first.id }, { commit: first.id, stage: true },
      { name: 'other.md', text: b, after: first.id }, { name: 'other.md', commit: first.id },
      { stage: true }, {},
    ]) expect((await write(args)).isError).toBe(true)
    const second = await success({ stage: true, after: first.id, text: b })
    expect(second).toMatchObject({ kind: 'draft', saved: false, parts: 2 })
    expect((await write({ commit: first.id })).isError).toBe(true)
    expect(readdirSync(f.directory)).toEqual([])
    const committed = await success({ commit: second.id })
    expect(committed).toMatchObject({ kind: 'output', name, sha256: digest(a + b), executed: false })
    expect(await success({ name: 'direct.md', text: b })).toMatchObject({ kind: 'output', sha256: digest(b) })
    const read = await client.callTool({ name: 'read', arguments: { name: committed.readAs } })
    expect(read.isError).toBe(false)
    const log = readFileSync(join(f.root, 'tools.jsonl'), 'utf8')
    for (const privateValue of [first.id, second.id, a.trim(), b, 'hidden.py']) expect(log).not.toContain(privateValue)
    const receipts = log.trim().split('\n').map(row => JSON.parse(row))
    const writes = receipts.filter(row => row.tool === 'write' && row.status === 'ok')
    expect(writes.map(row => row.result)).toEqual([
      { kind: 'draft', parts: 1, bytes: first.bytes, saved: false },
      { kind: 'draft', parts: 2, bytes: second.bytes, saved: false },
      committed, expect.objectContaining({ name: 'direct.md', executed: false }),
    ])
    expect(writes[2].digest).toBe(digest(JSON.stringify(committed)))
    expect(readFileSync(join(f.directory, name), 'utf8')).toBe(a + b)
  } finally {
    try { await client.close() } finally { f.cleanup() }
  }
})
