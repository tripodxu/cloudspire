import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkspaceSceneryBackdrop } from '@/components/layout/WorkspaceSceneryBackdrop'
import { WORKSPACE_SCENERY_STORAGE_KEY } from '@/lib/workspaceScenery'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { WorkspaceSceneryPicker } from './WorkspaceSceneryPicker'

describe('WorkspaceSceneryPicker & WorkspaceSceneryBackdrop', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-workspace-scenery')
    useSettingsStore.setState({ locale: 'en' })
    useUIStore.setState({ theme: 'white', workspaceScenery: 'plain' })
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    document.documentElement.removeAttribute('data-workspace-scenery')
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useUIStore.setState(useUIStore.getInitialState(), true)
  })

  it('defaults to plain (renders no backdrop) and switches scenery with click and keyboard arrows', () => {
    const { rerender } = render(
      <>
        <WorkspaceSceneryBackdrop reading={false} />
        <WorkspaceSceneryPicker />
      </>,
    )

    expect(screen.queryByTestId('workspace-scenery-backdrop')).not.toBeInTheDocument()
    const plain = screen.getByRole('radio', { name: 'Pure' })
    const cloud = screen.getByRole('radio', { name: 'Cloudsea' })
    const silk = screen.getByRole('radio', { name: 'Silk' })
    expect(plain).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(cloud)
    expect(useUIStore.getState().workspaceScenery).toBe('cloud')
    expect(localStorage.getItem(WORKSPACE_SCENERY_STORAGE_KEY)).toBe('cloud')
    expect(document.documentElement.getAttribute('data-workspace-scenery')).toBe('cloud')
    expect(screen.getByTestId('workspace-scenery-backdrop')).toHaveAttribute('data-scenery', 'cloud')
    expect(screen.getByTestId('workspace-scenery-backdrop')).toHaveAttribute('data-reading', 'false')

    fireEvent.keyDown(cloud, { key: 'ArrowRight' })
    expect(useUIStore.getState().workspaceScenery).toBe('silk')
    expect(silk).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('workspace-scenery-backdrop')).toHaveAttribute('data-scenery', 'silk')

    rerender(
      <>
        <WorkspaceSceneryBackdrop reading={true} />
        <WorkspaceSceneryPicker />
      </>,
    )
    expect(screen.getByTestId('workspace-scenery-backdrop')).toHaveAttribute('data-reading', 'true')
  })

  it('switches cloudsea artwork automatically between light and dark themes', () => {
    useUIStore.setState({ theme: 'white', workspaceScenery: 'cloud' })
    const { container, rerender } = render(<WorkspaceSceneryBackdrop reading={false} />)
    const lightSrc = container.querySelector('img')?.getAttribute('src')
    expect(lightSrc).toBeTruthy()

    act(() => {
      useUIStore.setState({ theme: 'dark', workspaceScenery: 'cloud' })
    })
    rerender(<WorkspaceSceneryBackdrop reading={false} />)
    const darkSrc = container.querySelector('img')?.getAttribute('src')
    expect(darkSrc).toBeTruthy()
    expect(darkSrc).not.toBe(lightSrc)
  })
})
