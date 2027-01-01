import { describe, expect, it, vi } from 'vitest'
import { bindSelectionScope, expireSelectionScope, getSelectionScope, subscribeSelectionExpiry } from './selectionScope'

describe('reviewed conversation scope', () => {
  it('retires the exact binding and prevents an old event expiring a new review', () => {
    const expired = vi.fn()
    const off = subscribeSelectionExpiry(expired)
    const owner = { count: 2, ownerId: 'source' }
    try {
      expect(getSelectionScope('source')).toBeUndefined()
      bindSelectionScope('reviewed', { ...owner, paperScope: 'first' })
      bindSelectionScope('reviewed', { ...owner, paperScope: 'first' })
      expect(expired).not.toHaveBeenCalled()
      bindSelectionScope('reviewed', { ...owner, paperScope: 'second' })
      expect(expired).toHaveBeenCalledExactlyOnceWith('reviewed')
      expireSelectionScope('reviewed', 'first')
      expect(getSelectionScope('reviewed')).toEqual({ ...owner, paperScope: 'second', active: true })
      expireSelectionScope('reviewed')
      expireSelectionScope('reviewed')
      expect(expired).toHaveBeenCalledTimes(2)
      expect(getSelectionScope('reviewed')?.active).toBe(false)
      expect(getSelectionScope('source')).toBeUndefined()
      bindSelectionScope('reviewed', { ...owner, paperScope: 'second' })
      expect(getSelectionScope('reviewed')?.active).toBe(false)
    } finally {
      off()
    }
  })
})
