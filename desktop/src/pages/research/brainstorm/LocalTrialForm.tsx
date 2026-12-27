import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import { downloadTextFile } from '@/lib/sessionMarkdown'
import type { LocalTrial, RunInput } from '@/pages/research/brainstorm/client'
import { MAX_EVIDENCE_CHARS } from '../../../../../src/shared/research'
import { localTrialSchema, trialInstant } from '../../../../../src/shared/researchLocalTrial'
import { TrialChanges, trialDelta } from './TrialChanges'

export const localTrialBudget = { calls: 0, tokens: 0, concurrency: 1, seconds: 30 } as const

type Method = LocalTrial['method']
export type TrialRevision = { text: string; hypothesis?: LocalTrial }
type Props = {
  language: RunInput['language']
  busy: boolean
  restoring: boolean
  initial?: LocalTrial
  revision?: TrialRevision
  onCancel?: () => void
  onSubmit: (intent: Omit<RunInput, 'requestId'>) => void
}

const headers = {
  'rain-24h': 'end_time,amount_mm',
  'paired-mae': 'issue_time,valid_time,unit,obs,baseline,candidate',
}
const empty = { text: '', imported: false, endTime: '', threshold: '', count: '', stepHours: '6', unit: 'K' }
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const options = (values: string[]) => values.map(value => ({ value, label: value }))
const intervals = options(['1', '3', '6', '12', '24'])
const units = options(['K', 'degC', 'mm', 'm/s', 'hPa'])
const exampleEnd = '2024-07-02T00:00Z'

function sample(method: Method) {
  const at = (hour: number) => new Date(Date.parse(exampleEnd) + hour * 3_600_000).toISOString().slice(0, 16) + 'Z'
  const rain = method === 'rain-24h'
  const rows = rain
    ? Array.from({ length: 24 }, (_, i) => [at(i - 23), i === 23 ? 7 : 1])
    : Array.from({ length: 4 }, (_, i) => {
      const hour = (i - 3) * 6
      return [at(hour - 12), at(hour), 'K', 280 + i, 282 + i, 281 + i]
    })
  return {
    ...empty, endTime: exampleEnd, threshold: rain ? '30' : '1', count: '4',
    text: [headers[method], ...rows.map(row => row.join(','))].join('\n'),
  }
}

function initialDrafts(spec?: LocalTrial, text = '') {
  const drafts = { 'rain-24h': empty, 'paired-mae': empty }
  if (spec) {
    drafts[spec.method] = {
      ...empty, text, endTime: spec.endTime, threshold: String(spec.threshold),
      ...(spec.method === 'paired-mae' && {
        count: String(spec.count), stepHours: String(spec.stepHours), unit: spec.unit,
      }),
    }
  }
  return drafts
}

