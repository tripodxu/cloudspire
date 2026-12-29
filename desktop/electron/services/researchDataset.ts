import type { FileHandle } from 'node:fs/promises'
import type { ResearchDatasetMetadata } from '../../src/lib/desktopHost/researchDataset'

type Inventory = ResearchDatasetMetadata
type Dimension = Inventory['dimensions'][number]
type Variable = Inventory['variables'][number]
type Kind = Variable['type']
type Coverage = Inventory['time']
type Attributes = Map<string, { kind: Kind; value?: string | number[] }>
type Field = {
  meta: Variable
  attrs: Attributes
  record: boolean
  begin: number
  bytes: number
}

// Unidata, Appendix B. Classic and 64-bit offset have the same external
// representation except for the width of each variable's begin field.
// https://docs.unidata.ucar.edu/netcdf-c/current/file_format_specifications.html
const kinds: Kind[] = ['byte', 'char', 'short', 'int', 'float', 'double']
const widths = { byte: 1, char: 1, short: 2, int: 4, float: 4, double: 8 }
const fill = { byte: -127, char: 0, short: -32767, int: -2147483647, float: 9.969209968386869e36, double: 9.969209968386869e36 }
const padded = (size: number) => Math.ceil(size / 4) * 4
const customCalendar = ['month_lengths', 'leap_year', 'leap_month']
const selected = new Set([
  ...customCalendar,
  'units', 'calendar', 'axis', 'standard_name', 'climatology', 'time_coverage_start', 'time_coverage_end',
  '_FillValue', 'missing_value', 'valid_min', 'valid_max', 'valid_range', 'scale_factor', 'add_offset', '_Unsigned',
])

