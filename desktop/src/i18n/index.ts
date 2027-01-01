import { useCallback, useEffect, useState } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import {
  ensureLocaleLoaded,
  getLocaleCatalogRevision,
  isLocaleLoaded,
  preloadAllLocales,
  subscribeLocaleCatalog,
  translate,
  type Locale,
  type TranslationKey,
} from './catalog'

export { ensureLocaleLoaded, isLocaleLoaded, preloadAllLocales, translate }

/**
 * React hook that returns a `t()` function bound to the current locale.
 * Re-renders when the locale changes or its async dictionary finishes loading.
 */
export function useTranslation(override?: Locale) {
  const locale = useSettingsStore((s) => override ?? s.locale)
  const [loadedRevision, setLoadedRevision] = useState(() => (isLocaleLoaded(locale) ? 0 : getLocaleCatalogRevision()))

  useEffect(() => {
    if (isLocaleLoaded(locale)) return
    const unsubscribe = subscribeLocaleCatalog(() => {
      if (isLocaleLoaded(locale)) setLoadedRevision(getLocaleCatalogRevision())
    })
    void ensureLocaleLoaded(locale)
    return unsubscribe
  }, [locale])

  return useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      void loadedRevision
      return translate(locale, key, params)
    },
    [locale, loadedRevision],
  )
}

/**
 * Get a translation outside of React (e.g. in stores).
 * Reads the current locale from the Zustand store directly.
 */
export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  const locale = useSettingsStore.getState().locale
  if (!isLocaleLoaded(locale)) void ensureLocaleLoaded(locale)
  return translate(locale, key, params)
}

export type { TranslationKey, Locale }
