// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createBundledHighlighter } from 'shiki/core'
import { createOnigurumaEngine } from 'shiki/engine/oniguruma'
import { bundledLanguages } from 'shiki/langs'
import { bundledThemes } from './shiki-themes'

describe('offline Shiki theme registry', () => {
  it('highlights with light, dark and custom themes without dropping bundled grammars', async () => {
    const custom = { name: 'fixture', type: 'light' as const, fg: '#234567', bg: '#ffffff', settings: [] }
    const create = createBundledHighlighter({
      langs: bundledLanguages,
      themes: bundledThemes,
      engine: () => createOnigurumaEngine(import('shiki/wasm')),
    })
    const highlighter = await create({
      langs: ['typescript', 'python', 'rust'],
      themes: ['github-light', 'github-dark', custom],
    })
    try {
      for (const lang of ['typescript', 'python', 'rust'] as const) {
        for (const theme of ['github-light', 'github-dark', 'fixture']) {
          const html = highlighter.codeToHtml('return 42', { lang, theme })
          expect(html).toContain(`shiki ${theme}`)
          expect(html).toContain('42')
        }
      }
    } finally {
      highlighter.dispose()
    }
  })
})
