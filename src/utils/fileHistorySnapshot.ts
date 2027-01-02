import type { FileHistorySnapshot } from './fileHistory.js'

/** Upgrade old snapshots without inventing an after boundary from today's files. */
export function migrateFileHistorySnapshot(
  snapshot: FileHistorySnapshot,
): FileHistorySnapshot {
  return {
    ...snapshot,
    schemaVersion:
      snapshot.schemaVersion && snapshot.schemaVersion >= 2
        ? snapshot.schemaVersion
        : 2,
  }
}
