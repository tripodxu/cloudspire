import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/index.js'
import { logEvent } from 'src/services/analytics/index.js'
import { setHasUnknownModelCost } from '../bootstrap/state.js'
import { normalizeClaudeFastModeModelId } from '../shared/claudeFastMode.js'
import { isFastModeEnabled } from './fastMode.js'
import {
  CLAUDE_3_5_HAIKU_CONFIG,
  CLAUDE_3_5_V2_SONNET_CONFIG,
  CLAUDE_3_7_SONNET_CONFIG,
  CLAUDE_FABLE_5_CONFIG,
  CLAUDE_FABLE_5_1_CONFIG,
  CLAUDE_FABLE_5_2_CONFIG,
  CLAUDE_HAIKU_4_5_CONFIG,
  CLAUDE_HAIKU_5_5_CONFIG,
  CLAUDE_OPUS_4_1_CONFIG,
  CLAUDE_OPUS_4_5_CONFIG,
  CLAUDE_OPUS_4_6_CONFIG,
  CLAUDE_OPUS_4_8_CONFIG,
  CLAUDE_OPUS_4_CONFIG,
  CLAUDE_OPUS_5_5_CONFIG,
  CLAUDE_OPUS_5_CONFIG,
  CLAUDE_SONNET_4_5_CONFIG,
  CLAUDE_SONNET_4_6_CONFIG,
  CLAUDE_SONNET_4_CONFIG,
  CLAUDE_SONNET_5_5_CONFIG,
  CLAUDE_SONNET_5_CONFIG,
} from './model/configs.js'
import {
  firstPartyNameToCanonical,
  getCanonicalName,
  getDefaultMainLoopModelSetting,
  type ModelShortName,
} from './model/model.js'

import {
  COST_FABLE_51,
  COST_FABLE_52,
  COST_FABLE_52_FAST,
  COST_HAIKU_35,
  COST_HAIKU_45,
  COST_HAIKU_55,
  COST_HAIKU_55_LONG_PROMPT,
  COST_OPUS_5_FAST,
  COST_OPUS_55,
  COST_OPUS_55_FAST,
  COST_TIER_2_10,
  COST_TIER_3_15,
  COST_TIER_5_25,
  COST_TIER_10_50,
  COST_TIER_15_75,
  COST_TIER_30_150,
  getPromptLengthCosts,
  HAIKU_55_LONG_PROMPT_THRESHOLD,
  type ModelCosts,
} from './modelCostTiers.js'

export {
  COST_FABLE_51,
  COST_FABLE_52,
  COST_FABLE_52_FAST,
  COST_HAIKU_35,
  COST_HAIKU_45,
  COST_HAIKU_55,
  COST_HAIKU_55_LONG_PROMPT,
  COST_OPUS_5_FAST,
  COST_OPUS_55,
  COST_OPUS_55_FAST,
  COST_TIER_2_10,
  COST_TIER_3_15,
  COST_TIER_5_25,
  COST_TIER_10_50,
  COST_TIER_15_75,
  COST_TIER_30_150,
  getPromptLengthCosts,
  HAIKU_55_LONG_PROMPT_THRESHOLD,
  type ModelCosts,
}

const DEFAULT_UNKNOWN_MODEL_COST = COST_TIER_5_25

/**
 * Get the cost tier for Opus 4.6 / 4.7 based on fast mode.
 */
export function getOpus46CostTier(fastMode: boolean): ModelCosts {
  if (isFastModeEnabled() && fastMode) {
    return COST_TIER_30_150
  }
  return COST_TIER_5_25
}

/**
 * Get the fast-mode cost tier for a supported Claude model, mirroring
 * Claude Code CLI's model pricing table:
 * - Opus 5.5: $8/$40 (2x)
 * - Opus 5 / Opus 4.8: $10/$50 (2x)
 * - Fable 5.2 / Mythos 5.2: $16/$80 (2x)
 * - Opus 4.6 / 4.7: $30/$150 (6x)
 */
export function getFastModeCostTierForModel(model: string): ModelCosts | undefined {
  const normalized = normalizeClaudeFastModeModelId(model)
  const shortName = getCanonicalName(model)
  if (
    normalized === 'claude-opus-5-5' ||
    shortName === firstPartyNameToCanonical(CLAUDE_OPUS_5_5_CONFIG.firstParty)
  ) {
    return COST_OPUS_55_FAST
  }
  if (
    normalized === 'claude-opus-5' ||
    normalized === 'claude-opus-4-8' ||
    shortName === firstPartyNameToCanonical(CLAUDE_OPUS_5_CONFIG.firstParty) ||
    shortName === firstPartyNameToCanonical(CLAUDE_OPUS_4_8_CONFIG.firstParty)
  ) {
    return COST_OPUS_5_FAST
  }
  if (
    normalized === 'claude-fable-5-2' ||
    normalized === 'claude-mythos-5-2' ||
    shortName === firstPartyNameToCanonical(CLAUDE_FABLE_5_2_CONFIG.firstParty)
  ) {
    return COST_FABLE_52_FAST
  }
  if (normalized === 'claude-opus-4-6') {
    return COST_TIER_30_150
  }
  return undefined
}

