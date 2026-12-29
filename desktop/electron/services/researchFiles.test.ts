import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElectronHost } from '../../src/lib/desktopHost/electronHost'
import { ELECTRON_IPC_CHANNELS } from '../ipc/channels'
import * as header from './researchDataset'
import { createResearchFiles } from './researchFiles'

describe('local research file bridge', () => {
  let directory: string
  let local: boolean
  const files = createResearchFiles(() => local)
  const pdf = Buffer.from('%PDF-1.7\n%中文\n%%EOF')
  const save = async (name: string, body: string | Buffer) => {
    const file = path.join(directory, name)
    await fs.writeFile(file, body)
    return file
  }

  beforeEach(async () => {
    local = true
    directory = await fs.mkdtemp(path.join(await fs.realpath(tmpdir()), '研究 文件-'))
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(directory, { recursive: true, force: true })
  })

  it('inspects a regular local dataset without exposing its bytes, path or name', async () => {
    const privateText = 'local unpublished measurements'
    const file = await save('private dataset.NC4', privateText)
    await fs.truncate(file, 32_768)
    const open = vi.spyOn(fs, 'open')
    const inspect = vi.spyOn(header, 'inspectResearchDatasetHeader')
    await expect(files.readResearchFile(file)).resolves.toBeNull()
    const summary = await files.inspectResearchDataset(file)
    expect(summary).toMatchObject({ format: 'unknown', status: 'unsupported', dimensions: [], variables: [] })
    expect(open).toHaveBeenCalledTimes(1)
    expect(inspect).toHaveBeenCalledTimes(1)
    const [handle, size] = inspect.mock.calls[0]!
    expect(size).toBe(32_768)
    expect(handle.fd).toBe(-1)
    for (const value of [directory, path.basename(file), privateText, Buffer.from(privateText).toString('base64')]) {
      expect(JSON.stringify(summary)).not.toContain(value)
    }
  })

  it('round-trips a real classic header through the host and file service without returning field values', async () => {
    // Minimal CDF-1 file with one length-two coordinate, no attributes.
    const bytes = Buffer.alloc(88)
    const words = [0x43444601, 0, 10, 1, 3, 0x6c617400, 2, 0, 0, 11, 1, 3, 0x6c617400, 1, 0, 0, 0, 5, 8, 80]
    words.forEach((word, i) => bytes.writeUInt32BE(word, i * 4))
    bytes.writeFloatBE(23.25, 80)
    bytes.writeFloatBE(24.75, 84)
    const file = await save('grid.nc', bytes)
    const invoke = vi.fn().mockImplementation((channel, payload) => {
      if (channel !== ELECTRON_IPC_CHANNELS.filesInspectResearchDataset) throw new Error('Unexpected channel')
      return files.inspectResearchDataset(payload)
    })
    const host = createElectronHost({ invoke, subscribe: vi.fn() })
    const result = await host.files.inspectResearchDataset(file)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      format: 'CDF-1', status: 'partial', dimensions: [{ name: 'lat', size: 2, unlimited: false }],
      variables: [{ name: 'lat', type: 'float', dimensions: ['lat'] }], time: { source: 'unknown', reason: 'absent' },
    })
  })

  it('rejects unsupported, missing, empty, linked and non-file inputs without a local error message', async () => {
    const folder = path.join(directory, 'folder.nc')
    const alias = path.join(directory, 'alias')
    await fs.mkdir(folder)
    await fs.symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const nested = await save('folder.nc/inside.grb', 'data')
    await save('folder.nc/independent.nc', 'private')
    const hard = path.join(directory, 'link.nc')
    await fs.link(nested, hard)
    const candidates = [null, {}, [hard], '../secret.nc', folder, path.join(alias, 'independent.nc'), hard,
      path.join(directory, 'missing.nc'), await save('empty.nc', ''), await save('paper.pdf', pdf),
      await save('data.csv', 'a,b\n1,2'), await save('data.nc.gz', 'text')]
    const open = vi.spyOn(fs, 'open')
    for (const input of candidates) {
      await expect(files.inspectResearchDataset(input)).rejects.toEqual(new Error('Research dataset unavailable'))
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('checks the open dataset identity and shares the profile-switch queue with paper reads', async () => {
    const file = await save('local.nc', 'private data')
    const paper = await save('paper.pdf', pdf)
    const nativeOpen = fs.open
    const open = vi.spyOn(fs, 'open')
    const inspect = vi.spyOn(header, 'inspectResearchDatasetHeader')
    local = false
    await expect(files.inspectResearchDataset(file)).rejects.toEqual(new Error('Research dataset unavailable'))
    expect(open).not.toHaveBeenCalled()
    local = true
    open.mockImplementationOnce(async (...args) => {
      const source = await nativeOpen(...args)
      await fs.appendFile(file, '!')
      return source
    })
    await expect(files.inspectResearchDataset(file)).rejects.toEqual(new Error('Research dataset unavailable'))
    open.mockImplementationOnce(async (...args) => {
      const source = await nativeOpen(...args)
      local = false
      return source
    })
    await Promise.all([
      expect(files.inspectResearchDataset(file)).rejects.toEqual(new Error('Research dataset unavailable')),
      expect(files.readResearchFile(paper)).resolves.toBeNull(),
    ])
    expect(open).toHaveBeenCalledTimes(2)
    expect(inspect).not.toHaveBeenCalled()
    local = true
    inspect.mockImplementationOnce(async () => {
      local = false
      return { format: 'unknown', status: 'unsupported', variables: [], dimensions: [], time: { source: 'unknown' } }
    })
    await expect(files.inspectResearchDataset(file)).rejects.toEqual(new Error('Research dataset unavailable'))
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('drops metadata after a file replacement or parser error and closes both handles', async () => {
    const file = await save('dataset.nc', 'source')
    const parse = vi.spyOn(header, 'inspectResearchDatasetHeader').mockImplementationOnce(async () => {
      await fs.rename(file, path.join(directory, 'moved.nc'))
      await fs.writeFile(file, 'second')
      return { format: 'CDF-1', status: 'ok', variables: [], dimensions: [], time: { source: 'unknown' } }
    }).mockRejectedValueOnce(new Error('I/O failure at ' + file))
    for (let i = 0; i < 2; i++) {
      await expect(files.inspectResearchDataset(file)).rejects.toEqual(new Error('Research dataset unavailable'))
    }
    expect(parse).toHaveBeenCalledTimes(2)
    expect(await fs.readFile(file, 'utf8')).toBe('second')
    expect(parse.mock.calls.map(([handle]) => handle.fd)).toEqual([-1, -1])
  })

  it('reads only the requested file, without a data URL, encoding loss or format conversion', async () => {
    for (const [name, body] of [
      ['郑州 强降雨.PDF', pdf],
      ['a 原始.csv', Buffer.from('\ufeff时间,降水量\r\n12,30.7\r\n')],
      ['table.tsv', Buffer.from('a\tb\n1\t2')],
    ] as const) {
      const file = await save(name, body)
      await expect(files.readResearchFile(file)).resolves.toEqual({ name, data: body.toString('base64') })
      if (process.platform === 'win32') {
        await expect(files.readResearchFile(file.replaceAll('\\', '/'))).resolves.toEqual({ name, data: body.toString('base64') })
      }
    }
  })

  it('does not read a missing path, directory, unsupported extension or disguised binary', async () => {
    const dir = path.join(directory, 'folder.pdf')
    await fs.mkdir(dir)
    const invalid = [
      'relative.csv', path.join(directory, 'missing.pdf'), dir,
      await save('empty.pdf', ''), await save('notes.pdf', 'Hello, world'),
      await save('not-pdf.pdf', Buffer.from([0xa5, 80, 68, 70, 45, 49, 46, 55])),
      await save('not-a-table.csv', 'unstructured notes'), await save('nodule.csv', 'x,y\n1,\u0000'),
      await save('bad.tsv', Buffer.from([0x61, 0x09, 0x80])),
      await save('invalid.txt', 'a,b\nc,d'), await save('pdf.exe', pdf),
    ]
    for (const file of invalid) await expect(files.readResearchFile(file)).resolves.toBeNull()
  })

  it('applies the byte limits before opening a table or a PDF', async () => {
    const large = await save('large.pdf', pdf)
    await fs.truncate(large, 32 * 1024 * 1024 + 1)
    const table = await save('long.csv', 'a,b\n' + '三'.repeat(4096))
    const open = vi.spyOn(fs, 'open')
    await expect(files.readResearchFile(large)).resolves.toBeNull()
    await expect(files.readResearchFile(table)).resolves.toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('does not follow directory links, nested directories or hard-linked files', async () => {
    const folder = path.join(directory, 'private')
    const alias = path.join(directory, 'alias')
    await fs.mkdir(folder)
    const nested = await save('private/hidden.pdf', pdf)
    await fs.symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const hard = path.join(directory, 'hard.pdf')
    await fs.link(nested, hard)
    const enter = vi.spyOn(fs, 'open')
    await expect(files.listResearchPapers(alias)).resolves.toBeNull()
    await expect(files.readResearchFile(path.join(alias, 'hidden.pdf'))).resolves.toBeNull()
    await expect(files.readResearchFile(hard)).resolves.toBeNull()
    await expect(files.listResearchPapers(directory)).resolves.toEqual([])
    expect(enter).not.toHaveBeenCalled()
  })

  it('returns the first 65 genuine top-level PDFs in stable order, skipping other content', async () => {
    const expected: string[] = []
    for (let i = 67; i > 0; i--) expected.push(await save('paper ' + i + (i % 2 ? '.pdf' : '.PDF'), pdf))
    await save('a.pdf', 'not a PDF')
    await save('b.csv', 'unrelated')
    const open = vi.spyOn(fs, 'open')
    await expect(files.listResearchPapers(directory + path.sep)).resolves.toEqual(expected.sort().slice(0, 65))
    expect(open.mock.calls.every(([file]) => /\.pdf$/i.test(String(file)))).toBe(true)
  })

  it('keeps files local, including a profile change during an outstanding read', async () => {
    const file = await save('private.pdf', pdf)
    local = false
    const open = vi.spyOn(fs, 'open')
    await expect(files.readResearchFile(file)).resolves.toBeNull()
    await expect(files.listResearchPapers(directory)).resolves.toBeNull()
    expect(open).not.toHaveBeenCalled()
    local = true
    const nativeOpen = open.getMockImplementation()
    open.mockRestore()
    const original = nativeOpen ?? fs.open
    const switching = vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const source = await original(...args)
      local = false
      return source
    })
    await expect(Promise.all([files.readResearchFile(file), files.readResearchFile(file)])).resolves.toEqual([null, null])
    expect(switching).toHaveBeenCalledTimes(1)
  })
})
