import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchesEvidenceQuote } from '../../../../services/research/evidence.js'
import { PAPER_TOOL_RESULT_BYTES, type PaperToolRequest } from '../../../../tools/ResearchLibraryTool/input.js'
import { isCompiledImageProcessorUrl } from '../../../../tools/FileReadTool/imageProcessor.js'
import { isInBundledMode } from '../../../../utils/bundledMode.js'
import { isFigureLabel, uniquePrintedFigure } from './figures.js'
import { textBounds } from './figureTables.js'
import { fingerprint } from './model.js'
import { selected, type PaperAccess } from './reading.js'
import { originalBytes } from './source.js'

type Request = Extract<PaperToolRequest, { action: 'inspectFigure' }>
type Box = { x: number; y: number; width: number; height: number }
type Canvas = import('@napi-rs/canvas').Canvas

// Neither cwd, NODE_PATH nor a project-installed renderer is trusted. Check
// both the JS wrapper and the platform binary before running any native code.
function trustedFactory() {
  if (process.env.NAPI_RS_NATIVE_LIBRARY_PATH || process.env.NAPI_RS_FORCE_WASI) return
  const compiled = isInBundledMode() || isCompiledImageProcessorUrl(import.meta.url)
  const root = compiled ? resolve(dirname(process.execPath), '../..')
    : resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')
  if (compiled && basename(root) !== 'app.asar.unpacked') return
  const folder = join(root, 'node_modules', '@napi-rs')
  const require = createRequire(join(folder, 'canvas', 'index.js'))
  const binding = [process.platform, process.arch,
    process.platform === 'win32' ? 'msvc' : process.platform === 'linux' ? 'gnu' : ''].filter(Boolean).join('-')
  try {
    for (const [name, entry] of [['canvas', 'index.js'], ['canvas-' + binding, 'skia.' + binding + '.node']] as const) {
      const expected = join(folder, name, entry)
      const meta = JSON.parse(readFileSync(join(folder, name, 'package.json'), 'utf8'))
      if (meta.name !== '@napi-rs/' + name || meta.version !== '1.0.9' || meta.main !== entry ||
          realpathSync(require.resolve('@napi-rs/' + name)) !== expected) return
    }
    const renderer = require(join(folder, 'canvas', 'index.js')) as typeof import('@napi-rs/canvas')
    // In the compiled sidecar PDF.js cannot resolve canvas from its virtual
    // module URL. CanvasFactory supplies surfaces, but glyphs and overlays
    // still use these globals. Match its Node setup with the verified copy.
    for (const key of ['Path2D', 'DOMMatrix'] as const) {
      if (Reflect.get(globalThis, key) == null) {
        Object.defineProperty(globalThis, key, { value: renderer[key], configurable: true, writable: true })
      }
    }
    const { createCanvas } = renderer
    const limit = (w: number, h: number) => {
      if (w <= 0 || h <= 0 || w * h > 8 * 1024 * 1024) throw new Error('Canvas limit')
    }
    return class LocalCanvas {
      create(w: number, h: number) {
        limit(w, h)
        const canvas = createCanvas(w, h)
        return { canvas, context: canvas.getContext('2d') }
      }
      reset({ canvas }: { canvas: Canvas }, w: number, h: number) {
        limit(w, h)
        canvas.width = w
        canvas.height = h
      }
      destroy({ canvas }: { canvas: Canvas }) {
        canvas.width = canvas.height = 1
      }
    }
  } catch { return }
}

// Only accept a single complete paint directly above its printed caption.
// A full-page scan, composite panel, vector-only page or ambiguous neighbor
// cannot be replaced by a page screenshot or a model-provided rectangle.
function regionAbove(boxes: Box[], caption: Box, width: number, height: number) {
  const near = boxes.filter(box => {
    const gap = caption.y - (box.y + box.height)
    return gap >= -1 && gap <= 3 * caption.height
  })
  if (near.length !== 1) return
  const box = near[0]!
  if (box.width < 64 || box.height < 48 || box.width * box.height > width * height * 0.45 ||
      box.x < width * 0.025 || box.x + box.width > width * 0.975 ||
      box.y < height * 0.04 || box.y + box.height > height * 0.96 ||
      caption.x + caption.width <= box.x || caption.x >= box.x + box.width) return
  if (boxes.some(other => other !== box && other.x < box.x + box.width && other.x + other.width > box.x &&
      other.y < box.y + box.height && other.y + other.height > box.y)) return
  return box
}

