import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { ensureLocaleLoaded, isLocaleLoaded, translate, type Locale, type TranslationKey } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { Attachment, Detail, Entry, LibraryApi, SourceSelection } from '@/components/research/library/libraryApi'

const previousLocale = useSettingsStore.getState().locale
const outbound = vi.fn(() => { throw new Error('Unexpected network request') })

beforeEach(() => {
  vi.stubGlobal('fetch', outbound)
  useSettingsStore.setState({ locale: 'en' })
})

afterEach(() => {
  cleanup()
  const requests = outbound.mock.calls.length
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useSettingsStore.setState({ locale: previousLocale })
  expect(requests).toBe(0)
})

type LibraryKey<T> = T extends `research.library.${infer Name}` ? Name : never

export async function language(locale: Locale) {
  await ensureLocaleLoaded(locale)
  expect(isLocaleLoaded(locale)).toBe(true)
  useSettingsStore.setState({ locale })
}

export function label(name: LibraryKey<TranslationKey>, params?: Record<string, string | number>) {
  return translate(useSettingsStore.getState().locale, `research.library.${name}`, params)
}

export const button = (key: LibraryKey<TranslationKey>) => screen.getByRole('button', { name: label(key) })
export const change = (key: LibraryKey<TranslationKey>, value: string) =>
  fireEvent.change(screen.getByLabelText(label(key)), { target: { value } })

export function attachment(sourceId: string, revoked = false): Attachment {
  return {
    sourceId, revision: 'b'.repeat(64), fingerprint: 'c'.repeat(64), name: sourceId + '.pdf', size: 123,
    parser: 'pdfjs', quality: 'text', storage: 'managed', pageCount: 6, count: 12, revoked,
    options: { layout: false, ocr: false }, sections: ['methods'], failedPages: [], warnings: [],
    importedAt: '2025-03-04T00:00:00Z',
  }
}

export function record(id: string, attachments: Attachment[] = []): Entry {
  return {
    id, revision: id + '-r1', workId: 'work-' + id, edition: 'published',
    attachments: attachments.map(({ sourceId, revision, name, quality, revoked }) => ({ sourceId, revision, name, quality, revoked })),
    citation: {
      title: 'Study ' + id, year: 2024, authors: ['Chen, Li', '林予'], journal: 'Test Journal',
      conference: undefined, arxiv: undefined, doi: '10.1234/' + id, url: undefined, keywords: ['signal', '检测'],
    },
    labels: { tags: [], status: 'unread', favorite: false },
    updatedAt: '2025-03-04T00:00:00Z', noteCount: 0, conflicts: 0,
  }
}

export function detailsFor(entry: Entry, attachments: Attachment[] = []): Detail {
  const { id, revision, workId, edition, citation, updatedAt } = entry
  return {
    version: 2, id, revision, workId, edition, citation, updatedAt, createdAt: updatedAt,
    versions: [], merges: [], alternatives: [], provenance: {}, notes: [], attachments,
    labels: {
      ...entry.labels, importance: 0, rating: 0, folder: '', review: '',
      collections: [], categories: [], topics: [], methods: [], datasets: [], experiments: [], repositories: [],
      questions: [],
    },
  }
}

export const pick = (id: string, source = 'pdf-' + id): SourceSelection => ({
  id, revision: id + '-r1', sourceId: source, sourceRevision: 'b'.repeat(64),
})

export function transport() {
  const post = vi.fn()
  const grant = new AbortController()
  const api = { signal: grant.signal, post } as unknown as LibraryApi
  return { api, grant, post }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}
