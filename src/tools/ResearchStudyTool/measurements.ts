import { z } from 'zod/v4'
import { knownInstant, type TimeAxis } from './timeAxis.js'

const label = z.string().trim().min(1).max(120)
const stamp = z.string().trim().min(1).max(48).describe('ISO date and time with Z or a documented offset')
const period = z.strictObject({ start: stamp, end: stamp })
const field = z.strictObject({
  variable: label.describe('Canonical quantity including component, common to both fields only if definitions agree'),
  unit: label.describe('Source unit. Use K, degC or degF for absolute temperatures, delta_K, delta_degC or delta_degF for differences.'),
  statistic: z.enum(['instant', 'mean', 'accumulation', 'rate'])
    .describe('Use rate only for a documented interval-mean rate. Use instant for an instantaneous rate.'),
  end: stamp.describe('Exclusive interval end, or the last observed instant (inclusive), with UTC offset'),
  start: stamp.optional().describe('Interval start or first observed instant. Omit only for one valid instant across all samples.'),
  kind: z.enum(['observation', 'analysis', 'reanalysis', 'forecast']).optional(),
  issuedAt: stamp.optional(),
  leadHours: z.number().nonnegative().optional(),
  level: z.strictObject({
    type: z.enum(['surface', 'pressure', 'height', 'depth', 'column'])
      .describe('Height above ground, depth below surface, or full column. Give value and unit for numeric levels.'),
    value: z.number().optional(), unit: label.optional(),
  }).optional(),
  space: z.strictObject({
    support: z.enum(['station', 'grid', 'area']),
    id: label.optional().describe('Station, grid footprint or region identifier, not a provider name'),
    crs: label.optional(), resolution: label.optional(), longitude: z.enum(['0..360', '-180..180']).optional(),
  }).optional(),
  coverage: z.strictObject({ valid: z.int().nonnegative(), expected: z.int().positive() }).optional(),
})

export const measurementSpec = z.strictObject({
  left: field, right: field,
  training: period.optional(), validation: period.optional(),
}).describe('Compare documented support, units and valid times before scoring. Leave unverified metadata out. Splits are [start,end).')
export type MeasurementSpec = z.infer<typeof measurementSpec>
type Field = MeasurementSpec['left']
type Side = 'left' | 'right' | 'pair' | 'training' | 'validation'
type Issue = { side: Side; severity: 'incompatible' | 'incomplete' | 'conditional'; code: string; advice: string }
type Unit = { dimension: string; scale: number; offset: number; integral?: string }

// Values map to a common base by x * scale + offset. A rate's base is per
// second. Only a named integral can bridge a rate and an accumulated quantity.
const units = new Map<string, Unit>()
function register(names: string, dimension: string, scale = 1, offset = 0, integral?: string) {
  for (const name of names.split(' ')) units.set(name, { dimension, scale, offset, integral })
}
register('K Kelvin kelvin', 'temperature')
register('°C ℃ degC Celsius degree_Celsius', 'temperature', 1, 273.15)
register('°F degF Fahrenheit degree_Fahrenheit degrees_Fahrenheit', 'temperature', 5 / 9, 273.15 - 32 * 5 / 9)
register('delta_K delta_degC ΔK Δ°C', 'temperature-difference')
register('delta_degF Δ°F', 'temperature-difference', 5 / 9)
register('Pa', 'pressure')
register('hPa mb mbar', 'pressure', 100)
register('kPa', 'pressure', 1000)
register('Pa/s Pas-1', 'pressure-rate')
register('hPa/s hPas-1', 'pressure-rate', 100)
register('m/s ms-1', 'speed')
register('km/h kmh-1 kph', 'speed', 1 / 3.6)
register('kt kn knot knots', 'speed', 1852 / 3600)
register('1 fraction', 'fraction')
register('% percent', 'fraction', .01)
register('kg/kg kgkg-1', 'mass-fraction')
register('g/kg gkg-1', 'mass-fraction', .001)
register('m', 'length', 1000)
register('km', 'length', 1_000_000)
register('cm', 'length', 10)
register('mm', 'length')
register('mm/h mm/hr mmh-1', 'depth-rate', 1 / 3600, 0, 'length')
register('mm/s mms-1', 'depth-rate', 1, 0, 'length')
register('mm/day mmd-1', 'depth-rate', 1 / 86400, 0, 'length')
register('J/m2 Jm-2', 'energy-area')
register('MJ/m2 MJm-2', 'energy-area', 1e6)
register('W/m2 Wm-2', 'energy-flux', 1, 0, 'energy-area')
register('kg/m2 kgm-2', 'mass-area')
register('kg/m2/s kgm-2s-1', 'mass-flux', 1, 0, 'mass-area')

