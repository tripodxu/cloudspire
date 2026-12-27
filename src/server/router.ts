/**
 * API Router — 将请求路由到对应的 API handler
 *
 * Route modules are loaded on demand via dynamic import() so an idle server
 * does not eagerly parse, evaluate, and retain unused API trees and their
 * CLI/SDK dependencies in memory.
 */

import { apiPerformanceMonitor } from './services/apiPerformanceMonitor.js'

import { hasOnlyRemoteBrowserUsePatchKeys, projectRemoteBrowserUseConfig, projectRemoteConnectors, projectRemoteProvider, projectRemoteSettings, remoteBrowserUseRouteAllowed, remoteProviderRouteAllowed, remoteSettingsRouteAllowed, replaceRemoteCompatibility, validateRemoteBrowserUseConfigPatch, validateRemoteSettingsPatch, type ApiRequestContext } from './remoteBrowserPolicy.js'
import type { SavedProvider } from './types/provider.js'
import { remoteProviderNeedsCredentials } from './remoteProviderCredentials.js'

export async function handleApiRequest(req: Request, url: URL, context: ApiRequestContext = {}): Promise<Response> {
  const span = apiPerformanceMonitor.begin(req.method, url.pathname)
  try {
    return span.complete(await handleApiRequestWithoutPerformance(req, url, context))
  } catch (error) {
    span.fail()
    throw error
  }
}