class FormatError extends Error {
  constructor(readonly status: 'limit' | 'invalid' | 'unsupported') { super(status) }
}
function limit(n: number, max: number) {
  if (!Number.isSafeInteger(n) || n > max) throw new FormatError('limit')
  return n
}
function check(condition: boolean) {
  if (!condition) throw new FormatError('invalid')
}
function numeric(b: Buffer, kind: Kind, offset = 0) {
  switch (kind) {
    case 'byte': return b.readInt8(offset)
    case 'short': return b.readInt16BE(offset)
    case 'int': return b.readInt32BE(offset)
    case 'float': return b.readFloatBE(offset)
    case 'double': return b.readDoubleBE(offset)
    case 'char': return NaN
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function decode(bytes: Buffer) {
  try { return decoder.decode(bytes) } catch { return '' }
}

function visibleUnits(value: string) {
  if (/^[a-z]+ since [\dTZ:+. -]+(?: UTC| GMT)?$/i.test(value)) return true
  // Permit compact ratios (e.g. m/s or W/m^2) but not slash-separated paths.
  const tokens = value.split(' ')
  return tokens.length <= 6 && tokens.every(token =>
    /^[\p{L}\d%°_µ+*^-]{1,24}$/u.test(token) ||
    /^[\p{L}\d%°µ]{1,3}(?:\/[\p{L}µ]{1,3}(?:\^?-?\d{1,2})?){1,2}$/u.test(token))
}

// Bound both the size of the header and the number of asynchronous reads.
// No speculative read-ahead: even a tiny file may contain a separate field.
class Header {
  position = 8
  private reads = 0
  private attributes = 0
  constructor(private handle: FileHandle, readonly size: number) {}

  async read(position: number, length: number) {
    check(Number.isSafeInteger(position) && position >= 0 && length <= this.size - position)
    const buffer = Buffer.alloc(length)
    let done = 0
    while (done < length) {
      limit(++this.reads, 8192)
      const { bytesRead } = await this.handle.read(buffer, done, length - done, position + done)
      check(bytesRead > 0 && bytesRead <= length - done)
      done += bytesRead
    }
    return buffer
  }

  private advance(n: number) {
    const before = this.position
    this.position = limit(before + n, 256 * 1024)
    check(this.position <= this.size)
    return before
  }

  take(n: number) {
    return this.read(this.advance(n), n)
  }

  async word() {
    return (await this.take(4)).readUInt32BE()
  }

  async list(tag: number, max: number) {
    const type = await this.word()
    const count = await this.word()
    check(type === tag || (type === 0 && count === 0))
    return limit(count, max)
  }

  private async name() {
    const size = limit(await this.word(), 128)
    const bytes = await this.take(padded(size))
    const name = decode(bytes.subarray(0, size))
    check(bytes.subarray(size).every(value => value === 0) && name.normalize('NFC') === name &&
      /^[a-zA-Z0-9_\u0080-\u{10ffff}]/u.test(name) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\]|\s$/u.test(name))
    return name
  }

  private async kind() {
    const kind = kinds[(await this.word()) - 1]
    if (!kind) throw new FormatError('invalid')
    return kind
  }

  async attrs() {
    const count = await this.list(12, 256)
    this.attributes = limit(this.attributes + count, 1024)
    const seen = new Set<string>()
    const result: Attributes = new Map()
    for (let i = 0; i < count; i++) {
      const name = await this.name()
      check(!seen.has(name))
      seen.add(name)
      const kind = await this.kind()
      const n = await this.word()
      const bytes = n * widths[kind]
      const offset = this.advance(padded(bytes))
      if (!selected.has(name)) continue
      // Preserve presence even for unsupported attributes. A malformed
      // scale, calendar or fill code must never silently assume a default.
      result.set(name, { kind })
      if (kind === 'char' && n <= 96) {
        const text = decode(await this.read(offset, bytes)).replace(/\0+$/, '').trim()
        result.set(name, { kind, value: text })
      } else if (kind !== 'char' && n > 0 && n <= 16) {
        const b = await this.read(offset, bytes)
        result.set(name, { kind, value: Array.from({ length: n }, (_, j) => numeric(b, kind, j * widths[kind])) })
      }
    }
    return result
  }

  async dimensions(records: number) {
    const dimensions: Dimension[] = []
    const count = await this.list(10, 128)
    for (let i = 0; i < count; i++) {
      const name = await this.name()
      const n = await this.word()
      check(!dimensions.some(d => d.name === name || (!n && d.unlimited)))
      dimensions.push({ name, size: n || records, unlimited: !n })
    }
    check(!records || dimensions.some(d => d.unlimited))
    return dimensions
  }

  async fields(dimensions: Dimension[], wide: boolean) {
    const fields: Field[] = []
    const count = await this.list(11, 128)
    for (let i = 0; i < count; i++) {
      const name = await this.name()
      check(!fields.some(field => field.meta.name === name))
      const rank = limit(await this.word(), 16)
      const shape: Dimension[] = []
      for (let j = 0; j < rank; j++) {
        const d = dimensions[await this.word()]
        if (!d || (d.unlimited && j !== 0)) throw new FormatError('invalid')
        shape.push(d)
      }
      const attrs = await this.attrs()
      const type = await this.kind()
      const stored = await this.word()
      const begin = wide ? Number((await this.take(8)).readBigInt64BE()) : (await this.take(4)).readInt32BE()
      check(begin >= 0 && begin % 4 === 0)
      const bytes = shape.reduce((size, d) => d.unlimited ? size : size * d.size, widths[type])
      limit(bytes, Number.MAX_SAFE_INTEGER - 3)
      check(stored === (padded(bytes) > 0xfffffffc ? 0xffffffff : padded(bytes)))
      const meta: Variable = { name, type, dimensions: shape.map(d => d.name) }
      const units = text(attrs, 'units')
      const calendar = text(attrs, 'calendar')
      if (visibleUnits(units)) meta.units = units
      if (/^[a-z0-9_-]{1,32}$/i.test(calendar)) meta.calendar = calendar
      fields.push({ meta, attrs, record: !!shape[0]?.unlimited, begin, bytes })
    }
    return fields
  }
}

function text(attrs: Attributes, key: string) {
  const value = attrs.get(key)?.value
  return typeof value === 'string' ? value : ''
}

function recordStride(header: Header, fields: Field[], records: number) {
  let end = header.position
  for (const field of fields.filter(f => !f.record)) {
    check(field.begin >= end && padded(field.bytes) <= header.size - field.begin)
    end = field.begin + padded(field.bytes)
  }
  const rows = fields.filter(f => f.record)
  if (!rows.length) return 0
  const start = rows[0]!.begin
  check(start >= end && start <= header.size)
  let stride = 0
  for (const field of rows) {
    check(field.begin === start + stride)
    // One short, char or byte record variable has no inter-record padding.
    stride += rows.length === 1 ? field.bytes : padded(field.bytes)
  }
  check(Number.isSafeInteger(stride) && records * stride <= header.size - start)
  return stride
}

// CDM date origins default to UTC. Keep the conversion to a strict subset:
// elapsed SI units, millisecond precision and unambiguous Gregorian dates.
// https://docs.unidata.ucar.edu/netcdf-java/dev/userguide/cdm_calendar_date_time_ref.html
const cutover = Date.UTC(1582, 9, 15)
function timestamp(input: string, proleptic = false) {
  const match = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3})0*)?)?)?(?: ?(Z|UTC|GMT|[+-]\d\d:\d\d))?$/i.exec(input)
  if (!match || match[1]!.startsWith('0000')) return
  const zone = match[5] && /^[+-]/.test(match[5]) ? match[5] : 'Z'
  if (zone === '-00:00' || !/^(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(zone)) return
  const local = match[1] + 'T' + (match[2] ?? '00:00') + ':' + (match[3] ?? '00') + '.' + (match[4] ?? '').padEnd(3, '0')
  const ms = Date.parse(local + 'Z')
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== local + 'Z') return
  const value = Date.parse(local + zone)
  if (!Number.isFinite(value) || (!proleptic && Math.min(ms, value) < cutover)) return
  return value
}

