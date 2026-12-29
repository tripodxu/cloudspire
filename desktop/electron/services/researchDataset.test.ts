import { mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectResearchDatasetHeader } from './researchDataset'

const word = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const wide = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b }
const real = (n: number) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return b }
const single = (n: number) => { const b = Buffer.alloc(4); b.writeFloatBE(n); return b }
const shorts = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 2)
  values.forEach((n, i) => b.writeInt16BE(n, i * 2))
  return b
}
const joinBytes = (...parts: Buffer[]) => Buffer.concat(parts)
const pad = (b: Buffer) => joinBytes(b, Buffer.alloc((4 - b.length % 4) % 4))
const label = (s: string) => joinBytes(word(Buffer.byteLength(s)), pad(Buffer.from(s)))
const list = (tag: number, rows: Buffer[]) => joinBytes(word(rows.length ? tag : 0), word(rows.length), ...rows)
const attr = (name: string, value: string) => joinBytes(label(name), word(2), label(value))
const numberAttr = (name: string, value: number) => joinBytes(label(name), word(6), word(1), real(value))
const units = attr('units', 'hours since 2024-02-29 08:00:00 +08:00')

type Field = { name: string; dims: number[]; attrs?: Buffer[]; kind: number; size: number; begin?: number }
type Fixture = { dims: [string, number][]; vars: Field[]; globals?: Buffer[]; version?: number; records?: number }

// Write the header separately so tests control offsets, partial reads, padding
// and exact record layout without depending on a netCDF installation.
function header({ dims, vars, globals = [], version = 1, records = 0 }: Fixture) {
  function encode(start: number) {
    let offset = start
    const fields = vars.map(({ name, dims, attrs, kind, size, begin }) => {
      const row = joinBytes(label(name), word(dims.length), ...dims.map(word), list(12, attrs ?? []),
        word(kind), word(size), (version === 1 ? word : wide)(begin ?? offset))
      offset += size
      return row
    })
    return joinBytes(Buffer.from([67, 68, 70, version]), word(records),
      list(10, dims.map(([name, n]) => joinBytes(label(name), word(n)))), list(12, globals), list(11, fields))
  }
  return encode(encode(0).length)
}

const time: Field = { name: 'time', dims: [0], attrs: [units], kind: 6, size: 24 }
const axis: Fixture = { dims: [['time', 3]], vars: [time] }
const series = joinBytes(real(0), real(24), real(48))
const declaration = [attr('time_coverage_start', '2020-01-01T00:00:00Z'), attr('time_coverage_end', '2020-01-02T00:00:00Z')]

function inspect(bytes: Buffer, size = bytes.length, allowed?: (position: number, length: number) => boolean) {
  const file = {
    async read(buffer: Buffer, offset: number, length: number, position: number) {
      if (!Number.isSafeInteger(position) || position < 0 || position + length > bytes.length ||
          (allowed && !allowed(position, length))) throw new Error('Unexpected field or out-of-file read')
      const bytesRead = bytes.copy(buffer, offset, position, position + Math.min(length, 7))
      return { bytesRead, buffer }
    },
  } as unknown as FileHandle
  return inspectResearchDatasetHeader(file, size)
}