async function handleApiRequestWithoutPerformance(req: Request, url: URL, context: ApiRequestContext = {}): Promise<Response> {
  const mobileParts = url.pathname.split('/').filter(Boolean)
  if (mobileParts[1] === 'sessions' && mobileParts[2] === 'mobile-push') {
    return (await import('./api/mobilePush.js')).handleMobilePushApi(req, mobileParts, context)
  }
  if (!context.remoteBrowser) return routeApiRequest(req, url, context)
  const parts = url.pathname.split('/').filter(Boolean)
  if (
    parts[1] === 'usage-summary' ||
    parts[1] === 'themes' ||
    parts[1] === 'server-auth' ||
    parts[1] === 'server-pair' ||
    (parts[1] === 'skills' && req.method !== 'GET') ||
    (parts[1] === 'plugins' && (req.method !== 'GET' || parts.length !== 2)) ||
    (parts[1] === 'mcp' && (req.method !== 'GET' || parts[2] === 'preflight' || parts[3] === 'authorize')) ||
    (parts[1] === 'adapters' && parts[2] === 'runtime' && parts[3] === 'restart')
  ) {
    return Response.json({ error: 'Desktop-only capability' }, { status: 403 })
  }
  const isProvider = parts[1] === 'providers'
  const isSettings = parts[1] === 'settings'
  const isBrowserUse = parts[1] === 'browser-use'
  const isConnectors = parts[1] === 'connectors'
  if (!isProvider && !isSettings && !isBrowserUse && !isConnectors) return routeApiRequest(req, url, context)
  if (
    (isProvider && !remoteProviderRouteAllowed(parts, req.method)) ||
    (isSettings && !remoteSettingsRouteAllowed(parts, req.method)) ||
    (isBrowserUse && !remoteBrowserUseRouteAllowed(parts, req.method)) ||
    (isConnectors && !(parts.length === 2 && req.method === 'GET'))
  ) {
    return Response.json({ error: 'Desktop-only capability' }, { status: 403 })
  }
  try {
    const createsProvider = isProvider && parts.length === 2 && req.method === 'POST'
    if (createsProvider || (req.method === 'PUT' && (isSettings || isBrowserUse || (isProvider && parts.length === 3 && parts[2] !== 'reorder')))) {
      const body: unknown = await req.json()
      if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Object required' }, { status: 400 })
      const input = { ...body } as Record<string, unknown>
      if (isSettings && !validateRemoteSettingsPatch(input)) return Response.json({ error: 'Unsupported General setting' }, { status: 400 })
      if (isBrowserUse) {
        if (!hasOnlyRemoteBrowserUsePatchKeys(input)) {
          return Response.json({ error: 'Only Browser Use enablement and target can be changed remotely' }, { status: 403 })
        }
        if (!validateRemoteBrowserUseConfigPatch(input)) {
          return Response.json({ error: 'Invalid Browser Use configuration patch' }, { status: 400 })
        }
      }
      if (isProvider) {
        const { ProviderService } = await import('./services/providerService.js')
        const saved = createsProvider ? undefined : await new ProviderService().getProvider(parts[2]!)
        if (saved && remoteProviderNeedsCredentials(saved, input)) {
          return Response.json({ error: 'Changing a credential destination requires an explicit API key', code: 'REMOTE_PROVIDER_CREDENTIAL_REQUIRED' }, { status: 400 })
        }
        // Empty fields mean retain the saved secret, never replace with the redacted placeholder.
        if (!createsProvider && input.apiKey === '') delete input.apiKey
        if (input.requestCompatibility === null || (input.requestCompatibility && typeof input.requestCompatibility === 'object' && !Array.isArray(input.requestCompatibility))) {
          input.requestCompatibility = replaceRemoteCompatibility(saved?.requestCompatibility, input.requestCompatibility as Record<string, unknown> | null)
          if (createsProvider && input.requestCompatibility === null) delete input.requestCompatibility
        }
        if (input.imageGeneration && typeof input.imageGeneration === 'object' && !Array.isArray(input.imageGeneration)) {
          const image = { ...input.imageGeneration } as Record<string, unknown>
          if (!createsProvider && (image.apiKey === '' || image.apiKey === undefined)) {
            image.apiKey = saved?.imageGeneration?.apiKey
          }
          input.imageGeneration = image
        }
      }
      req = new Request(req.url, { method: req.method, headers: req.headers, body: JSON.stringify(input) })
    }
    const response = await routeApiRequest(req, url, context)
    if (!response.ok) return response
    const body = await response.json() as Record<string, unknown>
    if (isSettings && req.method === 'GET') return Response.json(projectRemoteSettings(body))
    if (isBrowserUse) return Response.json(projectRemoteBrowserUseConfig(body), { status: response.status })
    if (isConnectors) return Response.json(projectRemoteConnectors(body), { status: response.status })
    if (isProvider) {
      if (Array.isArray(body.providers)) body.providers = (body.providers as SavedProvider[]).map(projectRemoteProvider)
      if (body.provider && typeof body.provider === 'object') body.provider = projectRemoteProvider(body.provider as SavedProvider)
      if (body.updateCheck && typeof body.updateCheck === 'object' && !Array.isArray(body.updateCheck)) {
        const { error: _hostError, ...safeUpdateCheck } = body.updateCheck as Record<string, unknown>
        body.updateCheck = safeUpdateCheck
      }
    }
    return Response.json(body, { status: response.status })
  } catch {
    return Response.json({ error: 'Remote settings request failed' }, { status: 400 })
  }
}

