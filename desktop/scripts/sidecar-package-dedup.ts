import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * Packages safe to deduplicate across `adapters/node_modules` and nested
 * `node_modules` trees onto the single canonical root `node_modules/<pkg>` copy
 * during sidecar bundling.
 *
 * Major-mismatched packages (such as `https-proxy-agent` 8 vs 7, `agent-base`
 * 8 vs 7, `proxy-from-env` 2 vs 1, and `zod` 4 vs 3) are deliberately excluded
 * AND additionally guarded by `sharesSafeMajorVersion()`.
 */
export const SIDECAR_DEDUP_ALLOWLIST: ReadonlySet<string> = new Set([
  'mime-db',
  'axios',
  'marked',
  'follow-redirects',
  'debug',
  'lru-cache',
  'form-data',
  'ms',
  'mime-types',
  'combined-stream',
  'delayed-stream',
  'asynckit',
  'get-intrinsic',
  'has-symbols',
])

export type SemverMajorMinor = {
  major: number
  minor: number
}

export function extractPackageName(specifier: string): string | null {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('\\') ||
    specifier.startsWith('node:') ||
    specifier.startsWith('bun:') ||
    path.isAbsolute(specifier)
  ) {
    return null
  }
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[0] || !parts[1]) return null
    return `${parts[0]}/${parts[1]}`
  }
  return parts[0] || null
}

export function parseMajorMinor(version: string | null | undefined): SemverMajorMinor | null {
  if (!version) return null
  const match = version.trim().match(/^v?(\d+)\.(\d+)/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
  }
}

/**
 * Returns true only when both copies exist and share the exact same major
 * version (and for 0.x packages, the exact same minor version per SemVer).
 */
export function sharesSafeMajorVersion(
  rootVersion: string | null | undefined,
  localVersion: string | null | undefined,
): boolean {
  const root = parseMajorMinor(rootVersion)
  const local = parseMajorMinor(localVersion)
  if (!root || !local) return false
  if (root.major !== local.major) return false
  if (root.major === 0 && root.minor !== local.minor) return false
  return true
}

function readPackageVersionCached(
  pkgDir: string,
  cache: Map<string, string | null>,
): string | null {
  const normalized = path.resolve(pkgDir)
  if (cache.has(normalized)) {
    return cache.get(normalized) ?? null
  }
  const pkgJsonPath = path.join(normalized, 'package.json')
  let version: string | null = null
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
        version?: unknown
      }
      if (typeof parsed.version === 'string') {
        version = parsed.version
      }
    } catch {
      version = null
    }
  }
  cache.set(normalized, version)
  return version
}

function findNearestPackageDir(importer: string, pkgName: string): string | null {
  if (!importer) return null
  const pkgSegments = pkgName.split('/')
  let dir = path.resolve(path.dirname(importer))
  while (true) {
    const candidate = path.join(dir, 'node_modules', ...pkgSegments)
    if (existsSync(path.join(candidate, 'package.json'))) {
      return candidate
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

export type ResolveDedupTargetOptions = {
  specifier: string
  importer: string
  repoRoot: string
  kind?: string
  versionCache?: Map<string, string | null>
  resolveFromRoot?: (specifier: string, kind?: string) => string | null
}

function defaultResolveFromRoot(
  repoRoot: string,
  specifier: string,
  kind?: string,
): string | null {
  const isRequire = kind === 'require-call' || kind === 'require-resolve'
  try {
    if (!isRequire && typeof Bun !== 'undefined' && typeof Bun.resolveSync === 'function') {
      return Bun.resolveSync(specifier, repoRoot)
    }
  } catch {
    // Fall through to Node resolution below.
  }
  try {
    const req = createRequire(path.join(repoRoot, 'package.json'))
    return req.resolve(specifier)
  } catch {
    return null
  }
}

/**
 * Decides whether an import of `specifier` from `importer` should be redirected
 * to the canonical root `node_modules/<pkg>` copy. Returns the resolved file
 * path to redirect to, or `null` to leave Bun's default resolution untouched.
 */
export function resolveDedupTarget(options: ResolveDedupTargetOptions): string | null {
  const pkgName = extractPackageName(options.specifier)
  if (!pkgName || !SIDECAR_DEDUP_ALLOWLIST.has(pkgName)) {
    return null
  }

  const rootPkgDir = path.resolve(options.repoRoot, 'node_modules', ...pkgName.split('/'))
  const nearestPkgDir = findNearestPackageDir(options.importer, pkgName)
  if (!nearestPkgDir || path.resolve(nearestPkgDir) === rootPkgDir) {
    return null
  }

  const versionCache = options.versionCache ?? new Map<string, string | null>()
  const rootVersion = readPackageVersionCached(rootPkgDir, versionCache)
  const localVersion = readPackageVersionCached(nearestPkgDir, versionCache)
  if (!sharesSafeMajorVersion(rootVersion, localVersion)) {
    return null
  }

  const resolved = options.resolveFromRoot
    ? options.resolveFromRoot(options.specifier, options.kind)
    : defaultResolveFromRoot(options.repoRoot, options.specifier, options.kind)
  if (!resolved) return null

  const normalizedResolved = path.resolve(resolved)
  const normalizedRootPrefix = rootPkgDir.endsWith(path.sep)
    ? rootPkgDir
    : `${rootPkgDir}${path.sep}`
  if (
    normalizedResolved !== rootPkgDir &&
    !normalizedResolved.startsWith(normalizedRootPrefix)
  ) {
    return null
  }
  return normalizedResolved
}

export type SidecarDedupPluginBuilder = {
  onResolve: (
    options: { filter: RegExp },
    callback: (args: { path: string; importer: string; kind?: string }) => { path: string } | undefined,
  ) => void
}

export type SidecarDedupPlugin = {
  name: string
  setup: (build: SidecarDedupPluginBuilder) => void
}

export function createSidecarPackageDedupPlugin(
  options: { repoRoot?: string } = {},
): SidecarDedupPlugin {
  const repoRoot = path.resolve(options.repoRoot ?? path.resolve(import.meta.dirname, '..', '..'))
  const versionCache = new Map<string, string | null>()

  return {
    name: 'sidecar-package-dedup',
    setup(build) {
      build.onResolve({ filter: /^[^./\\]/ }, (args) => {
        const redirected = resolveDedupTarget({
          specifier: args.path,
          importer: args.importer,
          repoRoot,
          kind: args.kind,
          versionCache,
        })
        if (!redirected) return undefined
        return { path: redirected }
      })
    },
  }
}
