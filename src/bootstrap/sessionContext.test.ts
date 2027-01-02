import { describe, expect, test } from 'bun:test'
import { asSessionId } from '../types/ids.js'
import {
  createSessionContext,
  getSessionContext,
  hasActiveSessionContext,
  runWithSessionContext,
} from './sessionContext.js'
import {
  getCwdState,
  getLastInteractionTime,
  getOriginalCwd,
  getProjectRoot,
  getSessionId,
  getSessionProjectDir,
  setCwdState,
  setOriginalCwd,
  setProjectRoot,
  switchSession,
  updateLastInteractionTime,
} from './state.js'

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe('Stage B in-process SessionContext (AsyncLocalStorage)', () => {
  test('falls back transparently to module STATE outside runWithSessionContext', () => {
    expect(hasActiveSessionContext()).toBe(false)
    expect(getSessionContext()).toBeUndefined()

    const baselineSessionId = getSessionId()
    const baselineOriginalCwd = getOriginalCwd()
    const baselineProjectRoot = getProjectRoot()
    const baselineCwd = getCwdState()

    expect(typeof baselineSessionId).toBe('string')
    expect(baselineSessionId.length).toBeGreaterThan(0)
    expect(typeof baselineOriginalCwd).toBe('string')
    expect(typeof baselineProjectRoot).toBe('string')
    expect(typeof baselineCwd).toBe('string')
  })

  test('isolates 3 concurrent async sessions across await boundaries without leaking into STATE or siblings', async () => {
    const outerSessionId = getSessionId()
    const outerOriginalCwd = getOriginalCwd()
    const outerProjectRoot = getProjectRoot()
    const outerCwd = getCwdState()
    const outerProjectDir = getSessionProjectDir()

    const specs = [
      {
        initialId: asSessionId('session-alpha-1'),
        switchedId: asSessionId('session-alpha-2'),
        switchedProjectDir: '/projects/alpha-switched',
        originalCwd: '/workspaces/alpha',
        updatedOriginalCwd: '/workspaces/alpha/worktree-1',
        projectRoot: '/workspaces/alpha-root',
        updatedProjectRoot: '/workspaces/alpha-root-v2',
        cwd: '/workspaces/alpha/pkg-a',
        updatedCwd: '/workspaces/alpha/pkg-a/src',
        env: { SESSION_TAG: 'alpha', API_SLOT: '1' },
        delayBeforeMutateMs: 15,
        delayAfterMutateMs: 25,
      },
      {
        initialId: asSessionId('session-beta-1'),
        switchedId: asSessionId('session-beta-2'),
        switchedProjectDir: '/projects/beta-switched',
        originalCwd: '/workspaces/beta',
        updatedOriginalCwd: '/workspaces/beta/worktree-2',
        projectRoot: '/workspaces/beta-root',
        updatedProjectRoot: '/workspaces/beta-root-v2',
        cwd: '/workspaces/beta/pkg-b',
        updatedCwd: '/workspaces/beta/pkg-b/lib',
        env: { SESSION_TAG: 'beta', API_SLOT: '2' },
        delayBeforeMutateMs: 5,
        delayAfterMutateMs: 30,
      },
      {
        initialId: asSessionId('session-gamma-1'),
        switchedId: asSessionId('session-gamma-2'),
        switchedProjectDir: '/projects/gamma-switched',
        originalCwd: '/workspaces/gamma',
        updatedOriginalCwd: '/workspaces/gamma/worktree-3',
        projectRoot: '/workspaces/gamma-root',
        updatedProjectRoot: '/workspaces/gamma-root-v2',
        cwd: '/workspaces/gamma/pkg-c',
        updatedCwd: '/workspaces/gamma/pkg-c/tests',
        env: { SESSION_TAG: 'gamma', API_SLOT: '3' },
        delayBeforeMutateMs: 25,
        delayAfterMutateMs: 10,
      },
    ]

    const results = await Promise.all(
      specs.map(spec => {
        const ctx = createSessionContext({
          sessionId: spec.initialId,
          originalCwd: spec.originalCwd,
          projectRoot: spec.projectRoot,
          cwd: spec.cwd,
          env: spec.env,
          startTime: 1000,
          lastInteractionTime: 1000,
        })

        return runWithSessionContext(ctx, async () => {
          expect(hasActiveSessionContext()).toBe(true)
          expect(getSessionContext()).toBe(ctx)
          expect(getSessionId()).toBe(spec.initialId)
          expect(getOriginalCwd()).toBe(spec.originalCwd)
          expect(getProjectRoot()).toBe(spec.projectRoot)
          expect(getCwdState()).toBe(spec.cwd)
          expect(getSessionContext()?.env.SESSION_TAG).toBe(spec.env.SESSION_TAG)

          // Yield across async boundary while siblings run and mutate their own state
          await delay(spec.delayBeforeMutateMs)

          // Verify nothing was clobbered by sibling sessions
          expect(getSessionId()).toBe(spec.initialId)
          expect(getOriginalCwd()).toBe(spec.originalCwd)
          expect(getProjectRoot()).toBe(spec.projectRoot)
          expect(getCwdState()).toBe(spec.cwd)
          expect(getSessionContext()?.env.API_SLOT).toBe(spec.env.API_SLOT)

          // Mutate all session-scoped fields via bootstrap/state.ts accessors
          switchSession(spec.switchedId, spec.switchedProjectDir)
          setOriginalCwd(spec.updatedOriginalCwd)
          setProjectRoot(spec.updatedProjectRoot)
          setCwdState(spec.updatedCwd)
          getSessionContext()!.env.MUTATED = spec.env.SESSION_TAG
          updateLastInteractionTime(true)

          // Yield again so siblings interleave after our mutations
          await delay(spec.delayAfterMutateMs)

          return {
            sessionId: getSessionId(),
            sessionProjectDir: getSessionProjectDir(),
            originalCwd: getOriginalCwd(),
            projectRoot: getProjectRoot(),
            cwd: getCwdState(),
            env: { ...getSessionContext()!.env },
            lastInteractionTime: getLastInteractionTime(),
          }
        })
      }),
    )

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!
      const res = results[i]!
      expect(res.sessionId).toBe(spec.switchedId)
      expect(res.sessionProjectDir).toBe(spec.switchedProjectDir)
      expect(res.originalCwd).toBe(spec.updatedOriginalCwd)
      expect(res.projectRoot).toBe(spec.updatedProjectRoot)
      expect(res.cwd).toBe(spec.updatedCwd)
      expect(res.env).toEqual({
        ...spec.env,
        MUTATED: spec.env.SESSION_TAG,
      })
      expect(res.lastInteractionTime).toBeGreaterThan(1000)
    }

    // Outer module STATE must be completely untouched
    expect(hasActiveSessionContext()).toBe(false)
    expect(getSessionId()).toBe(outerSessionId)
    expect(getOriginalCwd()).toBe(outerOriginalCwd)
    expect(getProjectRoot()).toBe(outerProjectRoot)
    expect(getCwdState()).toBe(outerCwd)
    expect(getSessionProjectDir()).toBe(outerProjectDir)
  })

  test('clones env on creation so mutating caller object does not affect session context', () => {
    const callerEnv: Record<string, string | undefined> = { TOKEN: 'v1' }
    const ctx = createSessionContext({
      originalCwd: '/tmp/session-env-test',
      env: callerEnv,
    })
    callerEnv.TOKEN = 'mutated-outside'

    runWithSessionContext(ctx, () => {
      expect(getSessionContext()?.env.TOKEN).toBe('v1')
    })
  })
})
