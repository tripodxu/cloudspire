#!/usr/bin/env bun
// Manual, offline acceptance using the two published Zhengzhou demo tables.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../pr/test-environment'
import { createResearchFiles } from '../../../desktop/electron/services/researchFiles'
import { planResearch } from '../../../desktop/src/pages/research/assistant/intent'

const directory = resolve(import.meta.dir, '../../../artifacts/Zhengzhou-720')
const tables = [
  ['ERA5-24h.csv', '8b769443f0853f325776da5d79e03fee8184b94c86a5b43b2ebed7e5f6cc2919'],
  ['POWER-24h.csv', '68be8595a0652ed5a7c36b378b2ccb201b1e456e8806779b84afa2c69647ec5e'],
] as const
const threshold = 250
const endTime = '2021-07-20T12:00Z'
const question = '本机复算，按 ' + threshold + ' mm 比较，截至 ' + endTime
const usage = 'Use --local to verify both published hourly CSVs in artifacts/Zhengzhou-720. No network or model access.'

class CheckFailed extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new CheckFailed(message)
}

// Independently sum the two-decimal public tables in hundredths of a mm.
// Digests pin inputs, never a result or a conclusion about either product.
function reference(text: string) {
  const [header, ...rows] = text.trimEnd().split(/\r?\n/)
  check(header === 'end_time,amount_mm' && rows.length === 24, 'Expected 24 hourly amounts')
  let hundredths = 0
  for (const [index, row] of rows.entries()) {
    const [stamp, amount, ...rest] = row.split(',')
    const time = Date.parse(endTime) - (23 - index) * 3_600_000
    check(stamp && Date.parse(stamp) === time && amount && /^\d+\.\d{2}$/.test(amount) && !rest.length,
      'Unexpected hourly interval or amount')
    hundredths += Number(amount.replace('.', ''))
  }
  return { totalMm: hundredths / 100, status: hundredths >= threshold * 100 ? 'met' : 'not-met' }
}

