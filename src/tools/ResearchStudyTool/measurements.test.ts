import { expect, test } from 'bun:test'
import { z } from 'zod/v4'
import { compareMeasurements, measurementSpec, type MeasurementSpec } from './measurements.js'

type Field = MeasurementSpec['left']
const instant: Field = {
  variable: 'air_temperature', unit: 'K', statistic: 'instant', end: '2024-02-29T18:00Z',
  level: { type: 'height', value: 2, unit: 'm' },
  space: { support: 'station', id: 'A' }, coverage: { valid: 1, expected: 1 },
}
const compare = (left: Field, right: Field) => compareMeasurements({ left, right })
const flux: Field = {
  ...instant, variable: 'net_radiation', unit: 'W/m²', statistic: 'rate',
  level: { type: 'surface' }, start: '2024-02-29T16:30Z', coverage: { valid: 3, expected: 3 },
}

test('accepts strictly bounded descriptors and rejects nested operations and malformed counts', () => {
  const spec = { left: instant, right: instant }
  expect(measurementSpec.parse(spec)).toEqual(spec)
  expect(z.toJSONSchema(measurementSpec).additionalProperties).toBe(false)
  for (const extra of [
    { label: 'unknown' }, { right: { ...instant, url: 'file' } }, { left: { ...instant, unit: ' ' } },
    { left: { ...instant, coverage: { valid: 0.1, expected: 1 } } },
    { left: { ...instant, space: { ...instant.space, command: 'anything' } } },
    { left: { ...instant, level: { type: 'height', value: Infinity } } },
    { training: { start: instant.end, end: instant.end, file: 'raw' } },
  ]) expect(measurementSpec.safeParse({ ...spec, ...extra }).success).toBe(false)
})

test('the same valid instant can cross a calendar boundary without changing a forecast comparison', () => {
  const right: Field = {
    ...instant, kind: 'forecast', issuedAt: '2024-02-29T15:00Z', leadHours: 3,
    end: '2024-03-01T02:00+08:00', unit: '℃', level: { type: 'height', value: 200, unit: 'cm' },
  }
  expect(compare(instant, right)).toMatchObject({
    status: 'compatible', issues: [], conversion: { from: 'right', to: 'left', scale: 1, offset: 273.15 },
  })
  expect(compare(right, instant).conversion?.offset).toBe(-273.15)
  const delta = { ...instant, variable: 'temperature_difference', unit: 'delta_K' }
  expect(compare(delta, { ...delta, unit: 'delta_degC' }).conversion?.offset).toBe(0)
})

test('converts absolute Fahrenheit with an origin, but changes and error magnitudes with scale alone', () => {
  const c = { ...instant, unit: 'degC' }
  for (const unit of ['°F', '℉', 'degF', 'degree_Fahrenheit', 'degrees_Fahrenheit']) {
    const f = { ...instant, unit }
    const forward = compare(c, f).conversion!
    const back = compare(f, c).conversion!
    expect(forward, unit).toBeDefined()
    expect(32 * forward.scale + forward.offset).toBeCloseTo(0, 10)
    expect(100 * back.scale + back.offset).toBeCloseTo(212, 10)
    const kelvin = compare(instant, f).conversion!
    expect(-40 * kelvin.scale + kelvin.offset).toBeCloseTo(233.15, 10)
  }
  const error = { ...instant, variable: 'air_temperature_bias', unit: 'delta_K' }
  for (const unit of ['°F', 'Δ°F', 'delta_degF']) {
    const conversion = compare(error, { ...error, unit }).conversion!
    expect(conversion.offset).toBe(0)
    expect(conversion.scale * 9).toBeCloseTo(5, 11)
  }
  expect(compare(c, { ...c, unit: 'Δ°F' }).status).toBe('incompatible')
  expect(compare(c, { ...c, unit: 'F' }).conversion).toBeUndefined()
})

