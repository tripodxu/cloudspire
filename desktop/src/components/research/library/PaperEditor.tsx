import { useLayoutEffect, useMemo } from 'react'
import { useStore } from 'zustand'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Input } from '@/components/ui/Input'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import { statuses } from './CatalogPane'
import type { Detail, Labels } from './libraryApi'
import { attempt, createDrafts, shortcut, type Attempt } from './paperDrafts'

const fields = ['title', 'year', 'doi', 'arxiv', 'url', 'journal', 'conference', 'authors', 'keywords', 'abstract'] as const
const tagFields = ['collections', 'tags', 'categories', 'topics', 'methods', 'datasets', 'experiments', 'repositories', 'questions'] as const
const editions = ['preprint', 'published', 'other'] as const
const split = (value: string, linesOnly = false) => value.split(linesOnly ? /[\r\n]+/u : /[\r\n;；]+/u).map(item => item.trim()).filter(Boolean)

type Props = {
  paper: Detail
  signal: AbortSignal
  busy: boolean
  onSave(body: unknown): Promise<boolean>
  onCancel(): void
}

type TextValues = Record<typeof fields[number] | typeof tagFields[number] | 'folder', string>
type Values = TextValues & Pick<Detail, 'edition'> & Pick<Labels, 'status' | 'favorite' | 'rating' | 'importance' | 'review'>
type Draft = { revision: string; edits: Partial<Values>; attempt?: Attempt }
const draftsFor = createDrafts<Draft>()
const maxDrafts = 64

function initialValues({ citation, labels, edition }: Detail): Values {
  const text = Object.fromEntries([
    ...fields.map(key => {
      const value = citation[key]
      return [key, Array.isArray(value) ? value.join('\n') : String(value ?? '')]
    }),
    ...tagFields.map(key => [key, labels[key].join('\n')]),
    ['folder', labels.folder],
  ]) as TextValues
  const { status, favorite, rating, importance, review } = labels
  return { ...text, edition, status, favorite, rating, importance, review }
}

function remember(drafts: ReturnType<typeof draftsFor>, id: string, draft?: Draft) {
  const entries = new Map(drafts.getState())
  entries.delete(id)
  if (draft) {
    if (entries.size >= maxDrafts) entries.delete(entries.keys().next().value!)
    entries.set(id, draft)
  }
  drafts.setState(entries, true)
}

