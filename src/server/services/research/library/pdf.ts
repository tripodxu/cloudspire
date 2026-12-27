import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { pageUnits, type PdfLine } from './pdfLayout.js'
import { createOcrReader } from './pdfOcr.js'

export { getPaperOcrCapabilities } from './pdfOcr.js'

export const PAPER_PDF_MAX_BYTES = 32 * 1024 * 1024
export const PAPER_PDF_MAX_PAGES = 1_000
const MAX_OCR_PAGES = 32
const MAX_UNITS = 32_768
const MAX_CHARACTERS = 4_000_000
const MAX_BOXES = 100_000

export type PaperUnit = {
  unitId: string
  page: number
  paragraph: number
  section: string
  text: string
  /** Top-left, rotated viewport at scale 1. Positions are for whole runs. */
  boxes: Array<{
    x: number
    y: number
    width: number
    height: number
    start: number
    end: number
    confidence?: number
  }>
  pageWidth?: number
  pageHeight?: number
  method?: 'text' | 'ocr'
}

export type ParsedPdf = {
  parser: string
  quality: 'text' | 'partial' | 'scan' | 'encrypted' | 'damaged' | 'too-large' | 'unavailable'
  pageCount: number
  failedPages: number[]
  units: PaperUnit[]
  title?: string
  authors?: string[]
  warnings: string[]
}

function pageNumberEdge(line: PdfLine, height: number) {
  if (!line.boxes.length || line.text.length > 64) return
  const label = line.text.normalize('NFKC').trim()
  if (!/^(?:page\s*)?\d{1,6}(?:\s*(?:of|\/)\s*\d{1,6})?$/iu.test(label) &&
      !/^(?:[第제]\s*)?\d{1,6}\s*(?:[页頁쪽]|ページ|페이지)$/u.test(label) &&
      !/^[-–—]\s*\d{1,6}\s*[-–—]$/u.test(label)) return
  if (line.boxes.every(box => box.y + box.height <= height * 0.12)) return 'top'
  if (line.boxes.every(box => box.y >= height * 0.88)) return 'bottom'
}

// OCR can mistake a native "12" for "I2". A line entirely over the
// printed number is not evidence that the scanned body was recovered.
function coversNumber(line: PdfLine, number: PdfLine) {
  return line.boxes.every(box => number.boxes.some(run => {
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    return x >= run.x && x <= run.x + run.width && y >= run.y && y <= run.y + run.height
  }))
}

async function metadata(doc: PDFDocumentProxy): Promise<Pick<ParsedPdf, 'title' | 'authors'>> {
  const { info, metadata: xmp } = await doc.getMetadata()
  const fields = info as { Title?: unknown; Author?: unknown }
  // Take explicit Info fields first. XMP is only a fallback for absent fields.
  const titleValue: unknown = (typeof fields.Title === 'string' && fields.Title.trim()) || xmp?.get('dc:title')
  const title = typeof titleValue === 'string' ? titleValue.trim() : ''
  const creators: unknown = (typeof fields.Author === 'string' && fields.Author.trim()) || xmp?.get('dc:creator')
  const entries: unknown[] = Array.isArray(creators) ? creators
    : typeof creators === 'string' ? creators.split(/[;；]/, 129) : []
  const authors = entries.length > 128 ? [] : entries
    .map(author => typeof author === 'string' ? author.trim() : '').filter(Boolean)
  return {
    ...(title && title.length <= 1_024 ? { title } : {}),
    ...(authors.length && authors.every(author => author.length <= 256) ? { authors } : {}),
  }
}

/**
 * The caller must already have a current attachment grant. Never accept URLs,
 * paths, parser commands, PDF actions or document-supplied OCR settings.
 */