test('uses dimension-aware conversions for pressure, humidity and wind, never for other variables', () => {
  const wind: Field = { ...instant, variable: 'wind_speed', unit: 'm/s', level: { type: 'pressure', value: 700, unit: 'hPa' } }
  const pascals = { type: 'pressure', value: 70_000, unit: 'Pa' } as const
  const moisture = { ...instant, variable: 'specific_humidity', unit: '1' }
  expect(compare(moisture, { ...moisture, unit: 'g/kg' }).conversion?.scale).toBe(.001)
  expect(compare(wind, { ...wind, unit: 'km/h', level: pascals }).conversion?.scale).toBeCloseTo(1 / 3.6)
  expect(compare(wind, { ...wind, unit: 'kt' }).conversion?.scale).toBeCloseTo(1852 / 3600)
  for (const [variable, unit, other, scale] of [
    ['relative_humidity', '%', '1', 100], ['specific_humidity', 'kg/kg', 'g/kg', .001],
    ['surface_pressure', 'Pa', 'hPa', 100],
  ] as const) {
    const a = { ...instant, variable, unit }
    expect(compare(a, { ...a, unit: other }).conversion?.scale).toBe(scale)
  }
  for (const change of [
    { variable: 'wind_gust' }, { unit: 'Pa' }, { level: { type: 'pressure', value: 850, unit: 'hPa' } },
    { level: { type: 'height', value: 700, unit: 'm' } }, { level: { type: 'pressure', value: 0, unit: 'Pa' } },
  ] as const) {
    const r = compare(wind, { ...wind, ...change })
    expect(r.status).toBe('incompatible')
    expect(r.conversion).toBeUndefined()
  }
})

test('integrates only a documented interval mean rate over the same complete interval in either direction', () => {
  const energy: Field = { ...flux, statistic: 'accumulation', unit: 'MJ m-2' }
  expect(compare(energy, flux).conversion?.scale).toBeCloseTo(5400 / 1_000_000, 10)
  expect(compare(flux, energy).conversion?.scale).toBeCloseTo(1_000_000 / 5400)
  const depth: Field = { ...energy, variable: 'water_equivalent', unit: 'mm' }
  const rate: Field = { ...depth, statistic: 'rate', unit: 'mm/h' }
  expect(compare(depth, rate).conversion?.scale).toBe(1.5)
  for (const change of [
    { start: undefined }, { end: '2024-02-29T18:00' }, { coverage: { valid: 2, expected: 3 } },
    { start: '2024-02-29T16:00Z' }, { start: flux.end }, { statistic: 'instant', start: undefined },
    { statistic: 'mean' }, { unit: 'm/s' }, { unit: 'unknown' },
  ] as const) {
    const r = compare(energy, { ...flux, ...change })
    expect(r.status).not.toBe('compatible')
    expect(r.conversion).toBeUndefined()
  }
})

test('does not invent dates, coverage, dimensional units or vertical coordinates', () => {
  for (const change of [
    { end: '2024-02-29 18:00' }, { end: '2023-02-29T18:00Z' }, { end: '2024-02-29T18:00+18:00' },
    { level: undefined }, { level: { type: 'height' } }, { space: undefined }, { space: { support: 'station' } },
    { coverage: undefined }, { coverage: { valid: 0, expected: 1 } }, { unit: 'unlisted' }, { kind: 'forecast' },
  ] as const) {
    const r = compare(instant, { ...instant, ...change })
    expect(r.status).toBe('incomplete')
    expect(r.issues.some(row => row.side === 'right' && row.advice.length > 10)).toBe(true)
    expect(r.conversion).toBeUndefined()
  }
  expect(compare(instant, { ...instant, end: '2024-02-29T18:01Z' }).status).toBe('incompatible')
  expect(compare(instant, { ...instant, start: '2024-02-29T17:00Z' }).status).toBe('incompatible')
  expect(compare(instant, { ...instant, coverage: { valid: 2, expected: 1 } }).status).toBe('incompatible')
})

test('reports separate collocation, projection, resolution and longitude work before gridded verification', () => {
  const grid = { support: 'grid', id: 'footprint', crs: 'EPSG:4326', resolution: '1 deg', longitude: '0..360' } as const
  const left = { ...instant, space: grid }
  expect(compare(left, left).status).toBe('compatible')
  expect(compare(left, instant).status).toBe('conditional')
  const remap = compare(left, { ...instant, space: {
    ...grid, crs: 'projected', resolution: '1 km', longitude: '-180..180', id: 'different',
  } })
  expect(remap.status).toBe('conditional')
  expect(remap.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['projection', 'resolution', 'longitude']))
  expect(compare(left, { ...instant, space: { ...grid, resolution: undefined } }).status).toBe('incomplete')
  expect(compare(left, { ...instant, space: { ...grid, longitude: undefined } }).status).toBe('incomplete')
  expect(compare(instant, { ...instant, space: { support: 'station', id: 'B' } }).status).not.toBe('compatible')
})