describe('bounded classic dataset inventory', () => {
  it('uses the supplied file and never advances or closes its handle', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'cs-cdf-'))
    const path = join(folder, 'private.nc')
    const bytes = joinBytes(header(axis), real(0), real(72), real(24))
    try {
      await writeFile(path, bytes)
      const handle = await open(path, 'r')
      try {
        const result = await inspectResearchDatasetHeader(handle, bytes.length)
        expect(result).toMatchObject({
          format: 'CDF-1', status: 'ok', dimensions: [{ name: 'time', size: 3, unlimited: false }],
          variables: [{ name: 'time', dimensions: ['time'], type: 'double', units: 'hours since 2024-02-29 08:00:00 +08:00' }],
          time: { source: 'coordinate', variable: 'time', start: '2024-02-29T00:00:00.000Z', end: '2024-03-03T00:00:00.000Z' },
        })
        expect(JSON.stringify(result)).not.toContain('private')
        const first = Buffer.alloc(1)
        await handle.read(first, 0, 1, null)
        expect(first.toString()).toBe('C')
      } finally { await handle.close() }
    } finally { await rm(folder, { recursive: true, force: true }) }
  })

  it('steps across padded records, reading the short time coordinate only, even with short reads', async () => {
    const h = header({
      version: 2, records: 3, dims: [['t', 0], ['x', 2]],
      vars: [
        { name: 't', dims: [0], kind: 3, size: 4, attrs: [units, attr('axis', 'T'), attr('calendar', 'standard'),
          numberAttr('scale_factor', 0.5), numberAttr('add_offset', -1)] },
        { name: '气温', dims: [0, 1], kind: 5, size: 8, attrs: [attr('units', 'K')] },
      ],
    })
    const bytes = joinBytes(h, ...[0, 12, 4].map(n => joinBytes(shorts(n), Buffer.alloc(10))))
    const result = await inspect(bytes, bytes.length, (p, n) => p + n <= h.length ||
      p >= h.length && (p - h.length) % 12 + n <= 2)
    expect(result).toMatchObject({
      format: 'CDF-2', status: 'ok',
      dimensions: [{ name: 't', size: 3, unlimited: true }, { name: 'x', size: 2, unlimited: false }],
      time: { source: 'coordinate', calendar: 'standard', start: '2024-02-28T23:00:00.000Z', end: '2024-02-29T05:00:00.000Z' },
    })
    expect(result.variables[1]).toEqual({ name: '气温', type: 'float', units: 'K', dimensions: ['t', 'x'] })
  })

  it('handles the unpadded single short record exception and date-only origins', async () => {
    const h = header({ dims: [['time', 0]], records: 3,
      vars: [{ ...time, kind: 3, size: 4, attrs: [attr('units', 'days since 2024-02-28')] }] })
    expect((await inspect(joinBytes(h, shorts(2, 1, 0)))).time).toMatchObject({
      source: 'coordinate', start: '2024-02-28T00:00:00.000Z', end: '2024-03-01T00:00:00.000Z',
    })
  })

  it('respects case-sensitive UDUNITS symbols and keeps climatology out of ordinary time ranges', async () => {
    for (const attrs of [
      ...['Ms', 'MS', 'S', 'H'].map(symbol => [attr('units', symbol + ' since 2000-01-01')]),
      [units, attr('climatology', 'climate_periods')],
    ]) {
      const h = header({ ...axis, vars: [{ ...time, attrs }] })
      expect(await inspect(joinBytes(h, series))).toMatchObject({
        status: 'partial', time: { source: 'unknown', reason: 'unsupported' },
      })
    }
    const h = header({ ...axis, vars: [{ ...time, attrs: [attr('units', 'ms since 2000-01-01')] }] })
    expect((await inspect(joinBytes(h, series))).time.end).toBe('2000-01-01T00:00:00.048Z')
  })

  it('normalizes unpadded CF origins and offsets without accepting invalid dates or rounding sub-ms data', async () => {
    const read = async (origin: string, end = 1.001) => {
      const h = header({ ...axis, vars: [{ ...time, attrs: [attr('units', 'seconds since ' + origin)] }] })
      return (await inspect(joinBytes(h, real(0), real(1), real(end)))).time
    }
    for (const origin of ['2020-1-1', '2020-1-1 0:0:0', '2019-12-31 18:0:0 -6',
      '2020-1-1 5:30:0 +5:30', '2020-01-01 05:30:00 +0530', '2020-01-01T05:30:00 530']) {
      expect(await read(origin)).toMatchObject({
        source: 'coordinate', start: '2020-01-01T00:00:00.000Z', end: '2020-01-01T00:00:01.001Z',
      })
    }
    for (const origin of ['2019-2-29', '2020-1-1 0:0:0 -0', '2020-1-1 0:0:0 +1460', '2020-1-1 0:0:0 +5:65']) {
      expect((await read(origin, 2)).source).toBe('unknown')
    }
    expect((await read('2020-01-01', 1.00001)).source).toBe('unknown')
  })

  it('applies the implicit valid range in packed storage, with the netCDF byte exception', async () => {
    const shortAttr = (name: string, n: number) => joinBytes(label(name), word(3), word(1), pad(shorts(n)))
    const read = async (first: number, extra: Buffer[]) => {
      const h = header({ ...axis, vars: [{ ...time, kind: 3, size: 8,
        attrs: [units, numberAttr('add_offset', 1000), ...extra] }] })
      return (await inspect(joinBytes(h, pad(shorts(first, 1, 2))))).time
    }
    const sentinel = shortAttr('_FillValue', -999)
    expect((await read(-1000, [sentinel])).source).toBe('unknown')
    expect((await read(-998, [sentinel])).source).toBe('coordinate')
    expect((await read(-1000, [sentinel, shortAttr('valid_min', -1001)])).source).toBe('coordinate')
    expect((await read(-32768, [])).source).toBe('unknown')
    expect((await read(11, [shortAttr('_FillValue', 10)])).source).toBe('unknown')
    expect((await read(-1, [shortAttr('_FillValue', 0)])).source).toBe('unknown')
    const h = header({ ...axis, vars: [{ ...time, kind: 1, size: 4 }] })
    expect((await inspect(joinBytes(h, Buffer.from([-127, 0, 1, 0])))).time.source).toBe('coordinate')
  })

  it('keeps two raw floating-point steps between an implicit range and the fill code', async () => {
    const floatFill = joinBytes(label('_FillValue'), word(5), word(1), single(2 ** 24))
    const h = header({ ...axis, vars: [{ ...time, kind: 5, size: 12,
      attrs: [attr('units', 'ms since 2000-01-01'), floatFill] }] })
    for (const n of [1, 2]) {
      const bytes = joinBytes(h, single(0), single(1), single(2 ** 24 - n))
      expect((await inspect(bytes)).time.source).toBe(n === 1 ? 'unknown' : 'coordinate')
    }
    const negative = header({ ...axis, vars: [{ ...time, attrs: [units, numberAttr('_FillValue', -2),
      numberAttr('scale_factor', 2 ** 52), numberAttr('add_offset', 2 ** 53)] }] })
    for (const n of [1, 2]) {
      const values = [n, 3, 4].map(i => real(-2 + i * 2 ** -52))
      expect((await inspect(joinBytes(negative, ...values))).time.source).toBe(n === 1 ? 'unknown' : 'coordinate')
    }
  })

  it('distinguishes a global declaration from a measured axis and rejects reversed dates', async () => {
    const globals = (attrs: Buffer[]) => header({ dims: [], vars: [], globals: attrs })
    expect((await inspect(globals(declaration))).time).toMatchObject({ source: 'declared' })
    expect((await inspect(globals([declaration[0]!, attr('time_coverage_end', '1999-12-31')]))).time.source).toBe('unknown')
    expect((await inspect(joinBytes(header({ ...axis, globals: declaration }), series))).time.source).toBe('coordinate')
    expect((await inspect(globals([]))).time).toEqual({ source: 'unknown', reason: 'absent' })
  })

  it('does not treat missing, invalid, ambiguous or unsupported times as a verified range', async () => {
    for (const [extra, data, reason] of [
      [[attr('calendar', '360_day')], series, 'unsupported'],
      [[attr('_Unsigned', 'true')], series, 'unsupported'],
      [[numberAttr('_FillValue', 24)], series, 'incomplete'],
      [[numberAttr('missing_value', 0)], series, 'incomplete'],
      [[numberAttr('valid_max', 46)], series, 'incomplete'],
      [[], joinBytes(real(0), real(9.969209968386869e36), real(48)), 'incomplete'],
      [[], joinBytes(real(0), real(NaN), real(48)), 'incomplete'],
    ] as const) {
      const h = header({ ...axis, vars: [{ ...time, attrs: [units, ...extra] }] })
      expect(await inspect(joinBytes(h, data))).toMatchObject({ status: 'partial', time: { source: 'unknown', reason } })
    }
    for (const origin of ['2023-02-29', '2024-01-01 25:00', '2024-01-01 +25:30', '2024-01-01T05:00-00:00']) {
      const h = header({ ...axis, vars: [{ ...time, attrs: [attr('units', 'hours since ' + origin)] }] })
      expect((await inspect(joinBytes(h, series))).time.source).toBe('unknown')
    }
    const both = header({ dims: [['time', 3], ['other', 3]], vars: [time, { ...time, name: 'other', dims: [1] }] })
    expect((await inspect(joinBytes(both, series, series))).time).toMatchObject({ source: 'unknown', reason: 'ambiguous' })
  })

  it('skips arbitrary metadata and never surfaces file paths from attributes', async () => {
    const h = header({
      ...axis, globals: [attr('history', 'secret D:\\private\\team'), attr('time_coverage_start', '/tmp/private')],
      vars: [{ ...time, attrs: [attr('units', '/tmp/private'), attr('calendar', 'D:\\private'), attr('notes', 'secret')] }],
    })
    const result = await inspect(joinBytes(h, series))
    expect(JSON.stringify(result)).not.toMatch(/private|secret/)
    expect(result.time.source).toBe('unknown')
  })

  it('stops at shape, topology, offset and file boundaries', async () => {
    const base = header(axis)
    for (const malformed of [
      base.subarray(0, 12), joinBytes(base, series.subarray(0, 23)),
      header({ dims: [['t', 0], ['x', 0]], vars: [] }),
      header({ dims: [['x', 1], ['x', 2]], vars: [] }),
      header({ dims: [['../private', 2]], vars: [] }),
      joinBytes(header({ ...axis, vars: [{ ...time, dims: [1] }] }), series),
      joinBytes(header({ ...axis, vars: [{ ...time, size: 4 }] }), series),
      joinBytes(header({ ...axis, vars: [{ ...time, begin: 8 }] }), series),
      joinBytes(header({ ...axis, vars: [{ ...time, attrs: [units, units] }] }), series),
      joinBytes(header({ ...axis, vars: [time, time] }), series, series),
      joinBytes(header({ ...axis, vars: [{ ...time, begin: 512 }, { ...time, name: 'y', begin: 516 }] }), Buffer.alloc(600)),
    ]) expect(await inspect(malformed)).toMatchObject({ status: 'invalid', dimensions: [], variables: [] })
    expect((await inspect(joinBytes(base.subarray(0, 12), word(129)))).status).toBe('limit')
    expect((await inspect(header({ dims: [['big'.repeat(50), 1]], vars: [] }))).status).toBe('limit')
    const n = 16_385
    const many = header({ dims: [['time', n]], vars: [{ ...time, size: n * 8 }] })
    expect(await inspect(many, many.length + n * 8)).toMatchObject({
      status: 'partial', time: { source: 'unknown', reason: 'limit' },
    })
  })

  it('preserves 64-bit offsets and never reads the intervening field or gap', async () => {
    const begin = 2 ** 32 + 4096
    const h = header({ ...axis, version: 2, vars: [
      { name: 'wind', dims: [0], kind: 5, size: 12, attrs: [attr('units', 'm/s')] },
      { ...time, begin },
    ] })
    const file = {
      async read(buffer: Buffer, offset: number, length: number, p: number) {
        const bytes = p < h.length ? h : series
        const start = p < h.length ? p : p - begin
        if (start < 0 || start + length > bytes.length) throw Error('Not a header or coordinate read')
        return { bytesRead: bytes.copy(buffer, offset, start, start + length), buffer }
      },
    } as unknown as FileHandle
    const result = await inspectResearchDatasetHeader(file, begin + series.length)
    expect(result.variables[0]?.units).toBe('m/s')
    expect(result.time).toMatchObject({ source: 'coordinate', end: '2024-03-02T00:00:00.000Z' })
  })

  it('never treats an unhandled calendar override or a forecast reference as an observed time axis', async () => {
    for (const attrs of [
      [units, attr('standard_name', 'forecast_reference_time')],
      [units, numberAttr('month_lengths', 30)],
      [units, attr('calendar', 'unknown_calendar')],
      [units, attr('scale_factor', 'not numeric')],
      [units, attr('standard_name', 'invalid'.repeat(16))],
      [attr('units', 'years since 2024-01-01')],
    ]) {
      const h = header({ ...axis, vars: [{ ...time, attrs }] })
      expect((await inspect(joinBytes(h, series))).time.source).toBe('unknown')
    }
  })

  it('does not emit relative file paths in place of unit expressions', async () => {
    for (const external of ['../../private.nc', 'folder/private.csv', 'home/private/file', 'secret '.repeat(24)]) {
      const h = header({ ...axis, vars: [{ ...time, attrs: [attr('units', external)] }] })
      expect((await inspect(joinBytes(h, series))).variables[0]).not.toHaveProperty('units')
    }
  })

  it('does not guess the length of a stream or sample outside a bounded record budget', async () => {
    const fields: Fixture = {
      dims: [['time', 0]], records: 1025, vars: [
        { ...time, size: 8 }, { name: 'field', dims: [0], kind: 4, size: 4 },
      ],
    }
    const h = header(fields)
    expect(await inspect(h, h.length + 12 * 1025)).toMatchObject({
      status: 'partial', time: { source: 'unknown', reason: 'limit' },
    })
    expect((await inspect(header({ ...fields, records: 0xffffffff }))).status).toBe('unsupported')
    const fallback = header({ ...fields, globals: declaration })
    expect((await inspect(fallback, fallback.length + 12 * 1025)).time).toMatchObject({
      source: 'declared', reason: 'limit',
    })
  })

  it('recognizes container signatures without treating them as readable classic files', async () => {
    for (const [format, magic] of [
      ['CDF-5', 'CDF\x05'], ['HDF5', '\x89HDF\r\n\x1a\n'], ['HDF4', '\x0e\x03\x13\x01'],
      ['GRIB', 'GRIB'], ['unknown', 'binary header'],
    ]) expect(await inspect(Buffer.from(magic!, 'latin1'))).toMatchObject({
      format, status: 'unsupported', dimensions: [], variables: [], time: { source: 'unknown' },
    })
  })
})
