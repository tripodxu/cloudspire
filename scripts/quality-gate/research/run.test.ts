import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeSandboxDirectory } from '../sandbox.js'
import { execute, jobs } from './run.js'
import { RESEARCH_BASE } from './baseline.js'

test('empty, partial or invalid commands cannot start a long lane', () => {
  for (const args of [[], ['--list'], ['--full'], ['--smoke', 'verify'], ['--full', 'constructor'],
    ['--smoke', 'all'], ['--smoke', 'server', 'retry']]) expect(jobs(args)).toEqual([])
  expect(jobs(['--smoke', 'server'])[0]?.command).toContain('--smoke')
  expect(jobs(['--smoke', 'appearance'])).toEqual([])
  expect(jobs(['--smoke', 'impact'])[0]?.env?.PR_BASE_REF).toBe(RESEARCH_BASE)
  expect(jobs(['--full', 'verify'])[0]?.env?.PR_BASE_REF).toBe(RESEARCH_BASE)
  expect(jobs(['--full', 'appearance'])[0]?.command.slice(-3)).toEqual(['--full', '--only', 'appearance'])
  expect(jobs(['--smoke', 'server-tool'])[0]?.command.slice(-2)).toEqual(['--smoke', 'tool'])
  expect(jobs(['--full', 'baseline']).every(job => job.command.includes('--full'))).toBeTrue()
  expect(jobs(['--full', 'papers']).map(job => job.env?.CLOUDSPIRE_PAPER_LIBRARY_MIB)).toEqual(['0', '1', '4', undefined])
  expect(jobs(['--full', 'papers']).at(-1)?.id).toBe('papers-exchange')
  expect(jobs(['--full', 'github']).map(j => j.id)).toEqual(['replay', 'github-edges'])
  expect(jobs(['--full', 'github']).every(j => j.record)).toBeTrue()
  expect(jobs(['exec', '--desktop', 'node', 'unit.mjs'])[0]?.desktop).toBeTrue()
  expect(() => jobs(['exec', '--desktop', 'cmd'])).toThrow()
})

test('the workflow is opt-in, uses isolated browser runs and keeps plan and memory evidence separate', () => {
  expect(jobs(['--smoke', 'workflow'])).toEqual([])
  const workflow = jobs(['--full', 'workflow'])
  expect(workflow.every(job => job.browser && !job.command.includes('--allow-live'))).toBeTrue()
  expect(workflow.map(job => job.id)).toEqual(['assistant', 'question', 'memory', 'library', 'tree'])
  const cli = workflow.filter(job => job.command.some(arg => arg.endsWith('/deterministic-cli.ts')))
  expect(cli.map(job => job.command.at(-1))).toEqual(['--research-question-only', '--research-context-only'])
  expect(cli.every(job => job.command.includes('--artifact-dir'))).toBeTrue()
  expect(new Set(cli.map(job => job.command.at(-2))).size).toBe(2)
  expect(jobs(['--full', 'github']).flatMap(job => job.command)).toContain('./src/server/services/research/github/history.test.ts')
})

test('the Linux research soak has a separate opt-in gate and short wiring check', () => {
  expect(jobs(['--full', 'soak']).map(job => job.command.slice(-2))).toEqual([
    ['scripts/quality-gate/research/soak.ts', '--full'],
  ])
  expect(jobs(['--smoke', 'soak'])[0]?.command.at(-1)).toBe('--smoke')
  expect(jobs(['--full', 'soak', '--smoke'])).toEqual([])
  for (const lane of ['mock', 'verify', 'agent-repeat']) {
    expect(jobs(['--full', lane]).some(job => job.id === 'soak')).toBeFalse()
  }
})

test.skipIf(process.platform !== 'linux')('nested browser probes fit Linux socket paths and leave no temporary profiles', async () => {
  const output = await mkdtemp(join(tmpdir(), 'long-research-checkout-and-outer-test-environment-'))
  const previous = process.env.TMPDIR
  try {
    process.env.TMPDIR = output
    for (const lane of ['ui', 'appearance', 'insights']) {
      const [probe] = jobs(['--full', lane])
      const result = await execute({
        ...probe!, record: true,
        command: [process.execPath, '--no-env-file', '-e', 'console.log(require("node:os").tmpdir())'],
      }, output)
      expect(result.code).toBe(0)
      const dir = (await readFile(join(output, lane + '.stdout.log'), 'utf8')).trim()
      const nested = lane === 'insights' ? 'cs-insights-XXXXXX/probe' : 'cloudspire-qa-research-ui-XXXXXX'
      expect(dir).toStartWith('/')
      expect(Buffer.byteLength(join(dir, nested, 'tmp/org.chromium.Chromium.XXXXXX/SingletonSocket'))).toBeLessThan(108)
      expect(existsSync(dir)).toBeFalse()
    }
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    await removeSandboxDirectory(output)
  }
})

test('agent checks are individually selectable and repetition is explicitly opt-in', () => {
  const names = ['agent-evidence', 'agent-recall', 'agent-tools', 'agent-trials', 'agent-execution']
  expect(jobs(['--smoke', 'agent-repeat'])).toEqual([])
  const repeat = jobs(['--full', 'agent-repeat'])
  expect(repeat.map(job => job.id)).toEqual(names)
  for (const name of names) {
    const [short] = jobs(['--smoke', name])
    expect(short!.command).toContain('test')
    expect(short!.command.join(' ')).not.toMatch(/--rerun|--full|verify|--live/)
    const long = repeat.find(job => job.id === name)!
    expect(long.command.filter(arg => !arg.startsWith('--rerun-each='))).toEqual(short!.command)
    expect(long.command).toContain('--rerun-each=10')
    expect(long.record).toBeTrue()
    expect(short!.command.filter(arg => arg.endsWith('.test.ts')).every(arg => arg.startsWith('./src/'))).toBeTrue()
  }
})

test('the Python replay is only invoked by its explicit short check', () => {
  const [short] = jobs(['--smoke', 'agent-replay'])
  expect(short?.command.at(-2)).toEndWith('/replayIntegration.ts')
  expect(short?.command.at(-1)).toBe('--smoke')
  expect(jobs(['--full', 'agent-replay'])).toEqual([])
  for (const name of ['agent-repeat', 'verify', 'brainstorm']) {
    expect(jobs(['--full', name]).some(job => job.command.join(' ').includes('replayIntegration'))).toBeFalse()
  }
})

test('profile groups keep measurements and diagnostics even on failure', async () => {
  const output = await mkdtemp(join(tmpdir(), 'research-logs-'))
  try {
    const result = await execute({
      id: 'fixture', record: true,
      command: [process.execPath, '--no-env-file', '-e',
        "console.log(process.env.npm_config_offline); console.error('sample missing'); process.exitCode = 5"],
    }, output)
    expect(result.code).toBe(5)
    expect((await readFile(join(output, 'fixture.stdout.log'), 'utf8')).trim()).toBe('true')
    expect((await readFile(join(output, 'fixture.stderr.log'), 'utf8')).trim()).toBe('sample missing')
  } finally {
    await removeSandboxDirectory(output)
  }
})
