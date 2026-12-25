import { en, type TranslationKey } from './locales/en'
import type { Locale } from './locale'

const translations: Partial<Record<Locale, Record<string, string>>> = {
  en,
}

const localeLoaders: Record<Exclude<Locale, 'en'>, () => Promise<Record<string, string>>> = {
  zh: () => import('./locales/zh').then((m) => m.zh),
  'zh-TW': () => import('./locales/zh-TW').then((m) => m.zh),
  jp: () => import('./locales/jp').then((m) => m.jp),
  kr: () => import('./locales/kr').then((m) => m.kr),
}

const localePromises = new Map<Locale, Promise<void>>()
const localeLoadedListeners = new Set<() => void>()
let localeRevision = 0

function notifyLocaleLoaded(): void {
  localeRevision += 1
  for (const listener of localeLoadedListeners) listener()
}

export function getLocaleCatalogRevision(): number {
  return localeRevision
}

export function subscribeLocaleCatalog(listener: () => void): () => void {
  localeLoadedListeners.add(listener)
  return () => {
    localeLoadedListeners.delete(listener)
  }
}

export function isLocaleLoaded(locale: Locale): boolean {
  return Boolean(translations[locale])
}

/**
 * Dynamically load a locale dictionary chunk on demand. Only `en` is bundled
 * eagerly; all other locales live in separate async chunks so cold startup only
 * parses the active locale. This module deliberately imports no stores so
 * `main.tsx` and `settingsStore.ts` can call it without introducing cycles.
 */
export function ensureLocaleLoaded(locale: Locale): Promise<void> {
  if (translations[locale]) return Promise.resolve()
  const existing = localePromises.get(locale)
  if (existing) return existing
  const loader = localeLoaders[locale as Exclude<Locale, 'en'>]
  if (!loader) return Promise.resolve()
  const promise = loader()
    .then((bundle) => {
      translations[locale] = bundle
      notifyLocaleLoaded()
    })
    .catch(() => {
      localePromises.delete(locale)
    })
  localePromises.set(locale, promise)
  return promise
}

export async function preloadAllLocales(): Promise<void> {
  await Promise.all((['zh', 'zh-TW', 'jp', 'kr'] as const).map((locale) => ensureLocaleLoaded(locale)))
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  let text = translations[locale]?.[key] ?? translations.en?.[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
    }
  }
  return text
}

export type { TranslationKey }
export type { Locale } from './locale'
