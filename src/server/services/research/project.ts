import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { getClaudeConfigHomeDir } from '../../../utils/envUtils.js'
import { ApiError } from '../../middleware/errorHandler.js'
import { findNativeExplicitProjectRoot, readProjectIdentity } from '../projectIdentity.js'
import type { SessionLaunchInfo } from '../sessionService.js'
import { isSameOrInsidePathForPlatform } from '../windowsDrivePath.js'

function unavailable(): never {
  throw ApiError.notFound('Research project unavailable')
}

function hash(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export type ProjectGrant = { scopeId: string; projectKey?: string; current(): boolean; renew?(): Promise<boolean> }

// A common project identity does not grant access to either evidence store.
export function researchWorkspace(workDir: string) {
  if (!isAbsolute(workDir) || /^[\\/]{2}/.test(workDir)) unavailable()
  const home = getClaudeConfigHomeDir()
  const root = findNativeExplicitProjectRoot(workDir, readProjectIdentity(home).roots) ?? workDir
  const real = realpathSync(root)
  if (!isSameOrInsidePathForPlatform(realpathSync(workDir), real)) unavailable()
  const info = statSync(real, { bigint: true })
  if (!info.isDirectory()) unavailable()
  const key = process.platform === 'win32' ? real.toLowerCase() : real
  const projectKey = 'project-' + hash(key, String(info.dev), String(info.ino))
  return { projectKey, scopeId: hash(home, projectKey) }
}

function directory(info: SessionLaunchInfo) {
  return info.worktreeSession?.worktreePath || info.repository?.worktreePath || info.workDir
}

export async function bindSessionProject(launch: () => Promise<SessionLaunchInfo | null>, live: () => string): Promise<ProjectGrant> {
  const info = await launch()
  if (!info?.filePath) unavailable()
  const { filePath } = info
  const workDir = live() || directory(info)
  const owner = researchWorkspace(workDir)
  const file = lstatSync(filePath, { bigint: true })
  if (!file.isFile() || file.isSymbolicLink()) unavailable()
  const current = () => {
    try {
      const entry = lstatSync(filePath, { bigint: true })
      return entry.isFile() && entry.dev === file.dev && entry.ino === file.ino &&
        researchWorkspace(live() || workDir).scopeId === owner.scopeId
    } catch { return false }
  }
  return {
    ...owner, current,
    async renew() {
      // EnterWorktree may keep writing the same transcript. Its inode alone
      // cannot establish which project a live or recently detached CLI owns.
      if (live()) return current()
      const latest = await launch()
      return !!latest && latest.filePath === filePath && current() &&
        researchWorkspace(live() || directory(latest)).scopeId === owner.scopeId
    },
  }
}

export async function projectForSession(sessionId: string): Promise<ProjectGrant> {
  if (sessionId.startsWith('side-')) unavailable()
  const [{ sessionService }, { conversationService }] = await Promise.all([
    import('../sessionService.js'), import('../conversationService.js'),
  ])
  return bindSessionProject(() => sessionService.getSessionLaunchInfo(sessionId), () => conversationService.getSessionWorkDir(sessionId))
}
