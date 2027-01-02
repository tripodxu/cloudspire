export const WORKSPACE_SCENERIES = ['plain', 'cloud', 'silk'] as const

export type WorkspaceScenery = (typeof WORKSPACE_SCENERIES)[number]

export const WORKSPACE_SCENERY_STORAGE_KEY = 'cloudspire-workspace-scenery'
export const DEFAULT_WORKSPACE_SCENERY: WorkspaceScenery = 'plain'

export function normalizeWorkspaceScenery(value: unknown): WorkspaceScenery {
  if (value === 'cloud' || value === 'silk' || value === 'plain') {
    return value
  }
  return DEFAULT_WORKSPACE_SCENERY
}

export function readStoredWorkspaceScenery(storage: Pick<Storage, 'getItem'> | null = defaultStorage()): WorkspaceScenery {
  if (!storage) return DEFAULT_WORKSPACE_SCENERY
  try {
    return normalizeWorkspaceScenery(storage.getItem(WORKSPACE_SCENERY_STORAGE_KEY))
  } catch {
    return DEFAULT_WORKSPACE_SCENERY
  }
}

export function writeStoredWorkspaceScenery(
  scenery: WorkspaceScenery,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(WORKSPACE_SCENERY_STORAGE_KEY, normalizeWorkspaceScenery(scenery))
  } catch {
    // localStorage unavailable or quota exceeded
  }
}

export function paintDocumentWorkspaceScenery(scenery: WorkspaceScenery): void {
  if (typeof document === 'undefined') return
  const normalized = normalizeWorkspaceScenery(scenery)
  document.documentElement.setAttribute('data-workspace-scenery', normalized)
}

export function subscribeWorkspaceSceneryStorage(listener: (scenery: WorkspaceScenery) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== WORKSPACE_SCENERY_STORAGE_KEY) return
    listener(normalizeWorkspaceScenery(event.newValue ?? readStoredWorkspaceScenery()))
  }
  window.addEventListener('storage', handleStorage)
  return () => window.removeEventListener('storage', handleStorage)
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}
