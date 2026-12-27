import { lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ResearchSelection } from '../../../../shared/research.js'
import { getClaudeConfigHomeDir } from '../../../../utils/envUtils.js'
import { ApiError } from '../../../middleware/errorHandler.js'
import { findNativeExplicitProjectRoot, readProjectIdentity } from '../../projectIdentity.js'
import { readSavedProviderRuntime } from '../../providerRuntimeEnv.js'
import type { SessionLaunchInfo } from '../../sessionService.js'
import { isSameOrInsidePathForPlatform } from '../../windowsDrivePath.js'
import { fingerprint } from './artifacts.js'
import type { BoundModel } from './inference.js'
import { bindModel } from './provider.js'

export type Project = {
  principal: string
  projectKey: string
  scopeId: string
  selection?: ResearchSelection
  model?: BoundModel
  signal?: AbortSignal
  current(): boolean
  renew?(): Promise<boolean>
}

export function denied(): never {
  throw ApiError.forbidden('Research access ended')
}

function workspace(directory: string, home: string) {
  if (!isAbsolute(directory) || /^[\\/]{2}/.test(directory)) denied()
  const root = findNativeExplicitProjectRoot(directory, readProjectIdentity(home).roots) ?? directory
  const path = realpathSync(root)
  if (!isSameOrInsidePathForPlatform(realpathSync(directory), path)) denied()
  const info = statSync(path, { bigint: true })
  if (!info.isDirectory()) denied()
  const key = process.platform === 'win32' ? path.toLowerCase() : path
  return 'project-' + fingerprint(key, String(info.dev), String(info.ino))
}

type Route = { providerId?: string | null; modelId?: string }
export async function bindProject(
  launch: () => Promise<SessionLaunchInfo | null>,
  live: () => string,
  runtime: () => Route | undefined,
): Promise<Project> {
  const home = getClaudeConfigHomeDir()
  const info = await launch()
  if (!info?.filePath) denied()
  const { filePath } = info
  const record = lstatSync(filePath, { bigint: true })
  if (!record.isFile() || record.isSymbolicLink()) denied()
  const directory = (entry: SessionLaunchInfo) => live() || entry.worktreeSession?.worktreePath ||
    entry.repository?.worktreePath || entry.workDir
  const projectKey = workspace(directory(info), home)
  const route = (entry: SessionLaunchInfo) => {
    const choice = runtime()
    const id = choice ? choice.providerId : entry.runtimeProviderId
    const provider = id ? readSavedProviderRuntime(home, id)?.provider : undefined
    const model = (choice ? choice.modelId : entry.runtimeModelId) || provider?.models.main
    return { id, provider, model }
  }
  const initial = route(info)
  const signature = fingerprint(initial)
  const current = () => {
    try {
      const entry = lstatSync(filePath, { bigint: true })
      return home === getClaudeConfigHomeDir() && entry.isFile() && entry.dev === record.dev && entry.ino === record.ino &&
        workspace(directory(info), home) === projectKey && signature === fingerprint(route(info))
    } catch { return false }
  }
  return {
    principal: fingerprint('local-desktop', home), projectKey, scopeId: fingerprint(home, projectKey),
    model: initial.provider && initial.model ? bindModel(initial.provider, initial.model, current) : undefined,
    current,
    async renew() {
      const latest = await launch()
      return !!latest && latest.filePath === filePath && current() && workspace(directory(latest), home) === projectKey &&
        signature === fingerprint(route(latest))
    },
  }
}

export async function projectForSession(sessionId: string): Promise<Project> {
  if (sessionId.startsWith('side-')) denied()
  const [{ sessionService }, { conversationService }] = await Promise.all([
    import('../../sessionService.js'), import('../../conversationService.js'),
  ])
  return bindProject(
    () => sessionService.getSessionLaunchInfo(sessionId),
    () => conversationService.getSessionWorkDir(sessionId),
    () => conversationService.getSessionRuntimeSelection(sessionId),
  )
}