function unit(s: string) {
  return units.get(s.normalize('NFKC').replace(/\s+/g, '').replace(/−/g, '-').replace(/\^(?=-?[12])/g, ''))
}

export function measurementDimension(symbol: string) {
  return unit(symbol)?.dimension
}

// Both table metadata and an explicit paper level use this coordinate. An
// unknown unit (undefined) differs from a known, incompatible one (null).
export function numericLevel(type: 'pressure' | 'height' | 'depth', value: number, symbol: string) {
  const u = unit(symbol)
  if (!u) return
  const pressure = type === 'pressure'
  const coordinate = u.scale * value
  if (u.dimension !== (pressure ? 'pressure' : 'length') || !Number.isFinite(coordinate) ||
      (pressure ? coordinate <= 0 : coordinate < 0)) return null
  return type + ':' + coordinate
}

function known(s?: string) {
  return !!s && !/^(?:unknown|unspecified|n\/?a|\?|未知|不详)$/i.test(s)
}

// Only enforce physical meanings of unambiguous quantity names. Opaque
// identifiers still require a source definition and identical names.
const dimensions: [RegExp, string[]][] = [
  [/^(?:(?:air|surface|surface_air|sea_level|atmospheric)_)?pressure$|^air_pressure_at_(?:mean_)?sea_level$|^(?:气压|地面气压|海平面气压)$/, ['pressure']],
  [/^(?:pressure_velocity|lagrangian_tendency_of_air_pressure|气压垂直速度)$/, ['pressure-rate']],
  [/^(?:(?:eastward|northward)_wind|wind_(?:speed|gust|speed_of_gust)|风速|阵风风速)$/, ['speed']],
  [/^(?:relative_humidity|相对湿度)$/, ['fraction']],
  [/^(?:precipitation|rainfall|evaporation)_(?:rate|flux)$/, ['depth-rate', 'mass-flux']],
  [/^(?:(?:precipitation|rainfall|evaporation)(?:_amount)?|降水量|蒸发量)$/, ['length', 'mass-area', 'depth-rate', 'mass-flux']],
  [/^(?:geopotential_height|altitude|height|depth|位势高度)$/, ['length']],
  [/(?:^|_)(?:shortwave|longwave|radiative)_flux(?:_in_air)?$/, ['energy-flux']],
  [/^(?:net_radiation|净辐射)$/, ['energy-flux', 'energy-area']],
]

function physicalUnit(variable: string, u: Unit): Unit | undefined {
  const name = variable.normalize('NFKC').toLowerCase().replace(/[ -]+/g, '_')
  const base = name.replace(/^(?:delta_|change_in_)/, '')
    .replace(/(?:_(?:anomaly|difference|bias|change|error|range|increment|standard_deviation)|距平|温差|差值|偏差|变化量)$/, '')
  if (name === '温差' || /^(?:(?:(?:air|soil|water|sea_surface|surface|surface_air|dew_point|wet_bulb|potential)_)?temperature|气温|温度|海温|海表温度)$/.test(base)) {
    if (base === name) return u.dimension === 'temperature' ? u : undefined
    if (u.dimension === 'temperature') return { ...u, dimension: 'temperature-difference', offset: 0 }
    return u.dimension === 'temperature-difference' ? u : undefined
  }
  if (/^(?:specific_humidity|humidity_mixing_ratio|比湿)$/.test(base)) {
    if (u.dimension === 'fraction' && u.scale === 1) return { ...u, dimension: 'mass-fraction' }
    return u.dimension === 'mass-fraction' ? u : undefined
  }
  const expected = dimensions.find(([pattern]) => pattern.test(base))?.[1]
  return !expected || expected.includes(u.dimension) ? u : undefined
}

