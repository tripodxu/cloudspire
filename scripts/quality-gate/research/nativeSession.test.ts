import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTestSandbox } from '../../pr/test-environment'
import { currentResearchRequest } from '../../../src/shared/researchRequest'
import { loadPublicTrial, matchesNativeSmoke, nativeSshEnvironment, saveTrial, sshCommand } from './nativeSession'

const item = (text: string) => ({
  body: Buffer.from(text).toString('base64'), sha256: createHash('sha256').update(text).digest('hex'),
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cs-native-'))
  const path = join(dir, 'manifest.json')
  const program = 'print(1)'
  writeFileSync(join(dir, 'analysis.py'), program)
  writeFileSync(join(dir, 'other.csv'), 'not selected')
  const spec = { question: 'Check this result.', files: { 'analysis.py': item(program).sha256 },
    data: { 'folder/survey.nc': '0'.repeat(64) }, maxTurns: 12, seconds: 60, outputTokens: 12000 }
  const write = (extra = {}) => writeFileSync(path, JSON.stringify({ ...spec, ...extra }))
  write()
  return { dir, spec, path, write, cleanup: () => removeTestSandbox(dir, 'native-test') }
}

test('only approved inputs enter the standard one-box request and modified programs fail closed', () => {
  const f = fixture()
  try {
    const trial = loadPublicTrial(f.path)
    expect(currentResearchRequest(trial.prompt)).toBe(true)
    expect(trial.prompt).toContain('/data/folder/survey.nc')
    expect(JSON.stringify(trial)).not.toContain('other.csv')
    expect(trial.files['analysis.py']).toEqual(item('print(1)'))
    for (const invalid of [
      { data: { '../escaped.nc': 'a'.repeat(64) } }, { files: {} }, { files: { ...f.spec.files, 'job.py': 'x' } },
      { seconds: 901 }, { maxTurns: 24 }, { question: '' },
    ]) {
      f.write(invalid)
      expect(() => loadPublicTrial(f.path)).toThrow()
    }
    f.write()
    writeFileSync(join(f.dir, 'analysis.py'), 'print(2)')
    expect(() => loadPublicTrial(f.path)).toThrow()
  } finally { f.cleanup() }
})

test('Windows OpenSSH retains ProgramData in its local process without inheriting provider or project settings', () => {
  for (const key of ['ProgramData', 'PROGRAMDATA']) {
    const os = { Path: 'bin', SystemRoot: 'root', [key]: 'system-data', USERPROFILE: 'profile' }
    const env = nativeSshEnvironment({
      ...os, ANTHROPIC_API_KEY: 'provider', OPENAI_API_KEY: 'other', HTTPS_PROXY: 'unrelated',
      CLAUDE_CONFIG_DIR: 'project', SSH_ASKPASS: 'helper', PROGRAMDATA_OVERRIDE: 'unrelated',
    })
    expect(env).toEqual(os)
  }
})

test('only literal remote labels can select a pinned revision and resource-limited worker', () => {
  const r = { host: 'worker', machine: 'worker-1', workspace: 'cs-trial', marker: '0'.repeat(32), revision: 'f'.repeat(40) }
  for (const bad of [{ host: '-o' }, { machine: 'h; echo' }, { workspace: '../home' }, { marker: '' }, { revision: 'main' }]) {
    expect(() => sshCommand({ ...r, ...bad })).toThrow()
  }
  const cmd = sshCommand(r)
  expect(cmd).toContain('ForwardAgent=no')
  expect(cmd).toContain('ClearAllForwardings=yes')
  expect(cmd.at(-1)).toContain('flock -n active.lock')
  expect(cmd.at(-1)).toContain('MemoryMax=1800M')
  expect(cmd.at(-1)).toContain(r.revision)
  expect(cmd.at(-1)).toContain('git -C check diff --quiet HEAD -- src stubs ')
})

test('only new matching outputs with recorded runs are saved', () => {
  const f = fixture()
  try {
    const frame = { type: 'done' as const, summary: { filesCreated: 1, successfulRuns: 1 },
      files: { '复核.md': item('result') }, runs: [item('measured')], answer: 'answer' }
    for (const bad of [
      { files: { '../escape.md': item('result') } }, { files: { 'con.md': item('reserved') } },
      { files: {} }, { runs: [] }, { runs: [{ ...item('measured'), sha256: 'f'.repeat(64) }] },
    ]) {
      expect(() => saveTrial(f.dir, { ...frame, ...bad })).toThrow()
      expect(existsSync(join(f.dir, 'answer.md'))).toBe(false)
    }
    saveTrial(f.dir, frame)
    expect(readFileSync(join(f.dir, 'files/复核.md'), 'utf8')).toBe('result')
    expect(readFileSync(join(f.dir, 'stdout-1.txt'), 'utf8')).toBe('measured')
    expect(() => saveTrial(f.dir, frame)).toThrow()
  } finally { f.cleanup() }
})

test('offline smoke needs one linked native execution and a verified delivery in six turns', () => {
  const evidence = {
    successfulRuns: 1, programReadComplete: true, programRead: true,
    filesCreated: 1, filesReadBack: 1, failed: 0, pending: 0,
  }
  expect(matchesNativeSmoke(evidence, 6)).toBe(true)
  expect(matchesNativeSmoke(evidence, 5)).toBe(false)
  expect(matchesNativeSmoke(evidence, 7)).toBe(false)
  expect(matchesNativeSmoke(undefined, 6)).toBe(false)
  for (const incomplete of [
    { programReadComplete: false }, { programRead: false }, { successfulRuns: 0 }, { successfulRuns: 2 },
    { failed: 1 }, { pending: 1 }, { filesCreated: 0 }, { filesReadBack: 0 },
  ]) expect(matchesNativeSmoke({ ...evidence, ...incomplete }, 6)).toBe(false)
})
