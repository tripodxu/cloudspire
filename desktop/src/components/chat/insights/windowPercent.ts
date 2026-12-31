// The CLI supplies the display percentage independently of its token
// estimates. Keep the compact meter and expanded window complementary.
export function formatPercentPair(value: number | undefined): { used: string; remaining: string } {
  const raw = Number.isFinite(value) ? (value as number) : 0
  const clamped = Math.max(0, Math.min(100, raw))
  const decimals = clamped >= 10 || Number.isInteger(clamped) ? 0 : 1
  const used = Number(clamped.toFixed(decimals)) || 0
  const remaining = Number((100 - used).toFixed(decimals)) || 0
  return {
    used: `${used}%`,
    remaining: `${remaining}%`,
  }
}