export type MeasuredTable = { comparison: MeasurementSpec, time?: TimeAxis, decisionLeadHours?: number }

// These descriptors were already checked within each table. Between cases,
// dates, station IDs and row counts may change. The quantity being tested,
// its physical support and the roles of the two fields still have to agree.
export function measurementConflict(a?: MeasuredTable, b?: MeasuredTable, basis?: string, check?: string) {
  if (basis && check && basis.startsWith('byArea.') !== check.startsWith('byArea.')) {
    return 'Compare the same spatial weighting in both cases. Report equal-cell and area-weighted scores separately.'
  }
  if (basis && check && basis.startsWith('aggregate.') !== check.startsWith('aggregate.')) {
    return 'Compare scores on the same time support. A calendar aggregate is not a raw observation.'
  }
  if (!a || !b) return
  // A calendar table describes its whole span, whereas a single-window
  // table describes each row. Equal outer dates do not align raw samples.
  if (!!a.time !== !!b.time) return 'Align calendar sampling in both cases before comparing with a single-window score.'
  if (a.decisionLeadHours !== b.decisionLeadHours) {
    return 'Match the source decision horizon in both cases. Keep retrospective results separate from cutoff checks.'
  }
  function coordinate({ level }: Field) {
    if (!level || level.type === 'surface' || level.type === 'column') return level?.type
    return numericLevel(level.type, level.value!, level.unit!)
  }
  function duration(item: Field) {
    return knownInstant(item.end)! - knownInstant(item.start ?? item.end)!
  }
  function offset(axis: TimeAxis) {
    return !axis.bucketOffset || axis.bucketOffset === 'Z' ? '+00:00' : axis.bucketOffset
  }
  for (const side of ['left', 'right'] as const) {
    const x = a.comparison[side], y = b.comparison[side]
    if (x.variable !== y.variable) return 'Use the same physical variable and component in both cases.'
    const first = unit(x.unit), second = unit(y.unit)
    const u = first && physicalUnit(x.variable, first), v = second && physicalUnit(y.variable, second)
    if (!u || !v || u.dimension !== v.dimension || u.scale !== v.scale || u.offset !== v.offset) {
      return 'Convert both cases to the same physical units before scoring. Do not relabel a result.'
    }
    if (coordinate(x) !== coordinate(y) || x.space?.support !== y.space?.support ||
        (x.space?.support === 'grid' && x.space.resolution !== y.space?.resolution)) {
      return 'Match the vertical level, spatial support and grid resolution between cases.'
    }
    const roleX = x.kind ?? (x.issuedAt && 'forecast'), roleY = y.kind ?? (y.issuedAt && 'forecast')
    if (roleX !== roleY) return 'Match the reference and estimate roles between cases.'
    if (x.issuedAt && y.issuedAt &&
        knownInstant(x.end)! - knownInstant(x.issuedAt)! !== knownInstant(y.end)! - knownInstant(y.issuedAt)!) {
      return 'Compare forecasts at the same lead in both cases.'
    }
    if (x.statistic !== y.statistic ||
        (!a.time && !b.time && x.statistic !== 'instant' && duration(x) !== duration(y))) {
      return 'Use the same sampling statistic and observation window in both cases.'
    }
  }
  if (a.time && b.time) {
    if (a.time.cadence !== b.time.cadence) return 'Check the source sampling cadence in both cases.'
    if (basis?.startsWith('aggregate.') && check?.startsWith('aggregate.') &&
        (a.time.aggregate !== b.time.aggregate || a.time.reduction !== b.time.reduction || offset(a.time) !== offset(b.time))) {
      return 'Align calendar bins, reductions and bucket offsets before comparing aggregate scores.'
    }
  }
}

