import {
  applyStandbyEnv,
  CLI_STANDBY_ACTIVATED_TYPE,
  CLI_STANDBY_READY_TYPE,
  isCliStandbyActivateMessage,
} from './cliStandbyProtocol.js'

type StandbyStdin = Pick<NodeJS.ReadStream, 'on' | 'off' | 'pause' | 'resume'>
type StandbyStdout = Pick<NodeJS.WriteStream, 'write'>

export type RunCliStandbyHandoffOptions = {
  stdin?: StandbyStdin
  stdout?: StandbyStdout
  env?: NodeJS.ProcessEnv
  chdir?: (dir: string) => void
  onSetArgv?: (argv: string[]) => void
  pid?: number
}

function readActivationLine(stdin: StandbyStdin): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const decoder = new TextDecoder()
    let buffer = ''
    let settled = false

    const finish = (line: string | null) => {
      if (settled) return
      settled = true
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.off('close', onEnd)
      stdin.off('error', onEnd)
      stdin.pause()
      resolve(line)
    }

    const onData = (chunk: string | Buffer) => {
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
      const newlineIdx = buffer.indexOf('\n')
      if (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).replace(/\r$/, '')
        finish(line)
      }
    }

    const onEnd = () => {
      // An unterminated or partial write must not start a second CLI if the
      // parent falls back to a cold spawn.
      finish(null)
    }

    stdin.on('data', onData)
    stdin.on('end', onEnd)
    stdin.on('close', onEnd)
    stdin.on('error', onEnd)
    stdin.resume()
  })
}

/**
 * Only the runtime and configuration-independent code may load before this
 * handshake. The normal CLI startup path reads cwd, argv and environment at
 * module evaluation, including project state, policy and provider selection.
 */
export async function runCliStandbyHandoff(
  options: RunCliStandbyHandoffOptions = {},
): Promise<boolean> {
  const stdin = options.stdin ?? process.stdin
  const stdout = options.stdout ?? process.stdout
  const env = options.env ?? process.env
  const chdir = options.chdir ?? ((dir: string) => process.chdir(dir))
  const onSetArgv =
    options.onSetArgv ??
    ((nextArgs: string[]) => {
      process.argv = [process.argv[0]!, process.argv[1]!, ...nextArgs]
    })

  const readyLine = `${JSON.stringify({
    type: CLI_STANDBY_READY_TYPE,
    pid: options.pid ?? process.pid,
  })}\n`
  stdout.write(readyLine)

  const rawLine = await readActivationLine(stdin)
  if (!rawLine) {
    return false
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return false
  }
  if (!isCliStandbyActivateMessage(parsed)) {
    return false
  }

  applyStandbyEnv(env, parsed.env)
  chdir(parsed.cwd)
  env.CALLER_DIR = env.PWD = parsed.cwd
  onSetArgv(parsed.argv)
  stdout.write(`${JSON.stringify({ type: CLI_STANDBY_ACTIVATED_TYPE })}\n`)
  return true
}
