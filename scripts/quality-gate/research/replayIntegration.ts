#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { en } from '../../../desktop/src/i18n/locales/en.js'
import { zh } from '../../../desktop/src/i18n/locales/zh.js'
import { formatRecord } from '../../../desktop/src/pages/research/brainstorm/record.js'
import { report, view } from '../../../desktop/src/pages/research/brainstorm/report.fixture.js'
import { evaluateLocalTrial } from '../../../src/server/services/research/brainstorm/localTrial.js'
import { createEvidenceRef } from '../../../src/services/research/evidence.js'
import { localTrialResultSchema, type LocalTrial } from '../../../src/shared/researchLocalTrial.js'
import { createSandboxedTestEnvironment } from '../../pr/test-environment.js'
import { removeSandboxDirectorySync } from '../sandbox.js'
import { pairedMarkdown, pairedSample, rainMarkdown, rainSample } from './desktopTrial.js'

// Three paired observations across leap day plus one outside the window.
// The errors [3, 2, 1] and [1, 1, 1] also exercise non-integral RMSE.
const pairs = '\ufeff' + [
  'issue_time\tvalid_time\tunit\tobs\tbaseline\tcandidate',
  '2024-02-29T00:00Z\t2024-02-29T06:00Z\tK\t273\t293\t263',
  '2024-02-29T06:00Z\t2024-02-29T12:00Z\tK\t271\t268\t272',
  '2024-02-29T12:00Z\t2024-02-29T18:00Z\tK\t273\t275\t272',
  '2024-02-29T18:00Z\t2024-03-01T08:00+08:00\tK\t283\t284\t284',
].join('\r\n')

// The large error arrives first. All 47 small errors must survive until the final square root.
const extreme = [
  'issue_time,valid_time,unit,obs,baseline,candidate',
  ...Array.from({ length: 48 }, (_, i) => {
    const time = new Date(Date.UTC(2023, 11, 31, i)).toISOString().slice(0, 16) + 'Z'
    return [time, time, 'degC', ...(i === 0 ? [-100000, 100000, -100000] : [0, -0.002, 0])].join(',')
  }),
].join('\n')

function replay(python: string) {
  const home = mkdtempSync(join(tmpdir(), 'cs-replay-'))
  try {
    const env = createSandboxedTestEnvironment(home)
    const sample = join(home, 'sample.txt')
    const record = join(home, 'local-trial.md')
    const plan = join(home, 'local-trial-plan.json')
    const checker = join(import.meta.dir, 'replay_local_trial.py')
    function run(args: string[], expected: 'verified' | 'calculated' | 'rejected') {
      const result = Bun.spawnSync({
        cmd: [python, '-I', '-B', checker, ...args], cwd: home, env,
        stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 2500,
      })
      // Require the entire output to match, including on rejection.
      const accepted = expected !== 'rejected'
      assert.equal(result.exitCode, accepted ? 0 : 1)
      assert.equal(result.stdout.toString().replaceAll('\r\n', '\n'), accepted ? expected + '\n' : '')
      assert.equal(result.stderr.toString().replaceAll('\r\n', '\n'), accepted ? '' : 'rejected\n')
    }
    function check(text: string, markdown: string, accepted: boolean) {
      writeFileSync(sample, text)
      writeFileSync(record, markdown)
      run([sample, record], accepted ? 'verified' : 'rejected')
    }
    let verified = 0
    function exercise(spec: LocalTrial, text: string, expected: 'met' | 'not-met' = 'met') {
      const localTrial = evaluateLocalTrial(spec, text)
      assert.equal(localTrial.status, expected)
      const unit = { kind: 'artifact' as const, scopeId: 's', sourceId: 'a', revision: 'r', unitId: 'u', text }
      const ref = createEvidenceRef(unit, 0, text.length)
      const evidence = [{ ref, title: 'private-fixture', upstream: 'private-fixture', quote: text }]
      const locale = expected === 'not-met' ? zh : en
      const original = formatRecord({ ...view, report: { ...report, evidence, localTrial } }, key => locale[key])
      assert(!original.includes('private-fixture') && !original.includes(text.split('\n')[0]!.trim()))
      if (localTrial.rain) assert.equal(original, rainMarkdown)
      if (text === pairedSample) assert.equal(original, pairedMarkdown)
      check(text, original, true)
      // Start again from just the plan and the source file, as on a Linux
      // host without a desktop client. Compare independent decimal arithmetic
      // with the actual TypeScript calculation before accepting the report.
      writeFileSync(plan, JSON.stringify(spec, null, 2) + '\n')
      const calculated = join(home, 'result-' + verified + '.md')
      run(['--calculate', plan, sample, calculated], 'calculated')
      const markdown = readFileSync(calculated, 'utf8')
      const block = markdown.split('```json\n')[1]!.split('\n```')[0]!
      const actual = localTrialResultSchema.parse(JSON.parse(block))
      for (const key of ['baselineRmse', 'candidateRmse'] as const) {
        if (!actual.paired || !localTrial.paired) break
        const value = localTrial.paired[key]
        assert(Math.abs(value - actual.paired[key]) <= value * 2e-15)
        actual.paired[key] = value
      }
      assert.deepEqual(actual, localTrial)
      assert(!markdown.includes('sample.txt') && !markdown.includes(text.split('\n')[0]!.trim()))
      // A final newline leaves the measurements unchanged but changes the digest.
      check(text + '\n', original, false)
      // Alter the exported bytes. A plausible score can pass structural checks,
      // so the independent replayer must actually recompute it from the sample.
      const payload = original.split('```json\n')[1]!.split('\n```')[0]!
      const changed = JSON.parse(payload)
      if (changed.rain) changed.rain.totalMm += 0.001
      else changed.paired.baselineRmse += 0.001
      localTrialResultSchema.parse(changed)
      check(text, original.replace(payload, JSON.stringify(changed, null, 2)), false)
      verified++
    }
    exercise({ version: 1, method: 'rain-24h', endTime: '2024-07-02T00:00Z', threshold: 30 }, rainSample)
    exercise({ version: 1, method: 'paired-mae', endTime: '2024-03-01T08:00+08:00', threshold: 1,
      unit: 'K', stepHours: 6, count: 3 }, pairs)
    exercise({ version: 1, method: 'paired-mae', endTime: '2024-07-02T00:00Z', threshold: 1,
      unit: 'K', stepHours: 6, count: 4 }, pairedSample, 'not-met')
    exercise({ version: 1, method: 'paired-mae', endTime: '2024-01-01T23:00Z', threshold: 4166.668,
      unit: 'degC', stepHours: 1, count: 48 }, extreme)
    return verified
  } finally {
    removeSandboxDirectorySync(home)
    assert(!existsSync(home))
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length !== 1 || args[0] !== '--smoke') {
    console.log('Run replayIntegration.ts --smoke with Python 3.9+ for the offline local-trial check.')
    if (args.length && (args.length !== 1 || args[0] !== '--help')) process.exitCode = 2
  } else {
    try {
      const python = Bun.which(process.platform === 'win32' ? 'python' : 'python3')
      assert(python)
      const count = replay(python)
      console.log(`Verified ${count} originals and ${count} standalone calculations. Rejected ${count} changed inputs and ${count} changed scores.`)
    } catch {
      // Assertions and subprocess errors can contain paths, samples or the exported record.
      console.error('Offline local-trial replay failed. Check Python 3.9+ and the trial export contract.')
      process.exitCode = 1
    }
  }
}
