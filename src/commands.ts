// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { feature } from 'bun:bundle'
import advisor from './commands/advisor.js'
import agent from './commands/agent.js'
import { builtInCommandNames as getStaticBuiltInCommandNames } from './commands/builtInCommandNames.js'
import clear from './commands/clear/index.js'
import compact from './commands/compact/index.js'
import { context, contextNonInteractive } from './commands/context/index.js'
import cost from './commands/cost/index.js'
import {
  extraUsage,
  extraUsageNonInteractive,
} from './commands/extra-usage/index.js'
import fast, { fastNonInteractive } from './commands/fast/index.js'
import files from './commands/files/index.js'
import goal from './commands/goal/index.js'
import heapDump from './commands/heapdump/index.js'
import init from './commands/init.js'
import pr_comments from './commands/pr_comments/index.js'
import releaseNotes from './commands/release-notes/index.js'
import review, { ultrareview } from './commands/review.js'
import securityReview from './commands/security-review.js'
import team from './commands/team.js'

// Dead code elimination: TUI-only interactive commands are omitted from the
// headless desktop sidecar build (CLOUDSPIRE_HEADLESS_SIDECAR) so Ink/React
// command panels (Config, ManagePlugins, LogSelector, Doctor, Stats, etc.)
// tree-shake cleanly out of claude-sidecar while the interactive CLI stays
// 100% untouched.
/* eslint-disable @typescript-eslint/no-require-imports */
const addDir = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/add-dir/index.js') as typeof import('./commands/add-dir/index.js')).default
  : null
const agents = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/agents/index.js') as typeof import('./commands/agents/index.js')).default
  : null
const branch = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/branch/index.js') as typeof import('./commands/branch/index.js')).default
  : null
const btw = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/btw/index.js') as typeof import('./commands/btw/index.js')).default
  : null
const chrome = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/chrome/index.js') as typeof import('./commands/chrome/index.js')).default
  : null
const color = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/color/index.js') as typeof import('./commands/color/index.js')).default
  : null
const config = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/config/index.js') as typeof import('./commands/config/index.js')).default
  : null
const copy = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/copy/index.js') as typeof import('./commands/copy/index.js')).default
  : null
const desktop = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/desktop/index.js') as typeof import('./commands/desktop/index.js')).default
  : null
const diff = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/diff/index.js') as typeof import('./commands/diff/index.js')).default
  : null
const doctor = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/doctor/index.js') as typeof import('./commands/doctor/index.js')).default
  : null
const effort = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/effort/index.js') as typeof import('./commands/effort/index.js')).default
  : null
const exit = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/exit/index.js') as typeof import('./commands/exit/index.js')).default
  : null
const exportCommand = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/export/index.js') as typeof import('./commands/export/index.js')).default
  : null
const feedback = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/feedback/index.js') as typeof import('./commands/feedback/index.js')).default
  : null
const help = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/help/index.js') as typeof import('./commands/help/index.js')).default
  : null
const hooks = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/hooks/index.js') as typeof import('./commands/hooks/index.js')).default
  : null
const ide = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/ide/index.js') as typeof import('./commands/ide/index.js')).default
  : null
const installGitHubApp = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/install-github-app/index.js') as typeof import('./commands/install-github-app/index.js')).default
  : null
const installSlackApp = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/install-slack-app/index.js') as typeof import('./commands/install-slack-app/index.js')).default
  : null
const keybindings = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/keybindings/index.js') as typeof import('./commands/keybindings/index.js')).default
  : null
const login = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/login/index.js') as typeof import('./commands/login/index.js')).default
  : null
const logout = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/logout/index.js') as typeof import('./commands/logout/index.js')).default
  : null
const mcp = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/mcp/index.js') as typeof import('./commands/mcp/index.js')).default
  : null
const memory = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/memory/index.js') as typeof import('./commands/memory/index.js')).default
  : null
const mobile = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/mobile/index.js') as typeof import('./commands/mobile/index.js')).default
  : null
const model = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/model/index.js') as typeof import('./commands/model/index.js')).default
  : null
