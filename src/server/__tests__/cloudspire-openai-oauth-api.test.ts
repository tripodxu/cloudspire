/**
 * Integration tests for /api/cloudspire-openai-oauth/* endpoints.
 */

import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { createServer } from 'net'
import { handleCloudspireOpenAIOAuthApi, handleCloudspireOpenAIOAuthCallback } from '../api/cloudspire-openai-oauth.js'
import { cloudspireOpenAIOAuthService } from '../services/cloudspireOpenAIOAuthService.js'
import { startServer, stopServerRuntimeForShutdown } from '../index.js'
import { ProviderService } from '../services/providerService.js'
import { OpenAITokenHttpError, refreshOpenAITokens } from '../../services/openaiAuth/client.js'

let tmpDir: string
let originalConfigDir: string | undefined

async function setup() {
  tmpDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'cloudspire-openai-oauth-api-test-'),
  )
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpDir
}

async function teardown() {
  cloudspireOpenAIOAuthService.setRefreshFn(refreshOpenAITokens)
  cloudspireOpenAIOAuthService.dispose()
  cloudspireOpenAIOAuthService.resetCallbackPortForTests()
  if (originalConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  }
  await fs.rm(tmpDir, { recursive: true, force: true })
}

function buildReq(
  method: string,
  pathname: string,
  body?: unknown,
): { req: Request; url: URL; segments: string[] } {
  const url = new URL(`http://localhost:3456${pathname}`)
  const req = new Request(url.toString(), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const segments = url.pathname.split('/').filter(Boolean)
  return { req, url, segments }
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate test port')))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

describe('POST /api/cloudspire-openai-oauth/start', () => {
  beforeEach(setup)
  afterEach(teardown)

  test('returns authorize URL with PKCE challenge', async () => {
    const callbackPort = await getFreePort()
    cloudspireOpenAIOAuthService.setCallbackPortForTests(callbackPort)

    const { req, url, segments } = buildReq(
      'POST',
      '/api/cloudspire-openai-oauth/start',
      { serverPort: 54321 },
    )
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { authorizeUrl: string; state: string }
    expect(data.authorizeUrl).toContain('code_challenge_method=S256')
    expect(data.authorizeUrl).toContain(
      'codex_cli_simplified_flow=true',
    )
    expect(data.authorizeUrl).toContain(
      encodeURIComponent(`http://localhost:${callbackPort}/auth/callback`),
    )
    expect(data.authorizeUrl).not.toContain(
      encodeURIComponent('http://localhost:54321/auth/callback'),
    )
    expect(data.authorizeUrl).not.toContain('originator=')
    expect(data.state).toMatch(/^[a-f0-9]{64}$/)
  })

  test('400 if serverPort missing', async () => {
    const { req, url, segments } = buildReq(
      'POST',
      '/api/cloudspire-openai-oauth/start',
      {},
    )
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; message?: string }
    expect(body.error).toBe('BAD_REQUEST')
  })
})

describe('GET /api/cloudspire-openai-oauth', () => {
  beforeEach(setup)
  afterEach(teardown)

  test('returns loggedIn=false when no token file', async () => {
    const { req, url, segments } = buildReq('GET', '/api/cloudspire-openai-oauth')
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { loggedIn: boolean }
    expect(data.loggedIn).toBe(false)
  })

  test('returns loggedIn=true + metadata when token saved', async () => {
    await cloudspireOpenAIOAuthService.saveTokens({
      accessToken: 'openai-access-token-xxx',
      refreshToken: 'openai-refresh-token-xxx',
      expiresAt: Date.now() + 3600_000,
      email: 'test@example.com',
      accountId: 'acct_123',
    })

    const { req, url, segments } = buildReq('GET', '/api/cloudspire-openai-oauth')
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      loggedIn: boolean
      expiresAt: number | null
      email: string | null
      accountId: string | null
    }
    expect(data.loggedIn).toBe(true)
    expect(data.email).toBe('test@example.com')
    expect(data.accountId).toBe('acct_123')
    // Never leak token values
    expect(JSON.stringify(data)).not.toContain('openai-access-token')
    expect(JSON.stringify(data)).not.toContain('openai-refresh-token')
  })

  test('returns loggedIn=false when the refresh grant is explicitly revoked', async () => {
    await cloudspireOpenAIOAuthService.saveTokens({
      accessToken: 'expired-token',
      refreshToken: 'revoked-refresh-token',
      expiresAt: Date.now() - 1_000,
      email: 'test@example.com',
      accountId: 'acct_123',
    })
    cloudspireOpenAIOAuthService.setRefreshFn(async () => {
      throw new OpenAITokenHttpError('refresh', 400, 'revoked-refresh-token', 'invalid_grant')
    })

    const { req, url, segments } = buildReq('GET', '/api/cloudspire-openai-oauth')
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ loggedIn: false })
    expect((await cloudspireOpenAIOAuthService.loadTokens())?.refreshToken).toBe('revoked-refresh-token')
  })

  for (const failure of [
    new TypeError('network failed; secret-access secret-refresh'),
    new OpenAITokenHttpError('refresh', 503, 'secret-access secret-refresh', 'invalid_grant'),
    new OpenAITokenHttpError('refresh', 429, 'secret-access secret-refresh'),
    new Error('proxy unavailable 401: secret-access secret-refresh'),
  ]) test(`keeps transient refresh failure distinct from signed out: ${failure.name} ${failure instanceof OpenAITokenHttpError ? failure.status : 'transport'}`, async () => {
    const saved = { accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 1, email: null, accountId: null }
    await cloudspireOpenAIOAuthService.saveTokens(saved)
    cloudspireOpenAIOAuthService.setRefreshFn(async () => { throw failure })
    const { req, url, segments } = buildReq('GET', '/api/cloudspire-openai-oauth')
    const response = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(response.status).toBe(503)
    const result = await response.json()
    expect(result.error).toBe('OAUTH_REFRESH_UNAVAILABLE')
    expect(result.loggedIn).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('secret-')
    expect(await cloudspireOpenAIOAuthService.loadTokens()).toEqual(saved)
    cloudspireOpenAIOAuthService.setRefreshFn(async () => ({ access_token: 'fresh', expires_in: 3600 }))
    const retry = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(retry.status).toBe(200)
    expect((await retry.json()).loggedIn).toBe(true)
  })
})

