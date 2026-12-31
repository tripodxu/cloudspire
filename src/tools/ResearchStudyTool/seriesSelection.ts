import { z } from 'zod/v4'
import { columnSpec, table } from './columns.js'
import { seriesDimension } from './seriesDimension.js'

export { seriesDimension }

const condition = z.strictObject({
  column: columnSpec.shape.reference,
  equals: z.string().min(1).max(128).refine(value => !!value.trim() && !/[\0\r\n"]/.test(value),
    'Use one nonempty literal cell value'),
})
export const seriesWhere = z.array(condition).min(1).max(8)
  .refine(items => new Set(items.map(item => item.column)).size === items.length,
    'Use each series.where column once')
  .describe('Intersect exact text matches before checking the clock. Preserve case, spaces and leading zeros. Select one site, member, level and initialization when present.')

type Selector = {
  time: string, value: string, combine?: { column: string }, quality?: { column: string },
  where?: readonly z.infer<typeof condition>[],
}

/** Selected records remain in source order. sourceRows[i] is the one-based
 * data row for records[i]. Omit the map for an unchanged set of rows. */
export function selectSeriesRows(text: string, spec: Selector) {
  if (text.length > 4_194_304) throw Error('Series exceeds the table size limit')
  if (text.includes('\0') || /\r(?!\n)/.test(text)) throw Error('Expected plain CSV or TSV with LF or CRLF line endings')
  const { where = [], quality, combine } = spec
  const reserved = [spec.time, spec.value, ...(combine ? [combine.column] : []), ...(quality ? [quality.column] : [])]
  const { fields, records, cells } = table(text, [...reserved, ...where.map(item => item.column)])
  const totalRows = records.length
  if (totalRows > 100_000) throw Error('Series exceeds the 100000 row limit')
  const filters = where.map(({ column, equals }) => ({ index: fields.indexOf(column), equals }))
  const dimensions: { index: number, kind: string, first?: string }[] = []
  for (const [index, field] of fields.entries()) {
    const kind = seriesDimension(field)
    if (kind && (!reserved.includes(field) || quality?.column === field)) dimensions.push({ index, kind })
  }

  const selected: string[] = filters.length ? [] : records
  const sourceRows: number[] = []
  if (filters.length || dimensions.length) {
    for (const [index, record] of records.entries()) {
      const values = cells(record)
      if (!filters.every(filter => values[filter.index] === filter.equals)) continue
      for (const dimension of dimensions) {
        const raw = values[dimension.index]!
        // Unfiltered legacy tables may have a wholly unpopulated station
        // column. They remain unlocated, never a selectable named site.
        const label = /^(?:NA|N\/A|null|NaN)?$/i.test(raw.trim()) ? '' : raw
        dimension.first ??= label
        if (label !== dimension.first || (!label && (filters.length || dimension.kind !== 'site'))) {
          throw Error('Mixed or missing ' + dimension.kind + ' labels. Use series.where with one exact non-missing label per dimension before comparing times.')
        }
      }
      if (filters.length) {
        selected.push(record)
        sourceRows.push(index + 1)
      }
    }
  }
  if (filters.length && !selected.length) throw Error('No rows matched series.where. Check the original column names and exact text.')
  return { fields, records: selected, cells, totalRows, sourceRows: selected.length < totalRows ? sourceRows : undefined }
}
