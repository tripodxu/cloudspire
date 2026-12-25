// Set by the main process before preload runs. This can only require a bridge,
// never grant access to one. Web previews and remote H5 pages do not opt in.
const HOST_MARKER = 'cloudspireDesktopHost'

export function desktopRendererTarget(entry: string, query?: Record<string, string>) {
  const params = { ...query, [HOST_MARKER]: '1' }
  if (!/^https?:\/\//.test(entry)) return { kind: 'file' as const, query: params }
  const url = new URL(entry)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return { kind: 'url' as const, url: url.toString() }
}

export function expectsDesktopHost(location: Pick<Location, 'hostname' | 'protocol' | 'search'>): boolean {
  const local = location.protocol === 'file:' || (
    location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  )
  return local && new URLSearchParams(location.search).get(HOST_MARKER) === '1'
}
