#!/usr/bin/env bun

import { join } from 'node:path'
import { executeDeterministicDesktopSmoke } from './deterministic'
import { executeReplayDesktopSmoke } from './replay'

const rootDir = process.cwd()
const artifactDir = process.argv.includes('--artifact-dir')
  ? String(process.argv[process.argv.indexOf('--artifact-dir') + 1])
  : join(rootDir, 'artifacts', 'desktop-ui-smoke')

const researchModes = ['--research-context-only', '--research-context-switch-only', '--research-question-only']
  .filter(mode => process.argv.includes(mode))
if (researchModes.length > 1) throw new Error('Choose a single research smoke mode')
if (researchModes.length === 1) {
  const { runContextBrowserSmoke } = await import('./research-context')
  await runContextBrowserSmoke(rootDir, artifactDir)
  process.exit(0)
}

console.log('[desktop-ui-smoke] real desktop UI against the mock SDK CLI, then the real CLI against recorded traffic — no provider, no credentials, no network')

const results = [
  await executeDeterministicDesktopSmoke(
    rootDir,
    artifactDir,
    'desktop-ui-smoke',
    'Deterministic desktop UI smoke',
  ),
  await executeReplayDesktopSmoke(rootDir, join(artifactDir, 'replay')),
]

let failed = false
for (const result of results) {
  if (result.status === 'skipped') {
    console.log(`[desktop-ui-smoke] SKIPPED ${result.id}: ${result.skipReason}`)
    continue
  }
  console.log(`[desktop-ui-smoke] ${result.status.toUpperCase()} ${result.id} (${result.durationMs}ms) artifacts=${result.artifactDir}`)
  if (result.error) console.error(`[desktop-ui-smoke] ${result.error}`)
  failed ||= result.status !== 'passed'
}
process.exit(failed ? 1 : 0)
