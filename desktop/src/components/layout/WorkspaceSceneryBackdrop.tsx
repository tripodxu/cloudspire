import cloudseaUrl from '@/assets/scenery/cloudsea.webp'
import moonriseUrl from '@/assets/scenery/moonrise.webp'
import { useAppliedCustomThemeVisuals } from '@/features/themeDiy/themeVisualAssets'
import { useUIStore } from '@/stores/uiStore'
import { isDarkTheme } from '@/types/settings'

export type WorkspaceSceneryBackdropProps = {
  /**
   * True when the user is reading an active conversation or settings page.
   * Softens the backdrop so foreground text keeps full WCAG reading contrast.
   */
  reading: boolean
}

/**
 * Ambient workspace scenery layer for the main canvas.
 *
 * Defaults to `plain` (renders nothing, zero image decode). Yields silently
 * when a custom DIY theme already defines its own canvas wallpaper so the two
 * layers never collide.
 */
export function WorkspaceSceneryBackdrop({ reading }: WorkspaceSceneryBackdropProps) {
  const scenery = useUIStore((s) => s.workspaceScenery)
  const dark = useUIStore((s) => isDarkTheme(s.theme))
  const customVisuals = useAppliedCustomThemeVisuals()

  const customCanvasWallpaper = Boolean(
    customVisuals?.wallpaper &&
    (customVisuals.wallpaper.scope === undefined ||
      customVisuals.wallpaper.scope === 'canvas' ||
      customVisuals.wallpaper.scope === 'both'),
  )

  if (scenery === 'plain' || customCanvasWallpaper) {
    return null
  }

  return (
    <div
      aria-hidden="true"
      data-testid="workspace-scenery-backdrop"
      data-scenery={scenery}
      data-reading={reading ? 'true' : 'false'}
      className="workspace-scenery-backdrop pointer-events-none absolute inset-0 z-0 select-none overflow-hidden"
    >
      {scenery === 'cloud' ? (
        <>
          <img
            src={dark ? moonriseUrl : cloudseaUrl}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            className="workspace-scenery-image h-full w-full object-cover object-bottom"
          />
          <div className="workspace-scenery-sky-veil absolute inset-0" />
        </>
      ) : (
        <div className="workspace-scenery-silk absolute inset-0" />
      )}
    </div>
  )
}
