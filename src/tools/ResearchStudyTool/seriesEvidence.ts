import { z } from 'zod/v4'
import { fingerprint } from '../../services/research/context/history.js'
import { auditLink, receiptId, usable, type StudySources } from './sources.js'
import { seriesSpec, summarizeSeries } from './series.js'

const support = z.strictObject({ id: receiptId, quote: z.string().trim().min(6).max(640) })
export const timelineInput = z.strictObject({
  action: z.literal('series'), source: receiptId,
  objective: z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/),
  series: seriesSpec,
  zoneProof: support.optional().describe('Required for zone. Locate the exact time column and its fixed UTC offset in one original passage.'),
  windowProof: support.optional().describe('Required for start/end. Locate the value field, window direction and duration together in the original.'),
})
export type TimelineInput = z.infer<typeof timelineInput>

// Conservative consistency checks on a located definition. These do not
// establish that an author chose the right definition for the dataset.
function containsField(text: string, field: string) {
  const literal = field.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![a-z0-9_])' + literal + '(?![a-z0-9_])', 'iu').test(text)
}

function zoneMatches(text: string, zone: string) {
  const found = new Set<string>()
  for (const hit of text.matchAll(/(?<![a-z])(?:(?:utc|gmt)(?:\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?)?|([+\-−])(\d\d):(\d\d))(?![a-z\d:]|\s*[+\-−]\s*\d)/giu)) {
    const sign = hit[1] ?? hit[4]
    const hour = hit[2] ?? hit[5] ?? '0'
    const minute = hit[3] ?? hit[6] ?? '00'
    found.add((!sign || sign === '+' ? '+' : '-') + hour.padStart(2, '0') + ':' + minute)
  }
  return found.size === 1 && found.has(zone === 'Z' ? '+00:00' : zone)
}

function windowMatches(text: string, stamp: 'start' | 'end', duration: number) {
  const start = /\b(?:following|next|subsequent|starting|begins?|beginning|start)\b|区间起点|區間起點|接下来|接下來|未来|未來|后续|後續|随后|隨後/iu.test(text)
  const end = /\b(?:previous|preceding|past|ending|ends?|prior)\b|区间终点|區間終點|过去|過去|此前|之前|截至/iu.test(text)
  if (start === end || start !== (stamp === 'start')) return false
  const minutes = new Set<number>()
  for (const hit of text.matchAll(/(?<![\w.+\-])(\d+(?:\.\d+)?)\s*[- ]?\s*(minutes?\b|mins?\b|hours?\b|hrs?\b|h\b|days?\b|d\b|分钟|分鐘|小时|小時|天)/giu)) {
    const scale = /^(?:d|天)/iu.test(hit[2]!) ? 1440 : /^(?:h|小)/iu.test(hit[2]!) ? 60 : 1
    minutes.add(Number(hit[1]) * scale)
  }
  if (/\b(?:previous|preceding|following|next|past|prior) hour\b/iu.test(text)) minutes.add(60)
  return minutes.size === 1 && minutes.has(duration)
}

export function timeEvidence(input: TimelineInput, sources: StudySources, before: number) {
  const { series, zoneProof, windowProof } = input
  const anchors: string[] = []
  function located(link: z.infer<typeof support>, field: string) {
    const original = sources.get(link.id)
    if (!original || original.kind !== 'read' || !original.complete || !usable(original) ||
        original.index >= before || original.digest === sources.get(input.source)?.digest ||
        !containsField(link.quote, field) || 'code' in auditLink(link, sources) ||
        /\b(?:not|never|except)\b|不是|并非|並非/iu.test(link.quote)) return false
    anchors.push(original.digest)
    if (original.artifact) anchors.push(original.artifact)
    return true
  }
  if (series.zone ? !zoneProof || !located(zoneProof, series.time) || !zoneMatches(zoneProof.quote, series.zone) : zoneProof) return
  if (series.stamp === 'instant' ? windowProof : !windowProof || !located(windowProof, series.value) ||
      !windowMatches(windowProof.quote, series.stamp, series.durationMinutes!)) return
  return anchors
}

export function seriesSignature(input: TimelineInput, value = input.series.value) {
  const { threshold: _criterion, change: _endpoints, at: _labels, combine: _operation, where: _selection, ...clock } = input.series
  return fingerprint({ ...clock, value })
}

export function measuredSeries(text: string, input: TimelineInput) {
  const result = summarizeSeries(text, input.series)
  const { stamp, stepMinutes, durationMinutes, threshold, combined, selection, ...base } = result
  // Only the derived number is a calculation. Keep its two observations
  // available for replay, outside the namespace of citable metrics.
  const operation = input.series.combine?.operation
  const observations = combined ? { ...base, combined: {
    operation, status: combined.status, ...(combined.status === 'computed' && { value: combined.value }),
  } } : base
  // Keep requested parameters out of citable numeric paths.
  const statistics = threshold ? { ...observations, threshold: {
    matches: threshold.matches, equal: threshold.equal, first: threshold.first, last: threshold.last,
  } } : observations
  return { statistics, settings: {
    stamp, stepMinutes, durationMinutes, threshold: input.series.threshold,
    ...(selection && { selection }),
    ...(input.series.change && { change: input.series.change }),
    ...(combined && { combine: { operation,
      ...(combined.status === 'computed' && { left: combined.left, right: combined.right }),
    } }),
    ...(input.series.at && { at: input.series.at }),
  } }
}