export function LocalTrialForm({ language, busy, restoring, initial, revision, onSubmit, onCancel }: Props) {
  const t = useTranslation()
  const [method, setMethod] = useState<Method>(initial?.method ?? 'rain-24h')
  // Preserve the verified input verbatim until a text edit, including BOM and CRLF.
  const [drafts, setDrafts] = useState(() => initialDrafts(initial, revision?.text))
  const picker = useRef<HTMLInputElement>(null)
  const readVersion = useRef(0)
  const [fileState, setFileState] = useState<'reading' | 'fileLimit' | 'fileFailed'>()
  useLayoutEffect(() => {
    if (busy) setFileState(undefined)
    return () => { readVersion.current++ }
  }, [busy])
  const draft = drafts[method]
  const { text, endTime, threshold, count, stepHours, unit } = draft
  const rain = method === 'rain-24h'
  const unitless = t('research.brainstorm.trialResult.unitless')
  const header = headers[method]
  const example = useMemo(() => initial ? undefined : sample(method), [initial, method])
  const sampleHelp = useId()
  const sampleMismatch = example && !text && (
    (!!endTime && trialInstant(endTime) !== Date.parse(example.endTime)) ||
    (!rain && (unit !== example.unit || stepHours !== example.stepHours ||
      (!!count && Number(count) !== Number(example.count))))
  )
  const sampleHint = !draft.imported && text === example?.text &&
    (rain ? t('research.brainstorm.trialInput.rainExample') : t('research.brainstorm.trialInput.pairedExample'))
  const methods = [
    { value: 'rain-24h', label: t('research.brainstorm.trialInput.rain') },
    { value: 'paired-mae', label: t('research.brainstorm.trialInput.paired') },
  ] as const
  function cancelRead() {
    readVersion.current++
    setFileState(undefined)
  }
  function edit(patch: Partial<typeof empty>) {
    cancelRead()
    setDrafts(current => ({ ...current, [method]: { ...current[method], ...patch } }))
  }

  async function importFile(file: File) {
    if (busy) return
    // Clear the replaced sample immediately, including on a failed import.
    edit({ text: '', imported: false })
    if (!file.size || !/\.(csv|tsv|txt)$/i.test(file.name)) return setFileState('fileFailed')
    // A UTF-16 code unit needs at most three UTF-8 bytes.
    if (file.size > 3 * MAX_EVIDENCE_CHARS) return setFileState('fileLimit')
    const version = readVersion.current
    setFileState('reading')
    try {
      const bytes = await file.arrayBuffer()
      if (version !== readVersion.current) return
      if (bytes.byteLength !== file.size) return setFileState('fileFailed')
      // ignoreBOM retains U+FEFF. Submit from state, never the textarea's
      // normalized value, so untouched CRLF files keep their input digest.
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (raw.length > MAX_EVIDENCE_CHARS) return setFileState('fileLimit')
      if (raw.includes('\0')) return setFileState('fileFailed')
      edit({ text: raw, imported: true })
    } catch {
      if (version === readVersion.current) setFileState('fileFailed')
    }
  }

  // Check the envelope here. The local calculation reports missing, conflicting or invalid rows.
  const first = text.split(/\r?\n/, 1)[0]?.replace(/^\uFEFF/, '')
  const format = t('research.brainstorm.trialInput.format')
  const validText = text.length <= MAX_EVIDENCE_CHARS && !/["\uD800-\uDFFF]/u.test(text) &&
    (first === header || first === header.replaceAll(',', '\t')) && text.includes('\n')
  const fileError = fileState && fileState !== 'reading' ? t(`research.brainstorm.trialInput.${fileState}`) : undefined
  const spec = localTrialSchema.safeParse({
    version: 1, method, endTime,
    threshold: /^(?:\d+|\d*\.\d{1,3})$/.test(threshold) ? Number(threshold) : NaN,
    ...(!rain && { unit, stepHours: Number(stepHours), count: /^\d+$/.test(count) ? Number(count) : NaN }),
  })
  const hypothesis = revision ? revision.hypothesis : initial
  const changes = hypothesis && spec.success && trialDelta(hypothesis, spec.data)
  const invalid = (key: string) => spec.error?.issues.some(issue => issue.path[0] === key)
  const question = spec.success && (rain
    ? t('research.brainstorm.trialInput.rainQuestion', { threshold: spec.data.threshold })
    : t('research.brainstorm.trialInput.pairedQuestion', { threshold: spec.data.threshold, unit: unit === '1' ? unitless : unit }))

  function exportPlan() {
    if (busy || !spec.success) return
    downloadTextFile(JSON.stringify(spec.data, null, 2) + '\n', 'local-trial-plan.json', 'application/json;charset=utf-8')
  }

  function submit() {
    if (busy || fileState || !spec.success || !validText || !question) return
    onSubmit({
      question, language, strategy: 'batch', chosen: { online: false }, budget: localTrialBudget,
      materials: [{ title: sampleHint || methods[rain ? 0 : 1].label, text, localTrial: spec.data }],
    })
  }

  return (
    <div className="@container min-w-0 space-y-3" onPaste={event => {
      event.stopPropagation()
      if (event.clipboardData.files.length) event.preventDefault()
    }} onDrop={event => { event.preventDefault(); event.stopPropagation() }}>
      <p className={muted}>{t(revision ? 'research.brainstorm.trialDraft.reviseHint' :
        initial ? 'research.brainstorm.trialDraft.hint' : 'research.brainstorm.trialInput.privacy')}</p>
      <div className="grid min-w-0 items-start gap-3 @[700px]:grid-cols-[minmax(0,1fr)_minmax(286px,0.72fr)] @[700px]:grid-rows-[auto_1fr]">
        <SelectField label={t('research.brainstorm.trialInput.method')} value={method}
          options={methods} size="md" onChange={next => { cancelRead(); setMethod(next) }}
          hint={rain ? t('research.brainstorm.trialInput.rainHint') : t('research.brainstorm.trialInput.pairedHint')} />
        <Card surface="low" padding="sm" className="@container min-w-0 @[700px]:col-start-2 @[700px]:row-span-2 @[700px]:row-start-1">
          <div className="grid min-w-0 gap-x-3 gap-y-2 @[520px]:grid-cols-2">
            <Input label={t('research.brainstorm.trialInput.end')} size="md" value={endTime}
              containerClassName={rain ? undefined : '@[520px]:col-span-2'}
              placeholder={exampleEnd} autoComplete="off" required spellCheck={false}
              onChange={event => edit({ endTime: event.target.value })}
              hint={t('research.brainstorm.trialInput.timeHint')}
              error={endTime && invalid('endTime') ? t('research.brainstorm.trialInput.timeHint') : undefined} />
            {!rain && <div className="grid min-w-0 gap-3 @[240px]:grid-cols-2">
              <Input label={t('research.brainstorm.trialInput.count')} size="md" value={count}
                inputMode="numeric" autoComplete="off" required placeholder="2–48"
                onChange={event => edit({ count: event.target.value })}
                error={count && invalid('count') ? t('research.brainstorm.trialInput.invalidCount') : undefined} />
              <SelectField label={t('research.brainstorm.trialInput.step')} size="md" options={intervals}
                value={stepHours} onChange={stepHours => edit({ stepHours })} />
            </div>}
            <div className={rain ? undefined : 'grid min-w-0 gap-3 @[240px]:grid-cols-2'}>
              {!rain && <SelectField label={t('research.brainstorm.trialInput.unit')} size="md"
                options={[...units, { value: '1', label: '1 ' + unitless }]}
                value={unit} onChange={unit => edit({ unit })} />}
              <Input label={!rain && unit === '1' ? t('research.brainstorm.trialResult.threshold') + ' ' + unitless
                : t('research.brainstorm.trialInput.threshold', { unit: rain ? 'mm' : unit })}
                size="md" value={threshold} inputMode="decimal" autoComplete="off" required
                onChange={event => edit({ threshold: event.target.value })}
                error={threshold && invalid('threshold') ? t('research.brainstorm.trialInput.invalidThreshold') : undefined} />
            </div>
          </div>
        </Card>
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input type="file" ref={picker} hidden tabIndex={-1} accept=".csv,.tsv,.txt"
              aria-label={t('research.brainstorm.trialInput.importFile')}
              onChange={event => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void importFile(file)
              }} />
            <Button size="sm" variant="secondary" icon={<FolderOpen size={14} strokeWidth={1.75} aria-hidden />}
              onClick={() => picker.current?.click()}>
              {t('research.brainstorm.trialInput.importFile')}
            </Button>
            {example && <Button size="sm" variant="secondary" disabled={!!text} aria-disabled={sampleMismatch || undefined}
              aria-describedby={sampleMismatch ? sampleHelp : undefined} className="aria-disabled:opacity-50"
              onClick={() => {
                if (!sampleMismatch) edit({
                  text: example.text, imported: false, endTime: endTime || example.endTime,
                  threshold: threshold || example.threshold, count: count || example.count,
                })
              }}>
              {t('research.brainstorm.trialInput.sample')}
            </Button>}
            <Button size="sm" variant="ghost" className="ms-auto" icon={<Download size={14} strokeWidth={1.75} aria-hidden />}
              title={t('research.brainstorm.trialInput.exportPlanHint')} disabled={busy || !spec.success} onClick={exportPlan}>
              {t('research.brainstorm.trialInput.exportPlan')}
            </Button>
            {sampleHint && <p className={muted} role="status">{sampleHint}</p>}
            {sampleMismatch && <p id={sampleHelp} className={muted} role="status">
              {t('research.brainstorm.trialInput.sample') + ' · ' +
                t('research.brainstorm.trialDraft.end', { time: example.endTime.slice(0, 16).replace('T', ' ') })}
              {!rain && ' · ' + t('research.brainstorm.trialDraft.pairs', {
                count: example.count, hours: example.stepHours,
              }) + ' · ' + example.unit}
            </p>}
            {fileState === 'reading' && <p className={muted} role="status">{t('research.brainstorm.trialInput.reading')}</p>}
            {draft.imported && validText && <p className={muted} role="status">{t('research.brainstorm.trialInput.imported')}</p>}
          </div>
          <TextArea label={t('research.brainstorm.trialInput.data')} value={text} mono rows={5} required
            className="@[700px]:min-h-[13rem]"
            spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off"
            placeholder={header} onChange={event => edit({ text: event.target.value, imported: false })}
            hint={format} error={fileError ?? (text && !validText ? format + ' · ' + header : undefined)} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--color-border)] pt-3">
        {changes ? <div className="mr-auto min-w-0"><TrialChanges changes={changes} stage="draft" /></div>
          : question && <p className="mr-auto text-sm font-medium">{question}</p>}
        {onCancel && <Button variant="secondary" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>}
        <Button onClick={submit} loading={busy} disabled={!!fileState || !validText || !spec.success} className="max-w-full">
          {restoring ? t('research.brainstorm.authorizeResume') : t('research.brainstorm.trialInput.submit')}
        </Button>
      </div>
    </div>
  )
}
