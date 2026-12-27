import { delimiter, dirname, isAbsolute, resolve, sep } from 'node:path'
import { MAX_RESEARCH_UNIT_CHARS } from '../../../../shared/research.js'
import type { PdfLine, PdfViewport } from './pdfLayout.js'

const programs = ['pdftoppm', 'tesseract'] as const

/** No probing by executing a program, downloading a binary or reading user documents. */
function findProgram(name: typeof programs[number]) {
  const key = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
  const cwd = key(process.cwd())
  const paths = (process.env.PATH ?? '').split(delimiter).filter(entry => {
    if (!isAbsolute(entry) || /^[\\/]{2}/.test(entry)) return false
    const dir = key(entry)
    return dir !== cwd && !dir.startsWith(cwd + sep) && !(dir + sep).includes(sep + 'node_modules' + sep)
  })
  if (!paths.length) return null
  const binary = Bun.which(process.platform === 'win32' ? name + '.exe' : name, { PATH: paths.join(delimiter) })
  if (!binary || !isAbsolute(binary)) return null
  const folder = key(dirname(binary))
  return paths.some(path => key(path) === folder) ? resolve(binary) : null
}

export function getPaperOcrCapabilities() {
  const missing = programs.filter(name => !findProgram(name))
  return { available: !missing.length, missing }
}

/** Tesseract reports word boxes in raster pixels. Retain word offsets in the derived OCR text. */
export function tsvLines(tsv: string, viewport: PdfViewport): PdfLine[] {
  const lines = new Map<string, PdfLine>()
  let xScale = 0
  let yScale = 0
  for (const row of tsv.split(/\r?\n/)) {
    const fields = row.split('\t')
    const width = Number(fields[8])
    const height = Number(fields[9])
    if (fields[0] === '1' && width > 0 && height > 0) {
      xScale = viewport.width / width
      yScale = viewport.height / height
    }
    if (fields[0] !== '5' || !xScale || !yScale || fields.length !== 12) continue
    const left = Number(fields[6])
    const top = Number(fields[7])
    const confidence = Number(fields[10])
    const word = fields[11]!.trim()
    if (!word || ![left, top, width, height, confidence].every(Number.isFinite) ||
      left < 0 || top < 0 || width <= 0 || height <= 0 || confidence < 0 || confidence > 100 ||
      (left + width) * xScale > viewport.width + 1 || (top + height) * yScale > viewport.height + 1) continue
    const key = fields.slice(1, 5).join('.')
    const line = lines.get(key) ?? { text: '', boxes: [] }
    // The TSV has word boundaries, not literal space characters. Keep
    // adjacent Han words and quantities together, but never cross a gutter.
    const previous = line.boxes.at(-1)
    if (previous) {
      const gap = left * xScale - previous.x - previous.width
      const adjacent = gap <= Math.max(previous.height, height * yScale) * 1.1
      const joined = adjacent && (
        /\p{Script=Han}$/u.test(line.text) && /^[\p{Script=Han}\p{Nd}]/u.test(word) ||
        /\p{Nd}$/u.test(line.text) && /^\p{Script=Han}/u.test(word)
      )
      if (!joined) line.text += ' '
    }
    const start = line.text.length
    line.text += word
    if (line.text.length > MAX_RESEARCH_UNIT_CHARS) throw new RangeError('page-limit')
    line.boxes.push({
      start, end: line.text.length, x: left * xScale, y: top * yScale,
      width: width * xScale, height: height * yScale, confidence,
    })
    lines.set(key, line)
  }
  return [...lines.values()]
}

/** Local only. PDF, raster, TSV and diagnostic streams stay off disk. */
export function createOcrReader() {
  const rasterizer = findProgram('pdftoppm')
  const engine = findProgram('tesseract')
  if (!rasterizer || !engine) return null
  let languages: string | undefined
  return async (bytes: Uint8Array, page: number, viewport: PdfViewport, signal: AbortSignal) => {
    const { execa } = await import('execa')
    async function run(program: string, args: string[], input?: Uint8Array, maxBuffer = 1024 * 1024) {
      signal.throwIfAborted()
      const langDir = process.env.TESSDATA_PREFIX
      const result = await execa(program, args, {
        input,
        encoding: 'buffer',
        stripFinalNewline: false,
        windowsHide: true,
        cwd: dirname(program),
        cancelSignal: signal,
        timeout: 30_000,
        maxBuffer,
        extendEnv: false,
        env: {
          SYSTEMROOT: process.env.SYSTEMROOT,
          TESSDATA_PREFIX: langDir && isAbsolute(langDir) && !/^[\\/]{2}/.test(langDir) ? langDir : undefined,
          OMP_THREAD_LIMIT: '1',
        },
        reject: false,
      })
      signal.throwIfAborted()
      if (result.failed) throw new Error('ocr-failed')
      return result.stdout
    }
    if (!languages) {
      const list = await run(engine, ['--list-langs'])
      const installed = new Set(new TextDecoder().decode(list).split(/\r?\n/))
      languages = ['eng', 'chi_sim', 'chi_tra', 'jpn', 'kor'].filter(lang => installed.has(lang)).join('+')
      if (!languages) throw new Error('ocr-languages')
    }
    const raster = await run(rasterizer, [
      '-q', '-png', '-cropbox', '-hide-annotations', '-scale-to', '2200',
      '-f', String(page), '-l', String(page), '-singlefile', '-',
    ], bytes, 16 * 1024 * 1024)
    const result = await run(engine, ['stdin', 'stdout', '-l', languages, 'tsv'], raster)
    return tsvLines(new TextDecoder().decode(result), viewport)
  }
}
