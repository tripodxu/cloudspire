import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import {
  AnnotationMode, AnnotationType, getDocument, OPS, PermissionFlag, Util, version, type PageViewport, type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
// In Bun, PDF.js uses its in-process worker. A literal import includes that
// worker in the compiled sidecar, which has no sibling pdf.worker.mjs file.
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api.js'
import { MAX_RESEARCH_UNIT_CHARS } from '../../../../shared/research.js'
import { justifiedCaptions, type PdfLine } from './pdfLayout.js'

export const pdfVersion = version
export const copyPermission = PermissionFlag.COPY

// Built-in CMaps are necessary even for text extraction. The sidecar receives
// the desktop's unpacked assets from buildSidecarEnv. Standalone servers use
// the same files in their own pdfjs-dist installation. No URL or cwd fallback.
function localAssets() {
  const dist = process.env.CLAUDE_H5_DIST_DIR
  if (dist && isAbsolute(dist) && !/^[\\/]{2}/.test(dist)) {
    const base = dist.replace(/\.asar(?=$|[/\\])/, '.asar.unpacked')
    const root = join(base, 'assets', 'pdfjs-' + version)
    if (existsSync(join(root, 'cmaps'))) return root
  }
  try {
    return dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  } catch {
    return undefined
  }
}

const assets = localAssets()

export function openPaper(bytes: Uint8Array, CanvasFactory?: object) {
  return getDocument({
    // A transfer by PDF.js must not detach the original or its fingerprint.
    data: new Uint8Array(bytes),
    ...(CanvasFactory && { CanvasFactory }),
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableRange: true,
    disableStream: true,
    useWorkerFetch: false,
    cMapUrl: assets ? join(assets, 'cmaps') + '/' : undefined,
    cMapPacked: true,
    standardFontDataUrl: assets ? join(assets, 'standard_fonts') + '/' : undefined,
    useWasm: false,
    stopAtErrors: true,
    maxImageSize: 8 * 1024 * 1024,
    verbosity: 0,
  })
}

// Only inspect pages whose entire native text is a margin page number.
// PDF.js may decode images while preparing operators. Keep this off the
// ordinary text path, disable annotations and avoid rendering a second canvas.
export async function hasPageImage(page: PDFPageProxy, viewport: PageViewport) {
  return (await imageBoxes(page, viewport, true)).length > 0
}

// Citations elsewhere on a journal page often have invisible link annotations.
// Render without annotations only when none can affect the proposed pixels.
// Check print-only annotations too. Never follow or return a link target.
export async function clearFigureRegion(
  page: PDFPageProxy, viewport: PageViewport, box: { x: number; y: number; width: number; height: number },
) {
  const annotations = await page.getAnnotations({ intent: 'any' })
  return annotations.every(note => {
    if (note?.annotationType !== AnnotationType.LINK || note.subtype !== 'Link' ||
        note.hasAppearance !== false || note.hasOwnCanvas !== false || note.rotation !== 0 ||
        note.borderStyle?.width !== 0 || note.backgroundColor != null || note.quadPoints != null) return false
    const { rect } = note
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite) ||
        rect[0] >= rect[2] || rect[1] >= rect[3]) return false
    const bounds = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number]
    Util.axialAlignedBoundingBox(rect, viewport.transform, bounds)
    const [x0, y0, x1, y1] = bounds
    if (!bounds.every(Number.isFinite) || x0 < 0 || y0 < 0 || x1 > viewport.width || y1 > viewport.height ||
        x0 >= x1 || y0 >= y1) return false
    // Use the same top-left viewport as the image, retaining a one-unit gap.
    return x1 + 1 < box.x || y1 + 1 < box.y || x0 > box.x + box.width + 1 || y0 > box.y + box.height + 1
  })
}

export async function imageBoxes(page: PDFPageProxy, viewport: PageViewport, scan = false) {
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE })
  // We already extracted a positioned number. An empty display list can
  // mean PDF.js rejected an oversized image, not that this is a text page.
  if (!fnArray.length) throw new Error('missing-page-operators')
  const { width, height } = viewport
  const minArea = scan ? width * height * 0.5 : 0
  const boxes: Array<{ x: number; y: number; width: number; height: number }> = []
  const stack: Array<{ matrix: number[]; clip: number[] | null }> = []
  let matrix = viewport.transform
  let clip: number[] | null = [0, 0, width, height]

  function visibleBounds(rect?: ArrayLike<number>) {
    if (!clip || rect?.length !== 4) return null
    const bounds = [Infinity, Infinity, -Infinity, -Infinity]
    Util.axialAlignedBoundingBox(rect, matrix, bounds)
    return Util.intersect(bounds, clip)
  }

  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i]
    const args = argsArray[i]
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push({ matrix, clip })
      if (op === OPS.paintFormXObjectBegin) {
        if (args[0]) matrix = Util.transform(matrix, args[0])
        if (args[1]) clip = visibleBounds(args[1])
      }
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
      const saved = stack.pop()
      if (!saved) return []
      matrix = saved.matrix
      clip = saved.clip
    } else if (op === OPS.transform) {
      matrix = Util.transform(matrix, args)
    } else if (op === OPS.clip || op === OPS.eoClip) {
      // PDF.js places the clipping path's bounding box on constructPath.
      clip = fnArray[i + 1] === OPS.constructPath ? visibleBounds(argsArray[i + 1][2]) : null
    } else if (op === OPS.paintImageXObject && args[1] >= 128 && args[2] >= 128) {
      // A bitmap paints a unit square. For scan detection, require both the transformed area
      // and its visible bounds to occupy at least half of the page.
      if (Math.abs(matrix[0]! * matrix[3]! - matrix[1]! * matrix[2]!) < minArea) continue
      // A rotated, skewed or clipped image does not define a reliable
      // rectangular figure. Never widen the region to a bounding rectangle.
      if (!scan && (Math.abs(matrix[1]!) > 0.001 || Math.abs(matrix[2]!) > 0.001)) return []
      const visible = visibleBounds([0, 0, 1, 1])
      if (!scan && (!visible || Math.abs(visible[2]! - visible[0]! - Math.abs(matrix[0]!)) > 0.01 ||
          Math.abs(visible[3]! - visible[1]! - Math.abs(matrix[3]!)) > 0.01)) return []
      if (visible && (visible[2]! - visible[0]!) * (visible[3]! - visible[1]!) >= minArea) {
        boxes.push({ x: visible[0]!, y: visible[1]!, width: visible[2]! - visible[0]!, height: visible[3]! - visible[1]! })
        if (scan) return boxes
      }
    }
  }
  return boxes
}

