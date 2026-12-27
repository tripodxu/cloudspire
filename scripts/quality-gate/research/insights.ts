#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment.js'

const root = resolve(import.meta.dir, '../../..')
const usage = 'bun --no-env-file scripts/quality-gate/research/insights.ts --smoke | --full'
const args = process.argv.slice(2)
if (!args.length || args.length === 1 && args[0] === '--help') {
  console.log(usage)
  process.exit(0)
}
if (args.length !== 1 || !['--smoke', '--full'].includes(args[0]!)) throw Error(usage)
const full = args[0] === '--full'

async function destination() {
  const parent = join(root, 'artifacts')
  await mkdir(parent, { recursive: true })
  if (dirname(await realpath(parent)) !== await realpath(root)) throw Error('Invalid artifact root')
  const target = process.env.CLOUDSPIRE_RESEARCH_EVIDENCE
  if (!target) return mkdtemp(join(parent, 'insights-'))
  const path = relative(parent, resolve(target))
  if (!isAbsolute(target) || !path || isAbsolute(path) || path.startsWith('..')) {
    throw Error('Choose an absolute evidence directory under artifacts')
  }
  let directory = parent
  for (const part of path.split(/[\\/]/)) {
    directory = join(directory, part)
    await mkdir(directory, { recursive: true })
    if (await realpath(directory) !== directory) throw Error('Invalid evidence directory')
  }
  return directory
}

async function isolated(command: string[], home: string, desktop = false) {
  const env = createSandboxedTestEnvironment(home, {
    BUN_CONFIG_AUTO_INSTALL: 'disable', CLOUDSPIRE_TRACE_API_CALLS: '0', CLOUDSPIRE_LOCAL_INDEX: 'off',
    CLOUDSPIRE_LOCAL_ACCESS_TOKEN: crypto.randomUUID(), CLOUDSPIRE_SKIP_DOTENV: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1', NO_COLOR: '1',
    ...(process.env.AGENT_BROWSER_EXECUTABLE_PATH ? { AGENT_BROWSER_EXECUTABLE_PATH: process.env.AGENT_BROWSER_EXECUTABLE_PATH } : {}),
  })
  try {
    const result = Bun.spawn(command, {
      cwd: desktop ? join(root, 'desktop') : root, env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    })
    return await result.exited
  } catch {
    return -1
  }
}

assert.equal(resolve(process.cwd()), root, 'Run from the integration worktree')
const out = join(await destination(), 'insights.json')
if (existsSync(out)) throw Error('Choose a fresh evidence directory')
const base = await realpath(await mkdtemp(join(tmpdir(), 'cs-insights-')))
const report = {
  version: 1, mode: full ? 'full' : 'smoke', platform: process.platform, bun: Bun.version,
  result: 'failed', checks: {} as Record<string, string>, measurement: null as Record<string, unknown> | null,
}
try {
  const home = join(base, 'probe')
  const status = await isolated([process.execPath, '--no-env-file', join(import.meta.dir, 'insightsProbe.ts'), args[0]!], home)
  const file = join(home, 'measurement.json')
  if (existsSync(file)) report.measurement = JSON.parse(await readFile(file, 'utf8'))
  const outcome = (code: number) => code === 0 ? 'passed' : code === -1 ? 'blocked' : 'failed'
  report.checks.service = outcome(status)
  if (full) {
    // Reuse the existing hand-computed DST, retry, missing usage and compaction fixtures.
    const suites = [
      ['calendarAndReplay', './src/server/api/research/insights.test.ts'],
      ['contextControl', './src/server/api/research/contextInsights.test.ts'],
    ] as const
    for (const [name, path] of suites) {
      const code = await isolated([process.execPath, '--no-env-file', 'test', '--max-concurrency=1', '--timeout=60000', path], join(base, name))
      report.checks[name] = outcome(code)
    }
    const desktop = await isolated(['node', 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=1',
      'src/components/chat/insights/Management.test.tsx', 'src/components/chat/insights/ContextInsights.test.tsx',
    ], join(base, 'desktop'), true)
    report.checks.previewAndSessionSwitch = outcome(desktop)
  }
  if (full && report.measurement) {
    const screen = report.measurement.screen as { status?: string } | undefined
    report.checks.screen = screen?.status ?? 'failed'
  }
  const checks = Object.values(report.checks)
  if (!checks.includes('failed')) {
    if (checks.includes('blocked')) report.result = 'blocked'
    else if (report.measurement && checks.every(code => code === 'passed')) report.result = full ? 'passed' : 'smoke-passed'
  }
} finally {
  removeTestSandbox(base, 'insights')
  await writeFile(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log('Insights ' + report.result + ' — ' + relative(root, out))
  if (report.result === 'failed' || report.result === 'blocked') process.exitCode = 1
}