async function routeApiRequest(req: Request, url: URL, context: ApiRequestContext = {}): Promise<Response> {
  const path = url.pathname
  const segments = path.split('/').filter(Boolean) // ['api', 'sessions', ...]

  // Route to appropriate handler based on the second segment
  const resource = segments[1]

  switch (resource) {
    case 'research':
      if (context.remoteBrowser || context.requestKind !== 'local-trusted' || !context.localRenderer) {
        return Response.json({ error: 'FORBIDDEN', message: 'Local desktop required' }, { status: 403 })
      }
      return (await import('./api/research/selection.js')).handleResearchApi(req, url, segments, context)
    case 'session-collaboration': {
      const [{ handleSessionCollaborationUiApi }, { getSessionCollaborationService }] = await Promise.all([
        import('./api/sessionCollaboration.js'),
        import('./services/sessionCollaborationHost.js'),
      ])
      return handleSessionCollaborationUiApi(req, url, await getSessionCollaborationService())
    }
    case 'sessions': {
      // Route /api/sessions/:id/chat/* to conversations handler
      const subResource = segments[3]
      if (subResource === 'chat') {
        return (await import('./api/conversations.js')).handleConversationsApi(req, url, segments)
      }
      const fast = await (await import('./api/sessionsReadRoutes.js')).tryHandleSessionsReadFastPath(req, url, segments)
      if (fast) return fast
      return (await import('./api/sessions.js')).handleSessionsApi(req, url, segments)
    }

    case 'conversations':
      return (await import('./api/conversations.js')).handleConversationsApi(req, url, segments)

    case 'settings':
      return (await import('./api/settings.js')).handleSettingsApi(req, url, segments)

    case 'models':
    case 'effort':
      return (await import('./api/models.js')).handleModelsApi(req, url, segments)

    case 'permissions':
      return (await import('./api/settings.js')).handleSettingsApi(req, url, segments) // permissions under settings

    case 'scheduled-tasks':
      return (await import('./api/scheduled-tasks.js')).handleScheduledTasksApi(req, url, segments)

    case 'search':
      return (await import('./api/search.js')).handleSearchApi(req, url, segments)

    case 'agents': {
      const fast = await (await import('./api/agentsReadFastPath.js')).tryHandleAgentsReadFastPath(req, url, segments)
      if (fast) return fast
      return (await import('./api/agents.js')).handleAgentsApi(req, url, segments)
    }
    case 'tasks':
      return (await import('./api/tasks.js')).handleTasksApi(req, segments)

    case 'status':
      return (await import('./api/status.js')).handleStatusApi(req, url, segments, context.requestKind ?? (context.remoteBrowser ? 'h5-browser' : 'local-trusted'))

    case 'teams':
      return (await import('./api/teams.js')).handleTeamsApi(req, url, segments)

    case 'workflows':
      return (await import('./api/workflows.js')).handleWorkflowsApi(req, url, segments)

    case 'providers':
      return (await import('./api/providers.js')).handleProvidersApi(req, url, segments)

    case 'cloudspire-oauth':
      return (await import('./api/cloudspire-oauth.js')).handleCloudspireOAuthApi(req, url, segments)

    case 'cloudspire-openai-oauth':
      return (await import('./api/cloudspire-openai-oauth.js')).handleCloudspireOpenAIOAuthApi(req, url, segments)

    case 'cloudspire-grok-oauth':
      return (await import('./api/cloudspire-grok-oauth.js')).handleCloudspireGrokOAuthApi(req, url, segments)

    case 'cloudspire-deepseek-oauth':
      return (await import('./api/cloudspire-deepseek-oauth.js')).handleCloudspireDeepSeekOAuthApi(req, url, segments)

    case 'adapters':
      // Adapter protocols pull in platform SDKs that are unnecessary for the
      // core server path. Load them only when this API is actually used.
      return (await import('./api/adapters.js')).handleAdaptersApi(req, url, segments)

    case 'skills': {
      if (req.method === 'GET' && segments[2] === 'mentions') {
        const [{ listCapabilityMentions }, { getCwd }, { errorResponse }] = await Promise.all([
          import('./services/capabilityMentionService.js'),
          import('../utils/cwd.js'),
          import('./middleware/errorHandler.js'),
        ])
        try {
          return Response.json(await listCapabilityMentions(url.searchParams.get('cwd') || getCwd(), {
            providerId: url.searchParams.get('providerId') || undefined,
            agentProfile: url.searchParams.get('agentProfile') === 'lean' ? 'lean' : undefined,
          }))
        } catch (error) {
          return errorResponse(error)
        }
      }
      if (req.method === 'GET' && segments[2] === 'commands') {
        const [{ tryFastBundledSlashCommands }, { getCwd }, { ApiError, errorResponse }, fsPromises, nodePath] = await Promise.all([
          import('./services/capabilityMentionService.js'),
          import('../utils/cwd.js'),
          import('./middleware/errorHandler.js'),
          import('node:fs/promises'),
          import('node:path'),
        ])
        const cwd = url.searchParams.get('cwd') || getCwd()
        if (!nodePath.isAbsolute(cwd) || cwd.includes('\0')) {
          return errorResponse(ApiError.badRequest('cwd must be an absolute directory path'))
        }
        const directory = await fsPromises.stat(cwd).catch(() => null)
        if (!directory?.isDirectory()) {
          return errorResponse(ApiError.badRequest('cwd must be an existing directory'))
        }
        const fastCommands = tryFastBundledSlashCommands(cwd, {
          providerId: url.searchParams.get('providerId') || undefined,
          agentProfile: url.searchParams.get('agentProfile') || undefined,
        })
        if (fastCommands) {
          return Response.json({ commands: fastCommands })
        }
      }
      return (await import('./api/skills.js')).handleSkillsApi(req, url, segments)
    }

    case 'market':
      return (await import('./api/market.js')).handleMarketApi(req, url, segments)

    case 'mcp':
      return (await import('./api/mcp.js')).handleMcpApi(req, url, segments)

    case 'connectors':
      return (await import('./api/connectors.js')).handleConnectorsApi(req, url, segments)

    case 'plugins':
      return (await import('./api/plugins.js')).handlePluginsApi(req, url, segments)

    case 'computer-use':
      return (await import('./api/computer-use.js')).handleComputerUseApi(req, url, segments)

    case 'browser-use':
      if (req.method === 'GET' && segments[2] === 'config' && !segments[3]) {
        const { loadBrowserUseConfig } = await import('../services/browserUse/config.js')
        return Response.json(loadBrowserUseConfig({ bypassCache: true }))
      }
      return (await import('./api/browser-use.js')).handleBrowserUseUiApi(req, url, segments)

    case 'diagnostics':
      return (await import('./api/diagnostics.js')).handleDiagnosticsApi(req, url, segments)

    case 'doctor':
      return (await import('./api/doctor.js')).handleDoctorApi(req, url, segments)

    case 'h5-access':
      return (await import('./api/h5-access.js')).handleH5AccessApi(req, url, segments)

    case 'server-pair':
      return (await import('./api/server-auth.js')).handleServerPairApi(req, url, segments, { serverPort: context.serverPort ?? 3456 })

    case 'server-auth':
      return (await import('./api/server-auth.js')).handleServerAuthApi(req, url, segments, { serverPort: context.serverPort ?? 3456 })

    case 'activity-stats':
      return (await import('./api/activityStats.js')).handleActivityStatsApi(req, url, segments)

    case 'usage-summary':
      return (await import('./api/usage-summary.js')).handleUsageSummaryApi(req, url, segments)

    case 'open-targets':
      return (await import('./api/open-targets.js')).handleOpenTargetsApi(req, url, segments)

    case 'memory':
      return (await import('./api/memory.js')).handleMemoryApi(req, url, segments)

    case 'desktop-ui':
      return (await import('./api/desktop-ui.js')).handleDesktopUiApi(req, url, segments)

    case 'themes':
      return (await import('./api/themes.js')).handleThemesApi(req, url, segments)

    case 'voice':
      return (await import('./api/voice.js')).handleVoiceApi(req, url, segments)

    case 'prompt-optimize':
      return (await import('./api/promptOptimize.js')).handleDraftPromptOptimizeRoute(req, url, segments)

    case 'traces':
      return (await import('./api/traces.js')).handleTracesApi(req, url, segments)

    case 'filesystem':
      return (await import('./api/filesystem.js')).handleFilesystemRoute(url.pathname, url, req.signal, req.headers, req)

    case 'mobile-update':
      return (await import('./api/mobileUpdate.js')).handleMobileUpdateApi(req, url, segments)

    default:
      return Response.json(
        { error: 'Not Found', message: `Unknown API resource: ${resource}` },
        { status: 404 }
      )
  }
}
