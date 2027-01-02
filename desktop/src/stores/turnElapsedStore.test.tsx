import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useTurnElapsedStore } from './turnElapsedStore'
import { getAttachedTasksForSession, useTaskStore } from './taskStore'
import { getSessionById } from './sessionStore'
import { useWorkspaceContentStore } from './workspaceContentStore'
import { useWorkspaceReviewStore } from './workspaceReviewStore'
import { SidebarTaskList } from '../components/layout/SidebarTaskList'
import type { SessionListItem } from '../types/session'
import type { CronTask } from '../types/task'

function makeSession(index: number): SessionListItem {
  return {
    id: `session-${index}`,
    title: `Session ${index}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    modifiedAt: new Date(1_767_225_600_000 - index * 60_000).toISOString(),
    messageCount: 1,
    projectPath: '-repo',
    workDir: '/repo',
    workDirExists: true,
  }
}

describe('Wave 7 renderer optimizations', () => {
  it('tracks 1 Hz turn elapsed ticks in useTurnElapsedStore without mutating unrelated sessions', () => {
    useTurnElapsedStore.setState({ elapsedBySession: {} })
    const listener = vi.fn()
    const unsubscribe = useTurnElapsedStore.subscribe(listener)
    try {
      useTurnElapsedStore.getState().setElapsed('s1', 1)
      useTurnElapsedStore.getState().setElapsed('s1', 1) // no-op when unchanged
      expect(listener).toHaveBeenCalledTimes(1)
      expect(useTurnElapsedStore.getState().elapsedBySession.s1).toBe(1)

      useTurnElapsedStore.getState().clearElapsed('s1')
      expect(useTurnElapsedStore.getState().elapsedBySession.s1).toBeUndefined()
    } finally {
      unsubscribe()
    }
  })

  it('indexes attached tasks per session with stable empty references', () => {
    const tasks: CronTask[] = [
      {
        id: 't1',
        name: 'Nightly',
        prompt: 'Check',
        cron: '0 0 * * *',
        createdAt: 1,
        enabled: true,
        execution: { kind: 'session', targetSessionId: 'sess-a' },
      },
    ]
    useTaskStore.setState({ tasks })
    const hitA1 = getAttachedTasksForSession(tasks, 'sess-a')
    const hitA2 = getAttachedTasksForSession(tasks, 'sess-a')
    const missB1 = getAttachedTasksForSession(tasks, 'sess-b')
    const missB2 = getAttachedTasksForSession(tasks, 'sess-c')
    expect(hitA1).toHaveLength(1)
    expect(hitA1).toBe(hitA2)
    expect(missB1).toHaveLength(0)
    expect(missB1).toBe(missB2)
  })

  it('provides O(1) WeakMap session lookup via getSessionById', () => {
    const list = Array.from({ length: 100 }, (_, i) => makeSession(i))
    expect(getSessionById(list, 'session-42')?.title).toBe('Session 42')
    expect(getSessionById(list, 'missing')).toBeUndefined()
  })

  it('virtualizes SidebarTaskList when session count exceeds threshold', () => {
    const sessions = Array.from({ length: 120 }, (_, i) => makeSession(i))
    const { container } = render(
      <SidebarTaskList
        groups={[{ id: 'today', sessions }]}
        activeTabId={null}
        runningSessionIds={new Set()}
        attentionSessionIds={new Set()}
        selectedSessionIds={new Set()}
        isBatchMode={false}
        renamingId={null}
        renameValue=""
        workspaceLabelFor={() => 'repo'}
        onRenameChange={() => {}}
        onFinishRename={() => {}}
        onCancelRename={() => {}}
        onSessionClick={() => {}}
        onSessionContextMenu={() => {}}
        t={(key) => key}
      />,
    )

    const root = container.querySelector('[data-testid="sidebar-task-list"]')
    expect(root?.getAttribute('data-virtualized')).toBe('true')
    const renderedRows = container.querySelectorAll('[data-sidebar-session-id]')
    expect(renderedRows.length).toBeGreaterThan(0)
    expect(renderedRows.length).toBeLessThan(60)
  })

  it('evicts unmounted workspace files, trees, and cached review diffs on cloudspire:trim-memory-cache', () => {
    useWorkspaceContentStore.setState({
      filesByKey: {
        'sess-idle::a.ts': { path: 'a.ts', state: 'ok', content: 'x'.repeat(1024) },
      },
      treeByKey: {
        'sess-idle::': { state: 'ok', path: '', entries: [], truncated: false },
      },
    })
    useWorkspaceReviewStore.setState({
      byKey: {
        'sess-idle::unstaged': {
          status: null,
          loading: false,
          error: null,
          stale: false,
          readOnly: false,
          diffsByPath: {
            'a.ts': {
              state: 'ok',
              source: { kind: 'unstaged' },
              snapshot: 'snap',
              path: 'a.ts',
              diff: 'diff --git a/a.ts b/a.ts',
            },
          },
          diffLoadingByPath: {},
          viewedPaths: [],
          viewedSnapshot: null,
          lastBackupDir: null,
          lastDeletedPaths: [],
        },
      },
    })

    window.dispatchEvent(new CustomEvent('cloudspire:trim-memory-cache', { detail: { sessionId: 'sess-idle' } }))

    expect(useWorkspaceContentStore.getState().filesByKey['sess-idle::a.ts']).toBeUndefined()
    expect(useWorkspaceContentStore.getState().treeByKey['sess-idle::']).toBeUndefined()
    expect(useWorkspaceReviewStore.getState().byKey['sess-idle::unstaged']?.diffsByPath).toEqual({})
  })
})
