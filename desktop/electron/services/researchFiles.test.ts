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

  it('reads only through the first line terminator, without decoding or loading records', async () => {
    const first = '\ufeff时刻,field'
    const file = await save('private.csv', Buffer.concat([Buffer.from(first + '\r\n'), Buffer.from([0xff, 0, 1])]))
    const nativeOpen = fs.open
    let reads: unknown[][] = []
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await nativeOpen(...args)
      reads = vi.spyOn(handle, 'read').mock.calls
      return handle
    })
    await expect(files.readResearchTableHeader(file)).resolves.toBe('时刻,field')
    expect(reads).toHaveLength(Buffer.byteLength(first + '\r'))
    expect(reads.every(([, , length, position], i) => length === 1 && position === i)).toBe(true)
    await expect(files.readResearchTableHeader(await save('a.tsv', 'a\tb'))).resolves.toBe('a\tb')
    await expect(files.readResearchTableHeader(await save('b.csv', 'a,b\n1,2\n'))).resolves.toBe('a,b')
  })

  it('admits a short header in a large file but never opens the same file for a full table read', async () => {
    const file = await save('large.tsv', 'time\tvalue\n')
    // Report the largest safe size on both identities without creating a large file.
    const info = await fs.lstat(file, { bigint: true })
    info.size = BigInt(Number.MAX_SAFE_INTEGER)
    const nativeLstat = fs.lstat
    const nativeOpen = fs.open
    vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => args[0] === file ? info : nativeLstat(...args))
    const open = vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await nativeOpen(...args)
      vi.spyOn(handle, 'stat').mockResolvedValue(info)
      return handle
    })
    await expect(files.listResearchData(directory)).resolves.toEqual([file])
    await expect(files.readResearchFile(file)).resolves.toBeNull()
    expect(open).not.toHaveBeenCalled()
    await expect(files.readResearchTableHeader(file)).resolves.toBe('time\tvalue')
    info.size++
    await expect(files.listResearchData(directory)).resolves.toEqual([])
    await expect(files.readResearchTableHeader(file)).resolves.toBeNull()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('limits a UTF-8 header to 12 KiB plus one terminator probe, without returning truncated labels', async () => {
    const max = 12 * 1024
    const first = '列,' + 'x'.repeat(max - 4)
    const nativeOpen = fs.open
    for (const tail of ['', '\n1,2', '\r\n1,2', 'x\n1,2', '时\n1,2']) {
      const data = Buffer.from(first + tail)
      const file = await save('limit.csv', data)
      let end = 0
      vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
        const handle = await nativeOpen(...args)
        // Keep the 12k one-byte reads in memory; the descriptor and stats are real.
        return Object.assign(handle, {
          async read(buffer: Buffer, offset: number, length: number, position: number) {
            end = position + length
            return { buffer, bytesRead: data.copy(buffer, offset, position, end) }
          },
        })
      })
      const valid = !tail || /^[\r\n]/.test(tail)
      await expect(files.readResearchTableHeader(file)).resolves.toBe(valid ? first : null)
      expect(end).toBe(Math.min(max + 1, data.length))
    }
  })

  it('keeps header access local, bounded to tables, and rejects undecodable or mismatched headings', async () => {
    const linked = await save('linked.csv', 'x,y\n')
    await fs.link(linked, path.join(directory, 'alias.csv'))
    const open = vi.spyOn(fs, 'open')
    for (const input of [linked, null, await save('paper.pdf', pdf), await save('a.nc', 'x,y')]) {
      await expect(files.readResearchTableHeader(input)).resolves.toBeNull()
    }
    const file = await save('x.csv', 'a,b\n')
    local = false
    await expect(files.readResearchTableHeader(file)).resolves.toBeNull()
    expect(open).not.toHaveBeenCalled()
    local = true
    for (const [name, bytes] of [['bad.csv', Buffer.from([0xff, 44, 97])], ['x.tsv', 'x,y\n1,2'],
      ['empty.csv', '\n1,2'], ['control.csv', 'a,\0b\n'], ['mixed.csv', 'a,b\tc\n']] as const) {
      await expect(files.readResearchTableHeader(await save(name, bytes))).resolves.toBeNull()
    }
  })

  it('stops a header in progress and drops queued reads when the local profile is lost', async () => {
    const file = await save('fields.csv', 'a,b\n1,2')
    const nativeOpen = fs.open
    let reads = 0
    const open = vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await nativeOpen(...args)
      const read = handle.read.bind(handle)
      return Object.assign(handle, {
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          reads++
          local = false
          return read(buffer, offset, length, position)
        },
      })
    })
    const first = files.readResearchTableHeader(file)
    const queued = files.readResearchTableHeader(file)
    await expect(Promise.all([first, queued])).resolves.toEqual([null, null])
    expect(reads).toBe(1)
    expect(open).toHaveBeenCalledTimes(1)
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

  it('lists only five sorted top-level data paths, without opening even the first record or grid', async () => {
    const names = ['风场.grib2', '温度.NC4', 'e 1.csv', 'd.TSV', 'c.h5', 'b.nc', 'a.grb']
    const candidates: string[] = []
    for (const name of names) candidates.push(await save(name, Buffer.from([0xff])))
    await save('00.pdf', pdf)
    await save('00.txt', 'x,y')
    await save('00.csv.exe', 'x,y')
    await save('00.csv', '')
    await fs.mkdir(path.join(directory, '00.hdf'))
    await save('00.hdf/hidden.csv', 'x,y')
    const open = vi.spyOn(fs, 'open')
    const read = vi.spyOn(fs, 'readFile')
    const inspect = vi.spyOn(header, 'inspectResearchDatasetHeader')
    await expect(files.listResearchData(directory + path.sep)).resolves.toEqual(candidates.sort().slice(0, 5))
    expect(open).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(inspect).not.toHaveBeenCalled()
  })

  it('rejects linked data directories and skips hard links without revealing nested names', async () => {
    const folder = path.join(directory, 'private')
    const alias = path.join(directory, 'alias')
    await fs.mkdir(folder)
    const nested = await save('private/hidden.nc', 'x')
    await fs.symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await fs.link(nested, path.join(directory, 'alias.nc'))
    if (process.platform !== 'win32') await fs.symlink(nested, path.join(directory, 'link.csv'))
    await expect(files.listResearchData(alias)).resolves.toBeNull()
    await expect(files.listResearchData(directory)).resolves.toEqual([])
    await expect(files.listResearchData(folder)).resolves.toEqual([])
    await expect(files.listResearchData('relative')).resolves.toBeNull()
    await expect(files.listResearchData(folder + path.sep + '..')).resolves.toBeNull()
    await expect(files.listResearchData(nested)).resolves.toBeNull()
  })

  it('drops stale path results if the selected directory was replaced during enumeration', async () => {
    const original = path.join(directory, 'original')
    const selected = path.join(directory, 'selected')
    await fs.mkdir(selected)
    await save('selected/data.tsv', 'a\tb')
    const opendir = fs.opendir
    vi.spyOn(fs, 'opendir').mockImplementationOnce(async (...args) => {
      await fs.rename(selected, original)
      await fs.mkdir(selected)
      await save('selected/other.csv', 'a,b')
      return opendir(...args)
    })
    await expect(files.listResearchData(selected)).resolves.toBeNull()
  })

  it('indexes bounded local metadata without executing code, following aliases or opening data records', async () => {
    for (const child of ['notes', 'studies', 'failed', '.private', 'node_modules', 'build', 'dist', '__pycache__']) {
      await fs.mkdir(path.join(directory, child))
    }
    for (const child of ['.private', 'node_modules', 'build', 'dist', '__pycache__']) await save(child + '/hidden.md', '# Hidden')
    const doc = await save('studies/001.pdf', '%PDF-1.7\n<< /Title (Storm dynamics) /Keywords (radar, clouds) >>\n%%EOF')
    const code = await save('studies/check.py', '# Title: Precipitation checks\n# Keywords: rain, radar\nraise RuntimeError("private note")')
    await save('notes/README.md', '# Observations\nprivate note')
    await save('failed/negative_results.md', '# Null finding\nThere is no effect')
    await save('notes/credentials.txt', 'Title: api_key=private\npassword = private')
    await save('bad.pdf', 'not a pdf')
    await save('data.nc', 'private data')
    await save('notes/stations.csv', 'time,temp\nprivate data')
    await save('.secret.py', '# Hidden')
    const linked = await save('notes/hidden.py', '# Hidden')
    await fs.link(linked, path.join(directory, 'hard.py'))
    const alias = path.join(directory, 'alias')
    await fs.symlink(path.join(directory, 'studies'), alias, process.platform === 'win32' ? 'junction' : 'dir')
    const open = vi.spyOn(fs, 'open')
    await expect(files.listResearchResources(alias)).resolves.toBeNull()
    const result = await files.listResearchResources(directory)
    expect(result?.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'studies/001.pdf', kind: 'paper', title: 'Storm dynamics', keywords: ['radar', 'clouds'] }),
      expect.objectContaining({ name: 'studies/check.py', kind: 'code', title: 'Precipitation checks' }),
      expect.objectContaining({ name: 'failed/negative_results.md', kind: 'analysis', title: 'Null finding' }),
      expect.objectContaining({ name: 'notes/README.md', kind: 'note', title: 'Observations' }),
      expect.objectContaining({ name: 'data.nc', kind: 'dataset' }),
      expect.objectContaining({ name: 'notes/stations.csv', kind: 'table' }),
    ]))
    const exposed = JSON.stringify(result)
    expect(result?.resources.every(item => /^[0-9a-f]{64}$/.test(item.version!))).toBe(true)
    expect(exposed).not.toMatch(/Hidden|hidden|private|alias|hard\.py|bad\.pdf|api_key|RuntimeError/)
    expect(exposed).not.toContain(directory)
    expect(result?.coverage).toMatchObject({ directories: 4, truncated: false })
    const opened = open.mock.calls.map(call => call[0])
    expect(opened).toEqual(expect.arrayContaining([doc, code]))
    expect(opened.some(file => /hidden|\.nc$|\.csv$|\.secret|hard\.py/.test(String(file)))).toBe(false)
  })

  it('narrows a data-only request at the host before opening a paper, note or code file', async () => {
    await fs.mkdir(path.join(directory, 'records'))
    await save('records/a.tsv', 'x\ty')
    await save('records/code.py', '# Title: private code')
    await save('README.md', '# Private title')
    await save('article.pdf', pdf)
    const open = vi.spyOn(fs, 'open')
    const invoke = vi.fn().mockImplementation((channel, payload) => {
      expect(channel).toBe(ELECTRON_IPC_CHANNELS.filesListResearchResources)
      return files.listResearchResources(payload)
    })
    const host = createElectronHost({ invoke, subscribe: vi.fn() })
    const result = await host.files.listResearchResources!(directory, 'data')
    expect(invoke).toHaveBeenCalledExactlyOnceWith(ELECTRON_IPC_CHANNELS.filesListResearchResources, { directory, scope: 'data' })
    expect(result?.resources).toEqual([{ name: 'records/a.tsv', size: 3, kind: 'table', version: expect.stringMatching(/^[0-9a-f]{64}$/) }])
    expect(open).not.toHaveBeenCalled()
    await expect(files.listResearchResources({ directory, scope: 'all' })).resolves.toBeNull()
  })

  it('lists citation candidates without reading bodies and admits only bounded, versioned bibliography JSON', async () => {
    const paper = { title: 'Rainfall estimates', doi: '10.1234/RAIN', file: 'article.md' }
    await save('references.json', JSON.stringify(paper))
    await save('article.md', '# Rainfall estimates\n10.1234/RAIN\nMethods\nIndependent observations.')
    await save('forecast.csv', 'station,rain\n1,1')
    await save('grid.nc', 'metadata only')
    await save('settings.json', JSON.stringify(paper))
    await save('setup.py', '# setup')
    await save('credentials.txt', 'private')
    const open = vi.spyOn(fs, 'open')
    const host = createElectronHost({ subscribe: vi.fn(), invoke: vi.fn().mockImplementation((channel, input) =>
      channel === ELECTRON_IPC_CHANNELS.filesListResearchResources
        ? files.listResearchResources(input) : files.readResearchResource(input)) })
    const result = await host.files.listResearchResources!(directory, 'citations')
    expect(result?.resources.map(item => item.name).sort()).toEqual(['article.md', 'forecast.csv', 'grid.nc', 'references.json'])
    expect(result?.resources.every(item => /^[0-9a-f]{64}$/.test(item.version!))).toBe(true)
    expect(open).not.toHaveBeenCalled()
    const row = result!.resources.find(item => item.name === 'references.json')!
    const preview = () => host.files.readResearchResource!(directory, row.name, row.version!)
    expect(JSON.parse((await preview())!.text)).toEqual([{ ...paper, doi: '10.1234/rain' }])
    open.mockClear()
    const ordinary = await files.listResearchResources(directory)
    expect(ordinary?.resources.some(item => item.name.endsWith('.json'))).toBe(false)
    const unrelated = ordinary!.resources.find(item => item.name === 'article.md')!
    await expect(host.files.readResearchResource!(directory, row.name, unrelated.version!)).resolves.toBeNull()
    await expect(host.files.readResearchResource!(directory, 'settings.json', row.version!)).resolves.toBeNull()
    expect(open.mock.calls.some(([file]) => String(file).endsWith('.json'))).toBe(false)
    await save('references.json', JSON.stringify({ ...paper, title: 'Updated version' }))
    await expect(preview()).resolves.toBeNull()
    expect(open.mock.calls.some(([file]) => String(file).endsWith('.json'))).toBe(false)
  })

  it('does not expose unknown JSON fields, escaped secrets, malformed identities or partial catalogues', async () => {
    const row = { title: 'Rainfall estimates', doi: '10.1234/rain', file: 'paper.txt' }
    const inputs = [
      JSON.stringify({ ...row, memo: 'private' }), JSON.stringify({ ...row, file: '../outside.md' }),
      JSON.stringify({ ...row, file: 'run.py' }), JSON.stringify({ ...row, file: 'notes/api-key.txt' }),
      JSON.stringify({ ...row, doi: 'not an identifier' }), JSON.stringify([row, { ...row, title: '' }]),
      JSON.stringify({ ...row, doi: '10.48550/arxiv.invalid' }),
      '{"title":"Other","title":"Rain","doi":"10.1234/rain"}',
      '{"title":"pass\\u0077ord: private","doi":"10.1234/rain"}',
      JSON.stringify(row) + ' '.repeat(32768),
    ]
    for (const text of inputs) {
      await save('index.json', text)
      const result = await files.listResearchResources({ directory, scope: 'citations' })
      const item = result!.resources[0]!
      await expect(files.readResearchResource({ directory, name: item.name, version: item.version })).resolves.toBeNull()
    }
  })

  it('requires an explicit bound table read and rejects substitutions and partial tables', async () => {
    const name = 'wind.csv'
    const file = await save(name, '\ufeffstation,speed\n001,8')
    await save('other.csv', 'station,speed\n002,9')
    await save('large.tsv', 'a\tb\n' + 'x'.repeat(12288))
    await save('binary.csv', 'a,b\n\0data')
    const invoke = vi.fn().mockImplementation((channel, input) => {
      expect(channel).toBe(ELECTRON_IPC_CHANNELS.filesReadResearchResource)
      return files.readResearchResource(input)
    })
    const host = createElectronHost({ invoke, subscribe: vi.fn() })
    const listing = await files.listResearchResources({ directory, scope: 'data' })
    const versionOf = (key: string) => listing!.resources.find(item => item.name === key)!.version!
    const version = versionOf(name)
    const read = host.files.readResearchTableResource!
    await expect(read(directory, name, version)).resolves.toEqual({ version, text: 'station,speed\n001,8', truncated: false })
    await expect(host.files.readResearchResource!(directory, name, version)).resolves.toBeNull()
    await expect(read(directory, 'other.csv', version)).resolves.toBeNull()
    await expect(read(directory, 'binary.csv', versionOf('binary.csv'))).resolves.toBeNull()
    await expect(read(directory, 'large.tsv', versionOf('large.tsv'))).resolves.toBeNull()
    await fs.writeFile(file, '\ufeffstation,speed\n001,9')
    await fs.utimes(file, new Date(0), new Date(0))
    const open = vi.spyOn(fs, 'open')
    await expect(read(directory, name, version)).resolves.toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('previews only listed resources by exact root, name and version, keeping the inventory body free', async () => {
    const name = 'runs/code.py'
    const text = '# Radar experiment\nraise RuntimeError("must not execute")'
    const paper = 'runs/sample.PDF'
    await fs.mkdir(path.join(directory, 'runs'))
    await save(name, text)
    await save(paper, pdf)
    await save('code.py', '# Not the same script')
    await save('report.md', '# Negative result\nNo improvement')
    const invoke = vi.fn().mockImplementation((channel, input) => {
      if (channel === ELECTRON_IPC_CHANNELS.filesReadResearchResource) return files.readResearchResource(input)
      if (channel === ELECTRON_IPC_CHANNELS.filesReadResearchPaper) return files.readResearchPaper(input)
      throw Error('Unexpected fallback')
    })
    const { readResearchResource, readResearchPaper } = createElectronHost({ invoke, subscribe: vi.fn() }).files
    const listing = await files.listResearchResources(directory + path.sep)
    const versionOf = (file: string) => listing!.resources.find(item => item.name === file)!.version!
    expect(JSON.stringify(listing)).not.toMatch(/RuntimeError|No improvement/)
    const version = versionOf(name)
    expect(version).toMatch(/^[a-f0-9]{64}$/)
    await expect(readResearchResource!(directory, name, version)).resolves.toEqual({ version, text, truncated: false })
    await expect(readResearchResource!(directory, 'report.md', versionOf('report.md'))).resolves.toMatchObject({ text: '# Negative result\nNo improvement' })
    await expect(readResearchPaper!(directory, paper, versionOf(paper))).resolves.toEqual({
      name: 'sample.PDF', data: pdf.toString('base64'),
    })
    const fresh = createResearchFiles(() => true)
    await expect(fresh.readResearchResource({ directory, name, version })).resolves.toBeNull()
    await expect(readResearchResource!(directory, 'code.py', version)).resolves.toBeNull()
    await expect(readResearchResource!(path.join(directory, 'runs'), 'code.py', version)).resolves.toBeNull()
    await expect(readResearchResource!(directory, name, '0'.repeat(64))).resolves.toBeNull()
    await expect(readResearchPaper!(directory, paper, version)).resolves.toBeNull()
    await expect(readResearchResource!(directory, paper, versionOf(paper))).resolves.toBeNull()
    expect(invoke.mock.calls[0]).toEqual([ELECTRON_IPC_CHANNELS.filesReadResearchResource, { directory, name, version }])
  })

  it('rejects same-sized replacements, linked paths and stale paper versions, but preserves direct PDF reads', async () => {
    const original = await save('old.pdf', pdf)
    const sibling = await save('sibling.pdf', pdf)
    const changed = await save('change.md', 'before')
    const linked = await save('linked.txt', 'notes')
    const sub = path.join(directory, 'sub')
    const moved = path.join(directory, 'moved')
    await fs.mkdir(sub)
    await save('sub/notes.md', 'notes')
    const listing = await files.listResearchResources(directory)
    const request = (name: string) => ({ directory, name, version: listing!.resources.find(item => item.name === name)!.version })
    await fs.rename(sibling, original)
    await fs.writeFile(changed, 'after!')
    await fs.utimes(changed, new Date(0), new Date(0))
    await fs.link(linked, path.join(directory, 'extra.txt'))
    await fs.rename(sub, moved)
    await fs.symlink(moved, sub, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(files.readResearchPaper(request('old.pdf'))).resolves.toBeNull()
    for (const name of ['change.md', 'linked.txt', 'sub/notes.md']) {
      await expect(files.readResearchResource(request(name))).resolves.toBeNull()
    }
    await expect(files.readResearchFile(original)).resolves.toEqual({ name: 'old.pdf', data: pdf.toString('base64') })
  })

  it('reads only a bounded UTF-8 prefix and refuses binary, notebook, credential and key material', async () => {
    const prefix = 'a'.repeat(32 * 1024 - 1)
    await save('README.md', prefix + '雨' + 'x'.repeat(4096))
    await save('bad.md', Buffer.from([0xc2, 0x20]))
    await save('binary.py', '# run\n\0payload')
    await save('analysis.ipynb', '{"cells":[]}')
    await save('plain.txt', 'API_KEY = "do-not-expose"')
    await save('summary.rmd', 'normal\n' + 'x'.repeat(4500) + '\n-----BEGIN OPENSSH PRIVATE KEY-----')
    await save('result.md', 'Authorization: Bearer abcdefg')
    await save('remote.py', 'url = "https://user:pass@example.invalid/file"')
    await save('data.csv', 'x,y')
    const listing = await files.listResearchResources(directory)
    const nativeOpen = fs.open
    let reads: unknown[][] = []
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await nativeOpen(...args)
      reads = vi.spyOn(handle, 'read').mock.calls
      return handle
    })
    const version = listing!.resources.find(row => row.name === 'README.md')!.version
    await expect(files.readResearchResource({ directory, name: 'README.md', version })).resolves.toEqual({
      text: prefix, version, truncated: true,
    })
    expect(reads.reduce((sum, [, , count]) => sum + Number(count), 0)).toBe(32 * 1024)
    for (const item of listing!.resources.filter(row => row.name !== 'README.md')) {
      await expect(files.readResearchResource({ directory, name: item.name, version: item.version })).resolves.toBeNull()
    }
  })

  it('keeps ordinary scientific headings while declining common structured secrets', async () => {
    const text = '# Basic statistics\n降水观测的检验统计量'
    await save('readme.md', text)
    await save('config.py', 'clientSecret = "testonly"')
    await save('keys.txt', 'AWS_SECRET_ACCESS_KEY="testonly"')
    await save('doc.md', 'machine example.invalid login example password testonly')
    await save('example.txt', 'Basic ' + Buffer.from('example:testonly').toString('base64'))
    const listing = await files.listResearchResources(directory)
    expect(listing?.resources).toHaveLength(5)
    for (const { name, version } of listing!.resources) {
      const item = await files.readResearchResource({ directory, name, version })
      expect(item, name).toEqual(name === 'readme.md' ? { version, text, truncated: false } : null)
    }
  })

  it('rechecks the named file after reading its original descriptor and drops a mid-read replacement', async () => {
    const name = 'notes.md'
    const file = await save(name, 'initial')
    const version = (await files.listResearchResources(directory))!.resources[0]!.version
    const realpath = fs.realpath
    let changed = false
    vi.spyOn(fs, 'realpath').mockImplementation(async (...args) => {
      const result = await realpath(...args)
      if (!changed && args[0] === file) {
        changed = true
        await fs.rename(file, file + '.old')
        await save(name, 'changed')
      }
      return result
    })
    await expect(files.readResearchResource({ directory, name, version })).resolves.toBeNull()
    expect(changed).toBe(true)
  })

  it('drops a preview and its queued follow-up when the desktop switches away from local mode', async () => {
    const name = 'notes.md'
    await save(name, 'observations')
    const listing = await files.listResearchResources(directory)
    const input = { directory, name, version: listing!.resources[0]!.version }
    const nativeOpen = fs.open
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const handle = await nativeOpen(...args)
      local = false
      return handle
    })
    await expect(Promise.all([files.readResearchResource(input), files.readResearchResource(input)]))
      .resolves.toEqual([null, null])
    expect(fs.open).toHaveBeenCalledOnce()
  })

  it('reports depth truncation explicitly and never follows a newly substituted directory', async () => {
    const first = path.join(directory, 'level1')
    const deep = path.join(first, 'level2', 'level3', 'level4', 'level5')
    await fs.mkdir(deep, { recursive: true })
    await save('level1/level2/level3/level4/in.md', '# Visible')
    await save('level1/level2/level3/level4/level5/out.md', '# Too deep')
    const result = await files.listResearchResources(directory)
    expect(result?.coverage).toMatchObject({ directories: 5, truncated: true })
    expect(result?.resources.map(row => row.name)).toEqual(['level1/level2/level3/level4/in.md'])
    const opendir = fs.opendir
    const moved = path.join(directory, 'moved')
    vi.spyOn(fs, 'opendir').mockImplementation(async (...args) => {
      if (args[0] === first) {
        await fs.rename(first, moved)
        await fs.symlink(moved, first, process.platform === 'win32' ? 'junction' : 'dir')
      }
      return opendir(...args)
    })
    await expect(files.listResearchResources(directory)).resolves.toBeNull()
  })

  it('drops queued and active discoveries after a local profile switch', async () => {
    await save('notes.md', '# Local')
    const opendir = fs.opendir
    vi.spyOn(fs, 'opendir').mockImplementationOnce(async (...args) => {
      const result = await opendir(...args)
      local = false
      return result
    })
    await expect(Promise.all([files.listResearchResources(directory), files.listResearchResources(directory)]))
      .resolves.toEqual([null, null])
    expect(fs.opendir).toHaveBeenCalledOnce()
  })

  it('does not release data paths after a profile switch while listing or waiting in the queue', async () => {
    await save('data.csv', 'a,b')
    const opendir = fs.opendir
    const list = vi.spyOn(fs, 'opendir').mockImplementationOnce(async (...args) => {
      const result = await opendir(...args)
      local = false
      return result
    })
    await expect(Promise.all([files.listResearchData(directory), files.listResearchData(directory)]))
      .resolves.toEqual([null, null])
    await expect(files.listResearchData(directory)).resolves.toBeNull()
    expect(list).toHaveBeenCalledTimes(1)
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
