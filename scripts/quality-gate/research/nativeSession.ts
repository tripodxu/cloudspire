// Opt-in maintainer trial. No saved provider is opened by a dry run or wiring check.
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { withResearchGuidance } from '../../../src/shared/researchRequest'
import { createStudySandbox } from './studySandbox'
import { nativeStudyGateway, openStudyProvider, studyOutputLimit, type StudyTarget } from './studySessionProvider'

const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const MiB = 1024 ** 2
const sha256 = /^[a-f0-9]{64}$/
const inputName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,110}\.(?:md|txt|csv|tsv|json|py)$/
const dataName = /^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/){0,3}[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:npz|nc|csv|tsv)$/
const outputName = /^[\p{L}\p{N}][\p{L}\p{N}_ .()+-]{0,115}\.(?:md|txt|csv|tsv|py)$/u
const reserved = /^(?:nul|con|prn|aux|com[0-9]|lpt[0-9]) *(?:\.|$)/i

function expect(value: unknown): asserts value {
  if (!value) throw Error('Invalid trial input or response')
}

type Item = { body: string, sha256: string }
type Scenario = {
  question: string, files: Record<string, string>, data: Record<string, string>
  maxTurns: number, outputTokens: number, seconds: number
}

export function loadPublicTrial(path: string) {
  const manifest = realpathSync(path)
  expect(lstatSync(manifest).isFile() && lstatSync(manifest).size < 64 * 1024)
  const raw = readFileSync(manifest, 'utf8')
  const spec = JSON.parse(raw) as Scenario
  const { question, files, data, maxTurns, outputTokens, seconds } = spec
  studyOutputLimit(maxTurns, outputTokens)
  expect(Number.isInteger(seconds) && seconds >= 15 && seconds <= 900)
  expect(typeof question === 'string' && question.trim() && question.length <= 16384 && !question.includes('\0'))
  expect(files && !Array.isArray(files) && Object.hasOwn(files, 'analysis.py') && Object.keys(files).length <= 24)
  expect(data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length <= 12)
  const approved: Record<string, Item> = {}
  let bytes = 0
  for (const [name, hash] of Object.entries(files)) {
    expect(inputName.test(name) && !reserved.test(name) && (name === 'analysis.py' || !name.endsWith('.py')))
    const file = join(dirname(manifest), name)
    const stat = lstatSync(file)
    expect(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 131072 && (bytes += stat.size) <= MiB)
    const buffer = readFileSync(file)
    expect(!buffer.includes(0) && digest(buffer) === hash)
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    approved[name] = { body: buffer.toString('base64'), sha256: hash }
  }
  for (const [name, hash] of Object.entries(data)) {
    expect(name.length < 240 && dataName.test(name) && typeof hash === 'string' && sha256.test(hash))
  }
  const inventory = [...Object.keys(approved).map(n => '/work/input/' + n), ...Object.keys(data).map(n => '/data/' + n)]
  const prompt = withResearchGuidance(question.trim() + '\n\n' + [
    'Public trial workspace. Available files', ...inventory,
    'Read the approved source before using Bash. The only approved command is python -I -B /work/input/analysis.py',
    'It runs in /work/input with the listed data. Binary data is for the script only.',
    'Write new files directly under /work/out and read them back. Use absolute paths. No overwrites or external access.',
  ].join('\n'))
  return { manifestSha256: digest(raw), prompt, files: approved, data, maxTurns, outputTokens, seconds }
}

type Remote = { host: string, machine: string, workspace: string, marker: string, revision: string }
export function sshCommand({ host, machine, workspace, marker, revision }: Remote) {
  for (const label of [host, machine, workspace]) expect(typeof label === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(label))
  expect(/^[0-9a-f-]{32,40}$/.test(marker) && /^[0-9a-f]{40}$/.test(revision))
  const command = [
    'set -eu', 'umask 077', 'test "$(hostname -s)" = ' + machine,
    'cd "$HOME"/' + workspace, 'test "$(pwd -P)" = "$HOME"/' + workspace,
    'test "$(cat .cs-purpose)" = ' + marker, 'export GIT_OPTIONAL_LOCKS=0 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1',
    'test "$(git -C check rev-parse HEAD)" = ' + revision,
    'git -C check diff --quiet HEAD -- src stubs scripts/quality-gate/research preload.ts package.json tsconfig.json',
    'exec flock -n active.lock systemd-run --user --quiet --scope -p MemoryHigh=1400M -p MemoryMax=1800M' +
      ' -p TasksMax=96 -p CPUQuota=100% -p RuntimeMaxSec=975 taskset -c 2,3 nice -n 15' +
      ' /usr/bin/python3.13 -I -B -u check/scripts/quality-gate/research/native_session.py',
  ].join('; ')
  return ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=12', '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3', host, command]
}

