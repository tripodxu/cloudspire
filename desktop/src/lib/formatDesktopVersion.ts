// Only the 1.01 release uses a short label. Keep SemVer in the host and updater.
export function formatDesktopVersion(version: string): string {
  return version === '1.0.1' ? '1.01' : version
}