// CF §4.4.1 permits unpadded components and offsets such as -6, 5:30,
// 530 and +0530. Keep this syntax local to units, not global ISO claims.
function coordinateOrigin(input: string, proleptic: boolean) {
  const parts = /^(\d{1,4})-(\d\d?)-(\d\d?)(?:(?: +|T)(\d\d?):(\d\d?)(?::(\d\d?)(\.\d+)?)?)?(.*)$/i.exec(input)
  if (!parts) return
  const two = (value = '0') => value.padStart(2, '0')
  const day = [parts[1]!.padStart(4, '0'), two(parts[2]), two(parts[3])].join('-')
  const time = [two(parts[4]), two(parts[5]), two(parts[6])].join(':') + (parts[7] ?? '')
  const suffix = parts[8]!
  let zone = suffix.trim()
  if (zone && !/^(?:Z|UTC|GMT)$/i.test(zone)) {
    if (!parts[4] || !/^[ +\-]/.test(suffix)) return
    const offset = /^([+-]?)(\d\d?)(?::(\d\d?)|(\d\d))?$/.exec(zone)
    if (!offset) return
    zone = (offset[1] || '+') + two(offset[2]) + ':' + two(offset[3] ?? offset[4])
  }
  return timestamp(day + 'T' + time + zone, proleptic)
}

function clock(units: string, calendar: string) {
  if (!/^(?:standard|gregorian|proleptic_gregorian)$/i.test(calendar)) return
  const parts = /^(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|d) since (.+)$/i.exec(units)
  if (!parts) return
  const proleptic = calendar.toLowerCase() === 'proleptic_gregorian'
  const origin = coordinateOrigin(parts[2]!, proleptic)
  if (origin === undefined) return
  const unit = parts[1]!.toLowerCase()
  // UDUNITS names can ignore case, but symbols cannot: Ms is not ms.
  if (parts[1] !== unit && !/^(milliseconds?|seconds?|minutes?|hours?|days?)$/.test(unit)) return
  const factor = unit === 'ms' || unit.startsWith('millisecond') ? 1 : unit[0] === 's' ? 1000
    : unit[0] === 'm' ? 60_000 : unit[0] === 'h' ? 3_600_000 : 86_400_000
  return (offset: number) => {
    // Accept a decimal such as 1.001 s only if the integer milliseconds
    // reproduce the exact input. Do not silently round sub-ms coordinates.
    const elapsed = Math.round(offset * factor)
    const ms = origin + elapsed
    if (!Number.isSafeInteger(elapsed) || elapsed / factor !== offset ||
        !Number.isSafeInteger(ms) || (!proleptic && ms < cutover)) return
    const year = new Date(ms).getUTCFullYear()
    if (year >= 1 && year <= 9999) return ms
  }
}

