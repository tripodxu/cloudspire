'use strict'

/**
 * electron-builder afterPack hook: prune multi-platform native payloads that
 * are installed by the dependency tree but cannot be loaded by this build's
 * target platform/architecture.
 *
 * The renderer-only dependency copies (Mermaid, Lucide, KaTeX, Shiki, ...) are
 * removed earlier by the negative patterns in package.json "build.files".
 * What remains here are the runtime native modules kept inside app.asar:
 *   - sharp + @img/sharp-<platform>-<arch> (+ libvips payload when present)
 *   - node-pty lib + build/Release + prebuilds/<platform>-<arch>
 *
 * Electron's universal macOS builds need both x64 and arm64 slices kept.
 */
const fs = require('node:fs')
const path = require('node:path')

const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }
const PLATFORM_NAMES = {
  win32: 'win32',
  windows: 'win32',
  darwin: 'darwin',
  mac: 'darwin',
  osx: 'darwin',
  linux: 'linux',
}

function normalizePlatform(value) {
  const key = String(value ?? '').toLowerCase()
  return PLATFORM_NAMES[key] ?? key
}

function normalizeArch(value) {
  if (typeof value === 'number') return ARCH_NAMES[value] ?? String(value)
  const key = String(value ?? '').toLowerCase()
  if (key === 'amd64') return 'x64'
  if (key === 'aarch64') return 'arm64'
  return key
}

function allowedArchs(platform, arch) {
  if (arch === 'universal') return ['x64', 'arm64']
  return [arch]
}

function removePath(target, removed) {
  if (!fs.existsSync(target)) return
  const stat = fs.lstatSync(target)
  if (stat.isDirectory()) fs.rmSync(target, { recursive: true, force: true })
  else fs.unlinkSync(target)
  removed.push(path.basename(target))
}

function pruneSharpPayload(imgRoot, platform, arch, result) {
  if (!fs.existsSync(imgRoot)) return
  const arches = allowedArchs(platform, arch)
  for (const entry of fs.readdirSync(imgRoot, { withFileTypes: true })) {
    const name = entry.name
    const full = path.join(imgRoot, name)
    if (name === 'colour' || name === 'sharp-libvips') {
      result.kept.push(`@img/${name}`)
      continue
    }
    if (name.startsWith('sharp-libvips-')) {
      const suffix = name.slice('sharp-libvips-'.length)
      const keep = arches.some(candidate =>
        suffix === `${platform}-${candidate}` || suffix === `${platform}musl-${candidate}`)
      if (keep) {
        result.kept.push(`@img/${name}`)
        pruneMapsAndDeclarations(full, result)
      } else removePath(full, result.removed)
      continue
    }
    if (name.startsWith('sharp-')) {
      const keep = arches.some(candidate => name === `sharp-${platform}-${candidate}`)
      if (keep) {
        result.kept.push(`@img/${name}`)
        pruneMapsAndDeclarations(full, result, { recurse: true })
      } else removePath(full, result.removed)
      continue
    }
    result.kept.push(`@img/${name}`)
    pruneMapsAndDeclarations(full, result, { recurse: true })
  }
}