export function PaperEditor({ paper, signal, busy: pending, onSave, onCancel }: Props) {
  const t = useTranslation()
  const { id, revision, labels, citation } = paper
  const drafts = draftsFor(signal)
  const cached = useStore(drafts, entries => signal.aborted ? null : entries.get(id))
  const draft = cached?.revision === revision ? cached : undefined
  const busy = pending || signal.aborted
  const initial = useMemo(() => initialValues(paper), [paper])
  const values = { ...initial, ...draft?.edits }
  const { edition, status, favorite, rating, importance, review } = values

  // A draft is only valid against its original revision, even if the user later
  // navigates back to an older detail. Untouched fields always follow the detail.
  useLayoutEffect(() => {
    if (cached && cached.revision !== revision && drafts.getState().get(id) === cached) remember(drafts, id)
  }, [cached, drafts, id, revision])

  function change<K extends keyof Values>(key: K, value: Values[K]) {
    if (busy || signal.aborted) return
    const edits = { ...draft?.edits }
    if (value === initial[key]) delete edits[key]
    else edits[key] = value
    remember(drafts, id, Object.keys(edits).length || draft?.attempt ? { revision, edits, attempt: draft?.attempt } : undefined)
  }

  function cancel() {
    if (busy || signal.aborted) return
    remember(drafts, id)
    onCancel()
  }

  async function submit() {
    if (busy || signal.aborted) return
    const changes: Record<string, unknown> = {}
    const clear = []
    for (const key of fields) {
      if (values[key] === initial[key]) continue
      const value = values[key].trim()
      if (!value) {
        if (citation[key] !== undefined) clear.push(key)
        continue
      }
      const next = key === 'year' ? Number(value) : key === 'authors' || key === 'keywords' ? split(value) : value
      if (JSON.stringify(citation[key]) !== JSON.stringify(next)) changes[key] = next
    }
    const body = {
      expectedRevision: revision,
      ...(edition === paper.edition ? {} : { edition }), citation: changes, clear,
      labels: {
        status, favorite, rating, importance, review, folder: values.folder.trim(),
        ...Object.fromEntries(tagFields.map(key => [
          key, values[key] === initial[key] ? labels[key] : split(values[key], key === 'questions' || key === 'repositories'),
        ])),
      },
    }
    const token = attempt(draft?.attempt, [body])
    const sent = { revision, edits: draft?.edits ?? {}, attempt: token }
    remember(drafts, id, sent)
    const saved = await onSave({ ...body, requestId: token.id })
    if (saved && drafts.getState().get(id) === sent) remember(drafts, id)
  }

  return (
    <form className="@container mx-auto flex w-full max-w-[760px] flex-col gap-4" onSubmit={e => { e.preventDefault(); void submit() }}
      onKeyDown={e => {
        if (busy || e.target instanceof HTMLSelectElement) return
        shortcut(e, () => e.currentTarget.requestSubmit(), cancel)
      }}>
      <div className="grid grid-cols-1 items-end gap-3 @[380px]:grid-cols-2">
        <SelectField label={t('research.library.edition')} value={edition} size="md" disabled={busy} onChange={value => change('edition', value)}
          options={editions.map(value => ({ value, label: t(`research.library.${value}`) }))} />
        <SelectField label={t('research.library.status')} value={status} size="md" disabled={busy} onChange={value => change('status', value)}
          options={statuses.map(value => ({ value, label: t(`research.library.${value}`) }))} />
        <Input label={t('research.library.folder')} value={values.folder} size="md" maxLength={512}
          disabled={busy} onChange={e => change('folder', e.target.value)} />
        <Checkbox label={t('research.library.favorite')} checked={favorite} disabled={busy} onChange={e => change('favorite', e.target.checked)} />
        <TextArea rows={2} label={t('research.library.tags')} value={values.tags}
          disabled={busy} onChange={e => change('tags', e.target.value)} />
        <TextArea rows={2} label={t('research.library.topics')} value={values.topics}
          disabled={busy} onChange={e => change('topics', e.target.value)} />
      </div>
      <div className="space-y-1 border-t border-[var(--color-border)] pt-4">
        <h3 className="text-sm font-semibold">{t('research.library.bibliography')}</h3>
        <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('research.library.editHint')}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 @[380px]:grid-cols-2">
        {fields.map(key => {
          const props = {
            label: key === 'title' ? t('research.library.citationTitle') : t(`research.library.${key}`), value: values[key], disabled: busy,
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(key, e.target.value),
          }
          return key === 'authors' || key === 'keywords' || key === 'abstract'
            ? <TextArea key={key} {...props} containerClassName={key === 'abstract' ? 'col-span-full' : undefined} rows={key === 'abstract' ? 4 : 2} />
            : <Input key={key} {...props} size="md" maxLength={4096} containerClassName={key === 'title' ? 'col-span-full' : undefined}
                {...(key === 'year' ? { type: 'number', min: 1, max: 9999 } : {})} />
        })}
      </div>
      <details className="border-t border-[var(--color-border)] pt-3">
        <summary className="cursor-pointer rounded-[var(--radius-xs)] py-1 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.library.classification')}
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-3 @[380px]:grid-cols-2">
          {tagFields.filter(key => key !== 'tags' && key !== 'topics').map(key => (
            <TextArea key={key} rows={2} label={t(`research.library.${key}`)} value={values[key]}
              containerClassName={key === 'questions' ? 'col-span-full' : undefined}
              disabled={busy} onChange={e => change(key, e.target.value)} />
          ))}
        </div>
      </details>
      <div className="grid grid-cols-1 gap-3 border-t border-[var(--color-border)] pt-4 @[380px]:grid-cols-2">
        <Input size="md" label={t('research.library.rating')} type="number" min={0} max={5} value={rating}
          disabled={busy} onChange={e => change('rating', Number(e.target.value))} />
        <Input size="md" label={t('research.library.importance')} type="number" min={0} max={5} value={importance}
          disabled={busy} onChange={e => change('importance', Number(e.target.value))} />
        <TextArea containerClassName="col-span-full" rows={2} label={t('research.library.review')} maxLength={8000} value={review}
          disabled={busy} onChange={e => change('review', e.target.value)} />
      </div>
      <div className="sticky bottom-0 flex justify-end gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] py-3">
        <Button onClick={cancel} variant="secondary" disabled={busy}>{t('common.cancel')}</Button>
        <Button type="submit" loading={busy}>{t('common.save')}</Button>
      </div>
    </form>
  )
}
