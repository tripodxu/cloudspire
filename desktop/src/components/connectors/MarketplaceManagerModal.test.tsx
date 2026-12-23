import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarketplaceManagerModal } from './MarketplaceManagerModal'
import { pluginsApi } from '@/api/plugins'
import { useConnectorStore } from '@/stores/connectorStore'
import { usePluginStore } from '@/stores/pluginStore'
import { useUIStore } from '@/stores/uiStore'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}))

vi.mock('@/api/plugins', () => ({
  pluginsApi: {
    listMarketplaces: vi.fn(),
    addMarketplace: vi.fn(),
    updateMarketplace: vi.fn(),
    removeMarketplace: vi.fn(),
    installPlugin: vi.fn(),
  },
}))

afterEach(cleanup)

describe('MarketplaceManagerModal', () => {
  const addToast = vi.fn()
  const fetchPlugins = vi.fn().mockResolvedValue(undefined)
  const refreshConnectors = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(pluginsApi.listMarketplaces).mockResolvedValue({
      marketplaces: [
        {
          name: 'team-internal',
          source: 'https://git.internal/plugins.git',
          autoUpdate: true,
          installedCount: 2,
        },
      ],
    })
    vi.mocked(pluginsApi.addMarketplace).mockResolvedValue({ ok: true })
    vi.mocked(pluginsApi.updateMarketplace).mockResolvedValue({ ok: true })
    vi.mocked(pluginsApi.removeMarketplace).mockResolvedValue({ ok: true })
    vi.mocked(pluginsApi.installPlugin).mockResolvedValue({ ok: true, message: 'installed' })
    useUIStore.setState({ addToast } as never)
    usePluginStore.setState({ fetchPlugins } as never)
    useConnectorStore.setState({ refresh: refreshConnectors } as never)
  })

  it.each(['haha-connectors', 'haha-custom', 'cloudspire-connectors', 'cloudspire-custom'])('protects managed marketplace %s and displays its current name', async name => {
    vi.mocked(pluginsApi.listMarketplaces).mockResolvedValue({
      marketplaces: [{ name, source: 'local', autoUpdate: false, installedCount: 1 }],
    })
    render(<MarketplaceManagerModal open onClose={vi.fn()} />)
    expect(await screen.findByText(name.replace(/^haha-/, 'cloudspire-'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'connectors.marketplaces.removeAction' })).not.toBeInTheDocument()
  })

  it('shows a single registered directory while its old plugin IDs are still installed', async () => {
    vi.mocked(pluginsApi.listMarketplaces).mockResolvedValue({
      marketplaces: ['haha-custom', 'cloudspire-custom'].map(name => ({ name, source: 'local', autoUpdate: false, installedCount: 1 })),
    })
    render(<MarketplaceManagerModal open onClose={vi.fn()} />)
    expect(await screen.findByText('cloudspire-custom')).toBeInTheDocument()
    expect(screen.queryByText('haha-custom')).not.toBeInTheDocument()
  })

  it('lists configured marketplaces, adds a new marketplace, and installs a plugin by specifier', async () => {
    render(<MarketplaceManagerModal open onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByText('team-internal')).toBeInTheDocument())
    expect(screen.getByText('https://git.internal/plugins.git')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('connectors.marketplaces.sourceLabel'), {
      target: { value: 'org/my-plugins' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'connectors.marketplaces.addAction' }))
    await waitFor(() => {
      expect(pluginsApi.addMarketplace).toHaveBeenCalledWith({ source: 'org/my-plugins' })
    })

    fireEvent.change(screen.getByLabelText('connectors.marketplaces.installSpecLabel'), {
      target: { value: 'jira-helper@team-internal' },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'settings.plugins.scope.project' }))
    fireEvent.click(screen.getByRole('button', { name: 'connectors.marketplaces.installAction' }))
    await waitFor(() => {
      expect(pluginsApi.installPlugin).toHaveBeenCalledWith({
        spec: 'jira-helper@team-internal',
        scope: 'project',
      })
    })
  })
})
