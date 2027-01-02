/**
 * Pinned CLI comparison, with a real stream-json process on each side.
 * Usage: bun --no-env-file scripts/quality-gate/research/cli.ts --smoke retry
 *        bun --no-env-file scripts/quality-gate/research/cli.ts --smoke ordinary --against=1cbf360d
 *        bun --no-env-file scripts/quality-gate/research/cli.ts --full [mode]
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { removeSandboxDirectory } from '../sandbox'
import { RESEARCH_BASE, STUDY_BASE, type ResearchBaseline, researchEvidenceDirectory, withBaseline } from './baseline'
import { differences, gate, hash, modes, summarize, turnDifferences, unexpectedImports, type Mode } from './cliReport'
import { fixtureName, fixtureText, startLane, type Lane } from './cliRuntime'

const allRequests = (lane: Lane) => [...lane.samples.flatMap(row => row.requests), ...lane.late]

function compare(a: Lane, b: Lane, full: boolean) {
  const failures = [...differences(allRequests(a), allRequests(b)), ...turnDifferences(a.samples, b.samples)]
  if (!a.initTools.length || JSON.stringify(a.initTools) !== JSON.stringify(b.initTools)) failures.push('CLI initial tools')
  if (a.tasks.length || b.tasks.length) failures.push('unexpected task')
  if (a.samples.length !== (full ? 61 : 1) || a.samples.length !== b.samples.length) failures.push('incomplete pair')
  if (a.exitCode !== 0 || b.exitCode !== 0 || !a.final || !b.final) failures.push('incomplete CLI process')
  if (a.final?.blocked || b.final?.blocked) failures.push('unexpected external fetch')
  if (JSON.stringify(a.final?.transport) !== JSON.stringify(b.final?.transport)) failures.push('transport counts')
  for (const lane of [a, b]) {
    if (!lane.final?.moduleCount || !lane.samples[0]?.probe.moduleCount) failures.push('unobservable cold imports')
    if (lane.disk.after.research.length) failures.push('unexpected research state')
    const loaded = new Set([...unexpectedImports(lane.samples[0]?.probe), ...unexpectedImports(lane.final)])
    for (const file of loaded) failures.push('unexpected tool, dispatch or engine import ' + file)
  }
  const privateFiles = (lane: Lane) => lane.disk.filesAdded - lane.disk.after.transpilerFiles
  if (privateFiles(a) !== privateFiles(b) || a.disk.after.indexBytes !== b.disk.after.indexBytes) {
    failures.push('private file or index delta')
  }
  const baseline = summarize(a.samples, a.late)
  const candidate = summarize(b.samples, b.late)
  const performance = full ? gate(a.samples, b.samples) : null
  if (full && !performance) failures.push('missing or invalid timing samples')
  if (performance && !performance.elapsedMs.passed) failures.push('hot turn p95')
  if (performance && !performance.firstRequestMs.passed) failures.push('hot first request p95')
  if (performance && !performance.firstTextMs.passed) failures.push('hot first text p95')
  return { failures, baseline, candidate, performance }
}

async function pairing(base: string, next: string, mode: Mode, full: boolean, dir: string, ref: ResearchBaseline) {
  const root = await mkdtemp(join(tmpdir(), 'cs-cli-pair-'))
  const a: { process?: Awaited<ReturnType<typeof startLane>>; result?: Lane } = {}
  const b: typeof a = {}
  const errors: string[] = []
  try {
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    // Every tool turn reads its own equal-size fixture, so a previous Read's
    // unchanged-file optimization cannot replace the observation with a notice.
    for (let i = 0; i < (full && mode === 'tool' ? 61 : 1); i++) {
      await writeFile(join(workspace, fixtureName(i)), fixtureText)
    }
    try {
      // Do not overlap cold imports or CLI turns. Alternate which side goes
      // first on every subsequent pair, retaining all ten warmups and all tails.
      a.process = await startLane(base, join(root, 'a'), workspace, mode, full)
      await a.process.send(0)
      b.process = await startLane(next, join(root, 'b'), workspace, mode, full)
      await b.process.send(0)
      if (full) {
        for (let i = 1; i <= 60; i++) {
          const order = i % 2 ? [b.process, a.process] : [a.process, b.process]
          for (const process of order) await process.send(i)
        }
      }
    } catch (error) {
      errors.push(String(error))
    } finally {
      for (const lane of [a, b]) {
        try {
          lane.result = await lane.process?.stop()
        } catch (error) {
          errors.push(String(error))
        }
      }
    }
    const comparison = a.result && b.result ? compare(a.result, b.result, full) : null
    const failures = [...errors, ...(comparison?.failures ?? ['missing observation'])]
    const report = {
      mode, full, baseline: ref, built: 'Bun TypeScript source',
      environment: { os: process.platform, arch: process.arch, cpu: cpus()[0]?.model, ram: totalmem(), bun: Bun.version },
      seed: { mathRandom: full ? 7 : null, projectFile: hash(fixtureText), model: 'mock-model', outputReservation: 8000, warmups: full ? 10 : 0, hot: full ? 50 : 0 },
      failures, comparison, lanes: { baseline: a.result, candidate: b.result },
      performancePassed: full && !failures.length && comparison?.performance?.passed === true,
    }
    await writeFile(join(dir, 'cli-' + mode + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    console.log({ mode, full, failures: failures.slice(0, 8), baseline: comparison?.baseline.requests,
      candidate: comparison?.candidate.requests, performance: comparison?.performance,
      coldMs: [a.result?.samples[0]?.elapsedMs, b.result?.samples[0]?.elapsedMs] })
    return !failures.length
  } finally {
    await removeSandboxDirectory(root)
  }
}

// The incremental comparison is a separate diagnostic. The historical
// baseline, gate, warmup count and required full lanes remain unchanged.
export function comparisonArgs(args: string[]) {
  const [flag, requested, against] = args
  const incremental = flag === '--smoke' && against === '--against=1cbf360d'
  if ((flag !== '--smoke' && flag !== '--full') || args.length > (incremental ? 3 : 2) ||
    (requested !== undefined && ![...modes, 'fallback'].includes(requested))) {
    throw Error('Usage: cli.ts --smoke|--full [ordinary|temporary|bare|tool|retry|fallback] [--against=1cbf360d for smoke only]')
  }
  const full = flag === '--full'
  const chosen = requested ? [requested as Mode] : full ? modes : ['retry' as const]
  const baseline: ResearchBaseline = incremental ? STUDY_BASE : RESEARCH_BASE
  return { baseline, chosen, full }
}

if (import.meta.main) {
  const { baseline: ref, chosen, full } = comparisonArgs(process.argv.slice(2))
  const evidence = await researchEvidenceDirectory()
  const directory = process.env.CLOUDSPIRE_RESEARCH_EVIDENCE ? evidence : await mkdtemp(join(evidence, 'cli-'))
  if (chosen.some(mode => existsSync(join(directory, 'cli-' + mode + '.json')))) {
    throw Error('Choose a fresh CLI evidence directory')
  }
  console.log('CLI evidence', directory)
  await withBaseline(async (baseline, candidate) => {
    for (const mode of chosen) {
      if (!await pairing(baseline, candidate, mode, full, directory, ref)) process.exitCode = 1
    }
  }, ref)
}
