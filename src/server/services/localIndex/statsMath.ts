import { feature } from 'bun:bundle'
import type { ModelUsage } from '../../../entrypoints/agentSdkTypes.js'
import type {
  ClaudeCodeStats,
  DailyActivity,
  ProcessedStats,
  ResolvedStatsDateRange,
  SessionStats,
  StatsDateRange,
  StreakInfo,
} from '../../../utils/stats.js'
import { resolveModelCosts } from '../../../utils/usageAccounting.js'

const UTC_DAY_MS = 24 * 60 * 60 * 1000

function toDateString(date: Date): string {
  const parts = date.toISOString().split('T')
  const dateStr = parts[0]
  if (!dateStr) {
    throw new Error('Invalid ISO date string')
  }
  return dateStr
}

export function countUtcCalendarDaysInclusive(
  first: string | null,
  last: string | null,
): number {
  if (!first || !last) return 0
  const firstDate = new Date(first)
  const lastDate = new Date(last)
  if (Number.isNaN(firstDate.getTime()) || Number.isNaN(lastDate.getTime())) return 0
  const firstDay = Date.UTC(
    firstDate.getUTCFullYear(),
    firstDate.getUTCMonth(),
    firstDate.getUTCDate(),
  )
  const lastDay = Date.UTC(
    lastDate.getUTCFullYear(),
    lastDate.getUTCMonth(),
    lastDate.getUTCDate(),
  )
  if (lastDay < firstDay) return 0
  return Math.floor((lastDay - firstDay) / UTC_DAY_MS) + 1
}

export function resolveStatsDateRange(
  range: StatsDateRange,
  now: Date = new Date(),
): ResolvedStatsDateRange {
  if (range === 'all') return {}
  const daysBack = range === '7d' ? 7 : 30
  const fromDate = new Date(now)
  fromDate.setUTCDate(now.getUTCDate() - daysBack + 1)
  return {
    fromDate: toDateString(fromDate),
    toDate: toDateString(now),
  }
}

function isLongerSession(
  candidate: SessionStats,
  current: SessionStats | null,
): boolean {
  if (!current) return true
  if (candidate.duration !== current.duration) {
    return candidate.duration > current.duration
  }
  return candidate.sessionId < current.sessionId
}

function collectUnpricedModels(modelUsage: {
  [modelName: string]: ModelUsage
}): string[] {
  return Object.entries(modelUsage)
    .filter(([model, usage]) => {
      const tokens =
        usage.inputTokens +
        usage.outputTokens +
        usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens
      return tokens > 0 && resolveModelCosts(model) === null
    })
    .map(([model]) => model)
    .sort()
}

function calculateStreaks(
  dailyActivity: DailyActivity[],
  now: Date = new Date(),
): StreakInfo {
  if (dailyActivity.length === 0) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      currentStreakStart: null,
      longestStreakStart: null,
      longestStreakEnd: null,
    }
  }

  const today = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ))

  let currentStreak = 0
  let currentStreakStart: string | null = null
  const checkDate = new Date(today)
  const activeDates = new Set(dailyActivity.map(d => d.date))

  while (true) {
    const dateStr = toDateString(checkDate)
    if (!activeDates.has(dateStr)) break
    currentStreak++
    currentStreakStart = dateStr
    checkDate.setUTCDate(checkDate.getUTCDate() - 1)
  }

  let longestStreak = 0
  let longestStreakStart: string | null = null
  let longestStreakEnd: string | null = null

  if (dailyActivity.length > 0) {
    const sortedDates = Array.from(activeDates).sort()
    let tempStreak = 1
    let tempStart = sortedDates[0]!

    for (let i = 1; i < sortedDates.length; i++) {
      const prevDate = new Date(sortedDates[i - 1]!)
      const currDate = new Date(sortedDates[i]!)
      const dayDiff = Math.round(
        (currDate.getTime() - prevDate.getTime()) / UTC_DAY_MS,
      )

      if (dayDiff === 1) {
        tempStreak++
      } else {
        if (tempStreak > longestStreak) {
          longestStreak = tempStreak
          longestStreakStart = tempStart
          longestStreakEnd = sortedDates[i - 1]!
        }
        tempStreak = 1
        tempStart = sortedDates[i]!
      }
    }

    if (tempStreak > longestStreak) {
      longestStreak = tempStreak
      longestStreakStart = tempStart
      longestStreakEnd = sortedDates.at(-1)!
    }
  }

  return {
    currentStreak,
    longestStreak,
    currentStreakStart,
    longestStreakStart,
    longestStreakEnd,
  }
}

export function processedStatsToClaudeCodeStats(
  stats: ProcessedStats,
  now: Date = new Date(),
  options: { shotStatsEnabled?: boolean } = {},
): ClaudeCodeStats {
  const dailyActivitySorted = stats.dailyActivity
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
  const dailyModelTokensSorted = stats.dailyModelTokens
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))

  const streaks = calculateStreaks(dailyActivitySorted, now)

  let longestSession: SessionStats | null = null
  for (const session of stats.sessionStats) {
    if (isLongerSession(session, longestSession)) {
      longestSession = session
    }
  }

  let firstSessionDate: string | null = null
  let lastSessionDate: string | null = null
  for (const session of stats.sessionStats) {
    if (!firstSessionDate || session.timestamp < firstSessionDate) {
      firstSessionDate = session.timestamp
    }
    if (!lastSessionDate || session.timestamp > lastSessionDate) {
      lastSessionDate = session.timestamp
    }
  }

  const peakActivityDay =
    dailyActivitySorted.length > 0
      ? dailyActivitySorted.reduce((max, d) =>
          d.messageCount > max.messageCount ? d : max,
        ).date
      : null

  const hourEntries = Object.entries(stats.hourCounts)
  const peakActivityHour =
    hourEntries.length > 0
      ? parseInt(
          hourEntries.reduce((max, [hour, count]) =>
            count > parseInt(max[1].toString()) ? [hour, count] : max,
          )[0],
          10,
        )
      : null

  const totalDays = countUtcCalendarDaysInclusive(firstSessionDate, lastSessionDate)

  const result: ClaudeCodeStats = {
    totalSessions: stats.sessionStats.length,
    totalMessages: stats.totalMessages,
    totalDays,
    activeDays: stats.dailyActivity.length,
    streaks,
    dailyActivity: dailyActivitySorted,
    dailyModelTokens: dailyModelTokensSorted,
    longestSession,
    modelUsage: stats.modelUsage,
    unpricedModels: collectUnpricedModels(stats.modelUsage),
    toolUsage: stats.toolUsage,
    skillUsage: stats.skillUsage,
    firstSessionDate,
    lastSessionDate,
    peakActivityDay,
    peakActivityHour,
    totalSpeculationTimeSavedMs: stats.totalSpeculationTimeSavedMs,
  }

  let shotStatsEnabled = options.shotStatsEnabled === true
  if (options.shotStatsEnabled === undefined && feature('SHOT_STATS')) {
    shotStatsEnabled = true
  }
  if (shotStatsEnabled && stats.shotDistribution) {
    result.shotDistribution = stats.shotDistribution
    const totalWithShots = Object.values(stats.shotDistribution).reduce(
      (sum, n) => sum + n,
      0,
    )
    result.oneShotRate =
      totalWithShots > 0
        ? Math.round(((stats.shotDistribution[1] || 0) / totalWithShots) * 100)
        : 0
  }

  return result
}
