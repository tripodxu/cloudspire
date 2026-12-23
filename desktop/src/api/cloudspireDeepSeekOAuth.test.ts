import { beforeEach, describe, expect, it, vi } from 'vitest'

const { postMock, getMock, deleteMock } = vi.hoisted(() => ({
  postMock: vi.fn(),
  getMock: vi.fn(),
  deleteMock: vi.fn(),
}))

vi.mock('./client', () => ({
  api: { post: postMock, get: getMock, delete: deleteMock },
}))

import { cloudspireDeepSeekOAuthApi } from './cloudspireDeepSeekOAuth'

describe('cloudspireDeepSeekOAuthApi', () => {
  beforeEach(() => {
    postMock.mockReset()
    getMock.mockReset()
    deleteMock.mockReset()
  })

  it('starts the login with an empty body, adding the locale only when given', async () => {
    postMock.mockResolvedValue({ authorizeUrl: 'https://example.invalid/auth', state: 's' })

    await cloudspireDeepSeekOAuthApi.start()
    await cloudspireDeepSeekOAuthApi.start('zh-TW')

    expect(postMock).toHaveBeenNthCalledWith(1, '/api/cloudspire-deepseek-oauth/start', {})
    expect(postMock).toHaveBeenNthCalledWith(2, '/api/cloudspire-deepseek-oauth/start', { locale: 'zh-TW' })
  })

  it('reads the status and logs out on the same base path', async () => {
    getMock.mockResolvedValue({ loggedIn: false })
    deleteMock.mockResolvedValue({ ok: true })

    await cloudspireDeepSeekOAuthApi.status()
    await cloudspireDeepSeekOAuthApi.logout()

    expect(getMock).toHaveBeenCalledWith('/api/cloudspire-deepseek-oauth')
    expect(deleteMock).toHaveBeenCalledWith('/api/cloudspire-deepseek-oauth')
  })
})
