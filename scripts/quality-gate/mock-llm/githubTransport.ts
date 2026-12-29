// Preloaded only in this scenario's disposable server. All GitHub transport,
// including credential lookup and the clock, stays in the deterministic fixture.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { getManagedFilePath, getManagedSettingsDropInDir } from '../../../src/utils/settings/managedPath'
import { fixtureRuntime } from '../../../src/server/services/research/github/github.fixture'
import { hostRuntime } from '../../../src/server/services/research/github/transport'

// A temporary home alone does not isolate system-wide managed settings.
// Resolve the server's test policy path before boot, then restore the
// normal user mode for the server and both CLI children.
const home = process.env.CLAUDE_CONFIG_DIR
assert.ok(home && home.includes('cloudspire-qa-github-review-'))
const managed = join(home, 'managed')
mkdirSync(managed, { recursive: true })
const mode = process.env.USER_TYPE
const original = process.env.CLAUDE_CODE_MANAGED_SETTINGS_PATH
try {
  process.env.USER_TYPE = 'ant'
  process.env.CLAUDE_CODE_MANAGED_SETTINGS_PATH = managed
  assert.equal(getManagedFilePath(), managed)
  assert.equal(getManagedSettingsDropInDir(), join(managed, 'managed-settings.d'))
} finally {
  if (mode === undefined) delete process.env.USER_TYPE
  else process.env.USER_TYPE = mode
  if (original === undefined) delete process.env.CLAUDE_CODE_MANAGED_SETTINGS_PATH
  else process.env.CLAUDE_CODE_MANAGED_SETTINGS_PATH = original
}

Object.assign(hostRuntime, fixtureRuntime().runtime)