test('rejects inconsistent issue times, validity and interval starts while separating different forecast horizons', () => {
  const f: Field = { ...instant, kind: 'forecast', issuedAt: '2024-02-29T12:00Z', leadHours: 6 }
  expect(compare(f, { ...f, issuedAt: '2024-02-29T13:00Z', leadHours: 5 }).status).toBe('conditional')
  expect(compare(f, { ...f, leadHours: 3 }).status).toBe('incompatible')
  expect(compare(f, { ...f, issuedAt: '2024-02-29T19:00Z' }).status).toBe('incompatible')
  expect(compare(f, { ...f, kind: 'observation' }).status).toBe('incompatible')
  expect(compare(flux, { ...flux, kind: 'forecast', issuedAt: '2024-02-29T17:00Z' }).status).toBe('incompatible')
})

test('training and validation are half-open, normalized to UTC and checked without inferring a split', () => {
  const spec = {
    left: instant, right: instant, training: { start: '2024-01-01T00:00Z', end: '2024-02-01T00:00Z' },
    validation: { start: '2024-02-01T08:00+08:00', end: '2024-03-01T00:00Z' },
  }
  expect(compareMeasurements(spec).status).toBe('compatible')
  expect(compareMeasurements({ ...spec, training: undefined }).status).toBe('incomplete')
  const overlap = compareMeasurements({ ...spec, validation: { ...spec.validation, start: '2024-02-01T07:59+08:00' } })
  expect(overlap.status).toBe('incompatible')
  expect(overlap.issues.map(issue => issue.code)).toContain('overlap')
  expect(compareMeasurements({ ...spec, validation: spec.training, training: spec.validation }).status).not.toBe('compatible')
  expect(compareMeasurements({ ...spec, validation: { ...spec.validation, end: spec.validation.start } }).status).toBe('incompatible')
})

test('sampling and vertical support changes must be resolved even on coincident grids', () => {
  const area = { support: 'area', id: 'mask-a' } as const
  const composite: Field = { ...flux, statistic: 'mean', space: area, level: { type: 'column' } }
  const mismatch = compare(composite, { ...composite, coverage: { valid: 6, expected: 6 } })
  expect(mismatch.status).toBe('conditional')
  expect(mismatch.issues.map(row => row.code)).toContain('sampling')
  expect(compare(composite, { ...composite, level: { type: 'column', unit: 'm', value: 20 } }).status).toBe('incompatible')
  expect(compare(composite, { ...composite, variable: 'unknown' }).status).toBe('incomplete')
  expect(compare(composite, { ...composite, unit: 'W/m²^' }).status).toBe('incomplete')
})

test('pressure velocity and surface mass flux retain their own dimensions', () => {
  const velocity: Field = { ...instant, variable: 'pressure_velocity', unit: 'Pa/s' }
  expect(compare(velocity, { ...velocity, unit: 'hPa s⁻¹' }).conversion?.scale).toBe(100)
  expect(compare(velocity, { ...velocity, unit: 'm/s' }).status).toBe('incompatible')
  const total: Field = { ...flux, variable: 'mass_exchange', unit: 'kg m−2', statistic: 'accumulation' }
  const mean: Field = { ...total, unit: 'kg m^-2 s^-1', statistic: 'rate' }
  expect(compare(total, mean).conversion?.scale).toBe(5400)
  expect(compare({ ...total, unit: 'mm' }, mean).status).toBe('incompatible')
})

test('a disjoint fit period can still see results unavailable at forecast issue', () => {
  const split: MeasurementSpec = {
    left: instant, right: { ...instant, kind: 'forecast', issuedAt: '2024-02-28T12:00Z' },
    training: { start: '2024-01-01T00:00Z', end: '2024-02-29T00:00Z' },
    validation: { start: '2024-02-29T00:00Z', end: '2024-03-01T00:00Z' },
  }
  const failed = compareMeasurements(split)
  expect(failed.status).toBe('incompatible')
  expect(failed.issues.map(row => row.code)).toContain('lookahead')
  expect(compareMeasurements({ ...split, right: { ...split.right, issuedAt: '2024-02-29T00:00Z' } }).status).toBe('compatible')
})

test('a shared but physically wrong dimension cannot pass by symmetry', () => {
  for (const [variable, unit] of [
    ['air_temperature', 'hPa'], ['sea_surface_temperature', 'delta_K'], ['pressure', 'K'],
    ['wind_speed', 'Pa/s'], ['pressure_velocity', 'm/s'], ['specific_humidity', 'K'],
    ['relative_humidity', 'g/kg'], ['surface_downwelling_shortwave_flux_in_air', 'm/s'], ['气温', 'mm'],
    ['precipitation_rate', 'K'], ['air_pressure_at_mean_sea_level', 'g/kg'], ['precipitation', 'km/h'],
  ]) {
    const both = { ...instant, variable, unit }
    const result = compare(both, both)
    expect(result.status).toBe('incompatible')
    expect(result.conversion).toBeUndefined()
  }
})

