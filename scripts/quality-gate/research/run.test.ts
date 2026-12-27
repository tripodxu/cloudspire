import { expect, test } from 'bun:test'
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