function packet(item: Item) {
  expect(typeof item.body === 'string' && item.body.length <= 180000)
  const content = Buffer.from(item.body, 'base64')
  expect(content.byteLength <= 131072 && content.toString('base64') === item.body && digest(content) === item.sha256)
  return content
}

type Completion = {
  type: 'done' | 'failed', stage?: string, summary: {
    completed?: boolean, filesCreated?: number, filesReadBack?: number, successfulRuns?: number,
    programReadComplete?: boolean, programRead?: boolean, failed?: number, pending?: number,
  }
  files: Record<string, Item>, runs: Item[], answer: string
}

export function saveTrial(folder: string, frame: Completion) {
  const files = Object.entries(frame.files)
  expect(files.length <= 6 && frame.summary.filesCreated === files.length && Array.isArray(frame.runs))
  expect(frame.runs.length <= 2 && frame.summary.successfulRuns === frame.runs.length)
  expect(typeof frame.answer === 'string' && frame.answer.length <= 131072)
  const pending = files.map(([name, item]) => {
    expect(outputName.test(name) && !reserved.test(name))
    return { name, bytes: packet(item) }
  })
  const runs = frame.runs.map(packet)
  const dir = join(folder, 'files')
  mkdirSync(dir)
  for (const { name, bytes } of pending) writeFileSync(join(dir, name), bytes, { flag: 'wx' })
  for (const [i, bytes] of runs.entries()) writeFileSync(join(folder, 'stdout-' + (i + 1) + '.txt'), bytes, { flag: 'wx' })
  writeFileSync(join(folder, 'answer.md'), frame.answer, { flag: 'wx' })
  return { outputs: files.map(([name, item]) => ({ name, sha256: item.sha256 })), runs: frame.runs.map(r => r.sha256) }
}

const report = '/work/out/wiring.txt'
const wiringActions: [string, Record<string, unknown>][] = [
  ['Read', { file_path: '/work/input/analysis.py' }],
  ['Bash', { command: 'python -I -B /work/input/analysis.py' }],
  ['ResearchStudy', { action: 'inspect' }],
  ['Write', { file_path: report, content: 'Wiring check only. No assessment.\n' }],
  ['Read', { file_path: report }],
]
const smokeTurns = wiringActions.length + 1

export function matchesNativeSmoke(evidence: Completion['summary'] | undefined, turns: number) {
  return turns === smokeTurns && evidence?.successfulRuns === 1 &&
    evidence.programReadComplete === true && evidence.programRead === true &&
    evidence.filesCreated === 1 && evidence.filesReadBack === 1 && evidence.failed === 0 && evidence.pending === 0
}

// Use the same SDK turns and native permission prompts before spending quota.
// This exercises the approved real program but makes no scientific assessment.
async function wiringTarget(): Promise<StudyTarget> {
  const { startMockLlmServer } = await import('../mock-llm/server')
  let turn = 0
  const server = startMockLlmServer(() => {
    const call = wiringActions[turn++]
    return call ? { kind: 'message', stopReason: 'tool_use',
      content: [{ type: 'tool_use', id: 'check_' + turn, name: call[0], input: call[1] }] }
      : { kind: 'message', stopReason: 'end_turn', content: [{ type: 'text', text: 'Wiring check only.' }] }
  })
  return {
    model: 'mock-model', close() { void server.stop() },
    send: (body, signal) => fetch(server.url + '/v1/messages', {
      method: 'POST', body, signal, headers: { 'x-api-key': 'offline', 'content-type': 'application/json' },
    }),
  }
}

async function* frames(pipe: ReadableStream<Uint8Array>) {
  let rest = ''
  for await (const chunk of pipe) {
    rest += Buffer.from(chunk).toString('latin1') // Protocol is ASCII JSON, with escaped Unicode.
    expect(rest.length <= 4 * MiB)
    let end: number
    while ((end = rest.indexOf('\n')) >= 0) {
      yield JSON.parse(rest.slice(0, end)) as Completion | { type: 'request', body: string }
      rest = rest.slice(end + 1)
    }
  }
  expect(!rest)
}

// Windows OpenSSH needs ProgramData to locate its system configuration,
// even for a local `ssh -G` preflight. This environment stays on the client.
export function nativeSshEnvironment(source: Record<string, string | undefined>) {
  return Object.fromEntries(Object.entries(source).filter(([key]) =>
    /^(?:PATH|SYSTEMROOT|WINDIR|PROGRAMDATA|TEMP|TMP|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|LANG)$/i.test(key)))
}

