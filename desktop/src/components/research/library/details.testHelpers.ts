import '@testing-library/jest-dom/vitest'
import { cleanup, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import type { Attachment, Detail, LibraryApi, Note, Verified } from '@/components/research/library/libraryApi'
import { translate, type TranslationKey } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

const previousLocale = useSettingsStore.getState().locale
const date = '2026-01-02T12:00:00.000Z'

beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected external request') }))
})

afterEach(() => {
  cleanup()
  const fetchSpy = globalThis.fetch
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useSettingsStore.setState({ locale: previousLocale })
  expect(fetchSpy).not.toHaveBeenCalled()
})

export const tr = (key: TranslationKey, values?: Record<string, string | number>) =>
  translate(useSettingsStore.getState().locale, key, values)
export const button = (name: string) => screen.getByRole('button', { name })

export function attachment(fields: Partial<Attachment> = {}): Attachment {
  return {
    sourceId: 'attachment', revision: 'a'.repeat(64), fingerprint: 'b'.repeat(64), name: 'Study.pdf',
    parser: 'pdfjs-6.3.289.v1', storage: 'managed', options: { layout: false, ocr: false },
    size: 12345, pageCount: 10, count: 22, failedPages: [], warnings: [], quality: 'text',
    revoked: false, sections: ['abstract', 'methods'], importedAt: date, ...fields,
  }
}

export function detail(fields: Partial<Detail> = {}): Detail {
  return {
    version: 2, id: 'edition', workId: 'work', revision: 'rev1', edition: 'published',
    citation: { title: 'Synthetic paper', authors: ['Test Team'], year: 2026, doi: '10.1234/fixture' },
    provenance: { title: 'user' }, alternatives: [], attachments: [attachment()],
    labels: {
      status: 'unread', favorite: false, rating: 0, importance: 0, tags: ['Tag A'], folder: 'Research',
      collections: [], categories: [], topics: [], methods: [], datasets: [], experiments: [], repositories: [],
      questions: [], review: '',
    },
    versions: [], merges: [], notes: [], createdAt: date, updatedAt: date, ...fields,
  }
}

export function verified(file: Attachment = attachment()): Verified {
  const quote = 'Synthetic result 原文'
  return {
    status: 'verified', quote,
    ref: {
      version: 1, scopeId: 'lab', kind: 'paper', sourceId: file.sourceId, revision: file.revision,
      unitId: 'page.7.part.3', start: 0, end: quote.length, digest: 'c'.repeat(64),
    },
    anchor: {
      page: 7, paragraph: 3, section: 'methods', pageWidth: 612, pageHeight: 792,
      boxes: [{ x: 100, y: 500, width: 180, height: 14 }],
    },
  }
}

export function note(fields: Partial<Note> = {}): Note {
  return {
    id: 'note1', author: 'user', createdAt: date, kind: 'claim', text: 'A claim',
    links: [{ claimId: 'claim1', relation: 'supports', ref: verified().ref }], ...fields,
  }
}

export function client() {
  const controller = new AbortController()
  const api = {
    signal: controller.signal, get: vi.fn(), post: vi.fn(), update: vi.fn(), remove: vi.fn(),
    file: vi.fn(), locate: vi.fn(), state: vi.fn(), choose: vi.fn(), chat: vi.fn(),
  } satisfies LibraryApi
  return { controller, api }
}

export function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}
