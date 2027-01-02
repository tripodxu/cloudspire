import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { startMockLlmServer } from '../../../scripts/quality-gate/mock-llm/server.js'
import { removeSandboxDirectory } from '../../../scripts/quality-gate/sandbox.js'

const root = resolve(import.meta.dir, '../../..')

test.each(['warm', 'fallback'])('real SDK first turn after %s CLI launch', async mode => {
  const home = await mkdtemp(join(tmpdir(), 'conversation-standby-'))
  const cwd = join(home, '项目 space')
  const original = { ...process.env }
  const sessionId = randomUUID()
  const prompt = 'Standby first message'
  const model = 'claude-sonnet-4-5'
  const upstream = startMockLlmServer(() => ({
    kind: 'message', content: [{ type: 'text', text: 'fixture reply' }], stopReason: 'end_turn',
  }))
  const env = createSandboxedTestEnvironment(home, {
    CI: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    CLOUDSPIRE_SKIP_DOTENV: '1',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    ANTHROPIC_API_KEY: 'standby-fixture',
    ANTHROPIC_MODEL: 'stale-standby-model',
  })
  for (const name of Object.keys(process.env)) delete process.env[name]
  Object.assign(process.env, env)
  const { ConversationService } = await import('./conversationService.js')
  // The fixture owns one directly spawned CLI and launches no tool processes.
  const service = new ConversationService({ platform: 'linux' }) as any
  const messages: any[] = []
  const sdk = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const token = new URL(request.url).searchParams.get('token')
      if (service.authorizeSdkConnection(sessionId, token) && server.upgrade(request)) return
      return new Response('unknown session', { status: 403 })
    },
    websocket: {
      open(socket) {
        service.attachSdkConnection(sessionId, socket)
        socket.send(JSON.stringify({
          type: 'user', message: { role: 'user', content: prompt },
          parent_tool_use_id: null, session_id: '',
        }) + '\n')
      },
      message(_socket, data) {
        for (const line of data.toString().trim().split('\n')) {
          if (line) messages.push(JSON.parse(line))
        }
      },
    },
  })
  try {
    // No process is started on module load, server boot or a default launch.
    service.warmStandbyWorker()
    expect(service.standbyPool).toBeNull()
    process.env.CLOUDSPIRE_ENABLE_CLI_ZYGOTE_IN_TEST = '1'
    await mkdir(cwd)
    const preloader = join(home, 'policy-fixture.ts')
    const rawRead = pathToFileURL(join(root, 'src/utils/settings/mdm/rawRead.ts')).href
    await writeFile(preloader, `
      import { startMdmRawRead } from ${JSON.stringify(rawRead)}
      startMdmRawRead(async () => ({ plistStdouts: null, hklmStdout: null, hkcuStdout: null }))
    `)
    const entry = [process.execPath, '--no-env-file', '--preload', join(root, 'preload.ts'), '--preload', preloader]
    const cli = join(root, 'src/entrypoints/cli.tsx')
    service.resolveCliArgs = (args: string[]) => {
      if (mode === 'fallback' && args[0] === '--standby') {
        return [...entry, '-e', `
          console.log(JSON.stringify({ type: 'cli_standby_ready', pid: process.pid }))
          process.stdin.on('data', () => process.exit(1))
        `, ...args]
      }
      return [...entry, cli, ...args]
    }
    let standbyPid: number | undefined
    service.buildChildEnv = async () => {
      // Simulate slow session preparation so the first session exercises
      // production warming without a manual warm() or an arbitrary sleep.
      const deadline = Date.now() + 5_000
      while (!service.standbyPool?.isReady() && Date.now() < deadline) await Bun.sleep(10)
      expect(service.standbyPool?.isReady()).toBe(true)
      standbyPid = service.standbyPool.slot.proc.pid
      return {
        ...env, NODE_ENV: 'production', CALLER_DIR: cwd, PWD: cwd,
        ANTHROPIC_BASE_URL: upstream.url, ANTHROPIC_API_KEY: 'activation-fixture', ANTHROPIC_MODEL: model,
      }
    }
    await service.startSession(sessionId, cwd, `ws://127.0.0.1:${sdk.port}/sdk/${sessionId}?token=fixture`)
    const session = service.sessions.get(sessionId)
    expect(session.proc.pid === standbyPid).toBe(mode === 'warm')
    const deadline = Date.now() + 15_000
    while (session.proc.exitCode === null && !messages.some(m => m.type === 'result') && Date.now() < deadline) {
      await Bun.sleep(10)
    }
    const init = messages.find(m => m.type === 'system' && m.subtype === 'init')
    expect(init?.cwd, JSON.stringify({ messages, stderr: session.stderrLines })).toBe((await realpath(cwd)).normalize('NFC'))
    expect(init.session_id).toBe(sessionId)
    expect(messages.find(m => m.type === 'result')?.result).toBe('fixture reply')
    const turns = upstream.requests.filter(r => JSON.stringify(r.body.messages).includes(prompt))
    expect(turns).toHaveLength(1)
    expect(turns[0]!.body.model).toBe(model)
  } finally {
    await service.stopAllSessionsAndWait(1_500)
    await sdk.stop(true)
    await upstream.stop()
    for (const name of Object.keys(process.env)) delete process.env[name]
    Object.assign(process.env, original)
    await removeSandboxDirectory(home)
  }
}, 30_000)
