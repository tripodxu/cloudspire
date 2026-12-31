import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SelectField } from '@/components/ui/SelectField'
import { Switch } from '@/components/ui/Switch'
import { TextArea } from '@/components/ui/TextArea'
import { useTreeTranslation as useTranslation } from './treeLanguage'
import { kindLabel } from './record'
import { researchLanguage } from '../../../../../src/shared/researchLanguage'
import type { SelectionView } from '@/pages/research/brainstorm/client'
import {
  allowsTreeModel, branchInputs, excludedNodes, treePath, type ResearchNode, type TreeAction, type TreeNote, type TreeView,
} from '../../../../../src/shared/researchTree'

export type Change = (value: TreeAction) => Promise<boolean>

const kinds: TreeNote[] = ['direction', 'knowledge', 'hypothesis', 'plan', 'proof', 'case', 'counterexample', 'correction']
const limits = { calls: [1, 12], tokens: [1, 1_048_576], concurrency: [1, 2], seconds: [10, 1800] } as const
const keys = Object.keys(limits) as (keyof typeof limits)[]
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'

export function NoteForm({ change, revision }: { change: Change; revision?: string }) {
  const t = useTranslation()
  const [kind, setKind] = useState<TreeNote>(revision === undefined ? 'direction' : 'correction')
  const [text, setText] = useState(revision ?? '')
  const [required, setRequired] = useState(false)
  return <div className="space-y-3">
    <SelectField size="md" value={kind} label={t('research.tree.kind')} onChange={setKind}
      options={kinds.map(value => ({ value, label: t(`research.tree.kind.${value}`) }))} />
    <TextArea value={text} onChange={e => setText(e.target.value)} label={t('research.tree.note')}
      rows={3} maxLength={2000} />
    {kind === 'correction'
      ? <p className={muted}>{t('research.tree.revise')}</p>
      : <Switch size="sm" checked={required} onChange={setRequired} label={t('research.tree.required')}
          description={t('research.tree.alternative')} />}
    <Button size="base" disabled={!text.trim()}
      onClick={() => void change({ action: 'add', kind, text, required: kind !== 'correction' && required })}>
      {t('common.save')}
    </Button>
  </div>
}

function available(node: ResearchNode) {
  return node.text && !node.outdated && node.decision !== 'reject' && !node.paused
}

export function branchDraft(tree: TreeView, selected: ResearchNode) {
  const path = treePath(tree, selected.id)
  const pathIds = new Set(path.map(n => n.id))
  const excluded = excludedNodes(tree, true)
  const candidates = tree.nodes.filter(row => !excluded.has(row.id) && available(row) && !pathIds.has(row.id))
    .sort((a, b) => Number(!!b.priority) - Number(!!a.priority))
  const notes = branchInputs(tree, selected.id).sort((a, b) => Number(!!b.priority) - Number(!!a.priority))
  const directions = candidates.filter(row => row.kind === 'direction' && row.parentId === selected.id && !row.required &&
    row.text.length <= 280).map(row => row.text)
  const question = [...new Set([tree.question, ...path.slice(1).filter(row =>
    available(row) && (row === selected || row.kind === 'direction' || row.kind === 'correction')).map(n => n.text)])].join('\n')
  return { question, directions: [...new Set(directions)].slice(0, 4).join('\n'), notes }
}

type ExploreProps = {
  tree: TreeView
  selected: ResearchNode
  model?: SelectionView['model']
  source?: string
  followUp?: string
  change: Change
}

