/**
 * Package manifest builder + validator for packaged desktop artifacts (W1).
 *
 * The manifest records the physical layout of resources/ (app.asar, its
 * unpacked runtime native modules, and loose resources) and extracts the
 * runtime assets that must survive package trimming: node-pty prebuild target,
 * sharp native target, DLL/native modules, fonts, WASM, lazy-loaded renderer
 * chunks and sidecar binaries. The validator returns structured issues so
 * negative tests can prove wrong architecture, missing DLLs, missing fonts or
 * missing dynamic resources fail loudly.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'

export type PackagePlatform = 'windows' | 'macos' | 'linux'
export type PackageArch = 'x64' | 'arm64' | 'ia32' | 'armv7l' | 'unknown'

export type PackageManifestEntry = {
  path: string
  size: number
  layer: 'asar' | 'unpacked' | 'resources'
}

export type PackageManifest = {
  schemaVersion: 1
  platform: PackagePlatform
  arch: PackageArch
  generatedAt: string
  totals: {
    files: number
    bytes: number
    byLayer: Record<string, { files: number; bytes: number }>
  }
  runtime: {
    nodePtyPrebuilds: string[]
    sharpNativeDirs: string[]
    nativeModules: string[]
    dlls: string[]
    fonts: string[]
    wasm: string[]
    dynamicResources: string[]
    sidecars: string[]
    unpackedPackages: string[]
    packedPackages: string[]
  }
  entries?: PackageManifestEntry[]
}

export type PackageManifestExpectations = {
  platform: PackagePlatform
  arch: PackageArch
  expectedNodePtyPrebuild: string
  expectedSharpNativeDir: string
  expectedSharpLibVipsDirs: string[]
  requiredDllSuffixes: string[]
  requiredFontPatterns: string[]
  requiredDynamicResourcePatterns: string[]
  requiredNativeModuleSuffixes: string[]
  requiredPackages: string[]
  forbiddenPackages: string[]
  requiredSidecarSuffix: string
}

export type PackageManifestIssue = { code: string; message: string }
export type PackageManifestValidation = { valid: boolean; issues: PackageManifestIssue[] }

export function nodePlatformName(platform: PackagePlatform): string {
  if (platform === 'windows') return 'win32'
  if (platform === 'macos') return 'darwin'
  return 'linux'
}

export function defaultPackageExpectations(platform: PackagePlatform, arch: PackageArch): PackageManifestExpectations {
  const nodePlatform = nodePlatformName(platform)
  const sidecarSuffix =
    platform === 'windows'
      ? arch === 'arm64'
        ? 'claude-sidecar-aarch64-pc-windows-msvc.exe'
        : 'claude-sidecar-x86_64-pc-windows-msvc.exe'
      : platform === 'macos'
        ? arch === 'arm64'
          ? 'claude-sidecar-aarch64-apple-darwin'
          : 'claude-sidecar-x86_64-apple-darwin'
        : arch === 'arm64'
          ? 'claude-sidecar-aarch64-unknown-linux-gnu'
          : 'claude-sidecar-x86_64-unknown-linux-gnu'
  return {
    platform,
    arch,
    expectedNodePtyPrebuild: `${nodePlatform}-${arch}`,
    expectedSharpNativeDir: `sharp-${nodePlatform}-${arch}`,
    expectedSharpLibVipsDirs: platform === 'windows'
      ? []
      : [`sharp-libvips-${nodePlatform}-${arch}`, ...(platform === 'linux' ? [`sharp-libvips-linuxmusl-${arch}`] : [])],
    requiredDllSuffixes: platform === 'windows' ? ['conpty.dll'] : [],
    requiredFontPatterns: ['KaTeX_Main-Regular', 'dist/fonts/'],
    requiredDynamicResourcePatterns: [
      'dist/index.html',
      'dist/m/index.html',
      'dist/assets/i18n-|dist/assets/zh-',
      'dist/assets/mermaid-',
      'dist/assets/katex-',
      'dist/assets/pdf.worker-',
      'dist/assets/xterm-',
      'dist/assets/workspaceDiffHighlight.worker-',
      '.wasm',
    ],
    requiredNativeModuleSuffixes: ['pty.node', 'sharp-'],
    requiredPackages: ['node-pty', 'sharp', '@img/colour'],
    forbiddenPackages: ['mermaid', 'lucide-react', 'katex', '@shikijs', '@xterm', 'cytoscape', '@mermaid-js'],
    requiredSidecarSuffix: sidecarSuffix,
  }
}

function normalizeRelative(path: string): string {
  return path.split(sep).join('/')
}

function listPhysicalFiles(rootDir: string, baseDir: string, output: Array<{ path: string; size: number }>) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const full = join(rootDir, entry.name)
    if (entry.isDirectory()) listPhysicalFiles(full, baseDir, output)
    else if (entry.isFile()) output.push({ path: normalizeRelative(relative(baseDir, full)), size: statSync(full).size })
  }
}

type AsarFileNode = { files?: Record<string, AsarFileNode>; size?: number; unpacked?: boolean; link?: string }

function readAsarPackedFiles(asarPath: string): Array<{ path: string; size: number }> {
  if (!existsSync(asarPath)) return []
  let fd: number | undefined
  try {
    const fileSize = statSync(asarPath).size
    if (fileSize < 16) return []
    fd = openSync(asarPath, 'r')
    const prefix = Buffer.alloc(16)
    if (readSync(fd, prefix, 0, 16, 0) !== 16) return []
    const headerSize = prefix.readUInt32LE(12)
    if (headerSize < 2 || 16 + headerSize > fileSize) return []
    const headerBytes = Buffer.alloc(headerSize)
    if (readSync(fd, headerBytes, 0, headerSize, 16) !== headerSize) return []
    const header = JSON.parse(headerBytes.toString('utf8')) as AsarFileNode
    const files: Array<{ path: string; size: number }> = []
    const walk = (node: AsarFileNode, prefixPath: string) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const path = prefixPath ? `${prefixPath}/${name}` : name
        if (child.files) walk(child, path)
        else if (!child.unpacked && !child.link) files.push({ path, size: child.size ?? 0 })
      }
    }
    walk(header, '')
    return files
  } catch {
    // Synthetic package-smoke fixtures use placeholder app.asar files; manifest
    // parsing must not crash their unrelated checks.
    return []
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function topLevelPackageNames(paths: string[]): string[] {
  const packages = new Set<string>()
  for (const path of paths) {
    if (!path.startsWith('node_modules/')) continue
    const rest = path.slice('node_modules/'.length)
    const parts = rest.split('/')
    packages.add(parts[0]!.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]!)
  }
  return [...packages].sort()
}

function immediateDirectories(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
}

export function buildPackageManifest(options: {
  resourcesDir: string
  platform: PackagePlatform
  arch: PackageArch
  includeEntries?: boolean
}): PackageManifest {
  const { resourcesDir, platform, arch } = options
  const physical: Array<{ path: string; size: number }> = []
  if (existsSync(resourcesDir)) listPhysicalFiles(resourcesDir, resourcesDir, physical)
  const packed = readAsarPackedFiles(join(resourcesDir, 'app.asar'))
  const byLayer: Record<string, { files: number; bytes: number }> = {
    asar: { files: 0, bytes: 0 },
    unpacked: { files: 0, bytes: 0 },
    resources: { files: 0, bytes: 0 },
  }
  const entries: PackageManifestEntry[] = []
  for (const file of physical) {
    const layer: PackageManifestEntry['layer'] = file.path === 'app.asar'
      ? 'asar'
      : file.path.startsWith('app.asar.unpacked/')
        ? 'unpacked'
        : 'resources'
    byLayer[layer]!.files += 1
    byLayer[layer]!.bytes += file.size
    entries.push({ path: file.path, size: file.size, layer })
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))
  // Application-relative path (what code inside app.asar sees).
  const appPaths = entries.map(entry =>
    entry.layer === 'unpacked' && entry.path.startsWith('app.asar.unpacked/')
      ? { ...entry, appPath: entry.path.slice('app.asar.unpacked/'.length) }
      : { ...entry, appPath: entry.path })
  const unpackedNodeModules = appPaths
    .filter(entry => entry.layer === 'unpacked' && entry.appPath.startsWith('node_modules/'))
    .map(entry => entry.appPath)
  const unpackedRootNodeModules = join(resourcesDir, 'app.asar.unpacked', 'node_modules')
  const nodePtyRoot = join(unpackedRootNodeModules, 'node-pty')
  const nodePtyPrebuilds = immediateDirectories(join(nodePtyRoot, 'prebuilds'))
  const sharpNativeDirs = immediateDirectories(join(unpackedRootNodeModules, '@img'))
    .filter(name => name.startsWith('sharp-'))
  const nativeModules = unpackedNodeModules.filter(path => path.endsWith('.node'))
  const dlls = unpackedNodeModules.filter(path => path.toLowerCase().endsWith('.dll'))
  const distPaths = appPaths.filter(entry => entry.appPath.startsWith('dist/')).map(entry => entry.appPath)
  const fonts = appPaths
    .filter(entry => /\.(?:woff2?|ttf|otf)$/i.test(entry.appPath))
    .map(entry => entry.appPath)
  const wasm = appPaths
    .filter(entry => entry.appPath.toLowerCase().endsWith('.wasm'))
    .map(entry => entry.appPath)
  const dynamicResources = [...new Set([...distPaths, ...wasm])]
    .filter(path =>
      path === 'dist/index.html' ||
      path === 'dist/m/index.html' ||
      /^dist\/assets\/(?:i18n-|mermaid-|mermaid-parser|katex-|pdf-|pdf\.worker-|xterm-|workspaceDiffHighlight\.worker-)/.test(path) ||
      path.startsWith('dist/icons/') ||
      path.startsWith('dist/connectors/') ||
      path.toLowerCase().endsWith('.wasm'))
  const sidecars = appPaths
    .filter(entry => entry.layer === 'unpacked' && entry.appPath.startsWith('src-tauri/binaries/'))
    .map(entry => entry.appPath)
  const packedPackages = topLevelPackageNames(packed.map(file => file.path))
  const unpackedPackages = topLevelPackageNames(unpackedNodeModules)
  return {
    schemaVersion: 1,
    platform,
    arch,
    generatedAt: new Date().toISOString(),
    totals: {
      files: entries.length,
      bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
      byLayer,
    },
    runtime: {
      nodePtyPrebuilds,
      sharpNativeDirs,
      nativeModules,
      dlls,
      fonts,
      wasm: [...new Set(wasm)].sort(),
      dynamicResources: [...new Set(dynamicResources)].sort(),
      sidecars,
      unpackedPackages,
      packedPackages,
    },
    ...(options.includeEntries === false ? {} : { entries }),
  }
}

export function validatePackageManifest(
  manifest: PackageManifest,
  expectations: PackageManifestExpectations,
): PackageManifestValidation {
  const issues: PackageManifestIssue[] = []
  const runtime = manifest.runtime

  if (manifest.platform !== expectations.platform || manifest.arch !== expectations.arch) {
    issues.push({
      code: 'wrong-arch',
      message: `manifest target ${manifest.platform}-${manifest.arch} does not match expected ${expectations.platform}-${expectations.arch}`,
    })
  }

  const foreignPrebuilds = runtime.nodePtyPrebuilds.filter(name => name !== expectations.expectedNodePtyPrebuild)
  // node-pty publishes no Linux prebuilds; the module compiled during install
  // (build/Release/pty.node) is the expected Linux native module.
  const linuxCompiledModule = expectations.platform === 'linux' &&
    runtime.nativeModules.some(path => path.includes('node-pty/build/Release/pty.node'))
  if (!runtime.nodePtyPrebuilds.includes(expectations.expectedNodePtyPrebuild) && !linuxCompiledModule) {
    issues.push({
      code: 'wrong-arch',
      message: `node-pty prebuild ${expectations.expectedNodePtyPrebuild} is missing (found: ${runtime.nodePtyPrebuilds.join(', ') || 'none'})`,
    })
  }
  if (foreignPrebuilds.length > 0) {
    issues.push({
      code: 'wrong-arch',
      message: `node-pty ships foreign prebuilds: ${foreignPrebuilds.join(', ')}`,
    })
  }

  const foreignSharp = runtime.sharpNativeDirs.filter(name =>
    name !== expectations.expectedSharpNativeDir && !expectations.expectedSharpLibVipsDirs.includes(name))
  if (!runtime.sharpNativeDirs.includes(expectations.expectedSharpNativeDir)) {
    issues.push({
      code: 'wrong-arch',
      message: `sharp native payload ${expectations.expectedSharpNativeDir} is missing (found: ${runtime.sharpNativeDirs.join(', ') || 'none'})`,
    })
  }
  if (expectations.expectedSharpLibVipsDirs.length > 0 && !runtime.sharpNativeDirs.some(name => expectations.expectedSharpLibVipsDirs.includes(name))) {
    issues.push({
      code: 'wrong-arch',
      message: `sharp libvips payload is missing (expected one of: ${expectations.expectedSharpLibVipsDirs.join(', ')})`,
    })
  }
  if (foreignSharp.length > 0) {
    issues.push({
      code: 'wrong-arch',
      message: `sharp ships foreign native payloads: ${foreignSharp.join(', ')}`,
    })
  }

  if (runtime.nativeModules.length === 0) {
    issues.push({ code: 'missing-native-module', message: 'no .node native modules found in unpacked runtime' })
  }
  for (const suffix of expectations.requiredNativeModuleSuffixes) {
    if (!runtime.nativeModules.some(path => path.includes(suffix))) {
      issues.push({ code: 'missing-native-module', message: `required native module matching "${suffix}" is missing` })
    }
  }

  if (expectations.platform === 'windows' && runtime.dlls.length === 0) {
    issues.push({ code: 'missing-dll', message: 'no DLL payloads found (conpty.dll expected on Windows)' })
  }
  for (const suffix of expectations.requiredDllSuffixes) {
    if (!runtime.dlls.some(path => path.toLowerCase().endsWith(suffix.toLowerCase()))) {
      issues.push({ code: 'missing-dll', message: `required DLL "${suffix}" is missing` })
    }
  }

  for (const pattern of expectations.requiredFontPatterns) {
    if (!runtime.fonts.some(path => path.includes(pattern))) {
      issues.push({ code: 'missing-font', message: `required font pattern "${pattern}" is missing` })
    }
  }

  for (const pattern of expectations.requiredDynamicResourcePatterns) {
    const alternatives = pattern.split('|')
    if (!runtime.dynamicResources.some(path => alternatives.some(alt => path.includes(alt)))) {
      issues.push({ code: 'missing-dynamic-resource', message: `required dynamic resource "${pattern}" is missing` })
    }
  }

  for (const pkg of expectations.requiredPackages) {
    if (!runtime.unpackedPackages.includes(pkg)) {
      issues.push({ code: 'missing-package-metadata', message: `required runtime package ${pkg} is not present in unpacked node_modules` })
    }
  }
  for (const pkg of expectations.forbiddenPackages) {
    if (runtime.packedPackages.includes(pkg) || runtime.unpackedPackages.includes(pkg)) {
      issues.push({ code: 'forbidden-package-present', message: `bundled-only package ${pkg} should not ship in node_modules` })
    }
  }

  if (!runtime.sidecars.some(path => basename(path) === expectations.requiredSidecarSuffix)) {
    issues.push({
      code: 'missing-sidecar',
      message: `expected sidecar ${expectations.requiredSidecarSuffix} is missing`,
    })
  }

  return { valid: issues.length === 0, issues }
}