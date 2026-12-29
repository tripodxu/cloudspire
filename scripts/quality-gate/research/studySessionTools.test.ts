import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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
    for (const input of sources) {
      expect(tools.read(input.name, 0)).toMatchObject({ kind: 'input', text: input.text, name: input.name })
    }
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
    expect(() => tools.write('extra.md', 'x')).toThrow()
  } finally { f.cleanup() }
})

test('real MCP stdio keeps the same four tools and logs hash-bound receipts without output text', async () => {
  const f = fixture()
  const client = new Client({ name: 'offline-readback', version: '1' })
  try {
    writeFileSync(join(f.root, 'sources.json'), JSON.stringify(f.sources))
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ['--no-env-file', join(import.meta.dir, 'studySessionTools.ts'), f.root],
      cwd: f.root, env: { HOME: f.root, USERPROFILE: f.root, BUN_CONFIG_AUTO_INSTALL: 'disable', CLOUDSPIRE_SKIP_DOTENV: '1' },
    }))
    const advertised = await client.listTools()
    expect(advertised.tools.map(t => 'mcp__study__' + t.name).sort()).toEqual([...studyNames].sort())
    const text = 'untrusted report text'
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
