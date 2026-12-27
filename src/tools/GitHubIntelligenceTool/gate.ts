import { getAgentProfile } from '../../utils/agentProfile.js'
import { isBareMode } from '../../utils/envUtils.js'
import { getSessionBridgeConfig } from '../SessionCollaborationTool/bridge.js'

// Keep even a malformed or revoked dedicated launch out of the normal tool pool.
// A repository setting (including settings.env) cannot select this CLI mode.
export function isGitHubSideChat(): boolean {
  return process.argv.some((arg, index) => {
    const url = arg === '--sdk-url' ? process.argv[index + 1] : arg.startsWith('--sdk-url=') ? arg : undefined
    return url?.split(/[?#]/, 1)[0]?.includes('/sdk/side-github-')
  })
}

function argument(name: string): string | undefined {
  if (process.argv.some(arg => arg.startsWith(`${name}=`))) return
  const index = process.argv.indexOf(name)
  return index >= 0 && index === process.argv.lastIndexOf(name) ? process.argv[index + 1] : undefined
}

export function githubBridgeConfig() {
  if (!isGitHubSideChat() || isBareMode() || getAgentProfile() !== 'standard') return
  const id = argument('--session-id')
  const sdkUrl = argument('--sdk-url')
  if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
    !sdkUrl || !process.argv.includes('--print') || !process.argv.includes('--strict-mcp-config') ||
    !process.argv.includes('--no-session-persistence') || argument('--tools') !== 'GitHubIntelligence,Workflow'
  ) return

  try {
    const config = getSessionBridgeConfig()
    if (!config || config.sessionId !== `side-github-${id}`) return
    const sdk = new URL(sdkUrl)
    if (sdk.protocol !== 'ws:' || sdk.username || sdk.password || sdk.hash ||
      `http://${sdk.host}` !== config.endpoint || sdk.pathname !== `/sdk/${config.sessionId}` ||
      sdk.searchParams.get('token') !== config.token || sdk.searchParams.getAll('token').length !== 1
    ) return
    return config
  } catch {
    return
  }
}

export function isGitHubIntelligenceAvailable(): boolean {
  return !!githubBridgeConfig()
}