test('temperature anomalies and biases are differences even when the archived unit is K or °C', () => {
  for (const variable of ['air_temperature_anomaly', 'temperature bias', 'delta_temperature', '气温距平', '温差']) {
    const left = { ...instant, variable }
    for (const unit of ['°C', 'delta_degC']) {
      expect(compare(left, { ...left, unit }).conversion).toMatchObject({ scale: 1, offset: 0 })
    }
    expect(compare(instant, left).status).toBe('incompatible')
  }
  expect(compare(instant, { ...instant, variable: 'soil_temperature' }).status).toBe('incompatible')
})

test('local day boundaries use elapsed seconds across offset changes and preserve partial coverage', () => {
  const day: Field = {
    ...flux, variable: 'evaporation_amount', statistic: 'accumulation', unit: 'mm',
    start: '2025-03-30T00:00+01:00', end: '2025-03-31T00:00+02:00', coverage: { valid: 23, expected: 23 },
  }
  const hourly: Field = { ...day, unit: 'mm/h', statistic: 'rate', start: '2025-03-29T23:00Z', end: '2025-03-30T22:00Z' }
  expect(compare(day, hourly).conversion?.scale).toBeCloseTo(23)
  expect(compare(day, { ...hourly, unit: 'mm' }).status).toBe('incompatible')
  expect(compare({ ...day, unit: 'mm/h' }, hourly).status).toBe('incompatible')
  expect(compare(day, { ...hourly, start: '2025-03-29T22:00Z' }).status).toBe('incompatible')
  expect(compare(day, { ...hourly, coverage: { valid: 22, expected: 23 } }).conversion).toBeUndefined()
  expect(compare(day, { ...hourly, end: '2025-03-29T22:00Z' }).status).toBe('incompatible')
})

test('an interval crossing the split is not held out even when its end is in validation', () => {
  const split = { training: { start: '2024-01-01T00:00Z', end: '2024-02-29T17:00Z' },
    validation: { start: '2024-02-29T17:00Z', end: instant.end } }
  for (const field of [instant, flux]) {
    const result = compareMeasurements({ left: field, right: field, ...split })
    expect(result.status).toBe('incompatible')
    expect(result.issues.map(row => row.code)).toContain('holdout')
  }
  const aligned = { ...flux, start: split.validation.start }
  expect(compareMeasurements({ left: aligned, right: aligned, ...split }).status).toBe('compatible')
})

test('dimensional checks also cover differences, biases and anomalies without treating them as temperatures', () => {
  for (const [variable, unit] of [
    ['air_pressure_difference', 'K'], ['wind_speed_bias', 'K'], ['delta_relative_humidity', 'K'],
    ['specific_humidity_error', 'W/m2'], ['风速偏差', 'K'],
  ] as const) {
    const pair = { ...instant, variable, unit }
    expect(compare(pair, pair).status).toBe('incompatible')
  }
  const anomaly = { ...instant, variable: 'specific_humidity_anomaly', unit: '1' }
  expect(compare(anomaly, { ...anomaly, unit: 'g/kg' }).conversion?.scale).toBe(.001)
  const pressure = { ...instant, variable: 'air_pressure_difference', unit: 'Pa' }
  expect(compare(pressure, { ...pressure, unit: 'hPa' }).conversion?.scale).toBe(100)
  const unknown = { ...instant, end: '2024-02-29T18:00-00:00' }
  expect(compare(unknown, unknown).status).toBe('incomplete')
})

test('an instantaneous series ends at its last observed point, which must itself be held out', () => {
  const point = { ...instant, coverage: { valid: 2, expected: 2 } }
  expect(compare(point, point).status).toBe('compatible')
  const series = { ...point, start: '2024-02-29T17:00Z' }
  expect(compare(series, series).status).toBe('compatible')
  expect(compare(series, { ...series, start: '2024-02-29T19:00Z' }).status).toBe('incompatible')
  const split = { left: series, right: series, training: { start: '2024-01-01T00:00Z', end: series.start },
    validation: { start: series.start, end: series.end } }
  expect(compareMeasurements(split).issues.map(issue => issue.code)).toContain('holdout')
  expect(compareMeasurements({ ...split, validation: { ...split.validation, end: '2024-02-29T18:01Z' } }).status)
    .toBe('compatible')
})
