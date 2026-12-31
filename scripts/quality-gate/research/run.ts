#!/usr/bin/env bun
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../pr/test-environment.js'
import { removeSandboxDirectory } from '../sandbox.js'
import { candidateRoot, RESEARCH_BASE } from './baseline.js'

const folder = 'scripts/quality-gate/research/'
const mock = 'scripts/quality-gate/mock-llm/'
const desktopSmoke = 'scripts/quality-gate/desktop-smoke/'
const bun = [process.execPath, '--no-env-file']
const test = [...bun, 'test', '--max-concurrency=1']
type Job = { id: string; command: string[]; desktop?: boolean; browser?: boolean; record?: boolean; env?: Record<string, string> }
const check = (id: string): Job => ({ id, command: [...bun, 'run', 'check:' + id], env: { PR_BASE_REF: RESEARCH_BASE } })
const tests = (id: string, ...files: string[]): Job => ({ id, command: [...test, ...files] })
const brainstorm = './src/server/services/research/brainstorm/'
const agentChecks = [
  tests('agent-evidence', ...['artifacts', 'sources', 'analysis', 'inference', 'comparison', 'provider', 'workflow', 'host']
    .map(name => brainstorm + name + '.test.ts'), './src/server/services/research/library/relationships.test.ts',
    './src/server/services/research/github/edges.test.ts'),
  tests('agent-recall', './src/services/research/context/history.test.ts', './src/services/research/context/turn.test.ts',
    './src/tools/ResearchContextTool/ResearchContextTool.test.ts', './src/services/api/dumpPrompts.test.ts',
    './src/services/api/traceCapture.semantic.test.ts', './src/server/services/diagnosticRedaction.test.ts',
    './src/server/services/research/insights/trace.test.ts'),
  tests('agent-tools', './src/utils/workflows/bundled/deepResearch.test.ts',
    './src/tools/WebSearchTool/feedback.test.ts', './src/tools/WebSearchTool/backend.test.ts',
    './src/tools/WebSearchTool/deepseekSearch.test.ts', './src/tools/WebFetchTool/WebFetchTool.test.ts',
    './src/tools/WebFetchTool/utils.test.ts', './src/tools/BashTool/commandSemantics.test.ts',
    './src/tools/BashTool/failureOutput.test.ts', './src/utils/task/TaskOutput.test.ts', './src/utils/ShellCommand.test.ts',
    './src/tools/GitHubIntelligenceTool/GitHubIntelligenceTool.test.ts'),
  tests('agent-trials', './src/shared/researchLocalTrial.test.ts', brainstorm + 'contracts.test.ts',
    brainstorm + 'localTrial.test.ts', './src/server/api/research/brainstorm.test.ts'),
  tests('agent-execution', './src/utils/messages.shellJobs.test.ts', './src/utils/taskNotificationPolicy.test.ts',
    './src/tools/TaskOutputTool/TaskOutputTool.test.ts', './src/tools/leanCapabilities.test.ts',
    './src/tasks/LocalShellTask/LocalShellTask.test.ts', './src/cli/print.taskNotificationStream.test.ts',
    './src/utils/messages.test.ts', './src/tasks/stopTask.test.ts'),
]
const smoke: Job[] = [
  ...agentChecks,
  { id: 'agent-replay', command: [...bun, folder + 'replayIntegration.ts', '--smoke'] },
  { ...tests('matrix', './src/server/api/research/selection.test.ts'), env: { CLOUDSPIRE_RESEARCH_MATRIX: '1' } },
  tests('admission', './src/services/research/context/admission.test.ts'),
  tests('sources', './src/server/services/research/brainstorm/desktopSources.test.ts'),
  tests('tools', './src/tools/ResearchLibraryTool/registration.test.ts', './src/tools/GitHubIntelligenceTool/GitHubIntelligenceTool.test.ts'),
  tests('meter', './scripts/quality-gate/research/meter.test.ts'),
  { id: 'cli', command: [...bun, folder + 'cli.ts', '--smoke', 'retry'] },
  { id: 'server', command: [...bun, folder + 'server.ts', '--smoke', 'ordinary'] },
  { id: 'server-tool', command: [...bun, folder + 'server.ts', '--smoke', 'tool'] },
  { id: 'server-retry', command: [...bun, folder + 'server.ts', '--smoke', 'retry'] },
  { id: 'insights', command: [...bun, folder + 'insights.ts', '--smoke'] },
  { id: 'soak', command: [...bun, folder + 'soak.ts', '--smoke'] },
  check('impact'),
]
const groups: Record<string, Job[]> = {
  'agent-repeat': agentChecks.map(job => ({
    id: job.id, command: [...test, '--rerun-each=10', ...job.command.slice(test.length)],
  })),
  baseline: [
    { id: 'cli', command: [...bun, folder + 'cli.ts', '--full'] },
    { id: 'cli-fallback', command: [...bun, folder + 'cli.ts', '--full', 'fallback'] },
    { id: 'server', command: [...bun, folder + 'server.ts', '--full'] },
  ],
  context: [
    { id: 'history', command: [...bun, 'src/services/research/context/__tests__/context.bench.ts'] },
    { id: 'tool-output', command: [...bun, 'src/services/research/context/__tests__/toolOutput.bench.ts', '--full'] },
    { id: 'compaction', command: [...bun, mock + 'researchContextPressure.ts', '--full'] },
  ],
  insights: [{ id: 'insights', browser: true, command: [...bun, folder + 'insights.ts', '--full'] }],
  soak: [{ id: 'soak', command: [...bun, folder + 'soak.ts', '--full'] }],
  papers: [
    ...[0, 1, 4].map(size => ({
      ...tests('papers-' + size, '--timeout=180000', './src/server/services/research/library/libraryBenchmark.test.ts'),
      env: { CLOUDSPIRE_PAPER_LIBRARY_BENCH: '1', CLOUDSPIRE_PAPER_LIBRARY_MIB: String(size) },
    })),
    tests('papers-exchange', './src/server/services/research/library/bibliography.test.ts'),
  ],
  github: [
    {
      ...tests('replay', '--timeout=360000', './src/server/services/research/github/replay.test.ts'),
      env: { CLOUDSPIRE_GITHUB_REPLAY_BENCH: '1' },
    },
    tests('github-edges', './src/server/services/research/github/edges.test.ts',
      './src/server/services/research/github/sync.test.ts', './src/server/services/research/github/store.test.ts',
      './src/server/services/research/github/history.test.ts', './src/server/api/research/github.test.ts'),
  ],
  brainstorm: [{
    ...tests('comparison', '--timeout=35000', './src/server/services/research/brainstorm/comparison.test.ts'),
    env: { B06_PROFILE: '1' },
  }],
  mock: ['research-context', 'paper-library', 'github-review'].map(name => ({
    id: 'mock-' + name, command: [...bun, 'run', mock + 'index.ts', '--only', 'mock-' + name],
  })),
  ui: [{ id: 'ui', browser: true, command: [...bun, folder + 'desktop.ts', '--full'] }],
  workflow: [
    { id: 'assistant', browser: true, command: [...bun, folder + 'desktop.ts', '--assistant-compute'] },
    { id: 'question', browser: true, command: [...bun, desktopSmoke + 'deterministic-cli.ts',
      '--artifact-dir', 'artifacts/desktop-ui-smoke/question', '--research-question-only'] },
    { id: 'memory', browser: true, command: [...bun, desktopSmoke + 'deterministic-cli.ts',
      '--artifact-dir', 'artifacts/desktop-ui-smoke/memory', '--research-context-only'] },
    { id: 'library', browser: true, command: [...bun, desktopSmoke + 'paper-library.ts', '--agent-turn', '--locales'] },
    { id: 'tree', browser: true, command: [...bun, folder + 'desktop.ts', '--tree'] },
  ],
  appearance: [{ id: 'appearance', browser: true, command: [...bun, folder + 'desktop.ts', '--full', '--only', 'appearance'] }],
  // The repository's verify lane can build native products. It is never
  // implied by any benchmark, UI, mock, or non-native group.
  verify: [{ id: 'verify', command: [...bun, 'run', 'verify'], env: { PR_BASE_REF: RESEARCH_BASE } }],
}
const laneNames = ['impact', 'policy', 'agent-flow', 'chat-contract', 'provider-contract', 'persistence-upgrade',
  'desktop-ui-smoke', 'agent-e2e', 'server', 'desktop', 'mobile', 'adapters', 'coverage', 'docs', 'native']

