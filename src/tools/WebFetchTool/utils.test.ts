import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import axios from 'axios'
import { clearWebFetchCache, getURLMarkdownContent, shouldSkipWebFetchPreflight } from './utils.js'

test('an absent or disabled Content-Type header still yields the retrieved text', async () => {
  const get = spyOn(axios, 'get').mockResolvedValue({
    headers: { 'content-type': false }, data: Buffer.from('Observation'), status: 200, statusText: 'OK',
  })
  const previous = process.env.CLOUDSPIRE_DESKTOP_SERVER_URL
  try {
    process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'
    const page = await getURLMarkdownContent('https://fixture.invalid/observations', new AbortController())
    expect(page).toMatchObject({ contentType: '', content: 'Observation' })
    expect(get).toHaveBeenCalledTimes(1)
  } finally {
    get.mockRestore()
    clearWebFetchCache()
    if (previous === undefined) delete process.env.CLOUDSPIRE_DESKTOP_SERVER_URL
    else process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = previous
  }
})

describe('shouldSkipWebFetchPreflight', () => {
  const originalDesktopServerUrl = process.env.CLOUDSPIRE_DESKTOP_SERVER_URL

  beforeEach(() => {
    delete process.env.CLOUDSPIRE_DESKTOP_SERVER_URL
  })

  afterEach(() => {
    if (originalDesktopServerUrl === undefined) {
      delete process.env.CLOUDSPIRE_DESKTOP_SERVER_URL
    } else {
      process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = originalDesktopServerUrl
    }
  })

  test('respects explicit true from settings', () => {
    expect(
      shouldSkipWebFetchPreflight({ skipWebFetchPreflight: true }),
    ).toBe(true)
  })

  test('respects explicit false from settings even on desktop', () => {
    process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'

    expect(
      shouldSkipWebFetchPreflight({ skipWebFetchPreflight: false }),
    ).toBe(false)
  })

  test('defaults to enabled for desktop sessions', () => {
    process.env.CLOUDSPIRE_DESKTOP_SERVER_URL = 'http://127.0.0.1:3456'

    expect(shouldSkipWebFetchPreflight({})).toBe(true)
  })

  test('defaults to disabled outside desktop sessions', () => {
    expect(shouldSkipWebFetchPreflight({})).toBe(false)
  })
})
