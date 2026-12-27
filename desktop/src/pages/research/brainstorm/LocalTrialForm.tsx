import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { SelectField } from '@/components/ui/SelectField'
import { TextArea } from '@/components/ui/TextArea'
import { useTranslation } from '@/i18n'
import type { LocalTrial, RunInput } from '@/pages/research/brainstorm/client'
import { MAX_EVIDENCE_CHARS } from '../../../../../src/shared/research'
import { localTrialSchema } from '../../../../../src/shared/researchLocalTrial'

export const localTrialBudget = { calls: 0, tokens: 0, concurrency: 1, seconds: 30 } as const

type Method = LocalTrial['method']
type Props = {
  language: RunInput['language']
  busy: boolean
  restoring: boolean
  onSubmit: (intent: Omit<RunInput, 'requestId'>) => void
}

const headers = {
  'rain-24h': 'end_time,amount_mm',
  'paired-mae': 'issue_time,valid_time,unit,obs,baseline,candidate',
}
const empty = { text: '', endTime: '', threshold: '', count: '', stepHours: '6', unit: 'K' }
const muted = 'text-xs leading-5 text-[var(--color-text-secondary)]'
const options = (values: string[]) => values.map(value => ({ value, label: value }))
const intervals = options(['1', '3', '6', '12', '24'])
const units = options(['K', 'degC', 'mm', 'm/s', 'hPa', '1'])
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

export function LocalTrialForm({ language, busy, restoring, onSubmit }: Props) {
  const t = useTranslation()
  const [method, setMethod] = useState<Method>('rain-24h')
  const [drafts, setDrafts] = useState({ 'rain-24h': empty, 'paired-mae': empty })
  const draft = drafts[method]
  const { text, endTime, threshold, count, stepHours, unit } = draft
  const rain = method === 'rain-24h'
  const header = headers[method]
  const example = useMemo(() => sample(method), [method])
  const sampleHint = text === example.text &&
    (rain ? t('research.brainstorm.trialInput.rainExample') : t('research.brainstorm.trialInput.pairedExample'))
  const methods = [
    { value: 'rain-24h', label: t('research.brainstorm.trialInput.rain') },
    { value: 'paired-mae', label: t('research.brainstorm.trialInput.paired') },
  ] as const
  function edit(patch: Partial<typeof empty>) {
    setDrafts(current => ({ ...current, [method]: { ...current[method], ...patch } }))
  }

  // Check the envelope here. The local calculation reports missing, conflicting or invalid rows.
  const first = text.split(/\r?\n/, 1)[0]?.replace(/^\uFEFF/, '')
  const format = t('research.brainstorm.trialInput.format')
  const validText = text.length <= MAX_EVIDENCE_CHARS && !/["\uD800-\uDFFF]/u.test(text) &&
    (first === header || first === header.replaceAll(',', '\t')) && text.includes('\n')
  const spec = localTrialSchema.safeParse({
    version: 1, method, endTime,
    threshold: /^(?:\d+|\d*\.\d{1,3})$/.test(threshold) ? Number(threshold) : NaN,
    ...(!rain && { unit, stepHours: Number(stepHours), count: /^\d+$/.test(count) ? Number(count) : NaN }),
  })
  const invalid = (key: string) => spec.error?.issues.some(issue => issue.path[0] === key)
  const question = spec.success && (rain
    ? t('research.brainstorm.trialInput.rainQuestion', { threshold: spec.data.threshold })
    : t('research.brainstorm.trialInput.pairedQuestion', { threshold: spec.data.threshold, unit }))

  function submit() {
    if (busy || !spec.success || !validText || !question) return
    onSubmit({
      question, language, strategy: 'batch', chosen: { online: false }, budget: localTrialBudget,
      materials: [{ title: sampleHint || methods[rain ? 0 : 1].label, text, localTrial: spec.data }],
    })
  }

  return (
    <div className="min-w-0 space-y-3" onPaste={event => {
      event.stopPropagation()
      if (event.clipboardData.files.length) event.preventDefault()
    }} onDrop={event => { event.preventDefault(); event.stopPropagation() }}>
      <p className={muted}>{t('research.brainstorm.trialInput.privacy')}</p>
      <div className="grid min-w-0 items-start gap-4 @[700px]:grid-cols-[minmax(0,1fr)_minmax(286px,0.72fr)]">
        <div className="min-w-0 space-y-3">
          <SelectField label={t('research.brainstorm.trialInput.method')} value={method}
            options={methods} size="md" onChange={setMethod}
            hint={rain ? t('research.brainstorm.trialInput.rainHint') : t('research.brainstorm.trialInput.pairedHint')} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={!!text} onClick={() => edit(example)}>
              {t('research.brainstorm.trialInput.sample')}
            </Button>
            {sampleHint && <p className={muted} role="status">{sampleHint}</p>}
          </div>
          <TextArea label={t('research.brainstorm.trialInput.data')} value={text} mono rows={8} required
            spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off"
            placeholder={header} onChange={event => edit({ text: event.target.value })}
            hint={format} error={text && !validText ? format + ' · ' + header : undefined} />
        </div>
        <Card surface="low" padding="md" className="@container min-w-0 space-y-3">
          <Input label={t('research.brainstorm.trialInput.end')} size="md" value={endTime}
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
            {!rain && <SelectField label={t('research.brainstorm.trialInput.unit')} size="md" options={units}
              value={unit} onChange={unit => edit({ unit })} />}
            <Input label={t('research.brainstorm.trialInput.threshold', { unit: rain ? 'mm' : unit })}
              size="md" value={threshold} inputMode="decimal" autoComplete="off" required
              onChange={event => edit({ threshold: event.target.value })}
              error={threshold && invalid('threshold') ? t('research.brainstorm.trialInput.invalidThreshold') : undefined} />
          </div>
        </Card>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--color-border)] pt-3">
        {question && <p className="mr-auto text-sm font-medium">{question}</p>}
        <Button onClick={submit} loading={busy} disabled={!validText || !spec.success} className="max-w-full">
          {restoring ? t('research.brainstorm.authorizeResume') : t('research.brainstorm.trialInput.submit')}
        </Button>
      </div>
    </div>
  )
}