export async function inspectFigure(op: PaperAccess, input: Request) {
  const { ref } = input
  const { sourceId, unitId, start, end } = ref
  const { attachment } = selected(op, sourceId)
  const stamp = op.store.readStamp()
  const source = op.store.source(sourceId)
  const unit = op.store.unit(sourceId, unitId)
  const unavailable = { status: 'unavailable' as const }
  if (!attachment || !source || !unit || ref.scopeId !== op.store.scopeId || ref.revision !== attachment.revision ||
      !matchesEvidenceQuote(ref, unit.text.slice(start, end)) || !isFigureLabel(unit, start, end)) return unavailable
  const { page } = unit
  const review = { status: 'review' as const, ref, page, label: unit.text.slice(start, end), imageRead: false, rawDataRead: false }
  const caption = textBounds({ unit, start: 0, end: unit.text.length })
  if (!caption || attachment.failedPages.includes(page)) return review
  const check = () => {
    op.check()
    selected(op, sourceId)
    if (op.store.readStamp() !== stamp) throw new Error('Library changed')
  }
  if (!await uniquePrintedFigure(op, sourceId, attachment.count, unit, check)) {
    check()
    return review
  }
  const bytes = await originalBytes(op.store, source, op.external, op.signal).catch(() => null)
  check()
  if (!bytes) return unavailable
  const factory = trustedFactory()
  const engine = await import('./pdfEngine.js').catch(() => null)
  if (!engine) return review
  const task = engine.openPaper(bytes, factory)
  const stop = () => { void task.destroy().catch(() => {}) }
  op.signal.addEventListener('abort', stop, { once: true })
  try {
    const doc = await task.promise
    const rights = await doc.getPermissions()
    check()
    if (rights && !rights.has(engine.copyPermission)) return unavailable
    const sheet = await doc.getPage(page)
    const viewport = sheet.getViewport({ scale: 1 })
    const { width, height } = viewport
    if (viewport.rotation || width !== unit.pageWidth || height !== unit.pageHeight) return review
    const bounds = regionAbove(await engine.imageBoxes(sheet, viewport), caption, width, height)
    check()
    if (!bounds || !await engine.clearFigureRegion(sheet, viewport, bounds)) return review
    const location = { ...review, bounds, pageWidth: width, pageHeight: height }
    if (!factory) return { ...location, reason: 'renderer-unavailable' as const }
    const region = fingerprint(JSON.stringify([op.grantId, ref.digest, attachment.fingerprint, bounds]))
    if (!input.region) return { ...location, status: 'located' as const, region }
    if (input.region !== region) return unavailable

    // Render the displayed composition, never extract a hidden PDF image.
    // Fractional edges round inwards. No file, page screenshot or OCR pass.
    const painter = new factory()
    let scale = Math.min(2, 960 / Math.max(bounds.width, bounds.height))
    const limit = (PAPER_TOOL_RESULT_BYTES - 4096) * 0.75
    for (let attempt = 0; attempt < 3; attempt++) {
      const x = Math.ceil(bounds.x * scale)
      const y = Math.ceil(bounds.y * scale)
      const w = Math.floor((bounds.x + bounds.width) * scale) - x
      const h = Math.floor((bounds.y + bounds.height) * scale) - y
      if (w < 64 || h < 48) break
      const target = painter.create(w, h)
      try {
        await sheet.render({
          canvas: target.canvas as unknown as HTMLCanvasElement, viewport: sheet.getViewport({ scale }),
          transform: [1, 0, 0, 1, -x, -y], annotationMode: 0,
        }).promise
        check()
        const buffer = target.canvas.toBuffer('image/png')
        if (buffer.length > limit) {
          scale *= Math.sqrt(limit / buffer.length) * 0.87
          continue
        }
        if (source.external && !await originalBytes(op.store, source, op.external, op.signal)) return unavailable
        check()
        return { ...location, status: 'rendered' as const, png: buffer.toString('base64'), digest: fingerprint(buffer) }
      } finally {
        painter.destroy(target)
      }
    }
    return { ...location, reason: 'image-limit' as const }
  } catch {
    check()
    return review
  } finally {
    op.signal.removeEventListener('abort', stop)
    await task.destroy().catch(() => {})
    check()
  }
}
