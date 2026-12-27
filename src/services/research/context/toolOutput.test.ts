import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLargeToolResultMessage, generatePreview, PREVIEW_SIZE_BYTES } from '../../../utils/toolResultStorage.js'
import { createResearchRun } from '../run.js'
import { createToolOutputReader } from './toolOutput.js'

const scopeId = 'scope-a'
const id = 'toolu_event'
const signal = new AbortController().signal
let root: string
let directory: string
let file: string
let visible: boolean

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'research-output-')))
  directory = join(root, 'session', 'tool-results')
  await mkdir(directory, { recursive: true })
  file = join(directory, id + '.txt')
  visible = true
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function reader(overrides: Partial<Parameters<typeof createToolOutputReader>[0]> = {}) {
  return createToolOutputReader({
    scopeId,
    directory,
    visible: source => source === id && visible,
    ...overrides,
  })
}

function run(output: ReturnType<typeof reader>) {
  return createResearchRun({
    scopeId, signal,
    selection: { version: 1, memory: 'billion-context' },
    sources: { 'tool-result': output },
  })
}

describe('external tool results', () => {
  test('pages UTF-8 without normalizing CRLF, BOM, combining marks or split code points', async () => {
    const text = '\uFEFF' + 'x'.repeat(4092) + '🌍中\r\n' + 'e\u0301💡abc 日志\r\n'.repeat(1400)
    await writeFile(file, text)
    const notice = buildLargeToolResultMessage({
      filepath: 'ignored/report.txt', originalSize: text.length, isJson: false, ...generatePreview(text, PREVIEW_SIZE_BYTES),
    })
    const output = reader({ notice: () => notice })
    const restored = run(reader({ notice: () => notice }))
    let offset: number | null = 0
    let revision: string | undefined
    let combined = ''
    while (offset !== null) {
      const page = await output.page(id, offset, signal, revision)
      if (page.status !== 'ok') throw new Error(page.status)
      revision ??= page.ref.revision
      expect(page.ref).toMatchObject({ scopeId, kind: 'tool-result', sourceId: id, revision })
      expect(page.bytes).toBe(Buffer.byteLength(page.quote))
      expect(page.bytes).toBeLessThanOrEqual(4096)
      expect(page.totalBytes).toBe(Buffer.byteLength(text))
      expect(page.truncated).toBe(false)
      expect(page.quote.isWellFormed()).toBe(true)
      expect(await restored.resolve('memory', page.ref)).toEqual({
        status: 'verified', ref: page.ref, quote: page.quote,
      })
      combined += page.quote
      offset = page.nextByteOffset
      if (offset !== null) expect(offset).toBe(Buffer.byteLength(combined))
    }
    expect(combined).toBe(text)
    expect(await output.page(id, 4096, signal)).toEqual({ status: 'unavailable' })
  })

  test('binds each page to all original UTF-8 bytes, including bytes outside the page', async () => {
    const start = '\uFEFF' + 'x'.repeat(4093)
    const original = start + 'inside\r\n'.repeat(90_000) + 'last 🌍'
    await writeFile(file, original)
    const output = reader()
    const first = await output.page(id, 0, signal)
    if (first.status !== 'ok') throw Error(first.status)
    expect(first.quote).toBe(start)
    const digest = createHash('sha256').update(original).digest('hex')
    expect(first.ref.revision.startsWith('utf8.' + digest + '.')).toBe(true)
    const last = await reader().page(id, Buffer.byteLength(original) - 9, signal, first.ref.revision)
    if (last.status !== 'ok') throw Error(last.status)
    expect(last.quote).toBe('last 🌍')
    await writeFile(file, original.replace('inside', 'edited'))
    expect(await output.page(id, 0, signal, first.ref.revision)).toEqual({ status: 'stale' })
    const updated = await output.page(id, 0, signal)
    if (updated.status !== 'ok') throw Error(updated.status)
    expect(updated.pageDigest).toBe(first.pageDigest)
    expect(updated.ref.revision.split('.')[1]).not.toBe(digest)
  })

  test('reopens 100 independent excerpts after restart without accepting another scope', async () => {
    const raw = Array.from({ length: 100 }, (_, i) => String(i).padEnd(4096, '.'))
    await writeFile(file, raw.join(''))
    const output = reader()
    const verifier = run(reader())
    for (const [i, quote] of raw.entries()) {
      const page = await output.page(id, i * 4096, signal)
      if (page.status !== 'ok') throw new Error(page.status)
      expect(await verifier.resolve('memory', page.ref)).toEqual({ status: 'verified', ref: page.ref, quote })
      expect(await verifier.resolve('memory', { ...page.ref, scopeId: 'other' })).toEqual({ status: 'unavailable' })
    }
  }, 20_000)

  test('rejects a redirected project and snapshots the directory from its trusted host', async () => {
    const project = join(root, 'projects', 'a')
    const other = join(root, 'projects', 'b')
    const owned = join(project, 'session', 'tool-results')
    const privateDir = join(other, 'session', 'tool-results')
    await mkdir(owned, { recursive: true })
    await mkdir(privateDir, { recursive: true })
    await writeFile(join(owned, id + '.txt'), 'owned')
    await writeFile(join(privateDir, id + '.txt'), 'different project')
    const config = { directory: owned, scopeId, visible: () => true }
    const output = createToolOutputReader(config)
    config.directory = privateDir
    expect(await output.page(id, 0, signal)).toMatchObject({ status: 'ok', quote: 'owned' })
    await rename(project, join(root, 'original'))
    await symlink(other, project, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
  })

  test('does not orphan a whitespace-only final line after an exactly full page', async () => {
    const text = 'a'.repeat(4092) + '💡\r\n'
    await writeFile(file, text)
    const output = reader()
    const first = await output.page(id, 0, signal)
    if (first.status !== 'ok' || first.nextByteOffset === null) throw new Error('missing page')
    const last = await output.page(id, first.nextByteOffset, signal, first.ref.revision)
    if (last.status !== 'ok') throw new Error(last.status)
    expect(first.quote + last.quote).toBe(text)
    expect(last.nextByteOffset).toBeNull()
  })

  test('reports the actual shell storage cap without claiming a complete original', async () => {
    const path = join(directory, 'b01234567.txt')
    const cap = 64 * 1024 * 1024
    const original = cap * 2
    await writeFile(path, 'probe'.repeat(1000))
    await truncate(path, cap)
    {
      await using handle = await open(path, 'r+')
      const tail = Buffer.from('x'.repeat(4094) + '🌍').subarray(0, 4096)
      await handle.write(tail, 0, tail.length, cap - 4096)
    }
    const output = reader({
      shellResult: () => ({
        name: 'PowerShell',
        result: {
          stdout: 'probe', stderr: '', interrupted: false,
          persistedOutputPath: path, persistedOutputSize: original,
        },
      }),
    })
    expect(await output.page(id, 0, signal)).toMatchObject({
      status: 'ok', totalBytes: cap, truncated: true, nextByteOffset: 4096,
    })
    const last = await output.page(id, cap - 4096, signal)
    expect(last.status).toBe('ok')
    if (last.status === 'ok') {
      expect(last.quote).toBe('x'.repeat(4094))
      expect(last.nextByteOffset).toBeNull()
      expect(last.truncated).toBe(true)
    }
    expect(await output.page(id, cap, signal)).toEqual({ status: 'unavailable' })
  })

  test('retains exact JSON serialization, distinguishes missing, replaced and ambiguous files', async () => {
    const json = join(directory, id + '.json')
    const output = reader()
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
    const encoded = JSON.stringify([{ type: 'text', text: 'hello 🎓\r\n中文' }], null, 2)
    await writeFile(json, encoded)
    const first = await output.page(id, 0, signal)
    if (first.status !== 'ok') throw new Error(first.status)
    expect(first.quote).toBe(encoded)
    await writeFile(file, 'ambiguous')
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
    await unlink(file)
    await rename(json, join(root, 'old.json'))
    await writeFile(json, encoded.replace('hello', 'other'))
    expect(await output.page(id, 0, signal, first.ref.revision)).toEqual({ status: 'stale' })
    expect(await run(reader()).resolve('memory', first.ref)).toEqual({ status: 'stale' })
    await unlink(json)
    expect(await run(output).resolve('memory', first.ref)).toEqual({ status: 'unavailable' })
  })

  test('does not use references as paths or bypass scope, visibility, expiry and cancellation', async () => {
    await writeFile(file, 'important exact value')
    const output = reader()
    const first = await output.page(id, 0, signal)
    if (first.status !== 'ok') throw new Error(first.status)
    const { ref } = first
    const unbound = reader({ visible: () => true })
    for (const unsafe of ['..', '../x', 'C:escape', 'a/b', 'a\\b', 'NUL', 'aux.foo', '/tmp/a', 'CON', 'a.']) {
      expect(await unbound.page(unsafe, 0, signal)).toEqual({ status: 'unavailable' })
    }
    for (const bad of [-1, 0.2, Number.MAX_SAFE_INTEGER + 1, 999, NaN]) {
      expect(await output.page(id, bad, signal)).toEqual({ status: 'unavailable' })
    }
    for (const invalid of [
      { ...ref, scopeId: 'other' }, { ...ref, sourceId: 'other' }, { ...ref, kind: 'session' },
      { ...ref, unitId: 'offset.0.extra' }, { ...ref, unitId: 'path.abc' },
    ]) {
      expect(await run(output).resolve('memory', invalid)).toEqual({ status: 'unavailable' })
    }
    expect(await reader({ retained: () => false }).page(id, 0, signal)).toEqual({ status: 'unavailable' })
    expect(await output.page(id, 0, AbortSignal.abort())).toEqual({ status: 'cancelled' })
    const ctrl = new AbortController()
    const pending = output.page(id, 0, ctrl.signal)
    ctrl.abort()
    expect(await pending).toEqual({ status: 'cancelled' })
    const late = output.page(id, 0, signal)
    visible = false
    expect(await late).toEqual({ status: 'unavailable' })
    expect(await run(output).resolve('memory', ref)).toEqual({ status: 'unavailable' })
  })

  test('the owning exchange is part of the revision even if the call ID is reused', async () => {
    await writeFile(file, 'same bytes')
    let owner: string | undefined = 'group-a'
    const output = reader({ identity: () => owner })
    const page = await output.page(id, 0, signal)
    if (page.status !== 'ok') throw new Error(page.status)
    owner = 'group-b'
    expect(await run(output).resolve('memory', page.ref)).toEqual({ status: 'stale' })
    owner = undefined
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
  })

  test('deduplicates page fingerprints without merging call IDs or changing source bytes', async () => {
    const text = 'repeated build log 🌍\n'.repeat(300)
    await writeFile(file, text)
    await writeFile(join(directory, 'call2.txt'), text)
    const output = reader({ visible: () => true })
    const a = await output.page(id, 0, signal)
    const b = await output.page('call2', 0, signal)
    if (a.status !== 'ok' || b.status !== 'ok') throw new Error('missing page')
    expect(a.pageDigest).toBe(b.pageDigest)
    expect(a.ref.digest).not.toBe(b.ref.digest)
    expect(b.duplicate).toBe(true)
    expect(b.preview.length).toBeLessThan(b.quote.length)
    expect(b.preview.isWellFormed()).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(text)
  })

  test('fails closed on malformed UTF-8, non-evidence and unauthorized links', async () => {
    for (const invalid of [Buffer.from([0xf0, 0xf8]), Buffer.from(''), Buffer.from('   ')]) {
      await writeFile(file, invalid)
      expect(await reader().page(id, 0, signal)).toEqual({ status: 'unavailable' })
    }
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'private file')
    await unlink(file)
    await link(outside, file)
    expect(await reader().page(id, 0, signal)).toEqual({ status: 'unavailable' })
    await unlink(file)
    await writeFile(file, 'normal')
    const alias = join(root, 'aliased')
    await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await reader({ directory: alias }).page(id, 0, signal)).toEqual({ status: 'unavailable' })
  })

  test('accepts only a paired host shell result and a verified task hard link', async () => {
    const taskDirectory = join(root, 'tmp', 'session', 'tasks')
    await mkdir(taskDirectory, { recursive: true })
    const taskPath = join(taskDirectory, 'b01234567.output')
    const persisted = join(directory, 'b01234567.txt')
    const text = 'output line one\nline two\n'
    await writeFile(taskPath, text)
    await link(taskPath, persisted)
    const metadata = {
      stdout: text, stderr: '', interrupted: false,
      persistedOutputPath: persisted, persistedOutputSize: Buffer.byteLength(text),
    }
    const shell = { name: 'Bash', result: metadata }
    const output = reader({ taskDirectory, shellResult: () => shell })
    expect(await output.page(id, 0, signal)).toMatchObject({ status: 'ok', quote: text, truncated: false })
    expect(await reader({ shellResult: () => shell }).page(id, 0, signal)).toEqual({ status: 'unavailable' })
    shell.name = 'WebFetch'
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
    shell.name = 'PowerShell'
    metadata.persistedOutputPath = join(root, 'b01234567.txt')
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
    metadata.persistedOutputPath = persisted
    metadata.persistedOutputSize++
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
    metadata.persistedOutputSize--
    await unlink(taskPath)
    expect(await output.page(id, 0, signal)).toMatchObject({ status: 'ok', quote: text })
    await link(persisted, join(root, 'unexpected.txt'))
    expect(await output.page(id, 0, signal)).toEqual({ status: 'unavailable' })
  })
})
