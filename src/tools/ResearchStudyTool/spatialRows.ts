import { missing, observationNumber } from './columns.js'
import type { MeasurementSpec } from './measurements.js'
import { seriesDimension } from './seriesDimension.js'
import { TimeCoverageError } from './timeAxis.js'

type Space = MeasurementSpec['left']['space']
type Layout = 'join' | 'table'
const name = (key: string) => key.toLowerCase().replace(/[ _-]/g, '')
const latitude = (key: string) => /^(?:lat|latitude|纬度|緯度)$/u.test(name(key))
const longitude = (key: string) => /^(?:lon|longitude|经度|經度)$/u.test(name(key))
const cell = (key: string) => /^(?:(?:grid)?cell|grid)(?:id|index|no)?$/u.test(name(key))
const partition = (key: string) => /^(?:(?:region|tile)(?:id|code|index|no)?|(?:区[域块]|分区|區[域塊]|分區)(?:编号|編號)?)$/u.test(name(key))

export function spatialColumn(key: string) {
  return seriesDimension(key) || latitude(key) || longitude(key) || cell(key)
}

function identity(keys: string[], space: Space, layout: Layout) {
  if (space?.support === 'station') {
    const station = keys.find(key => seriesDimension(key) === 'site' && !/name|名/iu.test(key))
    if (station) return [station]
  }
  if (space?.support === 'grid') {
    const id = keys.find(cell)
    // A paired table may explicitly number cells within a region or tile.
    // The coordinate check below remains global, including across tiles.
    if (id) return layout === 'table' ? [...keys.filter(partition), id] : [id]
    const lat = keys.find(latitude), lon = keys.find(longitude)
    if (lat && lon) return [lat, lon]
    // An already paired grid can use local keys such as region, i, j.
    // Varying a level or ensemble member never adds horizontal area.
    if (layout === 'table') {
      const horizontal = keys.filter(key => !seriesDimension(key) && !/^(?:height|depth|高度|深度)$/u.test(name(key)))
      if (horizontal.length) return horizontal
    }
  }
  throw new TimeCoverageError('Use a common station ID or grid cell key. A station name alone cannot align observations.')
}

// Validate all rows before the quality/missing mask, so a duplicate cannot
// silently increase either the scored area or the coverage denominator.
export function spatialRows(fields: string[], keys: string[], space: Space, layout: Layout) {
  const selected = keys.map(key => fields.indexOf(key))
  const primary = identity(keys, space, layout).map(key => fields.indexOf(key))
  const lat = fields.findIndex(latitude), lon = fields.findIndex(longitude)
  const seen = new Set<string>(), locations = new Set<string>()
  return (parts: string[]) => {
    const labels = selected.map(i => parts[i]!.trim())
    const id = JSON.stringify(primary.map(i => parts[i]!.trim()))
    if (labels.some(missing) || seen.has(id)) {
      throw new TimeCoverageError('Missing or duplicate station or cell in a forecast comparison.')
    }
    seen.add(id)
    if (lat >= 0 && lon >= 0) {
      const y = observationNumber(parts[lat]!), x = observationNumber(parts[lon]!)
      const west = space?.longitude === '0..360' ? 0 : -180
      const east = space?.longitude === '-180..180' ? 180 : 360
      if (y === null || x === null || Math.abs(y) > 90 || x < west || x > east) {
        throw new TimeCoverageError('Check the latitude and longitude ranges of the selected rows.')
      }
      // Only normalize coordinates for duplicate detection. Return the
      // original source labels for exact cross-file matching.
      if (space?.support === 'grid') {
        const location = JSON.stringify([y, x < 0 ? x + 360 : x === 360 ? 0 : x])
        if (locations.has(location)) throw new TimeCoverageError('Duplicate coordinates on this grid. Check the longitude seam.')
        locations.add(location)
      }
    }
    return labels
  }
}
