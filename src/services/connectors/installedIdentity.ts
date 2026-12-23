import { legacyConnectorPluginId } from '../../shared/connectorMarketplaces.js'
import { getSettingsForSource } from '../../utils/settings/settings.js'

// An installed plugin keeps its storage and runtime identity until it is
// republished by the managed bridge. An explicit new setting always wins.
export function installedConnectorPluginId(
  pluginId: string,
  enabled = getSettingsForSource('userSettings')?.enabledPlugins as Record<string, unknown> | undefined,
): string {
  if (!enabled || Object.hasOwn(enabled, pluginId)) return pluginId
  const previousId = legacyConnectorPluginId(pluginId)
  return previousId && Object.hasOwn(enabled, previousId) ? previousId : pluginId
}