const outputStyle = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/output-style/index.js') as typeof import('./commands/output-style/index.js')).default
  : null
const passes = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/passes/index.js') as typeof import('./commands/passes/index.js')).default
  : null
const permissions = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/permissions/index.js') as typeof import('./commands/permissions/index.js')).default
  : null
const plan = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/plan/index.js') as typeof import('./commands/plan/index.js')).default
  : null
const plugin = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/plugin/index.js') as typeof import('./commands/plugin/index.js')).default
  : null
const privacySettings = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/privacy-settings/index.js') as typeof import('./commands/privacy-settings/index.js')).default
  : null
const rateLimitOptions = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/rate-limit-options/index.js') as typeof import('./commands/rate-limit-options/index.js')).default
  : null
const reloadPlugins = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/reload-plugins/index.js') as typeof import('./commands/reload-plugins/index.js')).default
  : null
const remoteEnv = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/remote-env/index.js') as typeof import('./commands/remote-env/index.js')).default
  : null
const rename = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/rename/index.js') as typeof import('./commands/rename/index.js')).default
  : null
const resume = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/resume/index.js') as typeof import('./commands/resume/index.js')).default
  : null
const rewind = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/rewind/index.js') as typeof import('./commands/rewind/index.js')).default
  : null
const sandboxToggle = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/sandbox-toggle/index.js') as typeof import('./commands/sandbox-toggle/index.js')).default
  : null
const session = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/session/index.js') as typeof import('./commands/session/index.js')).default
  : null
const skills = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/skills/index.js') as typeof import('./commands/skills/index.js')).default
  : null
const stats = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/stats/index.js') as typeof import('./commands/stats/index.js')).default
  : null
const status = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/status/index.js') as typeof import('./commands/status/index.js')).default
  : null
const statusline = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/statusline.js') as typeof import('./commands/statusline.js')).default
  : null
const stickers = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/stickers/index.js') as typeof import('./commands/stickers/index.js')).default
  : null
const tag = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/tag/index.js') as typeof import('./commands/tag/index.js')).default
  : null
const tasks = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/tasks/index.js') as typeof import('./commands/tasks/index.js')).default
  : null
const terminalSetup = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/terminalSetup/index.js') as typeof import('./commands/terminalSetup/index.js')).default
  : null
const theme = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/theme/index.js') as typeof import('./commands/theme/index.js')).default
  : null
const thinkback = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/thinkback/index.js') as typeof import('./commands/thinkback/index.js')).default
  : null
const thinkbackPlay = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/thinkback-play/index.js') as typeof import('./commands/thinkback-play/index.js')).default
  : null
const upgrade = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/upgrade/index.js') as typeof import('./commands/upgrade/index.js')).default
  : null
const usage = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/usage/index.js') as typeof import('./commands/usage/index.js')).default
  : null
const vim = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/vim/index.js') as typeof import('./commands/vim/index.js')).default
  : null
const workflowsCmd = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/workflows/index.js') as typeof import('./commands/workflows/index.js')).default
  : null
const buddy = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/buddy/index.js') as typeof import('./commands/buddy/index.js')).default
  : null

// Internal-only commands (also eliminated from headless desktop sidecar)
const antTrace = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/ant-trace/index.js') as typeof import('./commands/ant-trace/index.js')).default
  : null
const autofixPr = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/autofix-pr/index.js') as typeof import('./commands/autofix-pr/index.js')).default
  : null
const backfillSessions = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/backfill-sessions/index.js') as typeof import('./commands/backfill-sessions/index.js')).default
  : null
const breakCache = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/break-cache/index.js') as typeof import('./commands/break-cache/index.js')).default
  : null
const bridgeKick = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/bridge-kick.js') as typeof import('./commands/bridge-kick.js')).default
  : null
const bughunter = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/bughunter/index.js') as typeof import('./commands/bughunter/index.js')).default
  : null
const commit = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/commit.js') as typeof import('./commands/commit.js')).default
  : null
const commitPushPr = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/commit-push-pr.js') as typeof import('./commands/commit-push-pr.js')).default
  : null
const ctx_viz = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/ctx_viz/index.js') as typeof import('./commands/ctx_viz/index.js')).default
  : null
