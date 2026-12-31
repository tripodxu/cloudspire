import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { FileCheck2, Pencil, Trash2, X } from 'lucide-react'
import { useStore } from 'zustand'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import { anchorLabel } from './PaperReader'
import { attempt, createDrafts, shortcut, type Attempt } from './paperDrafts'
import { usePaperHistory } from './usePaperHistory'
import {
  requestId, type Detail, type EvidenceRef, type LibraryApi, type Note, type NoteCreate, type NoteEdit, type SourceSelection, type Verified,
} from '@/components/research/library/libraryApi'

type Props = {
  paper: Detail
  busy: boolean
  api: LibraryApi
  selected?: string
  picks?: SourceSelection[]
  mark?: Verified
  onClear(): void
  onResetError?(): void
  onSave(body: NoteCreate): Promise<boolean>
  onEdit(id: string, body: NoteEdit): Promise<boolean>
  onRemove(id: string): void
  onVerify(ref: EvidenceRef): void
}

const kinds = ['note', 'claim', 'inference', 'counterevidence', 'hypothesis'] as const

type Draft = {
  text: string
  kind: Note['kind']
  retry?: NoteCreate
  ref?: EvidenceRef
  edit?: { note: Note; revision: string; text: string; attempt?: Attempt }
}

const empty: Draft = { text: '', kind: 'note' }
const draftsFor = createDrafts<Draft>()

// Only the reference belongs in a pending request. Quoted text, PDF bytes
// and page geometry must be re-read under the current selection.
function reference({ version, scopeId, kind, sourceId, revision, unitId, start, end, digest }: EvidenceRef): EvidenceRef {
  return { version, scopeId, kind, sourceId, revision, unitId, start, end, digest }
}

export function NoteByline({ note }: { note: Note }) {
  const t = useTranslation()
  return (
    <>
      <Badge size="xs" tone={note.kind === 'hypothesis' ? 'warning' : 'neutral'}>{t(`research.library.kind.${note.kind}`)}</Badge>
      {t(note.author === 'agent' ? 'research.library.agent' : 'research.library.readerName')}
      <time dateTime={note.createdAt} className="flex-1">{new Date(note.createdAt).toLocaleDateString()}</time>
    </>
  )
}

export function NoteSourceLink({ link, paper, selected, busy, onVerify }: {
  link: Note['links'][number]
  paper: Detail
  selected?: string
  busy: boolean
  onVerify(ref: EvidenceRef): void
}) {
  const t = useTranslation()
  const ref = link.ref
  const attachment = paper.attachments.find(a => !a.revoked && a.sourceId === ref.sourceId && a.revision === ref.revision)
  const page = Number(/^page\.([1-9]\d*)\.part\.[1-9]\d*$/u.exec(ref.unitId)?.[1])
  const location = attachment && page <= attachment.pageCount ? t('research.library.jumpPage', { page }) : undefined
  const action = t(attachment && selected !== ref.sourceId ? 'research.library.verifySelect' : 'research.library.verify')
  const label = t(`research.library.relation.${link.relation}`) + ' · ' + action
  return (
    <Button variant="secondary" size="sm" icon={<FileCheck2 size={14} strokeWidth={1.75} />}
      aria-label={label} aria-description={location} disabled={busy} onClick={() => onVerify(ref)}>
      {location && <><span className="font-medium tabular-nums">{location}</span> · </>}{label}
    </Button>
  )
}

