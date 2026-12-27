import { useEffect, useState } from 'react'
import { FileCheck2, ScanText } from 'lucide-react'
import { ErrorState } from '@/components/ui/ErrorState'
import { LoadingState } from '@/components/ui/LoadingState'
import { Modal } from '@/components/ui/Modal'
import { useTranslation, type TranslationKey } from '@/i18n'
import { libraryError, type LibraryApi, type Verified, type EvidenceRef } from './libraryApi'
import { PaperPdf } from './PaperPdf'
import { anchorLabel } from './PaperReader'

type Props = { api: LibraryApi; authorized: boolean; sourceId: string; evidence?: EvidenceRef; onClose(): void }

export function OriginalView({ api, authorized, sourceId, evidence, onClose }: Props) {
  const t = useTranslation()
  const [original, setOriginal] = useState<{ blob: Blob; mark?: Verified }>()
  const [error, setError] = useState<TranslationKey>()
  useEffect(() => {
    function revoke() {
      setOriginal(undefined)
      setError('research.library.unavailable')
    }
    if (!authorized || api.signal.aborted) {
      revoke()
      return
    }
    api.signal.addEventListener('abort', revoke, { once: true })
    const controller = new AbortController()
    const signal = AbortSignal.any([api.signal, controller.signal])
    setOriginal(undefined)
    setError(undefined)
    async function open() {
      if (signal.aborted) return
      const mark = evidence ? await api.locate(evidence, signal) : undefined
      if (signal.aborted) return
      if (evidence && !mark) {
        setError('research.library.unavailable')
        return
      }
      if (mark && (mark.status !== 'verified' || !evidence || mark.ref.sourceId !== sourceId ||
          mark.ref.kind !== 'paper' || mark.ref.sourceId !== evidence.sourceId ||
          mark.ref.scopeId !== evidence.scopeId || mark.ref.revision !== evidence.revision ||
          mark.ref.unitId !== evidence.unitId || mark.ref.digest !== evidence.digest ||
          mark.ref.start !== evidence.start || mark.ref.end !== evidence.end ||
          mark.quote.length !== evidence.end - evidence.start)) {
        setError(mark.status === 'stale' ? 'research.library.stale' : 'research.library.unavailable')
        return
      }
      const blob = await api.file(sourceId, signal)
      if (!signal.aborted) setOriginal({ blob, mark })
    }
    void open().catch(cause => { if (!signal.aborted) setError(libraryError(cause)) })
    return () => {
      api.signal.removeEventListener('abort', revoke)
      controller.abort()
    }
  }, [api, authorized, sourceId, evidence])
  const issue = authorized && !api.signal.aborted ? error : 'research.library.unavailable'
  return (
    <Modal open onClose={onClose} title={t('research.library.original')} width={1024}>
      <div className="flex h-[66vh] min-h-0 flex-col gap-2">
        {issue ? <ErrorState title={t(issue)} />
          : !original ? <LoadingState label={t('common.loading')} />
          : (
            <>
              {original.mark && (
                <div className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-3 text-[13px]">
                  {original.mark.anchor.method === 'ocr'
                    ? <ScanText className="mt-0.5 shrink-0" size={16} strokeWidth={1.75} aria-hidden="true" />
                    : <FileCheck2 className="mt-0.5 shrink-0 text-[var(--color-success)]" size={16} strokeWidth={1.75} aria-hidden="true" />}
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-medium text-[var(--color-text-secondary)]">
                      {anchorLabel(t, original.mark.anchor)}
                    </p>
                    <blockquote className="scrollbar-autohide max-h-20 overflow-auto whitespace-pre-wrap break-words leading-5">{original.mark.quote}</blockquote>
                  </div>
                </div>
              )}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)]">
                <PaperPdf blob={original.blob} name={t('research.library.original')} anchor={original.mark?.anchor} />
              </div>
            </>
          )}
      </div>
    </Modal>
  )
}
