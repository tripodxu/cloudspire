// Only an explicitly authorized, separate desktop session gets this marker.
// No library imports, database opens, configuration reads or IPC on normal turns.
let grants: Map<string, { id: string; cwd: string; paperScope: string }> | undefined

export function markPaperSession(sessionId: string, id: string, cwd: string) {
  grants ??= new Map()
  // The renderer can require this exact pairing on a queued send. The scope
  // cannot read a paper and the SDK grant must never reach the renderer.
  const paperScope = crypto.randomUUID()
  grants.set(sessionId, { id, cwd, paperScope })
  return paperScope
}

export function clearPaperSession(sessionId: string) {
  const existed = grants?.delete(sessionId)
  if (!grants?.size) grants = undefined
  return existed
}

// Capture the exact grant before awaiting workspace or provider setup. A
// revoked startup must never fall through to a fresh, unrestricted CLI.
export function paperLaunch(sessionId: string) {
  return grants?.get(sessionId)
}

export function isPaperSession(sessionId: string) {
  return paperLaunch(sessionId) !== undefined
}

function restrictHooks(args: string[]) {
  const settings = args.filter(arg => arg === '--settings' || arg.startsWith('--settings='))
  if (!settings.length) {
    args.push('--settings', '{"disableAllHooks":true}')
    return true
  }
  // The CLI eagerly loads the first flag. Do not shadow a settings file or a
  // second flag. Today's desktop launcher doesn't supply either.
  if (settings.length !== 1) return false
  const flag = settings[0]!
  const inline = flag !== '--settings'
  const index = args.indexOf(flag) + (inline ? 0 : 1)
  const input = inline ? flag.slice('--settings='.length) : args[index]
  if (!input?.trim().startsWith('{')) return false
  try {
    const value = JSON.parse(input)
    args[index] = (inline ? '--settings=' : '') + JSON.stringify({ ...value, disableAllHooks: true })
    return true
  } catch {
    return false
  }
}

export function bindPaperLaunch(args: string[], sessionId: string, cwd: string) {
  const grant = grants?.get(sessionId)
  if (!grant || grant.cwd !== cwd) return
  const index = args.indexOf('--sdk-url')
  if (index < 0 || !args[index + 1]) return
  const url = new URL(args[index + 1]!)
  if (url.pathname !== '/sdk/' + sessionId || !url.searchParams.get('token') || !restrictHooks(args)) return
  url.searchParams.set('paperGrant', grant.id)
  args[index + 1] = url.toString()
  // Never give an excerpt a path to shell, workspace, browser, other agents
  // or a project MCP server in this dedicated, read-scoped conversation.
  // The VM still checks Workflow permission. getTools exposes only
  // ResearchLibrary to the model, with the fixed audit program inside.
  args.push('--strict-mcp-config', '--tools', 'ResearchLibrary,Workflow')
  return true
}
