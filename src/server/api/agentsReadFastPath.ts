import { existsSync, readFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { getCwd } from '../../utils/cwd.js'
import { getBuiltInAgentsWithoutOverrides } from '../../tools/AgentTool/builtInAgents.js'
import { resolveBuiltInAgentOverrides } from '../../tools/AgentTool/builtInAgentOverrides.js'
import { resolveAgentModelDisplay, resolveAgentOverrides } from '../../tools/AgentTool/agentDisplay.js'

const DEFAULT_AVAILABLE_CUSTOM_AGENT_TOOLS = [
  'Bash',
  'Edit',
  'EnterWorktree',
  'ExitWorktree',
  'Glob',
  'Grep',
  'NotebookEdit',
  'PowerShell',
  'Read',
  'Skill',
  'TodoWrite',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Write',
]

function hasCustomOrPluginAgents(cwd: string): boolean {
  const home = os.homedir()
  const configDir = getClaudeConfigHomeDir()
  if (
    existsSync(path.join(configDir, 'agents')) ||
    existsSync(path.join(configDir, 'plugins')) ||
    existsSync(path.join(configDir, 'cloudspire', 'agent-overrides.json'))
  ) {
    return true
  }
  const settingsFile = path.join(configDir, 'settings.json')
  if (existsSync(settingsFile)) {
    try {
      const text = readFileSync(settingsFile, 'utf8')
      if (text.includes('builtInAgentOverrides') || text.includes('enabledPlugins') || text.includes('strictKnownMarketplaces')) {
        return true
      }
    } catch {
      return true
    }
  }
  if (cwd) {
    let dir = path.resolve(cwd)
    const homeResolved = path.resolve(home)
    for (let depth = 0; depth < 16; depth += 1) {
      if (
        existsSync(path.join(dir, '.claude', 'agents')) ||
        existsSync(path.join(dir, '.claude', 'settings.json')) ||
        existsSync(path.join(dir, '.claude', 'settings.local.json'))
      ) {
        return true
      }
      if (dir === homeResolved) break
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return false
}

/**
 * Fast-path handler for `GET /api/agents` when no user/project/plugin custom
 * agents or overrides exist on disk. Serves built-in agents directly from
 * `builtInAgents.ts` without eagerly importing `src/tools.ts` + plugin loaders.
 */
export async function tryHandleAgentsReadFastPath(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response | null> {
  if (req.method !== 'GET' || segments[1] !== 'agents' || segments[2]) {
    return null
  }
  const cwd = url.searchParams.get('cwd') || getCwd()
  if (hasCustomOrPluginAgents(cwd)) {
    return null
  }

  const shipped = getBuiltInAgentsWithoutOverrides()
  const overrides = resolveBuiltInAgentOverrides(shipped)
  const effectiveBuiltIns = shipped.map((agent) => {
    const override = overrides.get(agent.agentType)
    if (!override) return agent
    return {
      ...agent,
      ...(override.model !== undefined ? { model: override.model } : {}),
      ...(override.effort !== undefined ? { effort: override.effort } : {}),
      ...(override.provider !== undefined ? { provider: override.provider } : {}),
    }
  })
  const resolvedAgents = resolveAgentOverrides(effectiveBuiltIns, effectiveBuiltIns)

  const serialize = (agent: typeof effectiveBuiltIns[number], isActive: boolean) => {
    const base = shipped.find((entry) => entry.agentType === agent.agentType)
    return {
      agentType: agent.agentType,
      description: agent.whenToUse,
      model: agent.model,
      modelDisplay: resolveAgentModelDisplay(agent),
      effort: agent.effort,
      tools: agent.tools,
      systemPrompt: agent.getSystemPrompt.length === 0 ? agent.getSystemPrompt() : undefined,
      color: agent.color,
      source: agent.source,
      baseDir: agent.baseDir,
      isActive,
      editable: false,
      overridable: true,
      defaults: {
        model: base?.model ?? 'inherit',
        ...(base?.effort !== undefined ? { effort: base.effort } : {}),
      },
    }
  }

  return Response.json({
    availableTools: [...DEFAULT_AVAILABLE_CUSTOM_AGENT_TOOLS],
    activeAgents: effectiveBuiltIns.map((agent) => serialize(agent, true)),
    allAgents: resolvedAgents.map((agent) => ({
      ...serialize(agent, !agent.overriddenBy),
      overriddenBy: agent.overriddenBy,
    })),
  })
}
