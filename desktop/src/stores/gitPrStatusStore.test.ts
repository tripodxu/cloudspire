import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionGitPrStatus } from '@/api/sessions'

const getGitPrStatusesMock = vi.hoisted(() => vi.fn())

vi.mock('@/api/sessions', () => ({
  sessionsApi: {
    getGitPrStatuses: getGitPrStatusesMock,
  },
}))

import { useGitPrStatusStore } from './gitPrStatusStore'

function makeStatus(overrides: Partial<SessionGitPrStatus> = {}): SessionGitPrStatus {
  return {
    sessionId: 's1',
    workDir: '/workspace/cloudspire',
    isGitRepo: true,
    branch: 'release/v0.9.5',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc1234',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: false,
    repoFullName: 'tripodxu/cloudspire',
    state: 'pr_open_pending',
    pr: {
      number: 2166,
      url: 'https://github.com/tripodxu/cloudspire/pull/2166',
      title: 'release: v0.9.5',
      state: 'open',
      isDraft: false,
      baseBranch: 'main',
      headBranch: 'release/v0.9.5',
      headSha: 'abc1234',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      reviewDecision: null,
      canMerge: false,
      ciStatus: 'pending',
      checks: [],
      checksSummary: { total: 20, passed: 4, failed: 0, pending: 16, failedNames: [] },
      mergedAt: null,
    },
    updatedAt: 1_000,
    ghAvailable: true,
    ...overrides,
  }
}

describe('gitPrStatusStore', () => {
  beforeEach(() => {
    getGitPrStatusesMock.mockReset()
    useGitPrStatusStore.getState().clearStatuses()
  })

  afterEach(() => {
    useGitPrStatusStore.getState().clearStatuses()
  })

  it('shares a same-turn refresh from the sidebar and the active tab, but never a later refresh', async () => {
    const { fetchStatuses } = useGitPrStatusStore.getState()
    let finish!: (value: unknown) => void
    getGitPrStatusesMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValue({ statuses: { s1: makeStatus({ updatedAt: 3000 }) } })
    const sidebar = fetchStatuses(['s1'], { force: true })
    const tab = fetchStatuses(['s1'], { force: true })
    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(1)
    expect(useGitPrStatusStore.getState().refreshingSessionIds.s1).toBe(true)
    await Promise.resolve()
    await fetchStatuses(['s1'], { force: true })
    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(2)
    finish({ statuses: { s1: makeStatus({ updatedAt: 1000 }) } })
    await Promise.all([sidebar, tab])
    expect(useGitPrStatusStore.getState().statusesBySessionId.s1?.updatedAt).toBe(3000)
    expect(useGitPrStatusStore.getState().refreshingSessionIds.s1).toBeUndefined()
  })

  it('keeps cancellation, forced refresh, and server changes independent', async () => {
    const { fetchStatuses, clearStatuses } = useGitPrStatusStore.getState()
    getGitPrStatusesMock.mockResolvedValue({ statuses: { s1: makeStatus() } })
    const controller = new AbortController()
    const pending = [
      fetchStatuses(['s1']),
      fetchStatuses(['s1'], { signal: controller.signal }),
      fetchStatuses(['s1'], { force: true }),
    ]
    controller.abort()
    clearStatuses()
    await Promise.all([...pending, fetchStatuses(['s1'], { force: true })])
    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(4)
    expect(useGitPrStatusStore.getState().statusesBySessionId.s1).toEqual(makeStatus())
  })

  it('propagates fresher live checkout snapshots to sibling cached sessions sharing the same workDir', async () => {
    const olderS1 = makeStatus({ sessionId: 's1', updatedAt: 1_000 })
    const olderS2 = makeStatus({ sessionId: 's2', updatedAt: 1_000 })
    const plannedUnmaterialized = makeStatus({
      sessionId: 's-planned',
      workDir: '/workspace/cloudspire',
      branch: 'feat/planned',
      headSha: null,
      state: 'branch_local',
      pr: null,
      updatedAt: 1_000,
    })
    const separateWorktree = makeStatus({
      sessionId: 's-wt',
      workDir: '/workspace/cloudspire/.claude/worktrees/desktop-main-111',
      branch: 'main',
      isDefaultBranch: true,
      state: 'default_clean',
      pr: null,
      updatedAt: 1_000,
    })

    useGitPrStatusStore.setState({
      statusesBySessionId: {
        s1: olderS1,
        s2: olderS2,
        's-planned': plannedUnmaterialized,
        's-wt': separateWorktree,
      },
    })

    // Single-session force refresh advances CI from 4/20 to 5/20 on s1 only.
    const fresherS1 = makeStatus({
      sessionId: 's1',
      workDir: '/workspace/cloudspire/',
      updatedAt: 2_000,
      pr: {
        ...olderS1.pr!,
        checksSummary: { total: 20, passed: 5, failed: 0, pending: 15, failedNames: [] },
      },
    })
    getGitPrStatusesMock.mockResolvedValueOnce({ statuses: { s1: fresherS1 } })

    await useGitPrStatusStore.getState().fetchStatuses(['s1'], { force: true })

    const next = useGitPrStatusStore.getState().statusesBySessionId
    expect(next.s1?.pr?.checksSummary.passed).toBe(5)
    // Sibling main-workspace session syncs automatically instead of staying stale at 4/20.
    expect(next.s2?.pr?.checksSummary.passed).toBe(5)
    expect(next.s2?.sessionId).toBe('s2')
    expect(next.s2?.updatedAt).toBe(2_000)
    // Planned unmaterialized worktree (headSha === null) and isolated worktree remain untouched.
    expect(next['s-planned']?.branch).toBe('feat/planned')
    expect(next['s-planned']?.pr).toBeNull()
    expect(next['s-wt']?.branch).toBe('main')
  })

  it('does not overwrite a newer cached sibling status with a stale response', async () => {
    const newerS2 = makeStatus({
      sessionId: 's2',
      updatedAt: 3_000,
      pr: {
        ...makeStatus().pr!,
        checksSummary: { total: 20, passed: 8, failed: 0, pending: 12, failedNames: [] },
      },
    })
    useGitPrStatusStore.setState({
      statusesBySessionId: { s2: newerS2 },
    })

    getGitPrStatusesMock.mockResolvedValueOnce({
      statuses: { s1: makeStatus({ sessionId: 's1', updatedAt: 2_000 }) },
    })

    await useGitPrStatusStore.getState().fetchStatuses(['s1'])

    const next = useGitPrStatusStore.getState().statusesBySessionId
    expect(next.s2?.pr?.checksSummary.passed).toBe(8)
    expect(next.s2?.updatedAt).toBe(3_000)
  })
})
