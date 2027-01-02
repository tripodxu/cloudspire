import React from 'react'
import ReactDOM from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './theme/globals.css'
import { initializeAppZoom } from './lib/appZoom'
import { initializeTouchH5 } from './lib/touchH5'
import { runDesktopPersistenceMigrations } from './lib/persistenceMigrations'
import { getDesktopHost } from './lib/desktopHost'
import { initializeLocale } from './i18n/locale'
import { ensureLocaleLoaded } from './i18n/catalog'
import { initializeActivityDisplayMode } from './stores/activityDisplayModeStore'
import { initializeChatAppearance } from './stores/chatAppearanceStore'

declare global {
  interface Window {
    __CLOUDSPIRE_BOOTSTRAPPED__?: boolean
    __CLOUDSPIRE_SHOW_STARTUP_ERROR__?: (reason: unknown) => void
  }
}

type DesktopBootstrapModules = [
  { App: React.ComponentType },
  { ErrorBoundary: React.ComponentType<{ children: React.ReactNode }> },
  { installClientDiagnosticsCapture: () => void },
  { initializeTheme: () => void },
]

export function isPetWindowLocation(search = window.location.search): boolean {
  return new URLSearchParams(search).get('petWindow') === '1'
}

export function isUsageWidgetWindowLocation(search = window.location.search): boolean {
  return new URLSearchParams(search).get('usageWidgetWindow') === '1'
}

export function isThemeDiyWindowLocation(search = window.location.search): boolean {
  return new URLSearchParams(search).get('themeDiyWindow') === '1'
}

/**
 * Whether this renderer is the one that owns workspace state.
 *
 * Every window — main, pet, usage widget, and theme DIY — loads this same entry.
 * They share one `localStorage` origin, and the workspace document is written whole
 * rather than merged per session, so a second writer would overwrite the main
 * window's state with whatever it hydrated at open time.
 */
export function isPrimaryWorkspaceWindow(search = window.location.search): boolean {
  const params = new URLSearchParams(search)
  return (
    params.get('petWindow') !== '1' &&
    params.get('usageWidgetWindow') !== '1' &&
    params.get('themeDiyWindow') !== '1'
  )
}

async function loadDesktopBootstrapModules(): Promise<DesktopBootstrapModules> {
  const persistenceBridgePromise = isPrimaryWorkspaceWindow()
    ? import('./lib/workspace/persistenceBridge')
    : null

  const appModule = isPetWindowLocation()
    ? import('./features/pets/PetApp').then(({ PetApp }) => ({ App: PetApp }))
    : isUsageWidgetWindowLocation()
      ? import('./components/usage/UsageWidgetApp').then(({ UsageWidgetApp }) => ({ App: UsageWidgetApp }))
      : isThemeDiyWindowLocation()
        ? import('./features/themeDiy/ThemeDiyApp').then(({ ThemeDiyApp }) => ({ App: ThemeDiyApp }))
        : import('./App')
  const [modules, persistenceBridge] = await Promise.all([
    Promise.all([
      appModule,
      import('./components/ErrorBoundary'),
      import('./lib/diagnosticsCapture'),
      import('./stores/uiStore'),
    ]),
    persistenceBridgePromise,
  ])
  // Initialize workspace persistence after shared chunks resolve and before
  // React mounts <App />, without serializing chunk fetches.
  persistenceBridge?.initWorkspacePersistence()
  return modules
}

if (isPetWindowLocation()) {
  document.documentElement.dataset.windowKind = 'pet'
} else if (isUsageWidgetWindowLocation()) {
  document.documentElement.dataset.windowKind = 'usage-widget'
}

export async function bootstrapDesktopApp(
  root: HTMLElement | null = document.getElementById('root'),
  loadModules: () => Promise<DesktopBootstrapModules> = loadDesktopBootstrapModules,
) {
  try {
    const [resolvedLocale, [{ App }, { ErrorBoundary }, { installClientDiagnosticsCapture }, { initializeTheme }]] = await Promise.all([
      initializeLocale(getDesktopHost().app).then(async (locale) => {
        await ensureLocaleLoaded(locale)
        return locale
      }),
      loadModules(),
    ])
    void resolvedLocale
    initializeTheme()
    installClientDiagnosticsCapture()

    if (!root) {
      throw new Error('Desktop root element not found')
    }

    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </React.StrictMode>,
    )
    window.__CLOUDSPIRE_BOOTSTRAPPED__ = true
  } catch (error) {
    console.error('[desktop] Failed to bootstrap app', error)
    if (root) {
      if (window.__CLOUDSPIRE_SHOW_STARTUP_ERROR__) {
        window.__CLOUDSPIRE_SHOW_STARTUP_ERROR__(error)
      } else {
        root.textContent = error instanceof Error ? error.message : String(error)
      }
    }
  }
}

runDesktopPersistenceMigrations()
initializeChatAppearance()
initializeActivityDisplayMode()
initializeTouchH5()
if (isPrimaryWorkspaceWindow()) {
  void initializeAppZoom()
}

void bootstrapDesktopApp()
