import { columnSpec, missing, parseSample, table, type TableSample } from './columns.js'
import type { ForecastResiduals } from './forecastResiduals.js'
import { seriesDimension } from './seriesDimension.js'
import { knownInstant } from './timeAxis.js'

type Columns = NonNullable<TableSample['columns']>
export type ForecastGroupKind = 'event' | 'block' | 'region' | 'station'
type Loss = { baseline: bigint, estimate: bigint }
type Group = { row: number, total: number, usable: number, start: number, end: number, mae: Loss, mse: Loss }

export function forecastGroupKind(column: string): ForecastGroupKind | undefined {
  const key = column.normalize('NFKC').toLowerCase().replace(/[ _-]/gu, '')
  if ((seriesDimension(key) === 'site' && !/name|名/u.test(key)) ||
      /^(?:sensor(?:id|code|no|number)?|站(?:[编編][号號])?)$/u.test(key)) return 'station'
  if (/^(?:event(?:id|code)|(?:weather|storm|episode)event(?:id|code)?|(?:storm|episode)id|(?:天气|天氣)?[过過]程(?:[编編][号號])?|事件[编編][号號])$/u.test(key)) return 'event'
  if (/^(?:timeblock(?:id)?|[时時][间間][块塊](?:[编編][号號])?)$/u.test(key)) return 'block'
  if (/^(?:region(?:id|code)?|(?:[区區]域|分[区區])(?:[编編][号號])?)$/u.test(key)) return 'region'
}

function empty(row: number): Group {
  return { row, usable: 0, total: 0, start: Infinity, end: -Infinity,
    mae: { baseline: 0n, estimate: 0n }, mse: { baseline: 0n, estimate: 0n } }
}

function add(group: Group, estimate: bigint, baseline: bigint) {
  group.usable++
  group.mae.estimate += estimate < 0n ? -estimate : estimate
  group.mae.baseline += baseline < 0n ? -baseline : baseline
  group.mse.estimate += estimate * estimate
  group.mse.baseline += baseline * baseline
}

const gain = (loss: Loss) => loss.baseline - loss.estimate
const sign = (value: bigint) => value > 0n ? 1 : value < 0n ? -1 : 0

// Count paired blocks, not row pairs. Samples keep all observations within
// each block together and weight each row equally, even for unequal blocks.
// Use a local xorshift32 stream with a fixed seed, without changing the app RNG.
function pairedIntervals(residuals: ForecastResiduals, blocks: Group[], kind: ForecastGroupKind) {
  if (kind === 'station' || kind === 'region') return { status: 'spatial' } as const
  if (blocks.length < 10) return { status: 'few' } as const
  const sorted = blocks.slice().sort((a, b) => a.start - b.start)
  if (sorted.some((group, i) => !Number.isFinite(group.start) || (i && sorted[i - 1]!.end >= group.start))) {
    return { status: 'timing' } as const
  }

  const draws = 1000
  let seed = 1
  const absolute: number[] = [], squared: number[] = []
  for (let draw = 0; draw < draws; draw++) {
    let rows = 0, mae = 0n, mse = 0n
    for (let i = 0; i < sorted.length; i++) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      const block = sorted[Math.floor((seed >>> 0) / 0x100000000 * sorted.length)]!
      rows += block.usable
      mae += gain(block.mae)
      mse += gain(block.mse)
    }
    absolute.push(residuals.lossMean(mae, rows, 1))
    squared.push(residuals.lossMean(mse, rows, 2))
  }
  const limits = (values: number[]) => {
    values.sort((a, b) => a - b)
    return [values[Math.ceil(0.025 * draws) - 1]!, values[Math.ceil(0.975 * draws) - 1]!] as const
  }
  return { status: 'paired', draws, mae: limits(absolute), mse: limits(squared) } as const
}

// Scope: one previously verified, unweighted triple. Do not change the
// original sample, fit a model on a holdout, infer a cluster from errors,
// or expose source labels in the report. A first row identifies each group.
export function reviewForecastGroups(text: string, columns: Columns, column: string, clock?: string) {
  const kind = forecastGroupKind(column)
  const blocked = (reason: 'labels' | 'budget' | 'range') => ({ status: 'blocked', reason } as const)
  if (text.length > 1_048_576) return blocked('budget')
  const selected = columnSpec.safeParse(columns)
  if (!kind || !selected.success || !selected.data.baseline || selected.data.cellArea) return blocked('labels')
  const { reference, estimate, baseline, quality, keys } = selected.data
  const dimensions = clock ? [column, clock] : [column]
  if (dimensions.some(name => [reference, estimate, baseline, quality?.column].includes(name))) return blocked('labels')
  let input: ReturnType<typeof table>
  let sample: ReturnType<typeof parseSample>['sample']
  try {
    input = table(text, dimensions)
    if (input.records.length > 5000) return blocked('budget')
    sample = parseSample(text, selected.data).sample
  } catch {
    return blocked('labels')
  }
  const residuals = sample.residuals
  if (!residuals) return blocked('labels')
  const groupIndex = input.fields.indexOf(column)
  const timeIndex = clock && keys?.includes(clock) ? input.fields.indexOf(clock) : -1
  const listed = new Map<string, Group>(), total = empty(0)
  for (const [index, record] of input.records.entries()) {
    const cells = input.cells(record)
    const key = cells[groupIndex]!.trim()
    if (missing(key) || key.length > 128 || /[\p{C}\p{Zl}\p{Zp}]/u.test(key)) return blocked('labels')
    let group = listed.get(key)
    if (!group) {
      if (listed.size >= 128) return blocked('budget')
      group = empty(index + 1)
      listed.set(key, group)
    }
    group.total++
    const time = timeIndex >= 0 ? knownInstant(cells[timeIndex]!.trim()) : null
    group.start = Math.min(group.start, time ?? NaN)
    group.end = Math.max(group.end, time ?? NaN)
    if (sample.ordinals[total.usable] !== index + 1) continue
    const { estimate, baseline } = residuals.units(total.usable)
    add(group, estimate, baseline)
    add(total, estimate, baseline)
  }

  const groups = Array.from(listed.values())
  const valid = groups.filter(group => group.usable)
  type Key = 'mae' | 'mse'
  const mean = (key: Key, value: bigint, count: number) => residuals.lossMean(value, count, key === 'mae' ? 1 : 2)
  const overview = (key: Key) => {
    const delta = gain(total[key])
    return {
      delta: mean(key, delta, total.usable),
      change: valid.filter(entry => entry.usable < total.usable && sign(delta - gain(entry[key])) !== sign(delta)).length,
    }
  }
  const metric = (key: Key, group: Group) => {
    if (!group.usable) return
    const loss = group[key]
    return {
      baseline: mean(key, loss.baseline, group.usable), estimate: mean(key, loss.estimate, group.usable),
      without: group.usable < total.usable
        ? mean(key, gain(total[key]) - gain(loss), total.usable - group.usable) : undefined,
    }
  }
  try {
    return {
      status: 'reviewed', kind, listed: groups.length, valid: valid.length, paired: total.usable,
      mae: overview('mae'), mse: overview('mse'),
      interval: pairedIntervals(residuals, valid, kind),
      groups: groups.map(group => ({
        row: group.row, usable: group.usable, total: group.total,
        mae: metric('mae', group), mse: metric('mse', group),
      })),
    } as const
  } catch {
    return blocked('range')
  }
}

export type ForecastGroupReview = ReturnType<typeof reviewForecastGroups>
