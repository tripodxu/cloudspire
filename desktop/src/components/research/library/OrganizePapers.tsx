import { useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation, type TranslationKey } from '@/i18n'
import { statuses } from '@/components/research/library/CatalogPane'
import { libraryError, requestId, type Labels, type LibraryApi, type SourceSelection } from '@/components/research/library/libraryApi'

const fields = ['collections', 'tags', 'categories', 'topics'] as const
type Group = typeof fields[number]
type Changes = Partial<Pick<Labels, Group | 'folder' | 'status'>>
type Receipt = { total: number; changedIds: string[] }
type Props = {
  api: LibraryApi
  picks: SourceSelection[]
  names: string[]
  current: boolean
  linked: boolean
  onClose(): void
  onApplied(receipt: Receipt): void
}

export function OrganizePapers({ api, picks, names, current, linked, onClose, onApplied }: Props) {
  const t = useTranslation()
  const form = useId()
  const [folder, setFolder] = useState('')
  const [status, setStatus] = useState<Labels['status'] | ''>('')
  const [mode, setMode] = useState<'add' | 'remove'>('add')
  const [groups, setGroups] = useState<Partial<Record<Group, string>>>({})
  const [error, setError] = useState<TranslationKey>()
  const [busy, setBusy] = useState(false)
  const attempt = useRef<{ key: string; id: string }>()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const changes: Changes = {}
  const invalid = new Set<Group | 'folder'>()
  if (folder.trim()) changes.folder = folder.trim()
  if (changes.folder && changes.folder.length > 512) invalid.add('folder')
  if (status) changes.status = status
  for (const field of fields) {
    const lines = (groups[field] ?? '').split(/[\r\n]+/u).map(name => name.trim()).filter(Boolean)
    const unique = [...new Set(lines)]
    if (unique.length > 128 || unique.some(name => name.length > 512)) invalid.add(field)
    if (unique.length) changes[field] = unique
  }
  const problem = current ? error : 'research.library.changed'
  const disabled = busy || !current || api.signal.aborted
  const canApply = !disabled && picks.length > 0 && !invalid.size && Object.keys(changes).length > 0

  async function apply() {
    if (!canApply || api.signal.aborted) return
    setBusy(true)
    setError(undefined)
    try {
      const body = { expectedPicks: picks, mode, changes }
      const key = JSON.stringify(body)
      if (attempt.current?.key !== key) attempt.current = { key, id: requestId() }
      // A lost response may already have retired the changed picks. Resend
      // the same command so the server can return its original receipt.
      const result = await api.post<Receipt>('organize', { requestId: attempt.current.id, ...body })
      if (!mounted.current || api.signal.aborted) return
      const editions = new Set(picks.map(p => p.id))
      if (result?.total !== editions.size || !Array.isArray(result.changedIds) ||
          result.changedIds.some(id => !editions.has(id)) || new Set(result.changedIds).size !== result.changedIds.length) {
        throw new ApiError(503, 'Invalid organization receipt')
      }
      onApplied(result)
    } catch (cause) {
      if (mounted.current && !api.signal.aborted) setError(libraryError(cause))
    } finally {
      if (mounted.current && !api.signal.aborted) setBusy(false)
    }
  }

  return (
    <Modal open title={t('research.library.organize')} width={580} onClose={() => { if (!busy) onClose() }}
      footer={(
        <div className="flex w-full flex-col gap-2">
          {problem && <ErrorState size="sm" title={t(problem)} />}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" form={form} disabled={!canApply} loading={busy}>{t('research.library.organizeApply')}</Button>
          </div>
        </div>
      )}>
      <form id={form} className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void apply() }}>
        <p className="text-[13px] leading-5 text-[var(--color-text-secondary)]">{t('research.library.organizeHint')}</p>
        {linked && <p className="text-[13px] font-medium">{t('research.library.linked')}</p>}
        <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-container)] px-3 py-2">
          <h3 className="text-xs font-semibold">{t('research.library.selected', { count: picks.length })}</h3>
          <ul className="scrollbar-autohide mt-1 max-h-28 overflow-auto text-xs leading-5 text-[var(--color-text-secondary)]">
            {picks.map((pick, index) => <li className="break-words" key={pick.sourceId}>{names[index]}</li>)}
          </ul>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Input label={t('research.library.folder')} size="md" value={folder} disabled={disabled}
            error={invalid.has('folder') ? t('research.library.tooLarge') : undefined}
            onChange={event => setFolder(event.target.value)} />
          <SelectField label={t('research.library.status')} size="md" value={status} disabled={disabled} onChange={setStatus}
            options={[{ value: '', label: t('research.library.unchanged') },
              ...statuses.map(value => ({ value, label: t(`research.library.${value}`) }))]} />
        </div>
        <SelectField label={t('research.library.organizeMode')} size="md" value={mode} disabled={disabled} onChange={setMode}
          options={[{ value: 'add', label: t('research.library.addValues') }, { value: 'remove', label: t('research.library.removeValues') }]} />
        <div className="grid grid-cols-2 gap-3">
          {fields.map(field => (
            <TextArea key={field} rows={2} label={t(`research.library.${field}`)} disabled={disabled} value={groups[field] ?? ''}
              error={invalid.has(field) ? t('research.library.tooLarge') : undefined}
              onChange={event => setGroups({ ...groups, [field]: event.target.value })} />
          ))}
        </div>
      </form>
    </Modal>
  )
}
