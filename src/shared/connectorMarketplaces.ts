export const BUILTIN_CONNECTOR_MARKETPLACE = 'cloudspire-connectors'
export const CUSTOM_CONNECTOR_MARKETPLACE = 'cloudspire-custom'

// Existing plugin registrations and user settings retain the original IDs.
export const LEGACY_BUILTIN_MARKETPLACE = 'haha-connectors'
export const LEGACY_CUSTOM_MARKETPLACE = 'haha-custom'

export function managedConnectorMarketplace(name: string | undefined) {
  switch (name) {
    case BUILTIN_CONNECTOR_MARKETPLACE:
    case LEGACY_BUILTIN_MARKETPLACE:
      return BUILTIN_CONNECTOR_MARKETPLACE
    case CUSTOM_CONNECTOR_MARKETPLACE:
    case LEGACY_CUSTOM_MARKETPLACE:
      return CUSTOM_CONNECTOR_MARKETPLACE
    default:
      return undefined
  }
}

export function legacyConnectorPluginId(pluginId: string): string | undefined {
  const [name, marketplace, ...rest] = pluginId.split('@')
  if (!name || rest.length) return undefined
  if (marketplace === CUSTOM_CONNECTOR_MARKETPLACE) return `${name}@${LEGACY_CUSTOM_MARKETPLACE}`
  if (marketplace === BUILTIN_CONNECTOR_MARKETPLACE) return `${name}@${LEGACY_BUILTIN_MARKETPLACE}`
  return undefined
}
