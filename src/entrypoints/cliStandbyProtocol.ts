export const CLI_STANDBY_FLAG = '--standby' as const
export const CLI_STANDBY_READY_TYPE = 'cli_standby_ready' as const
export const CLI_STANDBY_ACTIVATE_TYPE = 'cli_standby_activate' as const
export const CLI_STANDBY_ACTIVATED_TYPE = 'cli_standby_activated' as const

export type CliStandbyReadyMessage = {
  type: typeof CLI_STANDBY_READY_TYPE
  pid: number
}

export type CliStandbyActivateMessage = {
  type: typeof CLI_STANDBY_ACTIVATE_TYPE
  argv: string[]
  cwd: string
  env: Record<string, string>
}

export function isCliStandbyReadyMessage(
  value: unknown,
): value is CliStandbyReadyMessage {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { type?: unknown }).type === CLI_STANDBY_READY_TYPE &&
    typeof (value as { pid?: unknown }).pid === 'number'
  )
}

export function isCliStandbyActivateMessage(
  value: unknown,
): value is CliStandbyActivateMessage {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.type === CLI_STANDBY_ACTIVATE_TYPE &&
    Array.isArray(candidate.argv) &&
    candidate.argv.every((item) => typeof item === 'string') &&
    typeof candidate.cwd === 'string' &&
    candidate.cwd.length > 0 &&
    candidate.env !== null &&
    typeof candidate.env === 'object' &&
    !Array.isArray(candidate.env) &&
    Object.values(candidate.env).every(value => typeof value === 'string')
  )
}

/**
 * Replace environment variables in-place on a standby CLI worker before
 * session activation so no stale variables leak from the standby launcher
 * environment into the claimed session.
 */
export function applyStandbyEnv(
  targetEnv: NodeJS.ProcessEnv,
  nextEnv: Record<string, string>,
): void {
  const nextKeys = new Set(Object.keys(nextEnv))
  for (const existingKey of Object.keys(targetEnv)) {
    if (!nextKeys.has(existingKey)) {
      delete targetEnv[existingKey]
    }
  }
  for (const [key, value] of Object.entries(nextEnv)) {
    if (typeof value === 'string') {
      targetEnv[key] = value
    }
  }
  targetEnv.CLAUDE_CODE_LOCAL_SKIP_REMOTE_PREFETCH ??= '1'
  targetEnv.COREPACK_ENABLE_AUTO_PIN = '0'
  delete targetEnv.CLOUDSPIRE_PREFETCHED_MDM_JSON
}