/**
 * A box describes a complete PDF.js text run, not individual glyphs. Transform
 * the corners (including page crop, user units and rotation) to the reader's
 * top-left viewport at scale 1. Unknown geometry falls back to the physical page.
 */
function textBox(item: TextItem, viewport: PageViewport, ascent: number) {
  const [a, b, c, d, x, y] = item.transform
  const len = Math.hypot(a, b)
  if (!len || !item.width || item.dir === 'ttb') return
  const dx = a / len * item.width
  const dy = b / len * item.width
  const top = Number.isFinite(ascent) && ascent > 0 && ascent <= 1.5 ? ascent : 1
  const left = x + c * top
  const upper = y + d * top
  const corners = [
    viewport.convertToViewportPoint(left, upper),
    viewport.convertToViewportPoint(left + dx, upper + dy),
    viewport.convertToViewportPoint(left - c, upper - d),
    viewport.convertToViewportPoint(left + dx - c, upper + dy - d),
  ]
  const xs = corners.map(corner => corner[0]!)
  const ys = corners.map(corner => corner[1]!)
  const minX = Math.max(0, Math.min(...xs))
  const minY = Math.max(0, Math.min(...ys))
  const width = Math.min(viewport.width, Math.max(...xs)) - minX
  const height = Math.min(viewport.height, Math.max(...ys)) - minY
  if (!(width > 0 && height > 0)) return
  return { x: minX, y: minY, width, height }
}

export async function readTextLines(page: PDFPageProxy, viewport: PageViewport, signal: AbortSignal) {
  const reader = page.streamTextContent({ disableNormalization: true }).getReader()
  const lines: PdfLine[] = []
  const fonts = new Map<string, number>()
  let horizontal = page.rotate === 0
  let geometryMissing = false
  let line: PdfLine = { text: '', boxes: [] }
  let runCount = 0
  let characters = 0
  function flush() {
    if (line.text.trim()) lines.push(line)
    line = { text: '', boxes: [] }
  }
  let done = false
  try {
    while (!done) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) {
        done = true
        break
      }
      const { items, styles } = chunk.value as TextContent
      for (const [name, style] of Object.entries(styles)) fonts.set(name, style.ascent)
      for (const item of items) {
        if (!('str' in item)) continue
        characters += item.str.length
        if (++runCount > 16_384 || characters > 262_144 || item.str.length > MAX_RESEARCH_UNIT_CHARS) {
          throw new RangeError('page-limit')
        }
        if (item.str) {
          if (!item.str.isWellFormed() || item.str.includes('\0')) throw new Error('invalid-text')
          const blank = !item.str.trim()
          const fontHeight = Math.hypot(item.transform[2], item.transform[3])
          // PDF.js represents large white gutters as one synthetic space.
          if (blank && item.width > Math.max(16, fontHeight * 1.5)) {
            flush()
            continue
          }
          if (line.text.length + item.str.length > MAX_RESEARCH_UNIT_CHARS) flush()
          const start = line.text.length
          line.text += item.str
          if (!blank) {
            if (item.dir !== 'ltr' || Math.abs(item.transform[1]) > 0.01) horizontal = false
            const box = textBox(item, viewport, fonts.get(item.fontName) ?? 1)
            if (box) line.boxes.push({ ...box, start, end: line.text.length })
            else geometryMissing = true
          }
        }
        if (item.hasEOL) flush()
      }
    }
    flush()
    return { lines: horizontal && !geometryMissing ? justifiedCaptions(lines) : lines, horizontal, geometryMissing }
  } finally {
    // PDF.js requires an Error reason. A concurrently closed worker stream
    // may never acknowledge cancel, so do not wait for that acknowledgement.
    if (!done) void reader.cancel(new Error('paper-read-stopped')).catch(() => undefined)
    reader.releaseLock()
  }
}