// @[MODEL LAUNCH]: Add a pricing entry for the new model below.
// Costs from https://platform.claude.com/docs/en/about-claude/pricing
// Web search cost: $10 per 1000 requests = $0.01 per request
export const MODEL_COSTS: Record<ModelShortName, ModelCosts> = {
  [firstPartyNameToCanonical(CLAUDE_OPUS_5_5_CONFIG.firstParty)]: COST_OPUS_55,
  [firstPartyNameToCanonical(CLAUDE_OPUS_5_CONFIG.firstParty)]: COST_TIER_5_25,
  [firstPartyNameToCanonical(CLAUDE_FABLE_5_2_CONFIG.firstParty)]:
    COST_FABLE_52,
  [firstPartyNameToCanonical(CLAUDE_FABLE_5_1_CONFIG.firstParty)]:
    COST_FABLE_51,
  [firstPartyNameToCanonical(CLAUDE_FABLE_5_CONFIG.firstParty)]:
    COST_TIER_10_50,
  [firstPartyNameToCanonical(CLAUDE_3_5_HAIKU_CONFIG.firstParty)]:
    COST_HAIKU_35,
  [firstPartyNameToCanonical(CLAUDE_HAIKU_5_5_CONFIG.firstParty)]:
    COST_HAIKU_55,
  [firstPartyNameToCanonical(CLAUDE_HAIKU_4_5_CONFIG.firstParty)]:
    COST_HAIKU_45,
  [firstPartyNameToCanonical(CLAUDE_3_5_V2_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_3_7_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_5_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_6_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_5_5_CONFIG.firstParty)]:
    COST_TIER_2_10,
  [firstPartyNameToCanonical(CLAUDE_SONNET_5_CONFIG.firstParty)]:
    COST_TIER_2_10,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_CONFIG.firstParty)]: COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_1_CONFIG.firstParty)]:
    COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_5_CONFIG.firstParty)]:
    COST_TIER_5_25,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)]:
    COST_TIER_5_25,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_8_CONFIG.firstParty)]:
    COST_TIER_5_25,
}

/**
 * Calculates the USD cost based on token usage and model cost configuration
 */
function tokensToUSDCost(modelCosts: ModelCosts, usage: Usage): number {
  return (
    (usage.input_tokens / 1_000_000) * modelCosts.inputTokens +
    (usage.output_tokens / 1_000_000) * modelCosts.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheReadTokens +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheWriteTokens +
    (usage.server_tool_use?.web_search_requests ?? 0) *
      modelCosts.webSearchRequests
  )
}

export function getModelCosts(model: string, usage: Usage): ModelCosts {
  const shortName = getCanonicalName(model)

  // Apply fast-mode pricing tier for any supported model when usage reports fast speed.
  if (isFastModeEnabled() && usage.speed === 'fast') {
    const fastCosts = getFastModeCostTierForModel(model)
    if (fastCosts) {
      return fastCosts
    }
  }

  const costs = MODEL_COSTS[shortName]
  if (!costs) {
    trackUnknownModelCost(model, shortName)
    return (
      MODEL_COSTS[getCanonicalName(getDefaultMainLoopModelSetting())] ??
      DEFAULT_UNKNOWN_MODEL_COST
    )
  }
  return getPromptLengthCosts(
    costs,
    usage.input_tokens +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
  )
}

function trackUnknownModelCost(model: string, shortName: ModelShortName): void {
  logEvent('tengu_unknown_model_cost', {
    model: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    shortName:
      shortName as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
  setHasUnknownModelCost()
}

// Calculate the cost of a query in US dollars.
// If the model's costs are not found, use the default model's costs.
export function calculateUSDCost(resolvedModel: string, usage: Usage): number {
  const modelCosts = getModelCosts(resolvedModel, usage)
  return tokensToUSDCost(modelCosts, usage)
}

/**
 * Calculate cost from raw token counts without requiring a full BetaUsage object.
 * Useful for side queries (e.g. classifier) that track token counts independently.
 */
export function calculateCostFromTokens(
  model: string,
  tokens: {
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
  },
): number {
  const usage: Usage = {
    input_tokens: tokens.inputTokens,
    output_tokens: tokens.outputTokens,
    cache_read_input_tokens: tokens.cacheReadInputTokens,
    cache_creation_input_tokens: tokens.cacheCreationInputTokens,
  } as Usage
  return calculateUSDCost(model, usage)
}

function formatPrice(price: number): string {
  // Format price: integers without decimals, others with 2 decimal places
  // e.g., 3 -> "$3", 0.8 -> "$0.80", 22.5 -> "$22.50"
  if (Number.isInteger(price)) {
    return `$${price}`
  }
  return `$${price.toFixed(2)}`
}

/**
 * Format model costs as a pricing string for display
 * e.g., "$3/$15 per Mtok"
 */
export function formatModelPricing(costs: ModelCosts): string {
  return `${formatPrice(costs.inputTokens)}/${formatPrice(costs.outputTokens)} per Mtok`
}

/**
 * Get formatted pricing string for a model
 * Accepts either a short name or full model name
 * Returns undefined if model is not found
 */
export function getModelPricingString(model: string): string | undefined {
  const shortName = getCanonicalName(model)
  const costs = MODEL_COSTS[shortName]
  if (!costs) return undefined
  return formatModelPricing(costs)
}
