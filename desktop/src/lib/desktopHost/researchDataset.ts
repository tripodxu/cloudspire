export const datasetExtension = String.raw`\.(?:nc[34]?|netcdf|hdf[45]?|h[45]|he5|grib[12]?|grb[12]?)`
const datasetName = new RegExp(String.raw`[^\\/\s]${datasetExtension}$`, 'iu')
export const hasDatasetName = (value: string) => datasetName.test(value)

// The host returns a bounded inventory only. No file path, binary data,
// arbitrary global attributes or sampled field values cross the IPC boundary.
export type ResearchDatasetMetadata = {
  format: 'CDF-1' | 'CDF-2' | 'CDF-5' | 'HDF5' | 'HDF4' | 'GRIB' | 'unknown'
  status: 'ok' | 'partial' | 'unsupported' | 'invalid' | 'limit'
  dimensions: { name: string; size: number; unlimited: boolean }[]
  variables: {
    name: string
    type: 'byte' | 'char' | 'short' | 'int' | 'float' | 'double'
    dimensions: string[]
    units?: string
    calendar?: string
  }[]
  time: {
    // Coordinate extrema cover the entire selected axis. A declared range
    // comes only from the file's global attributes and is not verified.
    source: 'coordinate' | 'declared' | 'unknown'
    start?: string
    end?: string
    variable?: string
    units?: string
    calendar?: string
    reason?: 'absent' | 'ambiguous' | 'unsupported' | 'incomplete' | 'limit'
  }
}
