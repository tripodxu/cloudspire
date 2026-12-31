import { useEffect, useRef, useState } from 'react'
import { BookOpen, FileCheck2, FilePlus2, FileText, Link2Off, ScanText } from 'lucide-react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { Modal } from '@/components/ui/Modal'
import { useTranslation, type TranslationKey } from '@/i18n'
import { type Attachment, type LibraryApi, type ParseOptions } from './libraryApi'

type Props = {
  api: LibraryApi
  files: Attachment[]
  selected?: readonly string[]
  match?: { file: Attachment; page: number }
  busy: boolean
  error?: TranslationKey
  onAdd(relinkSourceId?: string): void
  onRead(file: Attachment, pdf: boolean): void
  onReparse(file: Attachment, options: ParseOptions): Promise<boolean>
  onRevoke(file: Attachment): void
}

const warnings = [
  'copy-restricted', 'metadata-failed', 'geometry-unavailable', 'ocr-unavailable', 'ocr-limit', 'ocr-languages',
  'ocr-failed', 'ocr-review', 'no-text', 'layout-review', 'layout-skipped', 'document-limit', 'page-limit', 'page-failed',
] as const

export function PaperAttachments({ api, files, match, selected, busy, error, onAdd, onRead, onReparse, onRevoke }: Props) {
  const t = useTranslation()
  const ordered = match ? [match.file, ...files.filter(item => item !== match.file)] : files
  const [target, setTarget] = useState<Attachment>()
  const [options, setOptions] = useState<ParseOptions>({ layout: false, ocr: false })
  const [ocr, setOcr] = useState(false)
  const [failed, setFailed] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const pending = useRef<AbortController>()
  useEffect(() => () => pending.current?.abort(), [api])
  async function configure(file: Attachment) {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const current = () => !controller.signal.aborted && !api.signal.aborted
    setFailed(false)
    setSubmitted(false)
    setTarget(file)
    setOptions({ layout: file.options.layout, ocr: false })
    setOcr(false)
    try {
      const capabilities = await api.get<{ ocr: { available: boolean } }>('capabilities', controller.signal)
      if (current()) setOcr(capabilities.ocr.available)
    } catch {
      if (current()) setFailed(true)
    }
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">{t('research.library.attachments')}</h3>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAdd()} icon={<FilePlus2 size={14} strokeWidth={1.75} />}>
          {t('research.library.addFile')}
        </Button>
      </div>
      {!files.some(f => !f.revoked) && <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.library.metadataHint')}</p>}
      {ordered.map(file => {
        const picked = selected?.includes(file.sourceId)
        const FileIcon = picked ? FileCheck2 : FileText
        return (
          <div key={file.sourceId} className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <FileIcon size={16} strokeWidth={1.75} aria-hidden="true"
                className={picked ? 'shrink-0 text-[var(--color-brand)]' : 'shrink-0 text-[var(--color-text-secondary)]'} />
              <span className="min-w-0 flex-1 basis-28 truncate text-[13px] font-medium" title={file.name}>{file.name}</span>
              <Badge size="xs" tone={file.revoked ? 'neutral' : file.quality === 'text' ? 'success' : 'warning'}>
                {file.revoked ? t(file.pendingScope ? 'research.library.pendingRelink' : 'research.library.revoked') :
                  t(`research.library.quality.${file.quality}`)}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-[var(--color-text-secondary)]">
              {file === match?.file && <Badge size="xs" tone="info">{t('research.library.matchPage', { page: match.page })}</Badge>}
              <span>{t('research.library.pages', { count: file.pageCount })}</span>
              <span>{t('research.library.paragraphs', { count: file.count })}</span>
              <span>{t(`research.library.storage.${file.storage}`)}</span>
              <span>{new Date(file.importedAt).toLocaleDateString()}</span>
            </div>
            {file.revoked && file.pendingScope && (
              <p className="text-xs leading-5 text-[var(--color-text-secondary)]">
                {t('research.library.relinkHint')}
                {file.options.layout && ' · ' + t('research.library.ingest.layout')}
                {file.options.ocr && ' · ' + t('research.library.ingest.ocr')}
                <Button variant="link" size="sm" disabled={busy} onClick={() => onAdd(file.sourceId)}>
                  {t('research.library.relink')}
                </Button>
              </p>
            )}
            {!file.revoked && (
              <>
                {file.failedPages.length > 0 && <p className="text-xs text-[var(--color-error)]">{t('research.library.failedPages', { pages: file.failedPages.join(', ') })}</p>}
                {warnings.filter(key => file.warnings.includes(key)).map(key => (
                  <p key={key} className="text-xs leading-5 text-[var(--color-text-secondary)]">
                    {t(`research.library.warning.${key}`)}
                  </p>
                ))}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant={picked ? 'tonal' : 'secondary'} icon={<BookOpen size={14} strokeWidth={1.75} />}
                    disabled={busy || (!file.count && file.quality !== 'scan')} onClick={() => onRead(file, false)}>
                    {t(picked ? 'research.library.readingTab' : 'research.library.selectRead')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRead(file, true)}>
                    {t(picked ? 'research.library.original' : 'research.library.selectPdf')}
                  </Button>
                  <span className="flex-1" />
                  <IconButton size="sm" icon={<ScanText />} label={t('research.library.reparse')} disabled={busy} onClick={() => void configure(file)} />
                  <IconButton size="sm" icon={<Link2Off />} hoverTone="danger" label={t('research.library.revoke')} disabled={busy} onClick={() => onRevoke(file)} />
                </div>
                <details className="break-all text-xs leading-5 text-[var(--color-text-secondary)]">
                  <summary className="cursor-pointer rounded-[var(--radius-xs)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
                    {t('research.library.parser')}
                  </summary>
                  <div className="select-text pt-1">{file.parser}</div>
                  <div className="select-text py-1">{t('connectors.trust.hashLabel')} · {file.fingerprint}</div>
                  <div className="select-text">{t('research.library.revision')} · {file.revision}</div>
                </details>
              </>
            )}
          </div>
        )
      })}
      {target && (
        <Modal open title={t('research.library.reparse')} onClose={() => { if (!busy) { pending.current?.abort(); setTarget(undefined) } }} width={440}>
          <div className="flex flex-col gap-4">
            <p className="text-sm leading-6">{t('research.library.reparseHint')}</p>
            <Checkbox label={t('research.library.ingest.layout')} checked={options.layout} disabled={busy}
              onChange={e => setOptions({ ...options, layout: e.target.checked })} />
            <Checkbox label={t('research.library.ingest.ocr')} checked={options.ocr} disabled={!ocr || busy}
              description={!ocr && t('research.library.ingest.noOcr')}
              onChange={e => setOptions({ ...options, ocr: e.target.checked })} />
            {failed && <ErrorState title={t('research.library.error')} size="sm" />}
            {!failed && submitted && error && <ErrorState title={t(error)} size="sm" />}
            <Button loading={busy} disabled={failed} onClick={async () => {
              setSubmitted(true)
              if (await onReparse(target, options)) setTarget(undefined)
            }}>{t('research.library.reparse')}</Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
