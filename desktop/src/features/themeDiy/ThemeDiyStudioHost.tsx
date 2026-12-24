import { Suspense, lazy } from 'react'
import { useCustomThemeStore } from '@/stores/customThemeStore'

const ThemeDiyStudio = lazy(() =>
  import('./ThemeDiyStudio').then((mod) => ({ default: mod.ThemeDiyStudio })),
)

export function ThemeDiyStudioHost() {
  const studioOpen = useCustomThemeStore((s) => s.studioOpen)
  const closeStudio = useCustomThemeStore((s) => s.closeStudio)

  if (!studioOpen) return null

  return (
    <aside
      data-testid="theme-diy-drawer"
      className="fixed top-[var(--titlebar-height)] right-3 bottom-3 z-[var(--z-drawer)] flex w-[min(460px,calc(100vw-24px))] flex-col overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-border-strong)] bg-[var(--color-surface)] shadow-[var(--shadow-overlay)]"
    >
      <Suspense fallback={null}>
        <ThemeDiyStudio visible={studioOpen} onClose={closeStudio} />
      </Suspense>
    </aside>
  )
}
