import { deflateSync } from 'node:zlib'
import { buildPdf, type PdfObject } from '../../../../../desktop/src/test/fixtures/pdf.js'

type FixtureOptions = {
  author?: string
  title?: string
  xmp?: { title: string; authors: string[] }
  rotation?: number
  lineStep?: number
  externalAction?: boolean
  predefinedCMap?: boolean
  missingPage?: number
  encrypted?: boolean
  paddingBytes?: number
  rasterBackground?: true | 'thumbnail' | 'clipped' | 'oversized'
}

const hex = (value: number) => value.toString(16).padStart(4, '0')
const utf16 = (value: string) => value.split('').map(char => hex(char.charCodeAt(0))).join('')
const stream = (data: string) => ({ dict: '', data: new TextEncoder().encode(data) })

// A real bitmap with contrasting halves. The synthetic header and footer
// must not affect any bytes of a correctly cropped figure.
type FigureStyle = 'single' | 'pair' | 'blank' | 'reverse' | 'dense' | 'clipped' | 'overlay'

export function createFigurePdf(margin: string | string[] = 'Private margin', variant: FigureStyle = 'single', annotations: string[] = []) {
  const data = Buffer.alloc(320 * 160 * 3)
  for (let i = 0; i < data.length / 3; i++) data[i * 3 + ((i % 320 < 160) !== (variant === 'reverse') ? 0 : 2)] = 255
  if (variant === 'dense') {
    let state = 42
    for (let i = 0; i < data.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      data[i] = state >>> 24
    }
  }
  const paint = (x: number, width: number) => 'q ' + width + ' 0 0 160 ' + x + ' 440 cm /Picture Do Q'
  const image = variant === 'pair' ? paint(85, 148) + '\n' + paint(257, 148)
    : variant === 'clipped' ? 'q 85 440 250 155 re W n ' + paint(85, 320) + ' Q'
    : variant === 'overlay' ? paint(85, 320) + '\nq 0 1 0 rg 225 510 20 20 re f Q'
    : variant === 'blank' ? '' : paint(85, 320)
  const text = (y: number, value: string) => 'BT /F1 12 Tf 85 ' + y + ' Td (' + value + ') Tj ET'
  const header = Array.isArray(margin) ? margin.map((value, i) => text(755 - i * 14, value)) : [text(755, margin)]
  const footer = typeof margin === 'string' ? margin : 'Footer'
  const annots = annotations.length ? ' /Annots [' + annotations.map((_, i) => (i + 7) + ' 0 R').join(' ') + ']' : ''
  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> /XObject << /Picture 6 0 R >> >> /Contents 4 0 R${annots} >>`,
    stream([image, ...header, text(420, 'Figure 3. Contrasting classes'), text(20, footer)].join('\n')),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    {
      dict: '/Type /XObject /Subtype /Image /Width 320 /Height 160 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode',
      data: deflateSync(data),
    },
    ...annotations,
  ])
}

// Two positioned runs in a single table header. The 12 point gutter is
// smaller than the one in the data rows and is read as an ordinary space.
export function createWrappedTablePdf() {
  const lines: [number, number, string][] = [
    [40, 710, 'Table 2. Observed variation in the daily'],
    [40, 698, 'probability of freezing.'],
    [72, 672, 'Depth (m)'], [138, 672, 'Probability'],
    [72, 655, '0.1'], [138, 655, '85 %'],
    [72, 643, '0.5'], [138, 643, '62 %'],
    [40, 602, 'New paragraph below the table.'],
  ]
  return createPositionedPdf(lines)
}

export function createPositionedPdf(lines: [number, number, string][]) {
  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    stream(lines.map(([x, y, text]) => `BT /F1 10 Tf ${x} ${y} Td (${text}) Tj ET`).join('\n')),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
  ])
}

/**
 * A fresh test PDF. Each input row is a line, a tab separates columns.
 * Empty pages carry a raster image without text. For multilingual extraction
 * fixtures the embedded ToUnicode CMap supplies the exact source glyph map.
 */
export function createSyntheticPdf(pages: string[][], options: FixtureOptions = {}): Uint8Array {
  const symbols = new Set(pages.flat().join(''))
  const unicode = [...symbols].some(char => char.codePointAt(0)! > 127)
  const codes = new Map([...symbols].map((char, index) => [char, hex(index + 1)]))
  const imageId = 3 + pages.length * 2
  const fontId = imageId + (options.rasterBackground ? 1 : 0)
  const image = options.rasterBackground ? ` /XObject << /Scan ${imageId} 0 R >>` : ''
  const objects: PdfObject[] = [
    options.externalAction
      ? '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /URI /URI (https://fixture.invalid) >> >>'
      : '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] >>`,
  ]
  for (const [i, page] of pages.entries()) {
    const step = options.lineStep ?? 20
    const height = Math.max(792, 64 + (page.length - 1) * step)
    const width = page.some(row => row.includes('\t')) ? 612
      : Math.min(1_800, page.reduce((w, row) => Math.max(w, 64 + 10 * row.length), 612))
    const commands = page.flatMap((line, row) => line.split('\t').map((text, column) => {
      const data = options.predefinedCMap ? utf16(text)
        : unicode ? [...text].map(c => codes.get(c)).join('') : Buffer.from(text).toString('hex')
      return `BT /F1 12 Tf ${32 + column * 300} ${height - 42 - row * step} Td <${data}> Tj ET`
    }))
    if (options.rasterBackground) {
      const matrix = options.rasterBackground === 'thumbnail' ? '72 0 0 96 48 60' : `${width} 0 0 ${height} 0 0`
      const clip = options.rasterBackground === 'clipped' ? '48 60 72 96 re W n ' : ''
      commands.unshift(`q ${clip}${matrix} cm /Scan Do Q`)
    }
    objects.push(
      options.missingPage === i + 1 ? 'null' :
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${options.rotation ?? 0} /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${fontId} 0 R >>${image} >> >>`,
      stream(commands.join('\n') || 'q 120 0 0 120 40 40 cm BI /W 1 /H 1 /BPC 8 /CS /G ID # EI Q'),
    )
  }
  if (options.rasterBackground) {
    // Identical bitmap, different placement. A high pixel count does not
    // imply that the image contains the page's main content.
    const [width, height] = options.rasterBackground === 'oversized' ? [3000, 3000] as const : [612, 792] as const
    const pixels = new Uint8Array(width * height).fill(255)
    for (let y = 132; y < 632; y += 20) pixels.fill(0, y * width + 48, y * width + 512)
    objects.push({
      dict: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
      data: deflateSync(pixels),
    })
  }
  if (options.predefinedCMap) {
    objects.push(
      `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${fontId + 1} 0 R] >>`,
      '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /DW 1000 >>',
    )
  } else if (unicode) {
    const glyphs = [...codes].map(([char, code]) => `<${code}> <${utf16(char)}>`)
    const mappings: string[] = []
    for (let i = 0; i < glyphs.length; i += 100) {
      const group = glyphs.slice(i, i + 100)
      mappings.push(`${group.length} beginbfchar\n${group.join('\n')}\nendbfchar`)
    }
    objects.push(
      `<< /Type /Font /Subtype /Type0 /BaseFont /CloudTest /Encoding /Identity-H /DescendantFonts [${fontId + 1} 0 R] /ToUnicode ${fontId + 2} 0 R >>`,
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /CloudTest /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 530 >>',
      stream(`begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${mappings.join('\n')}\nendcmap`),
    )
  } else {
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  }
  if (options.xmp) {
    const encode = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    const values = options.xmp.authors.map(name => '<rdf:li>' + encode(name) + '</rdf:li>').join('')
    const data = stream('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">' +
      encode(options.xmp.title) + '</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq>' +
      values + '</rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>')
    objects.push({ ...data, dict: '/Type /Metadata /Subtype /XML' })
    objects[0] = String(objects[0]).replace('/Catalog', '/Catalog /Metadata ' + objects.length + ' 0 R')
  }
  // An unused, valid stream exercises large managed files without loading an image.
  if (options.paddingBytes) objects.push({ dict: '', data: new Uint8Array(options.paddingBytes) })
  objects.push(`<< /Title <feff${utf16(options.title ?? '')}> /Author <feff${utf16(options.author ?? '')}> >>`)
  let trailer = `/Info ${objects.length} 0 R`
  if (options.encrypted) {
    // A synthetic locked file. No passwords, external fixtures or decryption.
    const padding = '00'.repeat(32)
    objects.push(`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${padding}> /U <${padding}> >>`)
    trailer += ` /Encrypt ${objects.length} 0 R /ID [<ab12> <ab12>]`
  }
  const pdf = Buffer.from(buildPdf(objects)).toString('latin1')
  return Buffer.from(pdf.replace('trailer\n<<', `trailer\n<< ${trailer}`), 'latin1')
}