function pruneNodePtyPayload(ptyRoot, platform, arch, result) {
  if (!fs.existsSync(ptyRoot)) return
  const keepPrebuild = new Set(allowedArchs(platform, arch).map(candidate => `${platform}-${candidate}`))
  for (const entry of fs.readdirSync(ptyRoot, { withFileTypes: true })) {
    const name = entry.name
    const full = path.join(ptyRoot, name)
    if (name === 'prebuilds' && entry.isDirectory()) {
      for (const prebuild of fs.readdirSync(full, { withFileTypes: true })) {
        const prebuildPath = path.join(full, prebuild.name)
        if (keepPrebuild.has(prebuild.name)) result.kept.push(`node-pty/prebuilds/${prebuild.name}`)
        else removePath(prebuildPath, result.removed)
      }
      continue
    }
    if (name === 'third_party' || name === 'deps' || name === 'src' || name === 'scripts' || name === 'binding.gyp') {
      removePath(full, result.removed)
      continue
    }
    if (name === 'lib' && entry.isDirectory()) {
      // Source maps, declarations, and unit tests are never loaded by node-pty at runtime.
      for (const libEntry of fs.readdirSync(full, { withFileTypes: true })) {
        if (
          libEntry.isFile() &&
          (libEntry.name.endsWith('.map') || libEntry.name.endsWith('.d.ts') || libEntry.name.endsWith('.test.js'))
        ) {
          removePath(path.join(full, libEntry.name), result.removed)
        }
      }
    }
  }
  // On Windows prebuilt installs, build/Release/conpty/{conpty.dll,OpenConsole.exe}
  // is an identical, unreachable copy of prebuilds/<target>/conpty/* whenever
  // build/Release/conpty.node is absent (node-pty resolves conpty relative to
  // the loaded prebuilds/<target>/conpty.node).
  const buildReleaseDir = path.join(ptyRoot, 'build', 'Release')
  const buildReleaseConpty = path.join(buildReleaseDir, 'conpty')
  const hasCompiledConptyNode = fs.existsSync(path.join(buildReleaseDir, 'conpty.node'))
  const hasKeptPrebuildConpty = [...keepPrebuild].some((targetDir) =>
    fs.existsSync(path.join(ptyRoot, 'prebuilds', targetDir, 'conpty', 'conpty.dll')),
  )
  if (!hasCompiledConptyNode && hasKeptPrebuildConpty && fs.existsSync(buildReleaseConpty)) {
    removePath(buildReleaseConpty, result.removed)
    if (fs.existsSync(buildReleaseDir) && fs.readdirSync(buildReleaseDir).length === 0) {
      fs.rmdirSync(buildReleaseDir)
      const buildDir = path.join(ptyRoot, 'build')
      if (fs.existsSync(buildDir) && fs.readdirSync(buildDir).length === 0) {
        fs.rmdirSync(buildDir)
      }
    }
  }
}

function pruneMapsAndDeclarations(root, result, options = {}) {
  if (!fs.existsSync(root)) return
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!options.recurse || entry.name === 'node_modules' || entry.name === 'prebuilds' || entry.name === 'build') continue
      pruneMapsAndDeclarations(full, result, options)
    } else if (entry.isFile() && (entry.name.endsWith('.map') || entry.name.endsWith('.d.ts'))) {
      removePath(full, result.removed)
    }
  }
}

/**
 * Removes foreign-platform native payloads from the packaged node_modules
 * directory. Returns the decisions so tests and build logs can audit them.
 */
function pruneRuntimeNatives(nodeModulesDir, target) {
  const platform = normalizePlatform(target.platform)
  const arch = normalizeArch(target.arch)
  const result = { platform, arch, removed: [], kept: [] }
  if (!fs.existsSync(nodeModulesDir)) return result
  pruneSharpPayload(path.join(nodeModulesDir, '@img'), platform, arch, result)
  pruneNodePtyPayload(path.join(nodeModulesDir, 'node-pty'), platform, arch, result)
  // Source maps of the remaining packages are debug-only, and sharp/src holds C++ headers.
  removePath(path.join(nodeModulesDir, 'sharp', 'src'), result.removed)
  for (const pkg of ['sharp', 'detect-libc', 'semver', '@img/colour']) {
    pruneMapsAndDeclarations(path.join(nodeModulesDir, ...pkg.split('/')), result, { recurse: true })
  }
  return result
}

function resolveResourcesDir(context) {
  const packager = context.packager
  if (packager && typeof packager.getResourcesDir === 'function') {
    return packager.getResourcesDir(context.appOutDir)
  }
  if (normalizePlatform(context.electronPlatformName) === 'darwin') {
    const productFilename = packager?.appInfo?.productFilename ?? 'cloudspire'
    return path.join(context.appOutDir, `${productFilename}.app`, 'Contents', 'Resources')
  }
  return path.join(context.appOutDir, 'resources')
}

async function afterPack(context) {
  const platform = normalizePlatform(context.electronPlatformName)
  const arch = normalizeArch(context.arch)
  const resourcesDir = resolveResourcesDir(context)
  // A local electronDist skips electron-builder's usual demo archive cleanup.
  if (platform === 'win32' && fs.statSync(path.join(resourcesDir, 'app.asar'), { throwIfNoEntry: false })?.isFile()) {
    fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true })
  }
  const nodeModulesDir = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')
  if (!fs.existsSync(nodeModulesDir)) return
  const result = pruneRuntimeNatives(nodeModulesDir, { platform, arch })
  console.log(`[afterPack] runtime natives for ${platform}-${arch}: kept ${result.kept.join(', ') || 'none'}; removed ${result.removed.length} entr${result.removed.length === 1 ? 'y' : 'ies'}`)
}

module.exports = afterPack
module.exports.pruneRuntimeNatives = pruneRuntimeNatives
module.exports.resolveResourcesDir = resolveResourcesDir
