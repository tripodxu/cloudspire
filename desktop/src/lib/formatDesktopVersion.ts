// Product labels are display-only. The host and updater compare three numeric fields.
export function formatDesktopVersion(version: string): string {
  if (version === '1.0.1') return '1.01'
  if (version === '1.0.3') return '1.021'
  if (version === '1.0.4') return '1.03'
  if (version === '1.0.5') return '1.04'
  if (version === '1.0.6') return '1.05'
  return version
}
