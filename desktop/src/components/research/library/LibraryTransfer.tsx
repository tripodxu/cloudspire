import { useEffect, useRef, useState } from 'react'
import { DatabaseBackup, Download, RefreshCw, Upload } from 'lucide-react'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import { useTranslation, type TranslationKey } from '@/i18n'
import { commitArchive, exportArchive, importArchive } from './libraryArchive'
import { libraryError, requestId, type LibraryApi, type SourceSelection, type Catalog } from './libraryApi'

type Props = {
  api: LibraryApi; picks: SourceSelection[]; total?: number
  onClose(): void; onUpdated(): void; onInspect(id: string): void
}
type Omitted = { id: string; name?: string }
const formats = {
  bibtex: { ext: 'bib', label: 'BibTeX' },
  ris: { ext: 'ris', label: 'RIS' },
  zotero: { ext: 'json', label: 'Zotero · CSL JSON' },
}

export function LibraryTransfer({ api, picks, total, onClose, onUpdated, onInspect }: Props) {
  const t = useTranslation()
  const [format, setFormat] = useState<keyof typeof formats>('bibtex')
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<TranslationKey>()
  const [receipt, setReceipt] = useState<string>()
  const [omitted, setOmitted] = useState<Omitted[]>([])
  const restoreRequest = useRef<{ file: File; id: string }>()
  const [archive, setArchive] = useState<File>()
  const picker = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController>()
  const [bytes, setBytes] = useState<number>()
  useEffect(() => {
    const cancel = () => active.current?.abort()
    api.signal.addEventListener('abort', cancel, { once: true })
    return () => {
      api.signal.removeEventListener('abort', cancel)
      cancel()
    }
  }, [api])

  function startTransfer() {
    api.signal.throwIfAborted()
    const controller = new AbortController()
    active.current = controller
    setBytes(0)
    return controller.signal
  }
  const ids = [...new Set(picks.map(p => p.id))]
  const count = ids.length || (total ?? 0)

  async function run(key: string, action: () => Promise<string>) {
    if (busy) return
    setBusy(key)
    setError(undefined)
    setReceipt(undefined)
    setOmitted([])
    try {
      setReceipt(await action())
    } catch (cause) {
      if (!api.signal.aborted) {
        if (active.current?.signal.aborted) setReceipt(t('research.library.transferCancelled'))
        else setError(libraryError(cause))
      }
    } finally {
      active.current = undefined
      setBytes(undefined)
      setBusy(undefined)
    }
  }

  async function references() {
    const selected = [...ids]
    if (!selected.length) {
      let offset: number | undefined = 0
      do {
        const page: Catalog = await api.post('catalog', { offset, limit: 100 })
        api.signal.throwIfAborted()
        if (page.total !== total || page.total > 1000 || !page.records.length ||
            page.next !== undefined && page.next !== offset + page.records.length) {
          throw new ApiError(409, 'Selection changed')
        }
        selected.push(...page.records.map(p => p.id))
        offset = page.next
      } while (offset !== undefined && selected.length < 1000)
      if (selected.length !== total || new Set(selected).size !== total) throw new ApiError(409, 'Selection changed')
    }
    const result = await api.post<{ text: string; count?: number; omitted?: Omitted[] }>('export', { ids: selected, format })
    api.signal.throwIfAborted()
    const skipped = result.omitted ?? []
    const count = result.count ?? selected.length
    if (count + skipped.length !== selected.length || !!count !== !!result.text ||
      new Set(skipped.map(item => item.id)).size !== skipped.length || skipped.some(item => !selected.includes(item.id))) {
      throw new ApiError(409, 'Export changed')
    }
    setOmitted(skipped)
    if (!count) return ''
    downloadTextFile(result.text, 'references.' + formats[format].ext, format === 'zotero' ? 'application/json' : 'text/plain;charset=utf-8')
    return t('research.library.exported', { count })
  }

  async function backup() {
    const name = 'paper-library-' + new Date().toISOString().slice(0, 10)
    try {
      const result = await api.post('backup', {})
      api.signal.throwIfAborted()
      downloadTextFile(JSON.stringify(result), name + '.json', 'application/json')
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 413) throw error
      const signal = startTransfer()
      const file = await exportArchive(api, signal, setBytes)
      signal.throwIfAborted()
      downloadTextFile(file, name + '.jsonl', file.type)
    }
    return t('research.library.downloaded')
  }

  async function restoreJson(file: File) {
    if (file.size > 52 * 1024 * 1024) throw new ApiError(413, 'Archive too large')
    const text = await file.text()
    api.signal.throwIfAborted()
    let snapshot
    try { snapshot = JSON.parse(text) } catch { throw new ApiError(400, 'Invalid archive') }
    if (!snapshot?.archive || typeof snapshot.digest !== 'string') throw new ApiError(400, 'Invalid archive')
    if (restoreRequest.current?.file !== file) restoreRequest.current = { file, id: requestId() }
    return commitArchive(api, 'restore', {
      requestId: restoreRequest.current.id, archive: snapshot.archive, digest: snapshot.digest,
    })
  }

  async function restore() {
    if (!archive) throw new ApiError(400, 'No archive')
    const result = archive.name.toLowerCase().endsWith('.jsonl')
      ? await importArchive(api, archive, startTransfer(), setBytes, () => {
        // The final transaction is atomic. Do not offer a late cancel after
        // it has been sent. The library grant still guards the final response.
        active.current = undefined
        setBytes(undefined)
      })
      : await restoreJson(archive)
    api.signal.throwIfAborted()
    restoreRequest.current = undefined
    setArchive(undefined)
    onUpdated()
    return t('research.library.restored', { count: result.count, files: result.rebind.length })
  }

  async function rebuild() {
    const result = await api.post<{ count: number; indexed: boolean }>('rebuild', { requestId: requestId() })
    api.signal.throwIfAborted()
    onUpdated()
    return result.indexed ? t('research.library.rebuilt', { count: result.count }) : t('research.library.noIndex')
  }

  return (
    <Modal open title={t('research.library.data')} width={540} onClose={() => { if (!busy) onClose() }}>
      <div className="divide-y divide-[var(--color-border)] text-[13px]">
        <section className="space-y-3 pb-4">
          <h3 className="font-semibold">{t('research.library.references', { count })}</h3>
          <p className="leading-5 text-[var(--color-text-secondary)]">{t('research.library.exportHint')}</p>
          <div className="flex items-end gap-2">
            <SelectField label={t('research.library.format')} value={format} size="md"
              options={Object.entries(formats).map(([value, { label }]) => ({ value, label }))}
              onChange={value => setFormat(value as keyof typeof formats)} containerClassName="flex-1" />
            <Button icon={<Download size={14} strokeWidth={1.75} />} size="base" disabled={!!busy || count < 1 || count > 1000}
              loading={busy === 'export'} onClick={() => void run('export', references)}>{t('research.library.export')}</Button>
          </div>
          {!!omitted.length && (
            <div className="space-y-1.5">
              <p role="alert" className="text-xs leading-5">{t('research.library.exportOmitted', { count: omitted.length })}</p>
              <ul className="scrollbar-autohide max-h-28 overflow-auto">
                {omitted.map(item => (
                  <li key={item.id}>
                    <Button variant="link" size="sm" disabled={!!busy} onClick={() => onInspect(item.id)}>
                      <span className="truncate">{item.name || item.id}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
        <section className="space-y-3 py-4">
          <h3 className="font-semibold">{t('research.library.snapshot')}</h3>
          <p className="leading-5 text-[var(--color-text-secondary)]">{t('research.library.backupHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="base" icon={<DatabaseBackup size={15} strokeWidth={1.75} />} disabled={!!busy || !total}
              variant="secondary" loading={busy === 'backup'} onClick={() => void run('backup', backup)}>{t('research.library.backup')}</Button>
            <input ref={picker} type="file" accept=".json,.jsonl" hidden aria-label={t('research.library.restoreFile')}
              onChange={e => { setArchive(e.target.files?.[0]); e.target.value = '' }} />
            <Button size="base" variant="secondary" disabled={!!busy || total !== 0} icon={<Upload size={14} strokeWidth={1.75} />}
              onClick={() => picker.current?.click()}>{t('research.library.restoreFile')}</Button>
          </div>
          {bytes !== undefined && (
            <div className="flex items-center justify-between gap-2">
              <span role="status">{t('research.library.transferProgress', { size: (bytes / 1024 ** 2).toFixed(1) })}</span>
              <Button size="sm" variant="secondary" onClick={() => active.current?.abort()}>{t('common.cancel')}</Button>
            </div>
          )}
          {archive && (
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">{archive.name}</span>
              <Button onClick={() => void run('restore', restore)} disabled={!!busy || total !== 0} loading={busy === 'restore'}>
                {t('research.library.restore')}
              </Button>
            </div>
          )}
        </section>
        <section className="space-y-3 py-4">
          <p className="leading-5 text-[var(--color-text-secondary)]">{t('research.library.rebuildHint')}</p>
          <Button size="base" variant="secondary" icon={<RefreshCw size={14} strokeWidth={1.75} />}
            disabled={!!busy || !total} loading={busy === 'rebuild'} onClick={() => void run('rebuild', rebuild)}>
            {t('research.library.rebuild')}
          </Button>
        </section>
      </div>
      {error && <ErrorState size="sm" title={t(error)} />}
      {receipt && <div className="py-2 text-[13px]" role="status">{receipt}</div>}
    </Modal>
  )
}