export function jobs(args: string[]): Job[] {
  const [flag, name, ...more] = args
  if (flag === 'exec') {
    const desktop = name === '--desktop'
    const command = args.slice(desktop ? 2 : 1)
    if (!command.length || !['node', 'bun'].includes(command[0]!)) throw new Error('Expected bun or node with arguments')
    if (command[0] === 'bun') command[0] = process.execPath
    return [{ id: 'exec', command, desktop }]
  }
  if (!name || more.length) return []
  if (flag === '--smoke') return smoke.filter(job => job.id === name)
  if (flag === '--full' && Object.hasOwn(groups, name)) {
    return groups[name]!.map(job => ({ ...job, record: ['context', 'papers', 'github', 'brainstorm', 'agent-repeat'].includes(name) }))
  }
  if (flag === '--full' && laneNames.includes(name)) return [check(name)]
  return []
}

export async function execute(job: Job, evidence: string) {
  // Chromium appends its own directory and SingletonSocket below a second
  // sandbox. Linux AF_UNIX allows 107 pathname bytes plus the trailing NUL.
  // Keep the outer private home short without sharing any profile or sockets.
  const home = await mkdtemp(job.browser && process.platform === 'linux'
    ? '/tmp/csr-' : join(tmpdir(), 'cs-research-'))
  try {
    const env = createSandboxedTestEnvironment(home, {
      npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
      GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', BUN_CONFIG_AUTO_INSTALL: 'disable',
      CLOUDSPIRE_SKIP_DOTENV: '1', CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH: '1',
      CLOUDSPIRE_DISABLE_TERMINAL_SHELL_ENV: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      DO_NOT_TRACK: '1', NO_COLOR: '1', CLOUDSPIRE_RESEARCH_EVIDENCE: evidence,
      ...job.env,
    })
    const cwd = job.desktop ? join(candidateRoot, 'desktop') : candidateRoot
    const started = Date.now()
    if (job.record) {
      // The source benchmarks emit their raw measurements to the console.
      // Preserve both streams, including partial diagnostics on a failed run.
      const stdout = job.id + '.stdout.log'
      const stderr = job.id + '.stderr.log'
      const child = Bun.spawn(job.command, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
      const [code, out, err] = await Promise.allSettled([
        child.exited,
        Bun.write(join(evidence, stdout), new Response(child.stdout)),
        Bun.write(join(evidence, stderr), new Response(child.stderr)),
      ] as const)
      if (code.status === 'rejected') throw code.reason
      if (out.status === 'rejected') throw out.reason
      if (err.status === 'rejected') throw err.reason
      return { id: job.id, code: code.value, ms: Date.now() - started, stdout, stderr }
    }
    const child = Bun.spawn(job.command, { cwd, env, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' })
    return { id: job.id, code: await child.exited, ms: Date.now() - started }
  } finally {
    await removeSandboxDirectory(home)
  }
}

async function main(args: string[]) {
  if (!args.length || ['--help', '--list'].includes(args[0]!)) {
    console.log([
      'No jobs run by default. Select exactly one case or group.',
      '--smoke ' + smoke.map(job => job.id).join('|'),
      '--full ' + [...new Set([...Object.keys(groups), ...laneNames])].join('|'),
      'exec [--desktop] bun|node <offline test arguments>',
      'native and verify may build native binaries. Use only when intended.',
    ].join('\n'))
    return
  }
  const selected = jobs(args)
  if (!selected.length) throw new Error('Unknown or ambiguous case. Use --list.')
  const root = join(candidateRoot, 'artifacts')
  await mkdir(root, { recursive: true })
  if (dirname(await realpath(root)) !== await realpath(candidateRoot)) throw new Error('Unexpected evidence path')
  const evidence = await mkdtemp(join(root, 'research-check-'))
  console.log('Evidence', evidence)
  const results: (Awaited<ReturnType<typeof execute>> | { id: string; code: number; error: string })[] = []
  for (const job of selected) {
    console.log('Starting', job.id)
    const result = await execute(job, evidence).catch(error => ({
      id: job.id, code: -1, error: error instanceof Error ? error.message : String(error),
    }))
    console.log(JSON.stringify(result))
    results.push(result)
    if (result.code !== 0) process.exitCode = 1
    await writeFile(join(evidence, 'results.json'), JSON.stringify({
      baseline: RESEARCH_BASE, bun: Bun.version, platform: process.platform, arch: process.arch,
      group: args[0] === 'exec' ? 'exec' : args.join(' '), results, complete: results.length === selected.length,
      passed: results.length === selected.length && results.every(item => item.code === 0),
    }, null, 2) + '\n')
  }
}

if (import.meta.main) await main(process.argv.slice(2))