async function run() {
  const started = Date.now()
  const home = mkdtempSync(join(tmpdir(), 'cloudspire-assistant-samples-'))
  const workDir = join(home, 'project')
  const transport = globalThis.fetch
  const control = new AbortController()
  const { signal } = control
  let fetchAttempts = 0
  let phase = 'isolation'
  try {
    const env = createSandboxedTestEnvironment(home, {
      CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1', DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    })
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    globalThis.fetch = Object.assign(async () => {
      fetchAttempts++
      throw new CheckFailed('Unexpected network request')
    }, transport) as typeof fetch
    mkdirSync(workDir)
    const { getClaudeConfigHomeDir } = await import('../../../src/utils/envUtils')
    check(getClaudeConfigHomeDir() === join(home, '.claude'), 'Expected an isolated configuration')

    phase = 'composer routing'
    const paths = tables.map(([name]) => join(directory, name))
    const request = planResearch({
      text: [question, ...paths].join('\n'), attachments: [], workDir, enabled: false, reuse: false,
    })
    check(request?.type === 'local' && request.question === question && isDeepStrictEqual(request.samples, paths) &&
      !request.sync && !request.repositories.length && !request.folders.length && !request.papers.length &&
      !request.materials.length && !request.reuse, 'The single chat submission did not select exactly the two tables')

    phase = 'local sample preparation'
    const files = createResearchFiles(() => !signal.aborted)
    const inputs: Buffer[] = []
    // Supply just the Electron file capability. The reader checks the actual
    // files on disk, including parent directories, byte limits and UTF-8.
    const { mock } = await import('bun:test')
    mock.module(import.meta.resolve('../../../desktop/src/lib/desktopHost/index.ts'), () => ({
      getDesktopHost: () => ({ isDesktop: true, files: {
        async readResearchFile(path: string) {
          if (path !== paths[inputs.length]) return null
          const file = await files.readResearchFile(path)
          if (file) inputs.push(Buffer.from(file.data, 'base64'))
          return file
        },
      } }),
    }))
    const { prepareAssistantTrials } = await import('../../../desktop/src/pages/research/assistant/trials')
    const { localTrialFor, runInput } = await import('../../../src/server/services/research/brainstorm/contracts')
    const { evaluateLocalTrial } = await import('../../../src/server/services/research/brainstorm/localTrial')
    const { createBrainstormHost } = await import('../../../src/server/services/research/brainstorm/host')
    const { migrationMaintenance } = await import('../../../src/server/migrationMaintenance')
    const runs = await prepareAssistantTrials(request.samples, request.question, 'zh', signal)
    check(runs.length === tables.length && inputs.length === tables.length &&
      new Set(runs.map(run => run.requestId)).size === tables.length, 'Expected two independent trials')

    phase = 'local reports'
    const sessionId = crypto.randomUUID()
    const host = createBrainstormHost({
      home: ':memory:',
      project: async () => ({ principal: 'local', projectKey: 'samples', scopeId: sessionId, current: () => !signal.aborted }),
    })
    try {
      const selection = await host.select(sessionId, {
        requestId: crypto.randomUUID(), expectedRevision: 'off', module: 'brainstorm', value: true,
      }, () => !signal.aborted, signal)
      const binding = { sessionId, revision: selection.revision }
      await host.watch(binding, signal).getReader().read()
      const api = await host.open(binding, signal)
      const results = []
      let modelCalls = 0
      let networkRequests = 0
      for (const [i, run] of runs.entries()) {
        const [name, digest] = tables[i]!
        const bytes = inputs[i]!
        check(createHash('sha256').update(bytes).digest('hex') === digest, 'Unexpected public sample revision: ' + name)
        const input = runInput.parse(run)
        const spec = localTrialFor(input)
        const material = input.materials[0]
        check(spec?.method === 'rain-24h' && spec.threshold === threshold && spec.endTime === endTime &&
          !input.model && input.budget.calls === 0 && input.budget.tokens === 0 && !input.chosen.online &&
          material?.title === name && material.text === bytes.toString('utf8') &&
          !JSON.stringify(input).includes(JSON.stringify(directory).slice(1, -1)), 'Incorrect trial or unexpected data access')
        const expected = reference(bytes.toString('utf8'))
        const score = evaluateLocalTrial(spec, material.text)
        check(score.sourceDigest === digest && score.validRows === 24 && score.expectedRows === 24 &&
          !score.issues.length && !score.outsideRows && score.rain?.totalMm === expected.totalMm &&
          score.status === expected.status, 'The independent hourly sum disagrees with the trial')
        const { runId } = await api.create(input)
        await migrationMaintenance.drain()
        const { status, report, usage } = await api.get(runId)
        modelCalls += usage.modelCalls
        networkRequests += usage.networkRequests
        check(status === 'completed' && usage.modelTokens === 0 && modelCalls === 0 && networkRequests === 0 &&
          isDeepStrictEqual(report?.localTrial, score) && report?.evidence.length === 1, 'Unexpected report or usage')
        const source = await api.verify(runId, report.evidence[0]!.ref.digest)
        check(source.quote === material.text && source.original === material.text, 'Sample verification failed')
        results.push({ name, rows: score.validRows, totalMm: score.rain.totalMm, status: score.status, digest })
      }
      check(fetchAttempts === 0, 'Unexpected network access')
      console.log(JSON.stringify({
        status: 'passed', elapsedMs: Date.now() - started, endTime, thresholdMm: threshold,
        modelCalls, networkRequests, fetchAttempts, results,
      }))
    } finally {
      host.closeAll()
      await migrationMaintenance.drain()
    }
  } catch (error) {
    console.error(error instanceof CheckFailed ? error.message : 'Check failed during ' + phase)
    process.exitCode = 1
  } finally {
    control.abort()
    globalThis.fetch = transport
    removeTestSandbox(home, 'assistant-samples')
  }
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (process.argv.length === 3 && mode === '--local') await run()
  else {
    console.log(usage)
    if (mode && (mode !== '--help' || process.argv.length !== 3)) process.exitCode = 1
  }
}