export function PaperNotes({
  paper, api, selected, picks, mark, busy: pending, onSave, onEdit, onRemove, onClear, onVerify, onResetError,
}: Props) {
  const t = useTranslation()
  const { signal } = api
  const drafts = draftsFor(signal)
  const draft = useStore(drafts, entries => signal.aborted ? null : entries.get(paper.id)) ?? empty
  const { kind, text } = draft
  const edit = draft.edit?.revision === paper.revision ? draft.edit : undefined
  const needsLink = kind === 'claim' || kind === 'counterevidence'
  // A legacy detail can include the entire list. Keep a restored editor's
  // original row in view even after cancellation.
  const [initialLimit] = useState(() => {
    const index = edit ? paper.notes.findIndex(n => n.id === edit.note.id) : -1
    return index >= 0 ? Math.max(20, paper.notes.length - index) : 20
  })
  const history = usePaperHistory(api, paper, 'notes', initialLimit)
  // Restore just the grant-local draft, without fetching or counting any
  // intervening pages. Its row is replaced once the actual page arrives.
  const notes = edit && !history.items.some(n => n.id === edit.note.id)
    ? [...history.items, edit.note] : history.items
  const trigger = useRef<HTMLButtonElement>()
  const busy = pending || signal.aborted
  const locked = busy || !!edit
  const ref = signal.aborted ? undefined : mark?.ref ?? draft.ref
  const available = !!ref && hasAttachment(ref)
  const selectedRef = available && selected === ref?.sourceId
  const canSave = !locked && !!text.trim() && (!!draft.retry || (ref ? selectedRef : !needsLink))

  useLayoutEffect(() => {
    if (!edit && trigger.current) {
      trigger.current.focus()
      trigger.current = undefined
    }
  }, [edit])

  const change = useCallback((next: Draft) => {
    if (signal.aborted) return
    const cache = new Map(drafts.getState())
    if (!next.text && !next.edit && !next.ref && next.kind === 'note') cache.delete(paper.id)
    else cache.set(paper.id, next)
    drafts.setState(cache, true)
  }, [drafts, paper.id, signal])

  useLayoutEffect(() => {
    if (!mark || (!draft.retry && !draft.ref)) return
    const next = reference(mark.ref)
    if (JSON.stringify(next) !== JSON.stringify(draft.ref)) change({ ...draft, ref: next, retry: undefined })
  }, [change, draft, mark])

  function revise(changes: Partial<Pick<Draft, 'kind' | 'text' | 'ref'>>) {
    if (locked) return
    change({ ...draft, ...changes, retry: undefined })
    if (draft.retry) onResetError?.()
  }

  function hasAttachment(ref: EvidenceRef) {
    return paper.attachments.some(a => !a.revoked && a.sourceId === ref.sourceId && a.revision === ref.revision)
  }

  function needsSelection(ref: EvidenceRef) {
    return selected !== ref.sourceId && hasAttachment(ref)
  }

  function newRequest(): NoteCreate {
    const id = requestId()
    const relation = kind === 'claim' ? 'supports' : kind === 'counterevidence' ? 'contradicts' : 'background'
    return {
      text, kind, requestId: id, expectedRevision: paper.revision,
      links: ref ? [{ claimId: id, relation, ref: reference(ref) }] : [],
    }
  }

  async function submit() {
    if (!canSave || signal.aborted) return
    // The first write may already have advanced the edition and retired the
    // pick. Only the original request can recover that receipt without a copy.
    const request = draft.retry ?? newRequest()
    change({ ...draft, retry: request, ref: request.links[0]?.ref })
    const saved = await onSave(request)
    const current = drafts.getState().get(paper.id)
    if (saved && current?.retry === request) {
      change({ ...empty, edit: current.edit })
      if (mark) onClear()
    }
  }

  function canEdit(note: Note) {
    if (busy || !edit || edit.note.id !== note.id || !edit.text.trim() || edit.text.trim() === note.text) return false
    return note.links.every(({ ref }) => {
      if (selected === ref.sourceId) return hasAttachment(ref)
      return picks?.some(p => p.id !== paper.id && p.sourceId === ref.sourceId && p.sourceRevision === ref.revision)
    })
  }

  async function saveEdit(note: Note) {
    if (!edit || !canEdit(note)) return
    const token = attempt(edit.attempt, [paper.revision, note.id, edit.text])
    const pending = { ...draft, edit: { ...edit, attempt: token } }
    change(pending)
    const saved = await onEdit(note.id, { expectedRevision: paper.revision, requestId: token.id, text: edit.text })
    if (saved && drafts.getState().get(paper.id) === pending) change({ ...draft, edit: undefined })
  }

  function cancelEdit() {
    if (busy) return
    change({ ...draft, edit: undefined })
    onResetError?.()
  }

  return (
    <div className="flex flex-col gap-4">
      <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void submit() }}>
        <SelectField label={t('research.library.noteKind')} value={kind} size="md" disabled={locked}
          onChange={kind => revise({ kind })}
          options={kinds.map(value => ({ value, label: t(`research.library.kind.${value}`) }))} />
        {ref ? (
          <div className="rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <Button variant="link" size="xs" disabled={locked || !available} onClick={() => onVerify(ref)}>
                {mark && selectedRef ? anchorLabel(t, mark.anchor) : t(needsSelection(ref) ? 'research.library.verifySelect' : 'research.library.verify')}
              </Button>
              <IconButton label={t('research.library.clearMark')} icon={<X />} size="sm" disabled={locked}
                onClick={() => { revise({ ref: undefined }); onClear() }} />
            </div>
            {mark && selectedRef && (
              <blockquote className="scrollbar-autohide max-h-36 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-6">{mark.quote}</blockquote>
            )}
            {!available && <p className="text-xs text-[var(--color-text-secondary)]">{t('research.library.stale')}</p>}
          </div>
        ) : (
          <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t(needsLink ? 'research.library.needsEvidence' : 'research.library.noteHint')}</p>
        )}
        <TextArea label={t('research.library.noteText')} required rows={4} value={text} maxLength={8000} disabled={locked}
          onChange={e => revise({ text: e.target.value })} onKeyDown={e => shortcut(e, submit)} />
        {draft.retry && !locked && (
          <div className="text-xs text-[var(--color-text-secondary)]">
            <p role="status">{t('research.library.pendingNoteHint')}</p>
            <Button variant="link" size="xs" onClick={() => revise({})}>{t('research.library.newNoteDraft')}</Button>
          </div>
        )}
        <Button className="self-end" type="submit" size="base" loading={busy && !edit} disabled={!canSave}>
          {t('research.library.saveNote')}
        </Button>
      </form>
      {history.total === 0 ? <EmptyState size="sm" variant="plain" title={t('research.library.noNotes')} /> : (
        <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
          {notes.map(note => (
            <li key={note.id} className="flex flex-col gap-2 py-4">
              <div className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]">
                <NoteByline note={note} />
                <IconButton icon={<Pencil />} size="sm" disabled={locked} label={t('research.library.editNote')}
                  onClick={event => {
                    trigger.current = event.currentTarget
                    onResetError?.()
                    const { id, author, kind, text, links, createdAt, userEditedAt } = note
                    const original = { id, author, kind, text, links, createdAt, userEditedAt }
                    change({ ...draft, edit: { note: original, text, revision: paper.revision } })
                  }} />
                <IconButton icon={<Trash2 />} size="sm" hoverTone="danger" disabled={locked} label={t('research.library.removeNote')}
                  onClick={() => onRemove(note.id)} />
              </div>
              {note.userEditedAt && (
                <time className="text-xs text-[var(--color-text-secondary)]" dateTime={note.userEditedAt}>
                  {t('research.library.editedNote', { date: new Date(note.userEditedAt).toLocaleString() })}
                </time>
              )}
              {edit?.note.id === note.id ? (
                <form className="flex flex-col gap-2" onSubmit={e => { e.preventDefault(); void saveEdit(note) }}>
                  <TextArea label={t('research.library.editNote')} hint={t('research.library.editNoteHint')} autoFocus
                    required value={edit.text} maxLength={8000} disabled={busy}
                    onChange={e => change({ ...draft, edit: { ...edit, text: e.target.value } })}
                    onKeyDown={e => shortcut(e, () => void saveEdit(note), cancelEdit)} />
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={cancelEdit}>{t('common.cancel')}</Button>
                    <Button type="submit" size="sm" disabled={!canEdit(note)} loading={busy}>{t('common.save')}</Button>
                  </div>
                </form>
              ) : <p className="whitespace-pre-wrap break-words text-sm leading-6">{note.text}</p>}
              <div className="flex flex-wrap gap-1">
                {note.links.map((link, index) => (
                  <NoteSourceLink key={link.ref.digest + index} link={link} paper={paper} selected={selected} busy={busy} onVerify={onVerify} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {history.error && <ErrorState size="sm" title={t(history.error)} />}
      {history.more && (
        <Button variant="secondary" disabled={busy} loading={history.loading} onClick={history.more}>
          {t(history.error ? 'common.retry' : 'research.library.more')}
        </Button>
      )}
    </div>
  )
}
