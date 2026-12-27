import { useTranslation } from '@/i18n'
import type { LocalTrial } from './client'

type Parameters = {
  criterion?: { method?: LocalTrial['method']; threshold: number; unit: string }
  pairs?: { count: number; hours: number }
  end?: number
}
export type TrialDelta = { original: Parameters; current: Parameters }

function unit(spec: LocalTrial) {
  return spec.method === 'rain-24h' ? 'mm' : spec.unit
}

// Retain only the differing criteria. An offset change alone does not move the UTC window.
export function trialDelta(original: LocalTrial, current: LocalTrial): TrialDelta | undefined {
  const method = original.method !== current.method
  const criterion = method || original.threshold !== current.threshold || unit(original) !== unit(current)
  const pairs = method || (original.method === 'paired-mae' && current.method === 'paired-mae' &&
    (original.count !== current.count || original.stepHours !== current.stepHours))
  const end = Date.parse(original.endTime) !== Date.parse(current.endTime)
  if (!criterion && !pairs && !end) return
  const changed = (spec: LocalTrial): Parameters => ({
    ...(criterion && { criterion: { ...(method && { method: spec.method }), threshold: spec.threshold, unit: unit(spec) } }),
    ...(pairs && spec.method === 'paired-mae' && { pairs: { count: spec.count, hours: spec.stepHours } }),
    ...(end && { end: Date.parse(spec.endTime) }),
  })
  return { original: changed(original), current: changed(current) }
}

export function TrialChanges({ changes, stage }: { changes: TrialDelta; stage: 'draft' | 'result' }) {
  const t = useTranslation()
  function summary({ criterion, pairs, end }: Parameters) {
    const parts: string[] = []
    if (criterion) {
      const { threshold, method } = criterion
      const unit = criterion.unit === 'degC' ? '°C'
        : criterion.unit === '1' ? t('research.brainstorm.trialResult.unitless') : criterion.unit
      if (method === 'rain-24h') parts.push(t('research.brainstorm.trialDraft.rain', { threshold }))
      else if (method === 'paired-mae') parts.push(t('research.brainstorm.trialDraft.paired', { threshold, unit }))
      else parts.push('≥ ' + threshold + ' ' + unit)
    }
    if (pairs) parts.push(t('research.brainstorm.trialDraft.pairs', pairs))
    if (end !== undefined) {
      const time = new Date(end).toISOString().slice(0, 16).replace('T', ' ')
      parts.push(t('research.brainstorm.trialDraft.end', { time }))
    }
    return parts.join(' · ')
  }
  return (
    <p data-trial-changes={stage} className="min-w-0 text-[13px] font-medium leading-5 tabular-nums [overflow-wrap:anywhere]">
      {t('research.brainstorm.trialDraft.changes', {
        original: summary(changes.original), current: summary(changes.current),
      })}
    </p>
  )
}
