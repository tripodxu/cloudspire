import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useMobileViewport } from './useMobileViewport'

function Probe({ index }: { index: number }) {
  const mobile = useMobileViewport()
  return <span data-testid={`probe-${index}`}>{mobile ? 'mobile' : 'desktop'}</span>
}

describe('useMobileViewport singleton subscription', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  it('shares one set of media-query listeners across many mounted consumers and notifies all on change', () => {
    let narrow = false
    const listeners = new Map<string, Set<() => void>>()
    let addCalls = 0
    let removeCalls = 0

    window.matchMedia = vi.fn((query: string) => {
      const set = listeners.get(query) ?? new Set<() => void>()
      listeners.set(query, set)
      return {
        get matches() {
          if (query === '(max-width: 767px)') return narrow
          if (query === '(pointer: fine)') return true
          return false
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: () => void) => {
          addCalls += 1
          set.add(cb)
        },
        removeEventListener: (_type: string, cb: () => void) => {
          removeCalls += 1
          set.delete(cb)
        },
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => true,
      } as unknown as MediaQueryList
    })

    const view = render(
      <>
        {Array.from({ length: 10 }, (_, i) => <Probe key={i} index={i} />)}
      </>,
    )

    // 10 consumers must share 3 media query subscriptions (width, coarse, fine), not 30.
    expect(addCalls).toBe(3)
    expect(view.getByTestId('probe-0').textContent).toBe('desktop')
    expect(view.getByTestId('probe-9').textContent).toBe('desktop')

    act(() => {
      narrow = true
      for (const cb of listeners.get('(max-width: 767px)') ?? []) cb()
    })

    expect(view.getByTestId('probe-0').textContent).toBe('mobile')
    expect(view.getByTestId('probe-9').textContent).toBe('mobile')

    view.unmount()
    expect(removeCalls).toBe(3)
  })
})
