import { z } from 'zod/v4'
import { readMetadata, retryDelay } from './enrichment.js'

export type Transport = (url: string, init: RequestInit) => Promise<Response>
export type ZoteroAccess = {
  project: string
  library: string
  collection: string
  token: string
  transport?: Transport
}

// Only these errors may reach the CLI. Never print an upstream response,
// request headers, malformed local data, or an arbitrary transport exception.
export class ZoteroError extends Error {}

export function requireZotero(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new ZoteroError(reason)
}

export const objectKey = z.string().regex(/^[A-Z0-9]{8}$/u)
export const revision = z.int().nonnegative()
const grants = z.object({ library: z.boolean().optional(), write: z.boolean().optional() })
const permissions = z.object({
  userID: z.int().positive(),
  access: z.object({ user: grants.optional(), groups: z.record(z.string(), grants).optional() }),
})

function count(headers: Headers, name: string) {
  const value = headers.get(name)
  return value && /^\d+$/u.test(value) ? revision.parse(Number(value)) : undefined
}

export async function openZotero(access: ZoteroAccess, write: boolean) {
  const { library, collection, token } = access
  requireZotero(/^(users|groups)\/[1-9]\d{0,14}$/u.test(library) && objectKey.safeParse(collection).success &&
    /^[a-f0-9]{64}$/u.test(access.project), 'invalid-scope')
  requireZotero(/^[!-~]{8,256}$/u.test(token), 'missing-or-invalid-key')
  const deadline = AbortSignal.timeout(120_000)
  let backoff = 0
  async function request(path: string, change?: { method: 'PATCH' | 'POST'; version: number; body: unknown }) {
    requireZotero(!change || write, 'write-not-authorized')
    requireZotero(!deadline.aborted, 'timeout')
    requireZotero(Date.now() >= backoff, 'rate-limited')
    const headers: Record<string, string> = { 'Zotero-API-Version': '3', 'Zotero-API-Key': token, Accept: 'application/json' }
    if (change) {
      headers['Content-Type'] = 'application/json'
      headers['If-Unmodified-Since-Version'] = String(revision.parse(change.version))
    }
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(20_000)])
    const body = change && JSON.stringify(change.body)
    requireZotero(!body?.includes(token), 'credential-in-data')
    let response: Response
    try {
      response = await (access.transport ?? fetch)('https://api.zotero.org/' + path, {
        method: change?.method ?? 'GET', headers, signal, redirect: 'error', credentials: 'omit', body,
      })
    } catch {
      throw new ZoteroError(signal.aborted ? 'timeout' : 'transport-failed')
    }
    const { status } = response
    const wait = response.headers.get('Backoff') ?? response.headers.get('Retry-After')
    if (wait) backoff = Date.now() + retryDelay(wait, Date.now())
    if (status !== (change?.method === 'PATCH' ? 204 : 200) || response.redirected) {
      await response.body?.cancel().catch(() => {})
      if (status === 412) throw new ZoteroError('version-conflict')
      if (status === 403 || status === 401) throw new ZoteroError('access-denied')
      if (status === 429 || status === 503) throw new ZoteroError('rate-limited')
      throw new ZoteroError('unexpected-http-' + status)
    }
    const raw = status === 204 ? '' : await readMetadata(response, () => true, signal)
    requireZotero(path === 'keys/current' || !raw.includes(token), 'credential-in-data')
    return {
      data: (raw ? JSON.parse(raw) : null) as unknown,
      version: count(response.headers, 'Last-Modified-Version'),
      total: count(response.headers, 'Total-Results'),
    }
  }

  const identity = permissions.parse((await request('keys/current')).data)
  const [kind, id] = library.split('/')
  const rights = kind === 'users'
    ? String(identity.userID) === id && identity.access.user
    : identity.access.groups?.[id!] ?? identity.access.groups?.all
  requireZotero(rights && rights.library && (!write || rights.write), 'access-denied')
  const target = z.object({ key: z.literal(collection), version: revision })
    .parse((await request(library + '/collections/' + collection)).data)
  return {
    owner: identity.userID, collectionVersion: target.version,
    read: (path: string) => request(library + '/' + path),
    create: (version: number, body: unknown[]) => request(library + '/items', { method: 'POST', version, body }),
    update: (key: string, version: number, body: unknown) =>
      request(library + '/items/' + objectKey.parse(key), { method: 'PATCH', version, body }),
  }
}

export type ZoteroClient = Awaited<ReturnType<typeof openZotero>>
