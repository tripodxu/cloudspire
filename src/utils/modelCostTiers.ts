// @see https://platform.claude.com/docs/en/about-claude/pricing
export type ModelCosts = {
  inputTokens: number
  outputTokens: number
  promptCacheWriteTokens: number
  promptCacheReadTokens: number
  webSearchRequests: number
}

// Pricing tier for Sonnet 4.x and earlier: $3 input / $15 output per Mtok
export const COST_TIER_3_15 = {
  inputTokens: 3,
  outputTokens: 15,
  promptCacheWriteTokens: 3.75,
  promptCacheReadTokens: 0.3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Sonnet 5 and Sonnet 5.5: $2 input / $10 output per Mtok.
// Sonnet 5 launched at this price as introductory pricing; Anthropic made it the
// standard price and cancelled the announced $3/$15 increase, so do not restore it.
export const COST_TIER_2_10 = {
  inputTokens: 2,
  outputTokens: 10,
  promptCacheWriteTokens: 2.5,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4/4.1: $15 input / $75 output per Mtok
export const COST_TIER_15_75 = {
  inputTokens: 15,
  outputTokens: 75,
  promptCacheWriteTokens: 18.75,
  promptCacheReadTokens: 1.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4.5: $5 input / $25 output per Mtok
export const COST_TIER_5_25 = {
  inputTokens: 5,
  outputTokens: 25,
  promptCacheWriteTokens: 6.25,
  promptCacheReadTokens: 0.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Fable 5: $10 input / $50 output per Mtok
export const COST_TIER_10_50 = {
  inputTokens: 10,
  outputTokens: 50,
  promptCacheWriteTokens: 12.5,
  promptCacheReadTokens: 1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Fable 5.1 keeps Fable 5 input/output pricing but reduces cache reads by 75%.
export const COST_FABLE_51 = {
  ...COST_TIER_10_50,
  promptCacheReadTokens: 0.25,
} as const satisfies ModelCosts

// Fable 5.2 is cheaper than Fable 5.1: $8 input / $40 output per Mtok, with the same
// 0.025x cache-read multiplier (official pricing page and Claude Code catalog).
export const COST_FABLE_52 = {
  inputTokens: 8,
  outputTokens: 40,
  promptCacheWriteTokens: 10,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Opus 5.5 standard pricing from the official Claude Code model catalog.
export const COST_OPUS_55 = {
  inputTokens: 4,
  outputTokens: 20,
  promptCacheWriteTokens: 5,
  promptCacheReadTokens: 0.2,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Opus 5.5 fast mode (research preview): $8 input / $40 output per Mtok, with the cache
// multipliers stacked on top (1.25x writes, 0.05x reads on Opus 5.5).
export const COST_OPUS_55_FAST = {
  inputTokens: 8,
  outputTokens: 40,
  promptCacheWriteTokens: 10,
  promptCacheReadTokens: 0.4,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Fable 5.2 fast mode: 2x standard pricing ($16 input / $80 output per Mtok)
export const COST_FABLE_52_FAST = {
  inputTokens: 16,
  outputTokens: 80,
  promptCacheWriteTokens: 20,
  promptCacheReadTokens: 0.4,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Opus 4.8 / Opus 5 fast mode: 2x standard pricing ($10 input / $50 output per Mtok)
export const COST_OPUS_5_FAST = COST_TIER_10_50

// Fast mode pricing for Opus 4.6 / 4.7: $30 input / $150 output per Mtok
export const COST_TIER_30_150 = {
  inputTokens: 30,
  outputTokens: 150,
  promptCacheWriteTokens: 37.5,
  promptCacheReadTokens: 3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 3.5: $0.80 input / $4 output per Mtok
export const COST_HAIKU_35 = {
  inputTokens: 0.8,
  outputTokens: 4,
  promptCacheWriteTokens: 1,
  promptCacheReadTokens: 0.08,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 4.5: $1 input / $5 output per Mtok
export const COST_HAIKU_45 = {
  inputTokens: 1,
  outputTokens: 5,
  promptCacheWriteTokens: 1.25,
  promptCacheReadTokens: 0.1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Haiku 5.5 is priced by prompt length: a request whose prompt (input, cache
// reads and cache writes) is over 100K tokens pays the higher rates throughout.
export const HAIKU_55_LONG_PROMPT_THRESHOLD = 100_000

export const COST_HAIKU_55 = {
  inputTokens: 0.1,
  outputTokens: 0.5,
  promptCacheWriteTokens: 0.125,
  promptCacheReadTokens: 0.01,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

export const COST_HAIKU_55_LONG_PROMPT = {
  inputTokens: 0.5,
  outputTokens: 2.5,
  promptCacheWriteTokens: 0.625,
  promptCacheReadTokens: 0.05,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

/** Rates for one request whose prompt spans `promptTokens`. */
export function getPromptLengthCosts(
  costs: ModelCosts,
  promptTokens: number,
): ModelCosts {
  return costs === COST_HAIKU_55 && promptTokens > HAIKU_55_LONG_PROMPT_THRESHOLD
    ? COST_HAIKU_55_LONG_PROMPT
    : costs
}