// With no explicit valid range, the NUG excludes the fill value and
// everything beyond it. For floating-point storage also exclude its direct
// neighbour on the valid side, in the original precision, before unpacking.
function fillEdge(kind: Kind, value: number) {
  if (kind !== 'float' && kind !== 'double') return value
  if (value === 0) return kind === 'float' ? 2 ** -149 : Number.MIN_VALUE
  const b = Buffer.alloc(widths[kind])
  if (kind === 'float') {
    b.writeFloatBE(Math.abs(value))
    b.writeUInt32BE(b.readUInt32BE() - 1)
    return Math.sign(value) * b.readFloatBE()
  }
  b.writeDoubleBE(Math.abs(value))
  b.writeBigUInt64BE(b.readBigUInt64BE() - 1n)
  return Math.sign(value) * b.readDoubleBE()
}

// Validate missing values and ranges before applying the packing transform.
// https://docs.unidata.ucar.edu/netcdf-c/current/attribute_conventions.html
function unpack({ attrs, meta }: Field) {
  if (meta.type === 'char' || (attrs.has('_Unsigned') && !/^false$/i.test(text(attrs, '_Unsigned')))) return
  const numbers = new Map<string, number[]>()
  for (const key of ['_FillValue', 'missing_value', 'valid_min', 'valid_max', 'valid_range', 'scale_factor', 'add_offset']) {
    const attr = attrs.get(key)
    if (!attr) continue
    const { value } = attr
    if (!Array.isArray(value) || (key !== 'missing_value' && value.length !== (key === 'valid_range' ? 2 : 1))) return
    if (key !== 'scale_factor' && key !== 'add_offset' && attr.kind !== meta.type) return
    if (key !== '_FillValue' && key !== 'missing_value' && !value.every(Number.isFinite)) return
    numbers.set(key, value)
  }
  const range = numbers.get('valid_range')
  if (range && (numbers.has('valid_min') || numbers.has('valid_max'))) return
  const low = range?.[0] ?? numbers.get('valid_min')?.[0] ?? -Infinity
  const high = range?.[1] ?? numbers.get('valid_max')?.[0] ?? Infinity
  const scale = numbers.get('scale_factor')?.[0] ?? 1
  const offset = numbers.get('add_offset')?.[0] ?? 0
  if (low > high || !scale) return
  const missing = numbers.get('missing_value')
  const sentinel = numbers.get('_FillValue')?.[0] ?? (meta.type === 'byte' ? undefined : fill[meta.type])
  let excluded = (raw: number) => raw === sentinel
  if (!range && !numbers.has('valid_min') && !numbers.has('valid_max') &&
      sentinel !== undefined && !Number.isNaN(sentinel)) {
    const edge = fillEdge(meta.type, sentinel)
    excluded = sentinel > 0 ? raw => raw >= edge : raw => raw <= edge
  }
  return (raw: number) => !Number.isFinite(raw) || excluded(raw) || missing?.includes(raw) ||
    raw < low || raw > high ? NaN : raw * scale + offset
}

function timeCandidate({ meta, attrs }: Field) {
  const standard = text(attrs, 'standard_name')
  if (attrs.has('standard_name') && standard !== 'time') return false
  if (attrs.has('axis') && text(attrs, 'axis') !== 'T') return false
  if (/^forecast_reference_time$/i.test(meta.name)) return false
  return standard === 'time' || text(attrs, 'axis') === 'T' || /^(?:time|valid_time)$/i.test(meta.name) ||
    (meta.dimensions[0] === meta.name && / since /i.test(meta.units ?? ''))
}

