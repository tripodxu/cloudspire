import { useCallback, useLayoutEffect, useState, type CSSProperties } from 'react'

export type AnchoredPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'top-start'
  | 'top-end'
  | 'right-start'
  | 'left-start'
  | 'left-center'
  | 'right-center'

export type AnchoredRect = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>

type AnchorSource =
  | { anchorRef: { current: HTMLElement | null }; anchorRect?: never }
  | { anchorRef?: never; anchorRect: AnchoredRect }

export type UseAnchoredPositionOptions = AnchorSource & {
  open: boolean
  floatingRef: { current: HTMLElement | null }
  placement?: AnchoredPlacement
  /** Gap between anchor and overlay, in pixels. */
  offset?: number
  /** Minimum distance to keep from the viewport edge. */
  viewportMargin?: number
  /** Flip to the opposite side when the preferred one would overflow. */
  flip?: boolean
  /** Slide along the cross axis to stay inside the viewport. */
  shift?: boolean
  /**
   * Cap the overlay's height at the space available on the resolved side, so a
   * list too long for the viewport scrolls instead of running off the screen.
   *
   * Opt-in: an overlay that is always short (a tooltip) gains nothing from a
   * `max-height`, and one whose content is meant to size the box would be
   * silently clipped by it.
   */
  clampHeight?: boolean
  /** Follow a moving marker while the overlay is visible. */
  trackAnchor?: boolean
}

export type AnchoredPosition = {
  style: CSSProperties
  placement: AnchoredPlacement
  /**
   * False on the first frame, before the overlay has been measured. Render the
   * overlay with `visibility: hidden` until this flips, or it visibly jumps
   * from the initial guess to the corrected position.
   */
  ready: boolean
}

const DEFAULT_MARGIN = 8

/**
 * Positions a fixed-position overlay next to an anchor, flipping and clamping
 * to stay on screen.
 *
 * Replaces four independent viewport calculations that had drifted apart — the
 * margins were 8, 8, 12 and 0, and only one of them flipped.
 *
 * Measurement happens in a layout effect so the correction lands before paint.
 */
export function useAnchoredPosition({
  open,
  anchorRef,
  anchorRect,
  floatingRef,
  placement = 'bottom-start',
  offset = 6,
  viewportMargin = DEFAULT_MARGIN,
  flip = true,
  shift = true,
  clampHeight = false,
  trackAnchor = false,
}: UseAnchoredPositionOptions): AnchoredPosition {
  const [state, setState] = useState<{
    top: number
    left: number
    maxHeight: number | null
    placement: AnchoredPlacement
    ready: boolean
  }>(() => ({ top: 0, left: 0, maxHeight: null, placement, ready: false }))

  const measure = useCallback(() => {
    const anchorBox = anchorRect ?? anchorRef?.current?.getBoundingClientRect()
    const floating = floatingRef.current
    if (!anchorBox || !floating) return

    const { width, height } = floating.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight

    let resolved: AnchoredPlacement = placement
    let top: number
    let left: number

    if (placement.startsWith('right-') || placement.startsWith('left-')) {
      const wantsLeft = placement.startsWith('left-')
      const centered = placement.endsWith('-center')
      left = wantsLeft ? anchorBox.left - width - offset : anchorBox.right + offset

      if (flip && width > 0) {
        const overflowsRight = !wantsLeft && left + width > viewportWidth - viewportMargin
        const overflowsLeft = wantsLeft && left < viewportMargin
        if (overflowsRight) {
          const flipped = anchorBox.left - width - offset
          if (flipped >= viewportMargin) {
            left = flipped
            resolved = centered ? 'left-center' : 'left-start'
          } else {
            left = Math.max(viewportMargin, viewportWidth - width - viewportMargin)
          }
        } else if (overflowsLeft) {
          const flipped = anchorBox.right + offset
          if (flipped + width <= viewportWidth - viewportMargin) {
            left = flipped
            resolved = centered ? 'right-center' : 'right-start'
          } else {
            left = viewportMargin
          }
        }
      }

      if (shift && width > 0) {
        left = Math.max(viewportMargin, Math.min(left, viewportWidth - width - viewportMargin))
      }

      top = centered ? (anchorBox.top + anchorBox.bottom - height) / 2 : anchorBox.top - 8
      if (shift && height > 0) {
        top = Math.max(viewportMargin, Math.min(top, viewportHeight - height - viewportMargin))
      } else if (top < viewportMargin) {
        top = viewportMargin
      }
    } else {
      const wantsTop = placement.startsWith('top')
      const wantsEnd = placement.endsWith('end')

      top = wantsTop ? anchorBox.top - height - offset : anchorBox.bottom + offset

      if (flip && height > 0) {
        const overflowsBottom = !wantsTop && top + height > viewportHeight - viewportMargin
        const overflowsTop = wantsTop && top < viewportMargin
        if (overflowsBottom) {
          const flipped = anchorBox.top - height - offset
          if (flipped >= viewportMargin) {
            top = flipped
            resolved = (wantsEnd ? 'top-end' : 'top-start')
          } else {
            // Neither side fits; keep it on screen at the bottom edge.
            top = Math.max(viewportMargin, viewportHeight - height - viewportMargin)
          }
        } else if (overflowsTop) {
          const flipped = anchorBox.bottom + offset
          if (flipped + height <= viewportHeight - viewportMargin) {
            top = flipped
            resolved = (wantsEnd ? 'bottom-end' : 'bottom-start')
          } else {
            top = viewportMargin
          }
        }
      }

      left = wantsEnd ? anchorBox.right - width : anchorBox.left
      if (shift && width > 0) {
        left = Math.max(viewportMargin, Math.min(left, viewportWidth - width - viewportMargin))
      }
    }

    // Measured from where the overlay actually ended up, so a flip or an
    // edge-clamp is already accounted for.
    const maxHeight = clampHeight
      ? Math.max(0, viewportHeight - viewportMargin - top)
      : null

    setState(previous => previous.ready && previous.top === top && previous.left === left &&
      previous.maxHeight === maxHeight && previous.placement === resolved
      ? previous : { top, left, maxHeight, placement: resolved, ready: true })
  }, [
    anchorRect?.top,
    anchorRect?.right,
    anchorRect?.bottom,
    anchorRect?.left,
    anchorRef,
    floatingRef,
    placement,
    offset,
    viewportMargin,
    flip,
    shift,
    clampHeight,
  ])

  useLayoutEffect(() => {
    if (!open) {
      setState((previous) => (
        previous.ready || previous.maxHeight !== null
          ? { ...previous, maxHeight: null, ready: false }
          : previous
      ))
      return
    }
    measure()
    if (!trackAnchor) return
    // Limit geometry reads to a single frame for nested scrolling containers.
    let frame: number | undefined
    const reposition = () => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        measure()
      })
    }
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null
    if (anchorRef?.current) observer?.observe(anchorRef.current)
    if (floatingRef.current) observer?.observe(floatingRef.current)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open, measure, trackAnchor, anchorRef, floatingRef])

  return {
    style: {
      position: 'fixed',
      top: state.top,
      left: state.left,
      ...(state.ready && state.maxHeight != null ? { maxHeight: state.maxHeight } : {}),
      visibility: state.ready ? 'visible' : 'hidden',
    },
    placement: state.placement,
    ready: state.ready,
  }
}