const debugToolCall = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/debug-tool-call/index.js') as typeof import('./commands/debug-tool-call/index.js')).default
  : null
const env = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/env/index.js') as typeof import('./commands/env/index.js')).default
  : null
const goodClaude = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/good-claude/index.js') as typeof import('./commands/good-claude/index.js')).default
  : null
const initVerifiers = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/init-verifiers.js') as typeof import('./commands/init-verifiers.js')).default
  : null
const issue = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/issue/index.js') as typeof import('./commands/issue/index.js')).default
  : null
const mockLimits = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/mock-limits/index.js') as typeof import('./commands/mock-limits/index.js')).default
  : null
const oauthRefresh = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/oauth-refresh/index.js') as typeof import('./commands/oauth-refresh/index.js')).default
  : null
const onboarding = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/onboarding/index.js') as typeof import('./commands/onboarding/index.js')).default
  : null
const perfIssue = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/perf-issue/index.js') as typeof import('./commands/perf-issue/index.js')).default
  : null
const resetLimitsMod = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/reset-limits/index.js') as typeof import('./commands/reset-limits/index.js'))
  : null
const resetLimits = resetLimitsMod?.resetLimits ?? null
const resetLimitsNonInteractive = resetLimitsMod?.resetLimitsNonInteractive ?? null
const share = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/share/index.js') as typeof import('./commands/share/index.js')).default
  : null
const summary = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/summary/index.js') as typeof import('./commands/summary/index.js')).default
  : null
const teleport = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/teleport/index.js') as typeof import('./commands/teleport/index.js')).default
  : null
const version = !feature('CLOUDSPIRE_HEADLESS_SIDECAR')
  ? (require('./commands/version.js') as typeof import('./commands/version.js')).default
  : null
const agentsPlatform =
  !feature('CLOUDSPIRE_HEADLESS_SIDECAR') && process.env.USER_TYPE === 'ant'
    ? require('./commands/agents-platform/index.js').default
    : null

// Dead code elimination: conditional feature imports
const proactive =
  feature('PROACTIVE') || feature('KAIROS')
    ? require('./commands/proactive.js').default
    : null
const briefCommand =
  feature('KAIROS') || feature('KAIROS_BRIEF')
    ? require('./commands/brief.js').default
    : null
const assistantCommand = feature('KAIROS')
  ? require('./commands/assistant/index.js').default
  : null
const bridge = feature('BRIDGE_MODE')
  ? require('./commands/bridge/index.js').default
  : null
const remoteControlServerCommand =
  feature('DAEMON') && feature('BRIDGE_MODE')
    ? require('./commands/remoteControlServer/index.js').default
    : null
const voiceCommand = feature('VOICE_MODE')
  ? require('./commands/voice/index.js').default
  : null
const forceSnip = feature('HISTORY_SNIP')
  ? require('./commands/force-snip.js').default
  : null
const webCmd = feature('CCR_REMOTE_SETUP')
  ? (
      require('./commands/remote-setup/index.js') as typeof import('./commands/remote-setup/index.js')
    ).default
  : null
const clearSkillIndexCache = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (
      require('./services/skillSearch/localSearch.js') as typeof import('./services/skillSearch/localSearch.js')
    ).clearSkillIndexCache
  : null
const subscribePr = feature('KAIROS_GITHUB_WEBHOOKS')
  ? require('./commands/subscribe-pr.js').default
  : null
const ultraplan = feature('ULTRAPLAN')
  ? require('./commands/ultraplan.js').default
  : null
const torch = feature('TORCH') ? require('./commands/torch.js').default : null
const peersCmd = feature('UDS_INBOX')
  ? (
      require('./commands/peers/index.js') as typeof import('./commands/peers/index.js')
    ).default
  : null
const forkCmd = feature('FORK_SUBAGENT')
  ? (
      require('./commands/fork/index.js') as typeof import('./commands/fork/index.js')
    ).default
  : null