describe('DELETE /api/cloudspire-openai-oauth', () => {
  beforeEach(setup)
  afterEach(teardown)

  test('clears token file', async () => {
    await cloudspireOpenAIOAuthService.saveTokens({
      accessToken: 'a',
      refreshToken: null,
      expiresAt: null,
      email: null,
      accountId: null,
    })

    const { req, url, segments } = buildReq('DELETE', '/api/cloudspire-openai-oauth')
    const res = await handleCloudspireOpenAIOAuthApi(req, url, segments)
    expect(res.status).toBe(200)
    expect(await cloudspireOpenAIOAuthService.loadTokens()).toBeNull()
  })
})

describe('GET /auth/callback', () => {
  beforeEach(setup)
  afterEach(teardown)

  test.each([200, 400])('compatibility callback releases the login port after token response %i', async (status) => {
    const callbackPort = await getFreePort()
    cloudspireOpenAIOAuthService.setCallbackPortForTests(callbackPort)
    const session = await cloudspireOpenAIOAuthService.startSession({ serverPort: 3456 })
    const closeListener = spyOn(session.authCodeListener!, 'close')
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json(
      status === 200 ? { access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } : { error: 'invalid_grant' },
      { status },
    )) as typeof fetch
    try {
      const url = new URL('http://localhost:3456/callback/openai')
      url.searchParams.set('state', session.state)
      url.searchParams.set('code', 'test-code')
      const result = await handleCloudspireOpenAIOAuthCallback(url)
      expect(await result.text()).toContain(status === 200 ? 'OpenAI Login Successful' : 'OpenAI Login Failed')
      expect(closeListener).toHaveBeenCalledTimes(1)
      const next = await cloudspireOpenAIOAuthService.startSession({ serverPort: 3456 })
      expect(next.redirectUri).toBe(session.redirectUri)
    } finally {
      globalThis.fetch = originalFetch
      closeListener.mockRestore()
      session.authCodeListener?.close()
    }
  })

  test('routes the OpenAI Codex redirect path to the desktop callback page', async () => {
    const originalServerPort = ProviderService.getServerPort()
    const server = startServer(0, '127.0.0.1')
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/auth/callback`)
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain('OpenAI Login Failed')
      expect(html).toContain('Missing code or state parameter')
    } finally {
      await server.stop(true)
      await stopServerRuntimeForShutdown({ waitForCli: false })
      ProviderService.setServerPort(originalServerPort)
    }
  })
})
