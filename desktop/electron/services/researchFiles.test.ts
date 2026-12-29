import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
