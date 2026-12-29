import { MODEL_REASONING_CAPABILITY_TIERS } from '../../../src/shared/modelReasoning'
import { normalizeModelContextKey } from '../../../src/utils/model/modelContextWindows'
import type { ModelCapabilityOverride } from '../../../src/utils/model/modelSupportOverrides'

const allowed = new Set<string>([
  'thinking', 'required_thinking', 'adaptive_thinking', 'interleaved_thinking',
  'effort', 'xhigh_effort', 'max_effort',
] satisfies ModelCapabilityOverride[])

// The child sees a loopback URL. Carry over only the selected model's
// third-party capability override, never the provider's connection settings.
export function studyModelControls(
  model: string,
  managed: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const key = normalizeModelContextKey(model)
  if (!key) return {}
  if (managed.ANTHROPIC_BASE_URL) {
    try {
      if (new URL(managed.ANTHROPIC_BASE_URL).host === 'api.anthropic.com') return {}
    } catch {
      return {}
    }
  }

  // Match modelSupportOverrides' first complete tier, including context markers.
  for (const tier of MODEL_REASONING_CAPABILITY_TIERS) {
    const pinned = managed[tier.modelEnvVar]
    const raw = managed[tier.capabilitiesEnvVar]
    if (!pinned || raw === undefined || normalizeModelContextKey(pinned) !== key) continue
    const flags = raw.toLowerCase().split(',').map(flag => flag.trim()).filter(flag => allowed.has(flag))
    return {
      [tier.modelEnvVar]: model,
      // An explicit empty list disables all overrides. Omitting it would re-enable inference.
      [tier.capabilitiesEnvVar]: [...new Set(flags)].join(',') || 'none',
    }
  }
  return {}
}
