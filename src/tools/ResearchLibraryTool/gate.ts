import { getAgentContext } from '../../utils/agentContext.js'
import { getAgentProfile } from '../../utils/agentProfile.js'
import { isBareMode } from '../../utils/envUtils.js'
import { getSessionBridgeConfig } from '../SessionCollaborationTool/bridge.js'

const grantId = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i

/**
 * The host marks a dedicated desktop CLI launch. The ordinary bridge env alone
 * cannot opt in. This only controls exposure, never authorizes a library read.
 */
export function getPaperBridge() {
  const args = process.argv
  const index = args.indexOf('--sdk-url')
  if (index < 0) return
  const address = args[index + 1]
  if (!address?.includes('paperGrant=')) return
  if (
    !args.includes('--print') || args.includes('--') || args.lastIndexOf('--sdk-url') !== index ||
    args.includes('--agent-id') || args.includes('--fork-session') ||
    getAgentProfile() !== 'standard' || isBareMode() || getAgentContext()
  ) return
  try {
    const bridge = getSessionBridgeConfig()
    if (!bridge) return
    const url = new URL(address)
    const grant = url.searchParams.get('paperGrant')
    const sessionFlags = args.filter(arg => arg === '--resume' || arg === '--session-id')
    if (
      sessionFlags.length !== 1 || args[args.indexOf(sessionFlags[0]!) + 1] !== bridge.sessionId ||
      url.protocol !== 'ws:' || url.username || url.password || url.hash ||
      'http://' + url.host !== bridge.endpoint || url.pathname !== '/sdk/' + bridge.sessionId ||
      url.searchParams.getAll('token').length !== 1 || url.searchParams.get('token') !== bridge.token ||
      url.searchParams.getAll('paperGrant').length !== 1 || !grant || !grantId.test(grant)
    ) return
    return { ...bridge, grant }
  } catch {
    return
  }
}

export function isPaperSession(): boolean {
  return getPaperBridge() !== undefined
}
