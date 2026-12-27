import { describe, expect, spyOn, test } from 'bun:test'
import { dirname, join } from 'node:path'
import * as child from 'execa'
import { getPaperOcrCapabilities, parsePaperPdf } from './pdf.js'
import { createSyntheticPdf } from './pdfFixture.js'
import { pageUnits } from './pdfLayout.js'
import * as ocr from './pdfOcr.js'
import { tsvLines } from './pdfOcr.js'

const fixture = [
  '1\t1\t0\t0\t0\t0\t0\t0\t612\t792\t-1\t',
  '5\t1\t1\t1\t1\t1\t32\t48\t40\t15\t99\tExample',
].join('\n')

describe('opt-in local OCR', () => {
  test('maps local OCR word confidence and coordinates without claiming unreadable words', () => {
    const tsv = [
      '1\t1\t0\t0\t0\t0\t0\t0\t1200\t1600\t-1\t',
      '5\t1\t1\t1\t1\t1\t60\t80\t90\t20\t97.5\tCloud',
      '5\t1\t1\t1\t1\t2\t160\t80\t50\t20\t95\tAtlas',
      '5\t1\t2\t1\t1\t1\t60\t160\t20\t20\t88\t中',
      '5\t1\t2\t1\t1\t2\t80\t160\t20\t20\t76\t文',
      '5\t1\t2\t1\t1\t3\t100\t160\t20\t20\t-1\tunreadable',
      '5\t1\t2\t1\t1\t4\t100\t160\t4000\t20\t88\tout-of-bounds',
    ].join('\n')
    const lines = tsvLines(tsv, { width: 600, height: 800 })
    expect(lines.map(line => line.text)).toEqual(['Cloud Atlas', '中文'])
    expect(lines[0]?.boxes[0]).toEqual({ x: 30, y: 40, width: 45, height: 10, start: 0, end: 5, confidence: 97.5 })
    expect(lines[0]?.boxes[1]).toMatchObject({ start: 6, end: 11 })
    expect(lines[1]?.boxes[1]).toMatchObject({ start: 1, end: 2 })
    expect(tsvLines('data without geometry', { width: 600, height: 800 })).toEqual([])
  })

  test('separates a repeated gutter in OCR rows only in layout mode and keeps word offsets local', () => {
    const viewport = { width: 600, height: 800 }
    const page = '1\t1\t0\t0\t0\t0\t0\t0\t600\t800\t-1\t'
    const row = (line: number, left: string, right: string) => [
      [5, 1, 1, 1, line, 1, 44, 20 * line, 100, 10, 96, left],
      [5, 1, 1, 1, line, 2, 340, 20 * line, 36, 10, 94, right],
      [5, 1, 1, 1, line, 3, 376, 20 * line, 22, 10, 92, '204'],
    ].map(word => word.join('\t'))
    const lines = tsvLines([page, ...row(1, 'Methods', '编号'), ...row(2, 'Baseline', '样本')].join('\n'), viewport)
    const parse = (layout: boolean, input = lines) => pageUnits(input, 1, viewport, 'body', 'ocr', layout).units
    expect(parse(true).map(u => u.text)).toEqual(['Methods', 'Baseline', '编号204', '样本204'])
    const right = parse(true)[2]!
    expect(right.boxes.map(b => [right.text.slice(b.start, b.end), b.x, b.confidence])).toEqual([['编号', 340, 94], ['204', 376, 92]])
    expect(parse(false).map(u => u.text)).toEqual(['Methods 编号204', 'Baseline 样本204'])
    expect(parse(true, lines.slice(0, 1))).toHaveLength(1)
    const header = { text: 'Table 1', boxes: [{ x: 44, y: 0, width: 45, height: 10, start: 0, end: 7 }] }
    expect(parse(true, [header, ...lines]).map(u => u.text)).toEqual(['Table 1', 'Methods\t编号204', 'Baseline\t样本204'])
  })

  test('joins close Han and numeric OCR words without joining columns, quantities or separated Latin words', () => {
    const tsv = [
      '1\t1\t0\t0\t0\t0\t0\t0\t600\t800\t-1\t',
      ...['共', '12', '组', '2025', '年', '17', 'new', 'sites', '3', '4'].map((word,i) =>
        [5, 1, 1, 1, 1, i + 1, 30 * i + (i >= 5 ? 160 : 0), 40, 25, 15, 88, word].join('\t')),
    ].join('\n')
    const line = tsvLines(tsv, { width: 600, height: 800 })[0]!
    expect(line.text).toBe('共12组2025年 17 new sites 3 4')
    expect(line.boxes.map(b => line.text.slice(b.start, b.end))).toEqual(['共', '12', '组', '2025', '年', '17', 'new', 'sites', '3', '4'])
  })

  test('normalizes a local OCR directory on both sides of the lookup and still excludes workspace programs', () => {
    const savedPath = process.env.PATH
    const folder = join(dirname(process.cwd()), 'portable-ocr')
    // Bun.which can return the directory exactly as PATH specified it,
    // including mixed Windows separators or an explicit dot.
    const portable = folder.replaceAll('\\', '/') + '/.'
    const which = spyOn(Bun, 'which').mockImplementation(name => portable + '/' + name)
    try {
      process.env.PATH = portable
      expect(getPaperOcrCapabilities()).toEqual({ available: true, missing: [] })
      which.mockImplementation(name => join(process.cwd(), name))
      expect(getPaperOcrCapabilities()).toEqual({ available: false, missing: ['pdftoppm', 'tesseract'] })
      which.mockClear()
      process.env.PATH = join(process.cwd(), 'subfolder')
      expect(getPaperOcrCapabilities().available).toBe(false)
      expect(which).not.toHaveBeenCalled()
    } finally {
      which.mockRestore()
      if (savedPath === undefined) delete process.env.PATH
      else process.env.PATH = savedPath
    }
  })

  test('a full-page scan with a selectable page number still needs explicit OCR, unlike a thumbnail or short text page', async () => {
    const signal = new AbortController().signal
    const labels = ['第 1 页', '2', 'Page 3 of 7', '第 4 頁', '５ページ', '6쪽', 'Existing text']
    const data = createSyntheticPdf(labels.map(label => [label]), { rasterBackground: true })
    const which = spyOn(Bun, 'which').mockReturnValue(null)
    const network = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'))
    try {
      const off = await parsePaperPdf(data, {}, signal)
      expect(which).not.toHaveBeenCalled()
      expect(off).toMatchObject({ quality: 'partial', failedPages: [1, 2, 3, 4, 5, 6] })
      expect(off.units.map(u => [u.page, u.text, u.method])).toEqual(labels.map((label, i) => [i + 1, label, 'text']))
      for (const bytes of [
        createSyntheticPdf([['2']]),
        createSyntheticPdf([['2']], { rasterBackground: 'thumbnail' }),
        createSyntheticPdf([['2']], { rasterBackground: 'clipped' }),
        createSyntheticPdf([['', '2']], { rasterBackground: true, lineStep: 340 }),
        createSyntheticPdf([['Methods', '2']], { rasterBackground: true }),
      ]) {
        expect(await parsePaperPdf(bytes, { ocr: true }, signal)).toMatchObject({ quality: 'text', failedPages: [] })
      }
      const large = createSyntheticPdf([['12'], ['Existing text']], { rasterBackground: 'oversized' })
      const limited = await parsePaperPdf(large, { ocr: true }, signal)
      expect(limited).toMatchObject({ quality: 'partial', failedPages: [1] })
      expect(limited.units.map(unit => unit.text)).toEqual(['12', 'Existing text'])
      expect(limited.warnings).toContain('page-failed')
      expect(which).not.toHaveBeenCalled()
      const unavailable = await parsePaperPdf(data, { ocr: true }, signal)
      expect(unavailable.warnings).toContain('ocr-unavailable')
      expect(unavailable.failedPages).toEqual(off.failedPages)
      expect(unavailable.units).toEqual(off.units)
      expect(network).not.toHaveBeenCalled()
    } finally {
      network.mockRestore()
      which.mockRestore()
    }
  })

  test('keeps native page numbers separate from OCR and rejects a raster result containing only that number', async () => {
    const signal = new AbortController().signal
    const page = '1\t1\t0\t0\t0\t0\t0\t0\t612\t792\t-1\t'
    const number = (text: string, top: number) => [5, 1, 1, 1, 1, 1, 32, top, 14, 12, 93, text].join('\t')
    const body = '5\t1\t1\t1\t2\t1\t60\t200\t100\t14\t84\tFindings'
    let state = 'ok'
    const recognize: NonNullable<ReturnType<typeof ocr.createOcrReader>> = async (_bytes, _n, viewport) => {
      if (state === 'error') throw new Error('ocr-failed')
      const rows = [page, number('12', 30)]
      if (state === 'footer') rows[1] = number('12', 723)
      if (state === 'garbled') rows[1] = number('I2', 30)
      if (state === 'ok' || state === 'footer') rows.push(body)
      return tsvLines(rows.join('\n'), viewport)
    }
    const reader = spyOn(ocr, 'createOcrReader').mockReturnValue(recognize)
    try {
      const parse = (bytes: Uint8Array) => parsePaperPdf(bytes, { ocr: true, layout: true }, signal)
      const top = createSyntheticPdf([['12']], { rasterBackground: true })
      const header = await parse(top)
      expect(header.units.map(u => [u.unitId, u.text, u.method])).toEqual([
        ['page.1.part.1', '12', 'text'], ['page.1.part.2', 'Findings', 'ocr'],
      ])
      expect(header.quality).toBe('text')
      expect(header.warnings).toContain('ocr-review')
      expect(header.units[1]?.boxes[0]).toMatchObject({ x: 60, y: 200, start: 0, end: 8, confidence: 84 })
      expect(header.units[0]?.boxes[0]?.confidence).toBeUndefined()

      state = 'footer'
      const footer = await parse(createSyntheticPdf([['', '12']], { rasterBackground: true, lineStep: 692 }))
      expect(footer.units.map(u => [u.unitId, u.paragraph, u.text, u.method])).toEqual([
        ['page.1.part.1', 1, 'Findings', 'ocr'], ['page.1.part.2', 2, '12', 'text'],
      ])
      state = 'number'
      const blank = await parse(top)
      expect(blank).toMatchObject({ quality: 'partial', failedPages: [1] })
      expect(blank.units).toEqual([header.units[0]!])
      expect(blank.warnings).not.toContain('ocr-review')

      state = 'garbled'
      expect(await parse(top)).toMatchObject({ quality: 'partial', failedPages: [1], units: blank.units })

      state = 'error'
      const failed = await parse(top)
      expect(failed).toMatchObject({ quality: 'partial', failedPages: [1], units: blank.units })
      expect(failed.warnings).toContain('ocr-failed')
    } finally {
      reader.mockRestore()
    }
  })

  test('runs only for missing text, pipes bytes, limits page count and stops at revocation', async () => {
    const savedPath = process.env.PATH
    const folder = join(dirname(process.cwd()), 'paper-ocr-mock-tools')
    const controller = new AbortController()
    const calls: { args: string[]; input?: Uint8Array }[] = []
    let mode = 'ok'
    const fake = async (_exe: string, args: string[], options: { input?: Uint8Array }) => {
      calls.push({ args, input: options.input })
      if (args[0] === '--list-langs') {
        return { failed: false, stdout: Buffer.from(mode === 'missing' ? 'osd' : 'eng\nchi_sim\njunk') }
      }
      if (args[0] === '-q') {
        if (mode === 'cancel') controller.abort()
        return { failed: false, stdout: Buffer.from('raster') }
      }
      return { failed: mode === 'failed', stdout: Buffer.from(fixture) }
    }

    // Never look for a program on the real machine or invoke it.
    process.env.PATH = folder
    const which = spyOn(Bun, 'which').mockImplementation(name => join(folder, 'pdf-fixture-' + name))
    const run = spyOn(child, 'execa').mockImplementation(fake as unknown as typeof child.execa)
    const bytes = createSyntheticPdf([['Existing text'], []])
    const parse = (data = bytes) => parsePaperPdf(data, { ocr: true }, controller.signal)
    try {
      await parsePaperPdf(bytes, {}, controller.signal)
      expect(which).not.toHaveBeenCalled()
      expect(getPaperOcrCapabilities()).toEqual({ available: true, missing: [] })
      const result = await parse()
      expect(result.units.map(unit => [unit.text, unit.page, unit.method]))
        .toEqual([['Existing text', 1, 'text'], ['Example', 2, 'ocr']])
      expect(result.warnings).toContain('ocr-review')
      expect(calls).toHaveLength(3)
      expect(calls[1]!.args).toContain('2')
      expect(calls[1]!.input).toEqual(bytes)
      expect(calls[2]!.input).toEqual(Buffer.from('raster'))
      expect(calls[2]!.args).toEqual(['stdin', 'stdout', '-l', 'eng+chi_sim', 'tsv'])

      calls.length = 0
      const bounded = await parse(createSyntheticPdf(Array.from({ length: 34 }, () => [])))
      expect(bounded.quality).toBe('partial')
      expect(bounded.warnings).toContain('ocr-limit')
      expect(bounded.failedPages).toEqual([33, 34])
      expect(calls).toHaveLength(65)

      calls.length = 0
      const numbered = await parse(createSyntheticPdf(Array.from({ length: 34 }, (_, i) => [String(i + 1)]), {
        rasterBackground: true,
      }))
      expect(numbered.warnings).toContain('ocr-limit')
      expect(numbered.failedPages).toEqual([33, 34])
      expect(numbered.units.filter(u => u.method === 'text')).toHaveLength(34)
      expect(numbered.units.filter(u => u.method === 'ocr')).toHaveLength(32)
      expect(calls).toHaveLength(65)

      mode = 'missing'
      calls.length = 0
      const missing = await parse(createSyntheticPdf([[], []]))
      expect(missing.warnings).toContain('ocr-languages')
      expect(missing.failedPages).toEqual([1, 2])
      expect(calls).toHaveLength(1)

      mode = 'failed'
      const failed = await parse()
      expect(failed.warnings).toContain('ocr-failed')
      expect(failed.failedPages).toEqual([2])

      mode = 'cancel'
      calls.length = 0
      await expect(parse()).rejects.toMatchObject({ name: 'AbortError' })
      expect(calls).toHaveLength(2)
    } finally {
      run.mockRestore()
      which.mockRestore()
      if (savedPath === undefined) delete process.env.PATH
      else process.env.PATH = savedPath
    }
  })
})
