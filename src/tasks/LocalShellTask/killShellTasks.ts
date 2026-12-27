// Pure (non-React) kill helpers for LocalShellTask.
// Extracted so runAgent.ts can kill agent-scoped bash tasks without pulling
// React/Ink into its module graph (same rationale as guards.ts).

import type { AppState } from '../../state/AppState.js'
import type { AgentId } from '../../types/ids.js'
import { logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { dequeueAllMatching } from '../../utils/messageQueueManager.js'
import { evictTaskOutput } from '../../utils/task/diskOutput.js'
import { updateTaskState } from '../../utils/task/framework.js'
import { isLocalShellTask, type LocalShellTaskState } from './guards.js'

type SetAppStateFn = (updater: (prev: AppState) => AppState) => void

const inFlightKills = new Map<string, Promise<void>>()

export function killTask(taskId: string, setAppState: SetAppStateFn): Promise<void> {
  const existingKill = inFlightKills.get(taskId)
  if (existingKill) {
    return existingKill
  }

  const selected: { task?: LocalShellTaskState } = {}

  updateTaskState(taskId, setAppState, task => {
    if (task.status !== 'running' || !isLocalShellTask(task)) {
      return task
    }
    // The child can exit before its output is flushed. The result handler
    // still owns the exit code, cleanup and one terminal notification.
    if (task.shellCommand?.status === 'completed') return task

    selected.task = task

    return {
      ...task,
      status: 'killed',
      notified: true,
      shellCommand: null,
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
      endTime: Date.now(),
    }
  })

  if (!selected.task) return Promise.resolve()
  const { shellCommand: shellCommandToKill, unregisterCleanup, cleanupTimeoutId } = selected.task

  if (cleanupTimeoutId) {
    clearTimeout(cleanupTimeoutId)
  }

  let killPromise: Promise<void> = Promise.resolve()
  if (shellCommandToKill) {
    try {
      logForDebugging(`LocalShellTask ${taskId} kill requested`)
      const pending = shellCommandToKill.kill()
      if (pending) {
        killPromise = pending
      }
      shellCommandToKill.cleanup()
    } catch (error) {
      logError(error)
    }
  }

  const trackedKill = killPromise
    .catch(error => {
      logError(error)
    })
    .finally(() => {
      inFlightKills.delete(taskId)
      unregisterCleanup?.()
      void evictTaskOutput(taskId)
    })

  inFlightKills.set(taskId, trackedKill)
  return trackedKill
}

/**
 * Kill all running bash tasks spawned by a given agent.
 * Called from runAgent.ts finally block so background processes don't outlive
 * the agent that started them (prevents 10-day fake-logs.sh zombies).
 */
export function killShellTasksForAgent(
  agentId: AgentId,
  getAppState: () => AppState,
  setAppState: SetAppStateFn,
): void {
  const tasks = getAppState().tasks ?? {}
  for (const [taskId, task] of Object.entries(tasks)) {
    if (
      isLocalShellTask(task) &&
      task.agentId === agentId &&
      task.status === 'running'
    ) {
      logForDebugging(
        `killShellTasksForAgent: killing orphaned shell task ${taskId} (agent ${agentId} exiting)`,
      )
      void killTask(taskId, setAppState)
    }
  }
  // Purge any queued notifications addressed to this agent — its query loop
  // has exited and won't drain them. killTask fires 'killed' notifications
  // asynchronously; drop the ones already queued and any that land later sit
  // harmlessly (no consumer matches a dead agentId).
  dequeueAllMatching(cmd => cmd.agentId === agentId)
}
