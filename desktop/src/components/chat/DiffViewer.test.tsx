import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import '@testing-library/jest-dom'

const { diffViewerMock, engineLoaded } = vi.hoisted(() => ({
  diffViewerMock: vi.fn(),
  engineLoaded: vi.fn(),
}))

vi.mock('react-diff-viewer-continued', () => {
  engineLoaded()
  return {
    default: (props: { useDarkTheme: boolean }) => {
      diffViewerMock(props)
      return <div data-testid="diff-viewer" data-dark-theme={String(props.useDarkTheme)} />
    },
    DiffMethod: { WORDS: 'WORDS' },
  }
})

import { useUIStore } from '../../stores/uiStore'
import { DiffViewer } from './DiffViewer'

describe('DiffViewer', () => {
  beforeEach(() => {
    diffViewerMock.mockReset()
    useUIStore.setState({ theme: 'white' })
  })

  it('shows both versions immediately, loads the engine only for a visible diff and tracks theme changes', async () => {
    expect(engineLoaded).not.toHaveBeenCalled()
    const { rerender } = render(
      <DiffViewer filePath="src/example.ts" oldString="const a = 1" newString="const a = 2" />,
    )

    expect(screen.getByText('const a = 1')).toBeVisible()
    expect(screen.getByText('const a = 2')).toBeVisible()
    expect(await screen.findByTestId('diff-viewer')).toHaveAttribute('data-dark-theme', 'false')
    expect(diffViewerMock).toHaveBeenLastCalledWith(expect.objectContaining({
      oldValue: 'const a = 1',
      newValue: 'const a = 2',
      compareMethod: 'WORDS',
    }))

    act(() => {
      useUIStore.setState({ theme: 'dark' })
    })
    rerender(<DiffViewer filePath="src/example.ts" oldString="const a = 1" newString="const a = 2" />)

    expect(screen.getByTestId('diff-viewer')).toHaveAttribute('data-dark-theme', 'true')
    expect(diffViewerMock).toHaveBeenLastCalledWith(expect.objectContaining({ useDarkTheme: true }))

    act(() => useUIStore.setState({ theme: 'white' }))
    expect(screen.getByTestId('diff-viewer')).toHaveAttribute('data-dark-theme', 'false')
  })
})