export function ExploreForm({ tree, selected, model, source, change, followUp }: ExploreProps) {
  const t = useTranslation()
  const draft = useMemo(() => branchDraft(tree, selected), [tree, selected])
  const [question, edit] = useState(followUp ? draft.question + '\n' + followUp : draft.question)
  const language = researchLanguage(followUp || question, t.language ?? 'en')
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    // Deep paths can fill the whole textarea. Reveal the new question once
    // without taking keyboard focus or moving the cursor on every poll.
    const input = field.current
    if (!input || !followUp && selected.kind !== 'correction') return
    input.setSelectionRange(input.value.length, input.value.length)
    input.scrollTop = input.scrollHeight
  }, [followUp, selected.kind])
  const [directions, setDirections] = useState(draft.directions)
  const [included, setIncluded] = useState(() => draft.notes.filter(n => n.required).slice(0, 16).map(n => n.id))
  const [seed, select] = useState(source ?? '')
  const [authorized, authorize] = useState<number>()
  const [budget, update] = useState({ calls: 12, tokens: 196608, seconds: 300, concurrency: 2 })
  const previous = tree.reusable.find(r => r.runId === seed)
  const rows = directions.split('\n').map(value => value.trim()).filter(Boolean)
  const notes = draft.notes.filter(n => included.includes(n.id))
  const text = [question.trim(), ...notes.map(n => n.text)].join('\n')
  const target = model && (!seed || previous?.modelId === model.id && !tree.localOnly.includes(seed)) &&
    allowsTreeModel(tree, selected.id, included, rows, text) ? model : undefined
  const enabled = authorized === tree.revision && !!target
  // Keep user edits, but discard a withdrawn premise or source only after
  // making its absence visible. A refresh can never silently grant model use.
  const stale = notes.length !== included.length || (!!seed && !previous)
  const valid = !stale && question.trim() && text.length <= 1024 && (rows.length > 0 || enabled) &&
    rows.length <= 4 && rows.every(row => row.length <= 280) && rows.length === new Set(rows).size &&
    keys.every(k => Number.isSafeInteger(budget[k]) && budget[k] >= limits[k][0] && budget[k] <= limits[k][1])
  return <div className="space-y-3">
    <TextArea ref={field} label={t('research.tree.context')} value={question} onChange={e => edit(e.target.value)}
      rows={followUp || selected.kind === 'correction' ? 5 : 3} hint={text.length + ' / 1024'} />
    {stale && <div className="space-y-1">
      <p role="status" className={muted}>{t('research.brainstorm.changed')}</p>
      <Button variant="secondary" size="sm" onClick={() => {
        setIncluded(notes.map(n => n.id))
        if (!previous) select('')
        authorize(undefined)
      }}>{t('research.tree.discardUnavailable')}</Button>
    </div>}
    {!!draft.notes.length && <details open={included.length > 0 || undefined}>
      <summary className="cursor-pointer rounded-[var(--radius-sm)] text-[13px] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
        {t('research.tree.shared')} · {notes.length} / {draft.notes.length}
      </summary>
      <div className="mt-2 max-h-44 space-y-2 overflow-auto">
        {draft.notes.map(node => <Switch key={node.id} size="sm" label={node.text} checked={included.includes(node.id)}
          description={node.required ? t('research.tree.required') : undefined}
          disabled={included.length >= 16 && !included.includes(node.id)}
          onChange={on => {
            setIncluded(on ? [...included, node.id] : included.filter(id => id !== node.id))
            authorize(undefined)
          }} />)}
      </div>
    </details>}
    <TextArea label={t('research.tree.directions')} value={directions} onChange={e => setDirections(e.target.value)}
      rows={3} hint={t('research.tree.directionsHint')} />
    {!!tree.reusable.length && <SelectField size="md" value={seed} label={t('research.tree.reuse')}
      onChange={id => { select(id); authorize(undefined) }}
      options={[{ value: '', label: t('research.tree.noMaterials') }, ...tree.reusable.map(({ runId }) => ({
        value: runId, label: (tree.nodes.find(n => n.runId === runId)?.text || t('research.tree.study')) + ' · ' + runId.slice(0, 8),
      }))]} />}
    {target ? <Switch size="sm" label={t('research.tree.model', { model: target.label })} checked={enabled} disabled={stale}
      onChange={on => authorize(on ? tree.revision : undefined)}
      description={enabled ? t('research.tree.send') : t('research.tree.local')} /> : <p className={muted}>{t('research.tree.local')}</p>}
    {enabled && <div className="space-y-2">
      {previous && <p className={muted}>{t('research.tree.reuse')} · {previous.kinds.map(k => kindLabel(k, t)).join(' · ')}</p>}
      <details>
        <summary className="cursor-pointer rounded-[var(--radius-sm)] text-[13px] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]">
          {t('research.tree.limits', { calls: budget.calls || 0, tokens: budget.tokens || 0 })}
        </summary>
        <div className="mt-2 grid min-w-0 gap-2 @[300px]:grid-cols-2">
          {keys.map(key => <Input key={key} type="number" size="md" step={1} min={limits[key][0]} max={limits[key][1]}
            label={t(`research.brainstorm.budget.${key}`)} containerClassName="min-w-0"
            value={Number.isNaN(budget[key]) ? '' : budget[key]} onChange={e => update({ ...budget, [key]: e.target.valueAsNumber })} />)}
        </div>
      </details>
    </div>}
    <Button size="base" disabled={!valid} onClick={() => void change({
      action: 'explore', language, question: text, context: included, directions: rows, sourceRunId: seed || undefined,
      modelId: enabled ? target.id : undefined, calls: enabled ? budget.calls : 0, tokens: enabled ? budget.tokens : 0,
      concurrency: budget.concurrency, seconds: budget.seconds,
    })}>{t('research.tree.start')}</Button>
  </div>
}
