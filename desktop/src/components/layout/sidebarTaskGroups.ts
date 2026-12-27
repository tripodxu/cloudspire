import type { SessionListItem } from '../../types/session'

/**
 * 任务视图的分段。`pinned` 是置顶段，`running` 是状态段，其余五段是「最后活动时间」
 * 的自然日分桶。顺序即渲染顺序。
 */
export type SidebarTaskGroupId =
  | 'pinned'
  | 'running'
  | 'today'
  | 'yesterday'
  | 'last7Days'
  | 'last30Days'
  | 'earlier'

export type SidebarTaskGroup = {
  id: SidebarTaskGroupId
  sessions: SessionListItem[]
}

const TIME_GROUP_ORDER: readonly SidebarTaskGroupId[] = [
  'today',
  'yesterday',
  'last7Days',
  'last30Days',
  'earlier',
]

const DAY_MS = 24 * 60 * 60 * 1000
const WINDOWS_DRIVE_PATH_PATTERN = /^[a-zA-Z]:(?:\/|$)/
const WINDOWS_UNC_PATH_PATTERN = /^\/\/[^/]/

export function getSessionProjectKey(session: SessionListItem): string {
  return session.projectRoot || session.workDir || session.projectPath || 'unknown'
}

export function isWindowsPathLike(pathLike: string): boolean {
  const withSlashes = pathLike.replace(/\\/g, '/')
  return WINDOWS_DRIVE_PATH_PATTERN.test(withSlashes) || WINDOWS_UNC_PATH_PATTERN.test(withSlashes)
}

/**
 * Canonical comparison key for project paths. Unifies `\` to `/`, collapses
 * duplicate internal slashes on Windows paths while preserving leading `//`
 * for UNC paths, strips trailing slashes while keeping POSIX root as `/` and
 * Windows drive roots as `d:/`, and lowercases only Windows drive and UNC paths
 * using ASCII/en-US semantics. Keep `normalizePathForCompare` when display
 * casing must be preserved.
 */
export function normalizePathKey(pathLike: string): string {
  const withSlashes = pathLike.replace(/\\/g, '/')
  const isUnc = WINDOWS_UNC_PATH_PATTERN.test(withSlashes)
  const isWindowsPath = WINDOWS_DRIVE_PATH_PATTERN.test(withSlashes) || isUnc
  if (!isWindowsPath) {
    const normalized = normalizePathForCompare(pathLike)
    if (!normalized) return /^\/+$/.test(pathLike) ? '/' : ''
    return normalized
  }
  let normalized = withSlashes.replace(/\/{2,}/g, '/')
  if (isUnc && !normalized.startsWith('//')) normalized = `/${normalized}`
  normalized = normalized.replace(/\/+$/, '')
  if (/^[a-zA-Z]:$/.test(normalized)) normalized = `${normalized}/`
  return normalized.toLocaleLowerCase('en-US')
}

export function getSessionProjectCompareKey(session: SessionListItem): string {
  return normalizePathKey(getSessionProjectKey(session))
}

export function projectTitle(pathLike: string | null | undefined): string {
  if (!pathLike) return 'Unknown project'
  const normalized = pathLike.replace(/[\\/]+$/, '')
  const segments = normalized.split(/[\\/]/).filter(Boolean)
  const last = segments[segments.length - 1]
  if (last) return last
  return normalized || 'Unknown project'
}

export function normalizePathForCompare(pathLike: string): string {
  return pathLike.replace(/\\/g, '/').replace(/\/+$/, '')
}

/**
 * macOS exposes `/var`, `/tmp` and `/etc` through symlinks into `/private`, and
 * the two halves of a session can disagree about which spelling they carry:
 * the project root is resolved through git (real path), the work dir is kept
 * as the user's shell typed it. Treat the two spellings as one place, or every
 * session under a temp directory reads as a separate worktree.
 */
function stripPrivateAlias(pathLike: string): string {
  return pathLike.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, '')
}

export function isSameOrChildPath(childPath: string, parentPath: string): boolean {
  const child = stripPrivateAlias(normalizePathKey(childPath))
  const parent = stripPrivateAlias(normalizePathKey(parentPath))
  if (!child || !parent) return false
  const prefix = parent.endsWith('/') ? parent : `${parent}/`
  return child === parent || child.startsWith(prefix)
}

