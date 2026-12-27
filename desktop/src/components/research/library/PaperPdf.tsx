import { useMemo, useState } from 'react'
import { PanelMessage } from '@/components/workspace/surfaces/PanelMessage'
import { DocumentFailure } from '@/components/workspace/surfaces/document/DocumentFailure'
import { defaultPdfEngine } from '@/components/workspace/surfaces/document/pdfEngine'
import { PDF_CSS_UNITS, type PageSize } from '@/components/workspace/surfaces/document/pdfLayout'
import { PdfViewer, pdfFailureMessage, type PdfViewerProps } from '@/components/workspace/surfaces/document/PdfViewer'
import { usePdfDocument } from '@/components/workspace/surfaces/document/usePdfDocument'
import { useTranslation } from '@/i18n'

type PaperPdfProps = {
  blob: Blob
  name: string
  anchor?: {
    page: number
    pageWidth?: number
    pageHeight?: number
    boxes: Array<{ x: number; y: number; width: number; height: number }>
  }
}

/** The extractor uses the rotated viewport at scale 1. Legacy anchors may lack its size. */
function pageTarget(anchor: PaperPdfProps['anchor'], sizes?: PageSize[]): PdfViewerProps['pageTarget'] {
  if (!anchor || !sizes) return
  const page = anchor.page
  const size = sizes[page - 1]
  if (!size) return
  const width = anchor.pageWidth ?? size.width / PDF_CSS_UNITS
  const height = anchor.pageHeight ?? size.height / PDF_CSS_UNITS
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) return { page }
  const boxes = anchor.boxes.filter(box =>
    [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.x >= 0 && box.y >= 0 && box.x < width && box.y < height && box.width > 0 && box.height > 0,
  )
  const first = boxes[0]
  if (!first) return { page }
  return {
    page,
    center: {
      x: (first.x + Math.min(first.width, width - first.x) / 2) / width,
      y: (first.y + Math.min(first.height, height - first.y) / 2) / height,
    },
    overlay: (
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox={'0 0 ' + width + ' ' + height}
        preserveAspectRatio="none"
        fill="var(--color-document-selection)"
      >
        {boxes.map(({ x, y, width, height }, index) => (
          <rect key={index} x={x} y={y} width={width} height={height} />
        ))}
      </svg>
    ),
  }
}

function OpenPaper({ blob, name, anchor }: PaperPdfProps) {
  const t = useTranslation()
  const { current, error, retry } = usePdfDocument(defaultPdfEngine, blob)
  const [zoom, setZoom] = useState<number>()
  const target = useMemo(() => pageTarget(anchor, current?.sizes), [anchor, current?.sizes])

  if (error) {
    return (
      <DocumentFailure
        absolutePath=""
        message={pdfFailureMessage(error, t)}
        onRetry={error.kind === 'unavailable' ? retry : undefined}
      />
    )
  }
  if (!current) return <PanelMessage busy message={t('workspace.document.loading')} />
  if (anchor && !target) return <DocumentFailure absolutePath="" message={t('workspace.pdf.pageFailed')} />

  // A display name is never a system-open target, even if it looks like a path.
  return (
    <PdfViewer
      doc={current.doc}
      sizes={current.sizes}
      path={name.split(/[\\/]/).filter(Boolean).pop() || t('workspace.pdf.pages')}
      absolutePath=""
      pageTarget={target}
      zoom={zoom}
      onZoomChange={setZoom}
      initialView={undefined}
      refreshError={null}
    />
  )
}

export function PaperPdf(props: PaperPdfProps) {
  // The workspace keeps its old drawing during live file refreshes. For a paper
  // that could expose a different attachment, even with identical names/sizes.
  const [source, setSource] = useState({ blob: props.blob, key: 0 })
  if (source.blob !== props.blob) {
    setSource({ blob: props.blob, key: source.key + 1 })
    return null
  }
  return <OpenPaper key={source.key} {...props} />
}
