import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  deletePluginSecrets,
  getPluginSecretFilePath,
  getPluginSecretsDir,
  hasPluginSecretFile,
  readPluginSecrets,
  writePluginSecrets,
} from './pluginSecretStore.js'

describe('pluginSecretStore (per-plugin AES-256-GCM vault)', () => {
  let root: string
  let prevHome: string | undefined
  let prevConfigDir: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'plugin-secret-store-'))
    prevHome = process.env.HOME
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.HOME = root
    process.env.CLAUDE_CONFIG_DIR = root
  })

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(root, { recursive: true, force: true })
  })

  test('encrypts per-plugin secrets at rest with 0700 dir and 0600 file permissions', () => {
    const pluginId = 'intranet-jira@cloudspire-custom'
    expect(readPluginSecrets(pluginId)).toBeNull()
    expect(hasPluginSecretFile(pluginId)).toBe(false)

    writePluginSecrets(pluginId, {
      apiToken: 'super-secret-token-12345',
      clientSecret: 'another-secret-value',
    })

    expect(hasPluginSecretFile(pluginId)).toBe(true)
    const filePath = getPluginSecretFilePath(pluginId)
    const rawOnDisk = readFileSync(filePath, 'utf8')
    expect(rawOnDisk).not.toContain('super-secret-token-12345')
    expect(rawOnDisk).not.toContain('another-secret-value')
    expect(rawOnDisk).toContain('"alg": "aes-256-gcm"')

    if (process.platform !== 'win32') {
      expect(statSync(getPluginSecretsDir()).mode & 0o777).toBe(0o700)
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
      expect(statSync(join(getPluginSecretsDir(), '.vault.key')).mode & 0o777).toBe(0o600)
    }

    expect(readPluginSecrets(pluginId)).toEqual({
      apiToken: 'super-secret-token-12345',
      clientSecret: 'another-secret-value',
    })
  })

  test('authenticates existing v1 envelopes under their original identity, never a different plugin', () => {
    const pluginId = 'legacy@team'
    writePluginSecrets(pluginId, {})
    const key = Buffer.from(readFileSync(join(getPluginSecretsDir(), '.vault.key'), 'utf8'), 'hex')
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(`cc-haha:plugin-secret:v1:${pluginId}`))
    const payload = JSON.stringify({ pluginId, secrets: { token: 'fixture' } })
    const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()])
    const fixture = JSON.stringify({
      schemaVersion: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64'),
    })
    writeFileSync(getPluginSecretFilePath(pluginId), fixture)
    expect(readPluginSecrets(pluginId)).toEqual({ token: 'fixture' })
    writeFileSync(getPluginSecretFilePath('other@team'), fixture)
    expect(() => readPluginSecrets('other@team')).toThrow('authenticate')
    writePluginSecrets(pluginId, { token: 'new' })
    expect(readPluginSecrets(pluginId)).toEqual({ token: 'new' })
  })

  test('handles large multi-plugin secret payloads well beyond the 2KB keychain ceiling', () => {
    for (let i = 0; i < 15; i++) {
      const pluginId = `connector-${i}@cloudspire-custom`
      writePluginSecrets(pluginId, {
        tokenA: `tok-${i}-${'x'.repeat(512)}`,
        tokenB: `sec-${i}-${'y'.repeat(512)}`,
      })
    }

    for (let i = 0; i < 15; i++) {
      const pluginId = `connector-${i}@cloudspire-custom`
      const loaded = readPluginSecrets(pluginId)
      expect(loaded?.tokenA).toBe(`tok-${i}-${'x'.repeat(512)}`)
      expect(loaded?.tokenB).toBe(`sec-${i}-${'y'.repeat(512)}`)
    }
  })

  test('fails closed on ciphertext tampering or cross-plugin file swap (AAD binding)', () => {
    const pluginA = 'plugin-a@cloudspire-custom'
    const pluginB = 'plugin-b@cloudspire-custom'
    writePluginSecrets(pluginA, { apiKey: 'secret-a' })

    // Copy pluginA's encrypted file into pluginB's path: AAD mismatch must fail.
    const rawA = readFileSync(getPluginSecretFilePath(pluginA), 'utf8')
    writeFileSync(getPluginSecretFilePath(pluginB), rawA, { mode: 0o600 })
    expect(() => readPluginSecrets(pluginB)).toThrow('authenticate')

    // Tamper with ciphertext byte in pluginA
    const parsed = JSON.parse(rawA) as { ciphertext: string }
    const bytes = Buffer.from(parsed.ciphertext, 'base64')
    bytes[0] = bytes[0]! ^ 0xff
    parsed.ciphertext = bytes.toString('base64')
    writeFileSync(getPluginSecretFilePath(pluginA), JSON.stringify(parsed), { mode: 0o600 })
    expect(() => readPluginSecrets(pluginA)).toThrow('authenticate')
  })

  test('deletes only the targeted plugin secret file', () => {
    writePluginSecrets('alpha@cloudspire-custom', { key: 'a' })
    writePluginSecrets('beta@cloudspire-custom', { key: 'b' })
    deletePluginSecrets('alpha@cloudspire-custom')

    expect(readPluginSecrets('alpha@cloudspire-custom')).toBeNull()
    expect(readPluginSecrets('beta@cloudspire-custom')).toEqual({ key: 'b' })
    // Deleting non-existent plugin is a safe no-op
    expect(() => deletePluginSecrets('missing@cloudspire-custom')).not.toThrow()
  })
})