export function isWorktreeSession(session: SessionListItem): boolean {
  if (!session.workDir) return false
  if (/[\\/]\.claude[\\/]worktrees[\\/]/.test(session.workDir)) return true
  if (!session.projectRoot || normalizePathKey(session.workDir) === normalizePathKey(session.projectRoot)) return false
  return !isSameOrChildPath(session.workDir, session.projectRoot)
}

export function getSessionWorktreeName(session: SessionListItem): string | null {
  if (!isWorktreeSession(session) || !session.workDir) return null
  const match = session.workDir.match(/[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/)
  if (match?.[1]) return match[1]
  return projectTitle(session.workDir)
}

/**
 * 任务行第二行显示的所属目录名。与 `groupByProject` 的组标题同一套口径：
 * 用户改过名就用改过的名字，否则取路径末段。
 */
export function getSessionWorkspaceLabel(
  session: SessionListItem,
  displayNameForProject: (projectKey: string) => string | null,
): string {
  const projectKey = getSessionProjectKey(session)
  const displayName = displayNameForProject(projectKey)
  if (displayName) return displayName
  return projectTitle(session.projectRoot || session.workDir || projectKey)
}

export function getSessionModifiedTime(session: SessionListItem): number {
  const timestamp = new Date(session.modifiedAt ?? 0).getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * 把会话切成任务视图的分段。置顶会话只出现在顶部的 `pinned` 段（保持置顶顺序），
 * 其余正在跑的会话只出现在 `running` 段，不再按时间重复一次。空段不产出，调用方可以直接 map。
 */
export function buildSidebarTaskGroups(
  sessions: SessionListItem[],
  runningSessionIds: ReadonlySet<string>,
  now: number,
  pinnedSessionIds: readonly string[] = [],
): SidebarTaskGroup[] {
  const pinnedOrder = new Map<string, number>()
  for (const id of pinnedSessionIds) {
    if (!pinnedOrder.has(id)) pinnedOrder.set(id, pinnedOrder.size)
  }

  type TimedSession = { session: SessionListItem; modifiedAtMs: number }
  const pinned: SessionListItem[] = []
  const running: TimedSession[] = []
  const buckets = new Map<SidebarTaskGroupId, TimedSession[]>()
  const nowDayStart = startOfLocalDay(now)

  for (const session of sessions) {
    if (pinnedOrder.has(session.id)) {
      pinned.push(session)
      continue
    }
    const modifiedAtMs = getSessionModifiedTime(session)
    if (runningSessionIds.has(session.id)) {
      running.push({ session, modifiedAtMs })
      continue
    }
    // 按本地自然日分组。夏令时切换会让相邻零点相差 23 或 25 小时。
    const daysAgo = Math.round((nowDayStart - startOfLocalDay(modifiedAtMs)) / DAY_MS)
    const groupId: SidebarTaskGroupId =
      daysAgo <= 0 ? 'today'
        : daysAgo === 1 ? 'yesterday'
          : daysAgo <= 7 ? 'last7Days'
            : daysAgo <= 30 ? 'last30Days'
              : 'earlier'
    const items = buckets.get(groupId)
    if (items) items.push({ session, modifiedAtMs })
    else buckets.set(groupId, [{ session, modifiedAtMs }])
  }

  const sortBucket = (entries: TimedSession[]): SessionListItem[] => {
    entries.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs)
    return entries.map((entry) => entry.session)
  }

  const groups: SidebarTaskGroup[] = []
  if (pinned.length > 0) {
    groups.push({
      id: 'pinned',
      sessions: [...pinned].sort((a, b) => (pinnedOrder.get(a.id) ?? 0) - (pinnedOrder.get(b.id) ?? 0)),
    })
  }
  if (running.length > 0) {
    groups.push({ id: 'running', sessions: sortBucket(running) })
  }
  for (const groupId of TIME_GROUP_ORDER) {
    const items = buckets.get(groupId)
    if (items && items.length > 0) {
      groups.push({ id: groupId, sessions: sortBucket(items) })
    }
  }
  return groups
}