/* eslint-enable @typescript-eslint/no-require-imports */
import { logError } from './utils/log.js'
import { toError } from './utils/errors.js'
import { logForDebugging } from './utils/debug.js'
import {
  getSkillDirCommands,
  clearSkillCaches,
  getDynamicSkills,
} from './skills/loadSkillsDir.js'
import { getBundledSkills } from './skills/bundledSkills.js'
import { getInitializedBundledSkills } from './skills/bundled/index.js'
import { getBuiltinPluginSkillCommands } from './plugins/builtinPlugins.js'
import {
  getPluginCommands,
  clearPluginCommandCache,
  getPluginSkills,
  clearPluginSkillsCache,
} from './utils/plugins/loadPluginCommands.js'
import memoize from 'lodash-es/memoize.js'
import { isUsing3PServices, isClaudeAISubscriber } from './utils/auth.js'
import { isFirstPartyAnthropicBaseUrl } from './utils/model/providers.js'
// insights.ts is 113KB (3200 lines, includes diffLines/html rendering). Lazy
// shim defers the heavy module until /insights is actually invoked.
const usageReport: Command = {
  type: 'prompt',
  name: 'insights',
  description: 'Generate a report analyzing your Claude Code sessions',
  contentLength: 0,
  progressMessage: 'analyzing your sessions',
  source: 'builtin',
  async getPromptForCommand(args, context) {
    const real = (await import('./commands/insights.js')).default
    if (real.type !== 'prompt') throw new Error('unreachable')
    return real.getPromptForCommand(args, context)
  },
}
import { getSettingSourceName } from './utils/settings/constants.js'
import {
  type Command,
  getCommandName,
  isCommandEnabled,
} from './types/command.js'

// Re-export types from the centralized location
export type {
  Command,
  CommandBase,
  CommandResultDisplay,
  LocalCommandResult,
  LocalJSXCommandContext,
  PromptCommand,
  ResumeEntrypoint,
} from './types/command.js'
export { getCommandName, isCommandEnabled } from './types/command.js'

// Commands that get eliminated from the external build
export const INTERNAL_ONLY_COMMANDS = [
  backfillSessions,
  breakCache,
  bughunter,
  commit,
  commitPushPr,
  ctx_viz,
  goodClaude,
  issue,
  initVerifiers,
  ...(forceSnip ? [forceSnip] : []),
  mockLimits,
  bridgeKick,
  version,
  ...(ultraplan ? [ultraplan] : []),
  ...(subscribePr ? [subscribePr] : []),
  resetLimits,
  resetLimitsNonInteractive,
  onboarding,
  share,
  summary,
  teleport,
  antTrace,
  perfIssue,
  env,
  oauthRefresh,
  debugToolCall,
  agentsPlatform,
  autofixPr,
].filter(Boolean)

// Declared as a function so that we don't run this until getCommands is called,
// since underlying functions read from config, which can't be read at module initialization time
const COMMANDS = memoize((): Command[] =>
  [
    addDir,
    advisor,
    agent,
    agents,
    branch,
    btw,
    chrome,
    clear,
    color,
    compact,
    config,
    copy,
    desktop,
    ...(!feature('CLOUDSPIRE_HEADLESS_SIDECAR') ? [context] : []),
    contextNonInteractive,
    cost,
    diff,
    doctor,
    effort,
    exit,
    ...(!feature('CLOUDSPIRE_HEADLESS_SIDECAR') ? [fast] : []),
    fastNonInteractive,
    files,
    heapDump,
    help,
    ide,
    init,
    keybindings,
    installGitHubApp,
    installSlackApp,
    mcp,
    memory,
    mobile,
    model,
    outputStyle,
    remoteEnv,
    plugin,
    pr_comments,
    releaseNotes,
    reloadPlugins,
    rename,
    resume,
    session,
    skills,
    stats,
    status,
    statusline,
    stickers,
    tag,
    team,
    theme,
    feedback,
    goal,
    review,
    ...(!feature('CLOUDSPIRE_HEADLESS_SIDECAR') ? [ultrareview] : []),
    rewind,
    securityReview,
    terminalSetup,
    upgrade,
    ...(!feature('CLOUDSPIRE_HEADLESS_SIDECAR') ? [extraUsage] : []),
    extraUsageNonInteractive,
    rateLimitOptions,
    usage,
    usageReport,
    vim,
    ...(webCmd ? [webCmd] : []),
    ...(forkCmd ? [forkCmd] : []),
    ...(buddy ? [buddy] : []),
    ...(proactive ? [proactive] : []),
    ...(briefCommand ? [briefCommand] : []),
    ...(assistantCommand ? [assistantCommand] : []),
    ...(bridge ? [bridge] : []),
    ...(remoteControlServerCommand ? [remoteControlServerCommand] : []),
    ...(voiceCommand ? [voiceCommand] : []),
    thinkback,
    thinkbackPlay,
    permissions,
    plan,
    privacySettings,
    hooks,
    exportCommand,
    sandboxToggle,
    ...(!isUsing3PServices() && logout && login ? [logout, login()] : []),
    passes,
    ...(peersCmd ? [peersCmd] : []),
    tasks,
    ...(workflowsCmd ? [workflowsCmd] : []),
    ...(torch ? [torch] : []),
    ...(process.env.USER_TYPE === 'ant' && !process.env.IS_DEMO
      ? INTERNAL_ONLY_COMMANDS
      : []),
  ].filter((c): c is Command => c !== null),
)

