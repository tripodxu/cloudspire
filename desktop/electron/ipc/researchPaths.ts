// Shared by the sandboxed preload and main process. Only the host can verify
// that a syntactically valid path belongs to the current OS and a regular file.
const deviceName = /^(?:aux|con|prn|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i

export function isResearchDirectoryPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 32_768 || /[\u0000-\u001f\u007f]/.test(value)) return false
  const windows = /^[a-z]:[\\/]/i.test(value)
  if (!windows && (!value.startsWith('/') || /^(?:\/\/|\/(?:dev|proc|sys|net)(?:\/|$))/.test(value) || value.includes('\\'))) return false
  const path = value.slice(windows ? 3 : 1).replace(/[\\/]$/, '')
  return path.split(/[\\/]/).every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !part.includes(':') &&
    (!windows || (!deviceName.test(part) && !/[<>\"|?*]|[. ]$/.test(part))),
  )
}

export function isResearchFilePath(value: unknown): value is string {
  return isResearchDirectoryPath(value) && /[^\\/]\.(?:pdf|csv|tsv)$/i.test(value)
}

export function isResearchTablePath(value: unknown): value is string {
  return isResearchFilePath(value) && /\.[ct]sv$/i.test(value)
}

// Dataset headers have their own bounded reader. Never admit these paths
// to the PDF/table channel that transfers the entire file.
export function isResearchDatasetPath(value: unknown): value is string {
  return isResearchDirectoryPath(value) &&
    /[^\\/]\.(?:nc[34]?|netcdf|hdf[45]?|h[45]|he5|grib[12]?|grb[12]?)$/i.test(value)
}
