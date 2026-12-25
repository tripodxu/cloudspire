import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useUIStore } from '@/stores/uiStore'
import type { ThemeMode } from '@/types/settings'

export function applyQuickTheme(mode: ThemeMode | 'system') {
  const ui = useUIStore.getState()
  if (mode === 'system') {
    ui.setFollowSystemTheme(true)
    useCustomThemeStore.getState().syncAppliedOverlay()
    return
  }

  // Manual picks must target the active theme, not a system light/dark slot.
  if (ui.followSystemTheme) ui.setFollowSystemTheme(false)
  void useCustomThemeStore.getState().selectBuiltinTheme(mode)
  ui.setTheme(mode)
}