async function coverage(header: Header, dimensions: Dimension[], fields: Field[], stride: number, globals: Attributes): Promise<Coverage> {
  const start = text(globals, 'time_coverage_start')
  const end = text(globals, 'time_coverage_end')
  const a = timestamp(start), b = timestamp(end)
  function fallback(reason: NonNullable<Coverage['reason']>): Coverage {
    return a !== undefined && b !== undefined && a <= b
      ? { source: 'declared', start, end, reason }
      : { source: 'unknown', reason }
  }
  const candidates = fields.filter(timeCandidate)
  if (!candidates.length) return fallback('absent')
  if (candidates.length > 1) return fallback('ambiguous')
  const axis = candidates[0]!
  const { meta, attrs } = axis
  // A climatological coordinate is a representative instant, potentially
  // standing for disjoint intervals over many years (CF §7.4).
  if (attrs.has('climatology') || customCalendar.some(key => attrs.has(key) || globals.has(key))) return fallback('unsupported')
  const date = clock(meta.units ?? '', attrs.has('calendar') ? meta.calendar ?? '' : 'standard')
  const value = unpack(axis)
  if (!date || !value || meta.dimensions.length > 1) return fallback('unsupported')
  const count = dimensions.find(d => d.name === meta.dimensions[0])?.size ?? 1
  if (!count) return fallback('incomplete')
  const width = widths[meta.type]
  const step = axis.record ? stride : width
  const contiguous = step === width
  if (count > (contiguous ? 16_384 : 1024)) return fallback('limit')
  // These extrema describe only the bounded coordinate values. They do not
  // establish cell bounds, temporal continuity or valid data in other fields.
  const values = contiguous ? await header.read(axis.begin, count * width) : undefined
  let first = Infinity, last = -Infinity
  for (let i = 0; i < count; i++) {
    const bytes = values ?? await header.read(axis.begin + i * step, width)
    const ms = date(value(numeric(bytes, meta.type, contiguous ? i * width : 0)))
    if (ms === undefined) return fallback('incomplete')
    first = Math.min(first, ms)
    last = Math.max(last, ms)
  }
  return {
    source: 'coordinate', start: new Date(first).toISOString(), end: new Date(last).toISOString(),
    variable: meta.name, units: meta.units, ...(meta.calendar && { calendar: meta.calendar }),
  }
}

function signature(bytes: Buffer): Inventory['format'] {
  const tag = bytes.toString('latin1', 0, 4)
  if (tag === 'CDF\x01') return 'CDF-1'
  if (tag === 'CDF\x02') return 'CDF-2'
  if (tag === 'CDF\x05') return 'CDF-5'
  if (tag === 'GRIB') return 'GRIB'
  if (tag === '\x0e\x03\x13\x01') return 'HDF4'
  if (bytes.toString('latin1') === '\x89HDF\r\n\x1a\n') return 'HDF5'
  return 'unknown'
}

export async function inspectResearchDatasetHeader(handle: FileHandle, size: number): Promise<ResearchDatasetMetadata> {
  let format: Inventory['format'] = 'unknown'
  try {
    check(Number.isSafeInteger(size) && size > 0)
    const header = new Header(handle, size)
    const prefix = await header.read(0, Math.min(8, size))
    format = signature(prefix)
    if (format !== 'CDF-1' && format !== 'CDF-2') throw new FormatError('unsupported')
    check(size >= 8)
    const records = prefix.readUInt32BE(4)
    if (records === 0xffffffff) throw new FormatError('unsupported')
    const dimensions = await header.dimensions(records)
    const globals = await header.attrs()
    const fields = await header.fields(dimensions, format === 'CDF-2')
    const stride = recordStride(header, fields, records)
    const time = await coverage(header, dimensions, fields, stride, globals)
    return { format, status: time.source === 'coordinate' ? 'ok' : 'partial', dimensions, variables: fields.map(f => f.meta), time }
  } catch (error) {
    if (!(error instanceof FormatError)) throw error
    const reason = error.status === 'invalid' ? 'incomplete' : error.status
    return { format, status: error.status, dimensions: [], variables: [], time: { source: 'unknown', reason } }
  }
}
