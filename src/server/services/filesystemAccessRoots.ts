import { realpathSync } from 'node:fs'
import * as path from 'node:path'
import {
  isSameOrInsidePathForPlatform,
  normalizeDriveRootPathForPlatform,
} from './windowsDrivePath.js'

const registeredRoots = new Set<string>()

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  return isSameOrInsidePathForPlatform(targetPath, rootPath)
}

export function canonicalizeFilesystemAccessPath(filePath: string): string {
  return canonicalizeFilesystemAccessPathWithCache(filePath)
}

export function canonicalizeFilesystemAccessPathWithCache(
  filePath: string,
  cache?: Map<string, string>,
): string {
  const resolved = path.resolve(normalizeDriveRootPathForPlatform(filePath))
  const cachedResolved = cache?.get(resolved)
  if (cachedResolved !== undefined) return cachedResolved

  // A path may not exist yet (for example, a missing preview target). Resolve
  // the closest existing ancestor so macOS's /var -> /private/var alias does
  // not make an otherwise in-sandbox path look like an escape.
  const suffix: string[] = []
  const missingCandidates: Array<{ candidate: string; suffixLength: number }> = []
  const cacheResults = (
    baseCanonical: string,
    baseSuffix: readonly string[],
    resolvedResult: string,
  ): string => {
    if (cache) {
      for (const missing of missingCandidates) {
        const prefixLength = baseSuffix.length - missing.suffixLength
        cache.set(
          missing.candidate,
          path.resolve(baseCanonical, ...baseSuffix.slice(0, prefixLength)),
        )
      }
      cache.set(resolved, resolvedResult)
    }
    return resolvedResult
  }
  let candidate = resolved
  while (true) {
    const cached = cache?.get(candidate)
    if (cached !== undefined) {
      return cacheResults(cached, suffix, path.resolve(cached, ...suffix))
    }
    try {
      const canonicalAncestor = realpathSync(candidate)
      const normalized = normalizeDriveRootPathForPlatform(canonicalAncestor)
      cache?.set(candidate, normalized)
      return cacheResults(normalized, suffix, path.resolve(normalized, ...suffix))
    } catch {
      const parent = path.dirname(candidate)
      if (parent === candidate) return resolved
      missingCandidates.push({ candidate, suffixLength: suffix.length })
      suffix.unshift(path.basename(candidate))
      candidate = parent
    }
  }
}

export function registerFilesystemAccessRoot(rootPath: string | null | undefined): void {
  if (!rootPath) return
  registeredRoots.add(canonicalizeFilesystemAccessPath(rootPath))
}

/** Only for an existing canonical directory already verified by directory I/O.
 * Avoid repeating native realpath on the API event loop after that boundary. */
export function registerCanonicalFilesystemAccessRoot(rootPath: string): void {
  registeredRoots.add(path.resolve(normalizeDriveRootPathForPlatform(rootPath)))
}

/**
 * Register the directory of a file this session actually changed so it becomes
 * previewable, even when the user pointed the model at an absolute path outside
 * the session workdir (a different folder, or a different drive on Windows).
 *
 * Writing the file was already authorized via the permission system, so reading
 * it back for a preview is consistent. Files inside the workdir need nothing —
 * they are previewable already — so those are skipped to keep the root set tight.
 */
export function registerChangedFileAccessRoot(
  absoluteFilePath: string | null | undefined,
  workDir: string | null | undefined,
): void {
  if (!absoluteFilePath) return
  const resolved = canonicalizeFilesystemAccessPath(absoluteFilePath)
  if (workDir) {
    const root = canonicalizeFilesystemAccessPath(workDir)
    if (isWithinRoot(resolved, root)) return
  }
  registeredRoots.add(path.dirname(resolved))
}

/**
 * Batch form of {@link registerChangedFileAccessRoot}. Turn-checkpoint pages
 * can list thousands of changed files under the same workdir; canonicalizing
 * the shared workdir and existing ancestors once per batch avoids repeating
 * native realpath calls for every entry without widening any access root.
 */
export function registerChangedFileAccessRoots(
  entries: Iterable<{
    filePath: string | null | undefined
    workDir: string | null | undefined
  }>,
): void {
  const cache = new Map<string, string>()
  const canonical = (targetPath: string): string =>
    canonicalizeFilesystemAccessPathWithCache(targetPath, cache)
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!entry.filePath) continue
    const resolved = canonical(entry.filePath)
    if (entry.workDir) {
      const root = canonical(entry.workDir)
      if (isWithinRoot(resolved, root)) continue
    }
    const rootDir = path.dirname(resolved)
    if (seen.has(rootDir)) continue
    seen.add(rootDir)
    registeredRoots.add(rootDir)
  }
}

export function isWithinRegisteredFilesystemRoot(targetPath: string): boolean {
  const canonicalTarget = canonicalizeFilesystemAccessPath(targetPath)
  for (const rootPath of registeredRoots) {
    if (isWithinRoot(canonicalTarget, rootPath)) return true
  }
  return false
}

export function listRegisteredFilesystemRoots(): string[] {
  return [...registeredRoots]
}

export function clearFilesystemAccessRootsForTests(): void {
  registeredRoots.clear()
}