export const builtInCommandNames = memoize((): Set<string> => {
  if (feature('CLOUDSPIRE_HEADLESS_SIDECAR')) {
    return getStaticBuiltInCommandNames()
  }
  return new Set(COMMANDS().flatMap(_ => [_.name, ...(_.aliases ?? [])]))
})

/**
 * The commands that live inside the binary — built-ins plus bundled skills —
 * with no disk or network work of any kind.
 *
 * The desktop server answers `GET /slash-commands` for sessions whose CLI
 * subprocess has not started yet, and it can only scan directories. Everything
 * compiled in was therefore missing from a new session's slash menu — which is
 * precisely when a user opens that menu. See listSkillSlashCommands().
 *
 * Availability and isEnabled are evaluated on every call, exactly as
 * getCommands() does, so a feature the user has switched off stays hidden.
 */
export function getCompiledInCommands(): Command[] {
  // The CLI registers these during startup; the server process never runs that
  // path.
  const commands: Command[] = [...getInitializedBundledSkills()]

  try {
    commands.push(...COMMANDS())
  } catch (err) {
    // Building the built-in table reads auth state, so it throws when nobody
    // has signed in yet. Bundled skills need no credentials — dropping them
    // alongside the built-ins would empty a new user's slash menu completely.
    logForDebugging(
      `Built-in commands unavailable, listing bundled skills only: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }

  return commands.filter(
    _ => meetsAvailabilityRequirement(_) && isCommandEnabled(_),
  )
}

async function getSkills(cwd: string): Promise<{
  skillDirCommands: Command[]
  pluginSkills: Command[]
  bundledSkills: Command[]
  builtinPluginSkills: Command[]
}> {
  try {
    const [skillDirCommands, pluginSkills] = await Promise.all([
      getSkillDirCommands(cwd).catch(err => {
        logError(toError(err))
        logForDebugging(
          'Skill directory commands failed to load, continuing without them',
        )
        return []
      }),
      getPluginSkills().catch(err => {
        logError(toError(err))
        logForDebugging('Plugin skills failed to load, continuing without them')
        return []
      }),
    ])
    // Bundled skills are registered synchronously at startup
    const bundledSkills = getBundledSkills()
    // Built-in plugin skills come from enabled built-in plugins
    const builtinPluginSkills = getBuiltinPluginSkillCommands()
    logForDebugging(
      `getSkills returning: ${skillDirCommands.length} skill dir commands, ${pluginSkills.length} plugin skills, ${bundledSkills.length} bundled skills, ${builtinPluginSkills.length} builtin plugin skills`,
    )
    return {
      skillDirCommands,
      pluginSkills,
      bundledSkills,
      builtinPluginSkills,
    }
  } catch (err) {
    // This should never happen since we catch at the Promise level, but defensive
    logError(toError(err))
    logForDebugging('Unexpected error in getSkills, returning empty')
    return {
      skillDirCommands: [],
      pluginSkills: [],
      bundledSkills: [],
      builtinPluginSkills: [],
    }
  }
}

/* eslint-disable @typescript-eslint/no-require-imports */
const getWorkflowCommands = (
  require('./tools/WorkflowTool/createWorkflowCommand.js') as typeof import('./tools/WorkflowTool/createWorkflowCommand.js')
).getWorkflowCommands
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * Filters commands by their declared `availability` (auth/provider requirement).
 * Commands without `availability` are treated as universal.
 * This runs before `isEnabled()` so that provider-gated commands are hidden
 * regardless of feature-flag state.
 *
 * Not memoized — auth state can change mid-session (e.g. after /login),
 * so this must be re-evaluated on every getCommands() call.
 */
export function meetsAvailabilityRequirement(cmd: Command): boolean {
  if (!cmd.availability) return true
  for (const a of cmd.availability) {
    switch (a) {
      case 'claude-ai':
        if (isClaudeAISubscriber()) return true
        break
      case 'console':
        // Console API key user = direct 1P API customer (not 3P, not claude.ai).
        // Excludes 3P (Bedrock/Vertex/Foundry) who don't set ANTHROPIC_BASE_URL
        // and gateway users who proxy through a custom base URL.
        if (
          !isClaudeAISubscriber() &&
          !isUsing3PServices() &&
          isFirstPartyAnthropicBaseUrl()
        )
          return true
        break
      default: {
        const _exhaustive: never = a
        void _exhaustive
        break
      }
    }
  }
  return false
}

/**
 * Loads all command sources (skills, plugins, workflows). Memoized by cwd
 * because loading is expensive (disk I/O, dynamic imports).
 */
const loadAllCommands = memoize(async (cwd: string): Promise<Command[]> => {
  const [
    { skillDirCommands, pluginSkills, bundledSkills, builtinPluginSkills },
    pluginCommands,
    workflowCommands,
  ] = await Promise.all([
    getSkills(cwd),
    getPluginCommands(),
    getWorkflowCommands ? getWorkflowCommands(cwd) : Promise.resolve([]),
  ])

  return [
    ...bundledSkills,
    ...builtinPluginSkills,
    ...skillDirCommands,
    ...workflowCommands,
    ...pluginCommands,
    ...pluginSkills,
    ...COMMANDS(),
  ]
})

/**
 * Returns commands available to the current user. The expensive loading is
 * memoized, but availability and isEnabled checks run fresh every call so
 * auth changes (e.g. /login) take effect immediately.
 */
export async function getCommands(cwd: string): Promise<Command[]> {
  const allCommands = await loadAllCommands(cwd)

  // Get dynamic skills discovered during file operations
  const dynamicSkills = getDynamicSkills()

  // Build base commands without dynamic skills
  const baseCommands = allCommands.filter(
    _ => meetsAvailabilityRequirement(_) && isCommandEnabled(_),
  )

  if (dynamicSkills.length === 0) {
    return baseCommands
  }

  // Dedupe dynamic skills - only add if not already present
  const baseCommandNames = new Set(baseCommands.map(c => c.name))
  const uniqueDynamicSkills = dynamicSkills.filter(
    s =>
      !baseCommandNames.has(s.name) &&
      meetsAvailabilityRequirement(s) &&
      isCommandEnabled(s),
  )

  if (uniqueDynamicSkills.length === 0) {
    return baseCommands
  }

  // Insert dynamic skills after plugin skills but before built-in commands
  const builtInNames = new Set(COMMANDS().map(c => c.name))
  const insertIndex = baseCommands.findIndex(c => builtInNames.has(c.name))

  if (insertIndex === -1) {
    return [...baseCommands, ...uniqueDynamicSkills]
  }

  return [
    ...baseCommands.slice(0, insertIndex),
    ...uniqueDynamicSkills,
    ...baseCommands.slice(insertIndex),
  ]
}

/**
 * Clears only the memoization caches for commands, WITHOUT clearing skill caches.
 * Use this when dynamic skills are added to invalidate cached command lists.
 */
export function clearCommandMemoizationCaches(): void {
  loadAllCommands.cache?.clear?.()
  getSkillToolCommands.cache?.clear?.()
  getSlashCommandToolSkills.cache?.clear?.()
  // getSkillIndex in skillSearch/localSearch.ts is a separate memoization layer
  // built ON TOP of getSkillToolCommands/getCommands. Clearing only the inner
  // caches is a no-op for the outer — lodash memoize returns the cached result
  // without ever reaching the cleared inners. Must clear it explicitly.
  clearSkillIndexCache?.()
}

export function clearCommandsCache(): void {
  clearCommandMemoizationCaches()
  clearPluginCommandCache()
  clearPluginSkillsCache()
  clearSkillCaches()
}

/**
 * Filter AppState.mcp.commands to MCP-provided skills (prompt-type,
 * model-invocable, loaded from MCP). These live outside getCommands() so
 * callers that need MCP skills in their skill index thread them through
 * separately.
 */
export function getMcpSkillCommands(
  mcpCommands: readonly Command[],
): readonly Command[] {
  if (feature('MCP_SKILLS')) {
    return mcpCommands.filter(
      cmd =>
        cmd.type === 'prompt' &&
        cmd.loadedFrom === 'mcp' &&
        !cmd.disableModelInvocation,
    )
  }
  return []
}

// SkillTool shows ALL prompt-based commands that the model can invoke
// This includes both skills (from /skills/) and commands (from /commands/)
export const getSkillToolCommands = memoize(
  async (cwd: string): Promise<Command[]> => {
    const allCommands = await getCommands(cwd)
    return allCommands.filter(
      cmd =>
        cmd.type === 'prompt' &&
        !cmd.disableModelInvocation &&
        cmd.source !== 'builtin' &&
        // Always include skills from /skills/ dirs, bundled skills, and legacy /commands/ entries
        // (they all get an auto-derived description from the first line if frontmatter is missing).
        // Plugin/MCP commands still require an explicit description to appear in the listing.
        (cmd.loadedFrom === 'bundled' ||
          cmd.loadedFrom === 'skills' ||
          cmd.loadedFrom === 'commands_DEPRECATED' ||
          cmd.hasUserSpecifiedDescription ||
          cmd.whenToUse),
    )
  },
)

// Filters commands to include only skills. Skills are commands that provide
// specialized capabilities for the model to use. They are identified by
// loadedFrom being 'skills', 'plugin', or 'bundled', or having disableModelInvocation set.
export const getSlashCommandToolSkills = memoize(
  async (cwd: string): Promise<Command[]> => {
    try {
      const allCommands = await getCommands(cwd)
      return allCommands.filter(
        cmd =>
          cmd.type === 'prompt' &&
          cmd.source !== 'builtin' &&
          (cmd.hasUserSpecifiedDescription || cmd.whenToUse) &&
          (cmd.loadedFrom === 'skills' ||
            cmd.loadedFrom === 'plugin' ||
            cmd.loadedFrom === 'bundled' ||
            cmd.disableModelInvocation),
      )
    } catch (error) {
      logError(toError(error))
      // Return empty array rather than throwing - skills are non-critical
      // This prevents skill loading failures from breaking the entire system
      logForDebugging('Returning empty skills array due to load failure')
      return []
    }
  },
)

/**
 * Commands that are safe to use in remote mode (--remote).
 * These only affect local TUI state and don't depend on local filesystem,
 * git, shell, IDE, MCP, or other local execution context.
 *
 * Used in two places:
 * 1. Pre-filtering commands in main.tsx before REPL renders (prevents race with CCR init)
 * 2. Preserving local-only commands in REPL's handleRemoteInit after CCR filters
 */
export const REMOTE_SAFE_COMMANDS: Set<Command> = new Set(
  [
    session, // Shows QR code / URL for remote session
    exit, // Exit the TUI
    clear, // Clear screen
    help, // Show help
    theme, // Change terminal theme
    color, // Change agent color
    vim, // Toggle vim mode
    cost, // Show session cost (local cost tracking)
    usage, // Show usage info
    copy, // Copy last message
    btw, // Quick note
    feedback, // Send feedback
    plan, // Plan mode toggle
    keybindings, // Keybinding management
    statusline, // Status line toggle
    stickers, // Stickers
    mobile, // Mobile QR code
  ].filter((c): c is Command => c !== null),
)

/**
 * Builtin commands of type 'local' that ARE safe to execute when received
 * over the Remote Control bridge. These produce text output that streams
 * back to the mobile/web client and have no terminal-only side effects.
 *
 * 'local-jsx' commands are blocked by type (they render Ink UI) and
 * 'prompt' commands are allowed by type (they expand to text sent to the
 * model) — this set only gates 'local' commands.
 *
 * When adding a new 'local' command that should work from mobile, add it
 * here. Default is blocked.
 */
export const BRIDGE_SAFE_COMMANDS: Set<Command> = new Set(
  [
    compact, // Shrink context — useful mid-session from a phone
    clear, // Wipe transcript
    cost, // Show session cost
    summary, // Summarize conversation
    releaseNotes, // Show changelog
    files, // List tracked files
  ].filter((c): c is Command => c !== null),
)

/**
 * Whether a slash command is safe to execute when its input arrived over the
 * Remote Control bridge (mobile/web client).
 *
 * PR #19134 blanket-blocked all slash commands from bridge inbound because
 * `/model` from iOS was popping the local Ink picker. This predicate relaxes
 * that with an explicit allowlist: 'prompt' commands (skills) expand to text
 * and are safe by construction; 'local' commands need an explicit opt-in via
 * BRIDGE_SAFE_COMMANDS; 'local-jsx' commands render Ink UI and stay blocked.
 */
export function isBridgeSafeCommand(cmd: Command): boolean {
  if (cmd.type === 'local-jsx') return false
  if (cmd.type === 'prompt') return true
  return BRIDGE_SAFE_COMMANDS.has(cmd)
}

/**
 * Filter commands to only include those safe for remote mode.
 * Used to pre-filter commands when rendering the REPL in --remote mode,
 * preventing local-only commands from being briefly available before
 * the CCR init message arrives.
 */
export function filterCommandsForRemoteMode(commands: Command[]): Command[] {
  return commands.filter(cmd => REMOTE_SAFE_COMMANDS.has(cmd))
}

export function findCommand(
  commandName: string,
  commands: Command[],
): Command | undefined {
  return commands.find(
    _ =>
      _.name === commandName ||
      getCommandName(_) === commandName ||
      _.aliases?.includes(commandName),
  )
}

export function hasCommand(commandName: string, commands: Command[]): boolean {
  return findCommand(commandName, commands) !== undefined
}

export function getCommand(commandName: string, commands: Command[]): Command {
  const command = findCommand(commandName, commands)
  if (!command) {
    throw ReferenceError(
      `Command ${commandName} not found. Available commands: ${commands
        .map(_ => {
          const name = getCommandName(_)
          return _.aliases ? `${name} (aliases: ${_.aliases.join(', ')})` : name
        })
        .sort((a, b) => a.localeCompare(b))
        .join(', ')}`,
    )
  }

  return command
}

/**
 * Formats a command's description with its source annotation for user-facing UI.
 * Use this in typeahead, help screens, and other places where users need to see
 * where a command comes from.
 *
 * For model-facing prompts (like SkillTool), use cmd.description directly.
 */
export function formatDescriptionWithSource(cmd: Command): string {
  if (cmd.type !== 'prompt') {
    return cmd.description
  }

  if (cmd.kind === 'workflow') {
    return `${cmd.description} (workflow)`
  }

  if (cmd.source === 'plugin') {
    const pluginName = cmd.pluginInfo?.pluginManifest.name
    if (pluginName) {
      return `(${pluginName}) ${cmd.description}`
    }
    return `${cmd.description} (plugin)`
  }

  if (cmd.source === 'builtin' || cmd.source === 'mcp') {
    return cmd.description
  }

  if (cmd.source === 'bundled') {
    return `${cmd.description} (bundled)`
  }

  return `${cmd.description} (${getSettingSourceName(cmd.source)})`
}