export function compareMeasurements(spec: MeasurementSpec) {
  const { left, right, training, validation } = spec
  const issues: Issue[] = []
  const issue = (side: Side, severity: Issue['severity'], code: string, advice: string) => {
    issues.push({ side, severity, code, advice })
  }
  const align = (code: string, advice: string) => issue('pair', 'conditional', code, advice)
  const reject = (code: string, advice: string) => issue('pair', 'incompatible', code, advice)

  function time(side: Side, value?: string) {
    const ms = knownInstant(value)
    if (ms === null) issue(side, 'incomplete', 'timestamp', 'Recover a calendar time with its source UTC offset.')
    return ms
  }

  function window(side: Side, item: { start?: string; end: string }, instant = false, multiple = false) {
    const end = time(side, item.end)
    const start = instant && !item.start ? end : time(side, item.start)
    if (start === null || end === null) return
    if (start > end || (instant ? !multiple && start !== end : start === end)) {
      issue(side, 'incompatible', 'interval', 'Verify the sampling statistic and the actual interval boundaries.')
      return
    }
    return { start, end, instant }
  }

  function vertical(side: Side, level: Field['level']) {
    if (level) {
      if (level.type === 'surface' || level.type === 'column') {
        if (level.value === undefined && !level.unit) return level.type
        issue(side, 'incompatible', 'level', 'Use a numeric layer for a specified pressure, height or depth.')
        return
      }
      if (level.unit && level.value !== undefined) {
        const coordinate = numericLevel(level.type, level.value, level.unit)
        if (coordinate) return coordinate
        if (coordinate === null) {
          issue(side, 'incompatible', 'level', 'Check the physical vertical coordinate, unit and sign.')
          return
        }
      }
    }
    issue(side, 'incomplete', 'level', 'Recover the vertical reference and any level value and unit from metadata.')
  }

  function inspect(side: 'left' | 'right', f: Field) {
    const { space, coverage, statistic, issuedAt, leadHours } = f
    if (!known(f.variable)) issue(side, 'incomplete', 'variable', 'Identify the measured quantity and component.')
    const source = unit(f.unit)
    const u = source && physicalUnit(f.variable, source)
    if (!source) issue(side, 'incomplete', 'unit', 'Look up the physical unit and convert to a supported unit with evidence.')
    else if (!u) issue(side, 'incompatible', 'variable_unit', 'Check the source quantity, unit and whether values are absolute or differences.')
    else if ((statistic === 'rate' && !u.integral) ||
        (statistic === 'accumulation' && !['length', 'mass-area', 'energy-area'].includes(u.dimension))) {
      issue(side, 'incompatible', 'statistic_unit', 'Check whether the source reports a rate or a physical total.')
    }
    const range = window(side, f, statistic === 'instant', (coverage?.expected ?? 1) > 1)
    let lead: number | undefined
    let issued: number | null = null
    if (f.kind === 'forecast' || issuedAt !== undefined || leadHours !== undefined) {
      issued = time(side, issuedAt)
      if (f.kind && f.kind !== 'forecast') {
        issue(side, 'incompatible', 'forecast_type', 'Separate forecast issue times from observation or analysis times.')
      } else if (issued !== null && range) {
        lead = (range.end - issued) / 3_600_000
        if (issued > range.start || (leadHours !== undefined && leadHours !== lead)) {
          issue(side, 'incompatible', 'lead', 'Reconcile issue time, lead and valid interval before matching forecasts.')
        }
      }
    }
    if (!coverage || coverage.valid < coverage.expected) {
      issue(side, 'incomplete', 'coverage', 'Account for missing samples on the common mask. Do not fill missing values with zero.')
    } else if (coverage.valid > coverage.expected) {
      issue(side, 'incompatible', 'coverage', 'Deduplicate samples and recheck the expected cadence.')
    }
    if (!space || !known(space.id)) {
      issue(side, 'incomplete', 'footprint', 'Identify the station or geographic footprint used in the comparison.')
    }
    if (space?.support === 'grid' && (!known(space.crs) || !known(space.resolution) ||
        (/4326|CRS84|geographic|lat.?lon|WGS.?84/i.test(space.crs!) && !space.longitude))) {
      issue(side, 'incomplete', 'grid', 'Check grid projection, cell spacing and geographic longitude convention.')
    }
    return { range, issued, lead, level: vertical(side, f.level), u }
  }

  const a = inspect('left', left)
  const b = inspect('right', right)
  if (known(left.variable) && known(right.variable) && left.variable !== right.variable) {
    reject('variable', 'Select the same physical variable, definition and component.')
  }
  if (a.level && b.level && a.level !== b.level) reject('level', 'Match vertical references or interpolate with a documented profile.')
  if (a.range && b.range && (a.range.start !== b.range.start || a.range.end !== b.range.end)) {
    reject('validity', 'Rebuild both fields on exactly the same UTC instants or intervals.')
  }
  if (a.lead !== undefined && b.lead !== undefined && a.lead !== b.lead) {
    align('lead', 'Stratify forecast skill by common lead time and initialization.')
  }
  const l = left.space
  const r = right.space
  if (l && r) {
    if (l.support !== r.support || (known(l.id) && known(r.id) && l.id !== r.id)) {
      align('footprint', 'Collocate on a common support and quantify point-to-area representativeness error.')
    }
    if (l.crs && r.crs && l.crs !== r.crs) align('projection', 'Transform coordinates and check vector orientation.')
    if (l.resolution && r.resolution && l.resolution !== r.resolution) {
      align('resolution', 'Match the effective resolution and use conservative remapping for extensive quantities.')
    }
    if (l.longitude && r.longitude && l.longitude !== r.longitude) {
      align('longitude', 'Normalize longitude, reorder cells and remove any duplicate seam.')
    }
  }
  if (left.coverage && right.coverage && left.coverage.expected !== right.coverage.expected) {
    align('sampling', 'Match the sample cadence and weights before aggregating.')
  }

  if (training && validation) {
    const train = window('training', training)
    const test = window('validation', validation)
    if (train && test) {
      if (train.start < test.end && test.start < train.end) reject('overlap', 'Split training and validation on disjoint valid times.')
      else if (test.start < train.start) align('chronology', 'For prospective skill, use only training data available before validation.')
      else if ([a, b].some(({ range }) => range && (range.start < test.start ||
          (range.instant ? range.end >= test.end : range.end > test.end)))) {
        reject('holdout', 'Keep the entire target interval or instant inside the independent validation window.')
      } else if ([a, b].some(({ issued }) => issued !== null && issued < train.end)) {
        reject('lookahead', 'Fit only on records available by the forecast issue time, including reporting delay.')
      }
    }
  } else if (training || validation) {
    issue('pair', 'incomplete', 'split', 'Provide both training and independent validation windows to check for leakage.')
  }

  const integrate = (left.statistic === 'rate' && right.statistic === 'accumulation') ||
    (right.statistic === 'rate' && left.statistic === 'accumulation')
  if (!integrate && left.statistic !== right.statistic) reject('statistic', 'Recompute using the same temporal statistic.')
  if (a.u && b.u) {
    const dimension = (u: Unit) => integrate && u.integral ? u.integral : u.dimension
    if (dimension(a.u) !== dimension(b.u)) reject('dimension', 'Use quantities with the same physical dimensions.')
  }
  const status = (['incompatible', 'incomplete', 'conditional'] as const)
    .find(value => issues.some(row => row.severity === value)) ?? 'compatible'
  if (status === 'incompatible' || status === 'incomplete' || !a.u || !b.u || !a.range) return { status, issues }
  const seconds = (a.range.end - a.range.start) / 1000
  const scale = (u: Unit) => integrate && u.integral ? u.scale * seconds : u.scale
  return { status, issues, conversion: {
    from: 'right' as const, to: 'left' as const, scale: scale(b.u) / scale(a.u), offset: (b.u.offset - a.u.offset) / scale(a.u),
  } }
}
