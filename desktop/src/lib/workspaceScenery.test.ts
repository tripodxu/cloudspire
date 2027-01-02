import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKSPACE_SCENERY,
  WORKSPACE_SCENERY_STORAGE_KEY,
  normalizeWorkspaceScenery,
  paintDocumentWorkspaceScenery,
  readStoredWorkspaceScenery,
  subscribeWorkspaceSceneryStorage,
  writeStoredWorkspaceScenery,
} from './workspaceScenery'

describe('workspaceScenery persistence and normalization', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-workspace-scenery')
  })

  afterEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-workspace-scenery')
  })

  it('defaults missing, legacy, or malformed stored values safely to plain', () => {
    expect(readStoredWorkspaceScenery()).toBe(DEFAULT_WORKSPACE_SCENERY)
    expect(normalizeWorkspaceScenery(null)).toBe('plain')
    expect(normalizeWorkspaceScenery(undefined)).toBe('plain')
    expect(normalizeWorkspaceScenery('unknown-legacy-backdrop')).toBe('plain')
    expect(normalizeWorkspaceScenery(42)).toBe('plain')

    localStorage.setItem(WORKSPACE_SCENERY_STORAGE_KEY, 'corrupt-scene')
    expect(readStoredWorkspaceScenery()).toBe('plain')
  })

  it('persists valid scenery choices and updates document attribute', () => {
    writeStoredWorkspaceScenery('cloud')
    expect(readStoredWorkspaceScenery()).toBe('cloud')

    paintDocumentWorkspaceScenery('cloud')
    expect(document.documentElement.getAttribute('data-workspace-scenery')).toBe('cloud')

    writeStoredWorkspaceScenery('silk')
    expect(readStoredWorkspaceScenery()).toBe('silk')
    paintDocumentWorkspaceScenery('silk')
    expect(document.documentElement.getAttribute('data-workspace-scenery')).toBe('silk')
  })

  it('syncs cross-window storage events only for the scenery key', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeWorkspaceSceneryStorage(listener)
    try {
      window.dispatchEvent(new StorageEvent('storage', { key: 'other-key', newValue: 'cloud' }))
      expect(listener).not.toHaveBeenCalled()

      window.dispatchEvent(new StorageEvent('storage', { key: WORKSPACE_SCENERY_STORAGE_KEY, newValue: 'cloud' }))
      expect(listener).toHaveBeenCalledWith('cloud')

      window.dispatchEvent(new StorageEvent('storage', { key: WORKSPACE_SCENERY_STORAGE_KEY, newValue: 'invalid' }))
      expect(listener).toHaveBeenLastCalledWith('plain')
    } finally {
      unsubscribe()
    }
  })
})
