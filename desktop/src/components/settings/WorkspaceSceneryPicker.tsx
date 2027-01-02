import type { KeyboardEvent } from 'react'
import { Check } from 'lucide-react'
import cloudseaUrl from '@/assets/scenery/cloudsea.webp'
import moonriseUrl from '@/assets/scenery/moonrise.webp'
import { useTranslation, type TranslationKey } from '@/i18n'
import { cx } from '@/lib/cx'
import { WORKSPACE_SCENERIES, type WorkspaceScenery } from '@/lib/workspaceScenery'
import { useUIStore } from '@/stores/uiStore'
import { isDarkTheme } from '@/types/settings'

const SCENERY_LABELS: Record<WorkspaceScenery, TranslationKey> = {
  plain: 'settings.general.appearance.sceneryPlain',
  cloud: 'settings.general.appearance.sceneryCloud',
  silk: 'settings.general.appearance.scenerySilk',
}

export type WorkspaceSceneryPickerProps = {
  compact?: boolean
  className?: string
}

/**
 * Miniature 3-card scenery selector shared by Quick Settings and Appearance
 * Settings. Uses pure Porcelain tokens and standard ARIA radiogroup semantics.
 */
export function WorkspaceSceneryPicker({ compact = false, className }: WorkspaceSceneryPickerProps) {
  const t = useTranslation()
  const scenery = useUIStore((s) => s.workspaceScenery)
  const setWorkspaceScenery = useUIStore((s) => s.setWorkspaceScenery)
  const dark = useUIStore((s) => isDarkTheme(s.theme))

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % WORKSPACE_SCENERIES.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + WORKSPACE_SCENERIES.length) % WORKSPACE_SCENERIES.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = WORKSPACE_SCENERIES.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const next = WORKSPACE_SCENERIES[nextIndex]!
    setWorkspaceScenery(next)
    const container = event.currentTarget.parentElement
    const buttons = container?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    buttons?.[nextIndex]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={t('settings.general.appearance.sceneryTitle')}
      data-testid="workspace-scenery-picker"
      className={cx('grid grid-cols-3', compact ? 'gap-2.5' : 'gap-3.5', className)}
    >
      {WORKSPACE_SCENERIES.map((id, index) => {
        const selected = scenery === id
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            data-testid={`workspace-scenery-option-${id}`}
            onClick={() => setWorkspaceScenery(id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cx(
              'group flex flex-col items-center gap-1.5 text-center focus-visible:outline-none',
              compact ? 'text-[12px]' : 'text-[13px]',
              selected
                ? 'font-semibold text-[var(--color-brand)]'
                : 'font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]',
            )}
          >
            <span
              className={cx(
                'workspace-scenery-thumb relative block w-full overflow-hidden rounded-[var(--radius-lg)] border transition-all duration-150',
                'group-focus-visible:ring-2 group-focus-visible:ring-[var(--color-border-focus)] group-focus-visible:ring-offset-1',
                compact ? 'aspect-[16/10]' : 'aspect-[21/10]',
                selected
                  ? 'border-[var(--color-brand)] ring-2 ring-[var(--color-brand)]'
                  : 'border-[var(--color-border-strong)] group-hover:border-[var(--color-outline)]',
              )}
              data-thumb-scene={id}
            >
              {id === 'cloud' ? (
                <img
                  src={dark ? moonriseUrl : cloudseaUrl}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover object-bottom"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={cx(
                    'block h-full w-full',
                    id === 'silk' ? 'workspace-scenery-silk' : 'workspace-scenery-plain-preview',
                  )}
                />
              )}

              {/* Miniature floating composer silhouette to preview surface contrast */}
              <span
                aria-hidden="true"
                className="workspace-scenery-mock absolute inset-x-[20%] inset-y-[32%] flex items-end justify-between rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-dialog)] px-1.5 py-1 shadow-[var(--shadow-card)]"
              >
                <span className="h-1 w-[36%] rounded-full bg-[var(--color-border-strong)]" />
                <span className="h-2 w-2 rounded-full bg-[var(--color-brand)]" />
              </span>

              {selected && (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 bottom-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-brand)] text-[var(--color-btn-primary-fg)] shadow-[var(--shadow-raised)]"
                >
                  <Check size={11} strokeWidth={2.25} />
                </span>
              )}
            </span>
            <span className="leading-tight">{t(SCENERY_LABELS[id])}</span>
          </button>
        )
      })}
    </div>
  )
}
