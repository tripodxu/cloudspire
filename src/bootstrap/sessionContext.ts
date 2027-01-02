import { AsyncLocalStorage } from 'node:async_hooks'
import type { SessionId } from 'src/types/ids.js'
// Pure leaf re-export of node:crypto (matches src/bootstrap/state.ts).
// eslint-disable-next-line custom-rules/bootstrap-isolation
import { randomUUID } from 'src/utils/crypto.js'

export type SessionContextState = {
  sessionId: SessionId
  sessionProjectDir: string | null
  originalCwd: string
  projectRoot: string
  cwd: string
  env: Record<string, string | undefined>
  startTime: number
  lastInteractionTime: number
}

export type CreateSessionContextOptions = {
  sessionId?: SessionId
  sessionProjectDir?: string | null
  originalCwd?: string
  projectRoot?: string
  cwd?: string
  env?: Record<string, string | undefined>
  startTime?: number
  lastInteractionTime?: number
}

const sessionContextStorage = new AsyncLocalStorage<SessionContextState>()

export function createSessionContext(
  options: CreateSessionContextOptions = {},
): SessionContextState {
  const defaultCwd =
    typeof process !== 'undefined' && typeof process.cwd === 'function'
      ? process.cwd()
      : ''
  const originalCwd = (options.originalCwd ?? defaultCwd).normalize('NFC')
  const projectRoot = (options.projectRoot ?? originalCwd).normalize('NFC')
  const cwd = (options.cwd ?? originalCwd).normalize('NFC')
  const now = options.startTime ?? Date.now()
  return {
    sessionId: options.sessionId ?? (randomUUID() as SessionId),
    sessionProjectDir: options.sessionProjectDir ?? null,
    originalCwd,
    projectRoot,
    cwd,
    env: options.env ? { ...options.env } : {},
    startTime: now,
    lastInteractionTime: options.lastInteractionTime ?? now,
  }
}

export function runWithSessionContext<T>(
  context: SessionContextState,
  fn: () => T,
): T {
  return sessionContextStorage.run(context, fn)
}

export function getSessionContext(): SessionContextState | undefined {
  return sessionContextStorage.getStore()
}

export function hasActiveSessionContext(): boolean {
  return sessionContextStorage.getStore() !== undefined
}