async function run(remote: Remote, trial: ReturnType<typeof loadPublicTrial>, folder: string, live: boolean) {
  const maxTurns = live ? trial.maxTurns : smokeTurns
  expect(maxTurns <= trial.maxTurns)
  const command = sshCommand(remote)
  const env = nativeSshEnvironment(process.env)
  mkdirSync(folder, { mode: 0o700 })
  const sandbox = createStudySandbox()
  const started = Date.now()
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), (trial.seconds + 45) * 1000)
  let target: StudyTarget | undefined
  let gateway: ReturnType<typeof nativeStudyGateway> | undefined
  let stage = 'provider'
  let result: Completion | undefined
  let saved: ReturnType<typeof saveTrial> | undefined
  let exit: number | undefined
  try {
    target = live ? await openStudyProvider(sandbox.home, trial.outputTokens) : await wiringTarget()
    gateway = nativeStudyGateway(target, maxTurns, control.signal, trial.outputTokens)
    stage = 'ssh'
    const cli = Bun.spawn(command, { env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', signal: control.signal })
    const send = async (frame: unknown) => {
      cli.stdin.write(JSON.stringify(frame) + '\n')
      await cli.stdin.flush()
    }
    try {
      await send({ type: 'start', ...trial, maxTurns, model: target.model, controls: target.modelControls, outputCap: gateway.outputCap })
      for await (const frame of frames(cli.stdout)) {
        expect(!result)
        if (frame.type !== 'request') {
          expect(frame.type === 'done' || frame.type === 'failed')
          result = frame
          continue
        }
        stage = 'relay'
        const body = Buffer.from(frame.body, 'base64')
        expect(body.byteLength <= 2 * MiB && body.toString('base64') === frame.body)
        const response = await fetch(gateway.endpoint + '/v1/messages', {
          method: 'POST', headers: { 'x-api-key': gateway.key, 'content-type': 'application/json' },
          redirect: 'error', signal: control.signal, body,
        })
        const payload = response.ok ? Buffer.from(await response.arrayBuffer()) : Buffer.alloc(0)
        expect(payload.length <= 4 * MiB)
        const sse = response.headers.get('content-type')?.startsWith('text/event-stream') ?? false
        await send({ type: 'response', status: response.ok ? 200 : 400, sse, body: payload.toString('base64') })
        stage = 'cli'
      }
      exit = await cli.exited
    } finally {
      if (cli.exitCode === null) cli.kill()
      await cli.exited
    }
    if (result?.type === 'done' && exit === 0) {
      stage = 'output'
      saved = saveTrial(folder, result)
      stage = 'done'
    } else if (result?.type === 'failed' && ['start', 'inputs', 'sandbox', 'cli', 'timeout', 'relay', 'output'].includes(result.stage ?? '')) {
      stage = result.stage!
    }
  } catch {
    if (control.signal.aborted) stage = 'timeout'
  } finally {
    clearTimeout(timer)
    gateway?.close()
    try { target?.close() } catch { stage = 'state' }
    await sandbox.cleanup()
  }
  const evidence = result?.summary
  const wired = matchesNativeSmoke(evidence, gateway?.receipts.length ?? 0)
  const complete = stage === 'done' && !gateway?.blocked() && evidence?.completed && (live || wired)
  const summary = {
    mode: live ? 'live' : 'offline-smoke', manifestSha256: trial.manifestSha256, revision: remote.revision,
    elapsedMs: Date.now() - started, stage, exit, sessionCompleted: !!complete,
    approvedProgram: trial.files['analysis.py']!.sha256, evidence, ...saved,
    requests: gateway?.receipts, rejectedBy: gateway?.rejectedBy(),
  }
  writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ ...summary, requests: gateway?.receipts.length }))
  return complete ? 0 : 1
}

async function main() {
  const { values: v } = parseArgs({
    args: Bun.argv.slice(2), options: {
      manifest: { type: 'string' }, out: { type: 'string' }, host: { type: 'string' }, machine: { type: 'string' },
      workspace: { type: 'string' }, marker: { type: 'string' }, revision: { type: 'string' },
      'allow-live': { type: 'boolean' }, 'offline-smoke': { type: 'boolean' },
    },
  })
  expect(v.manifest && !(v['allow-live'] && v['offline-smoke']))
  const input = loadPublicTrial(v.manifest)
  if (!v['allow-live'] && !v['offline-smoke']) {
    console.log(JSON.stringify({ mode: 'dry', manifestSha256: input.manifestSha256, files: Object.keys(input.files),
      data: Object.keys(input.data), turns: input.maxTurns, tokens: input.outputTokens, seconds: input.seconds }))
    return 0
  }
  expect(v.out && v.host && v.machine && v.workspace && v.marker && v.revision)
  return run({ host: v.host, machine: v.machine, workspace: v.workspace, marker: v.marker, revision: v.revision },
    input, resolve(v.out), !!v['allow-live'])
}

if (import.meta.main) {
  try { process.exitCode = await main() }
  catch {
    console.error('Native trial unavailable. Check the approved public manifest, SSH target and fresh output directory.')
    process.exitCode = 1
  }
}