export async function parsePaperPdf(
  bytes: Uint8Array,
  options: { layout?: boolean; ocr?: boolean },
  signal: AbortSignal,
): Promise<ParsedPdf> {
  signal.throwIfAborted()
  const layout = options.layout === true
  const ocr = options.ocr === true
  const result: ParsedPdf = {
    parser: 'pdfjs.v1', quality: 'damaged', pageCount: 0, failedPages: [], units: [], warnings: [],
  }
  if (bytes.byteLength > PAPER_PDF_MAX_BYTES) return { ...result, quality: 'too-large' }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') return result
  const engine = await import('./pdfEngine.js').catch(() => null)
  signal.throwIfAborted()
  if (!engine) return { ...result, quality: 'unavailable' }
  result.parser = 'pdfjs-' + engine.pdfVersion + '.v1' + (layout ? '.layout' : '') + (ocr ? '.ocr' : '')

  let task: PDFDocumentLoadingTask | undefined
  try {
    task = engine.openPaper(bytes)
    const doc = await task.promise
    signal.throwIfAborted()
    result.pageCount = doc.numPages
    if (doc.numPages > PAPER_PDF_MAX_PAGES) return { ...result, quality: 'too-large' }
    const warnings = new Set<string>()
    const permissions = await doc.getPermissions()
    signal.throwIfAborted()
    if (permissions && !permissions.has(engine.copyPermission)) {
      return { ...result, quality: 'unavailable', warnings: ['copy-restricted'] }
    }
    try {
      Object.assign(result, await metadata(doc))
    } catch {
      warnings.add('metadata-failed')
    }
    let section = 'body'
    let characters = 0
    let boxes = 0
    let ocrPages = 0
    let imageChecks = 0
    let reader: ReturnType<typeof createOcrReader> | undefined
    let overLimit = false
    for (let page = 1; page <= doc.numPages; page++) {
      // PDF.js may resolve successive pages as microtasks. Let host revocation
      // and other interactive requests run even on an entirely local document.
      if (page % 4 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      signal.throwIfAborted()
      let pdfPage: PDFPageProxy | undefined
      try {
        pdfPage = await doc.getPage(page)
        signal.throwIfAborted()
        const viewport = pdfPage.getViewport({ scale: 1 })
        if (![viewport.width, viewport.height].every(dim => Number.isFinite(dim) && dim > 0)) {
          throw new Error('invalid-geometry')
        }
        const text = await engine.readTextLines(pdfPage, viewport, signal)
        signal.throwIfAborted()
        let lines = text.lines
        let method: 'text' | 'ocr' = 'text'
        if (text.geometryMissing) warnings.add('geometry-unavailable')
        const edge = !text.geometryMissing && lines.length === 1 ? pageNumberEdge(lines[0]!, viewport.height) : undefined
        let needsOcr = !lines.length
        let partial = false
        if (edge) {
          // Bound the extra operator-list work even when OCR is disabled.
          if (++imageChecks > MAX_OCR_PAGES) {
            warnings.add(ocrPages >= MAX_OCR_PAGES ? 'ocr-limit' : 'page-limit')
            partial = true
          } else {
            try {
              needsOcr = await engine.hasPageImage(pdfPage, viewport)
            } catch {
              warnings.add('page-failed')
              partial = true
            }
            signal.throwIfAborted()
          }
        }
        if (needsOcr && ocr) {
          if (reader === undefined) reader = createOcrReader()
          if (!reader) warnings.add('ocr-unavailable')
          else if (++ocrPages > MAX_OCR_PAGES) warnings.add('ocr-limit')
          else {
            const recognized = await reader(bytes, page, viewport, signal).catch(error => {
              signal.throwIfAborted()
              if (error instanceof Error && error.message === 'ocr-languages') {
                reader = null
                warnings.add('ocr-languages')
              } else warnings.add('ocr-failed')
              return []
            })
            // Keep the original number and its exact coordinates. Reading
            // the same number back from the image is not a recovered page.
            const body = edge ? recognized.filter(line =>
              pageNumberEdge(line, viewport.height) !== edge && !coversNumber(line, text.lines[0]!),
            ) : recognized
            if (body.length) {
              lines = body
              method = 'ocr'
              warnings.add('ocr-review')
            }
          }
        }
        if (needsOcr && method === 'text') {
          warnings.add('no-text')
          partial = true
        }
        if (!lines.length) {
          result.failedPages.push(page)
          section = 'body'
          continue
        }
        if (layout) warnings.add(text.horizontal ? 'layout-review' : 'layout-skipped')
        const parsed = pageUnits(lines, page, viewport, section, method, layout && text.horizontal)
        if (edge && method === 'ocr') {
          const number = pageUnits(text.lines, page, viewport, 'body', 'text', false).units[0]!
          if (edge === 'top') parsed.units.unshift(number)
          else parsed.units.push(number)
          parsed.units.forEach((unit, index) => {
            unit.paragraph = index + 1
            unit.unitId = 'page.' + page + '.part.' + unit.paragraph
          })
        }
        for (const unit of parsed.units) {
          characters += unit.text.length
          boxes += unit.boxes.length
        }
        if (result.units.length + parsed.units.length > MAX_UNITS || characters > MAX_CHARACTERS || boxes > MAX_BOXES) {
          warnings.add('document-limit')
          overLimit = true
          for (let i = page; i <= doc.numPages; i++) result.failedPages.push(i)
          break
        }
        if (partial) result.failedPages.push(page)
        section = partial ? 'body' : parsed.section
        result.units.push(...parsed.units)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof RangeError && error.message === 'page-limit') {
          warnings.add('page-limit')
          overLimit = true
        } else warnings.add('page-failed')
        result.failedPages.push(page)
        section = 'body'
      } finally {
        pdfPage?.cleanup()
      }
    }
    result.warnings = [...warnings]
    if (result.units.length) result.quality = result.failedPages.length ? 'partial' : 'text'
    else if (overLimit) result.quality = 'too-large'
    else if (warnings.has('no-text') && !warnings.has('page-failed')) result.quality = 'scan'
    return result
  } catch (error) {
    signal.throwIfAborted()
    const encrypted = error instanceof Error && error.name === 'PasswordException'
    return { ...result, units: [], quality: encrypted ? 'encrypted' : 'damaged' }
  } finally {
    await task?.destroy().catch(() => undefined)
    signal.throwIfAborted()
  }
}
