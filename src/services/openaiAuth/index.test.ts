import { describe, expect, test } from 'bun:test'
import { HTML_ERROR, HTML_SUCCESS } from './index.js'

describe('OpenAI OAuth callback HTML branding', () => {
  test('uses cloudspire consistently in both success and error callback pages', () => {
    expect(HTML_SUCCESS).toContain('cloudspire OpenAI Authorization Successful')
    expect(HTML_SUCCESS).toContain('return to cloudspire.')
    expect(HTML_SUCCESS).not.toMatch(/cc-haha|Claude Code Haha/i)

    expect(HTML_ERROR).toContain('cloudspire OpenAI Authorization Failed')
    expect(HTML_ERROR).toContain('return to cloudspire.')
    expect(HTML_ERROR).not.toMatch(/cc-haha|Claude Code Haha/i)
  })
})
