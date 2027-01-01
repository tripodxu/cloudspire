/**
 * User-Agent string helpers.
 *
 * Kept dependency-free so SDK-bundled code (bridge, cli/transports) can
 * import without pulling in auth.ts and its transitive dependency tree.
 */

import { version as packageVersion } from '../../package.json'
import { CLAUDE_CODE_COMPAT_VERSION } from '../constants/claudeCodeCompatibility.js'

export function getClaudeCodeUserAgent(): string {
  return `claude-code/${CLAUDE_CODE_COMPAT_VERSION}`
}

// Preserve explicit host overrides. SDK compatibility has its own version
// and must not change when the desktop or CLI is released.
export function getCloudspireVersion(): string {
  return process.env.APP_VERSION?.trim() ||
    (typeof MACRO !== 'undefined' && MACRO.VERSION ? MACRO.VERSION : packageVersion)
}
