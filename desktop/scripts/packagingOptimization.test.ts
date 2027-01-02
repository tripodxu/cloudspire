import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import {
  buildPackageManifest,
  defaultPackageExpectations,
  validatePackageManifest,
  type PackageManifest,
} from '../../scripts/quality-gate/package-smoke/package-manifest'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const testDir = dirname(fileURLToPath(import.meta.url))
const afterPack = require('../build/afterPack.cjs') as {
  (context: { appOutDir: string; electronPlatformName: string; arch: number }): Promise<void>
  pruneRuntimeNatives(nodeModulesDir: string, target: { platform: string; arch: string | number }): { removed: string[]; kept: string[] }
}

function manifest(overrides: Partial<PackageManifest> = {}, runtime: Partial<PackageManifest['runtime']> = {}): PackageManifest {
  return {
    schemaVersion: 1,
    platform: 'windows',
    arch: 'x64',
    generatedAt: '2026-01-01T00:00:00.000Z',
    totals: { files: 1, bytes: 1, byLayer: { asar: { files: 1, bytes: 1 }, unpacked: { files: 0, bytes: 0 }, resources: { files: 0, bytes: 0 } } },
    runtime: {
      nodePtyPrebuilds: ['win32-x64'],
      sharpNativeDirs: ['sharp-win32-x64'],
      nativeModules: [
        'node_modules/node-pty/prebuilds/win32-x64/pty.node',
        'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node',
      ],
      dlls: ['node_modules/node-pty/build/Release/conpty/conpty.dll'],
      fonts: ['dist/assets/KaTeX_Main-Regular-B22Nviop.woff2', 'dist/fonts/Inter.woff2'],
      wasm: ['dist/assets/openjpeg.wasm'],
      dynamicResources: [
        'dist/index.html',
        'dist/m/index.html',
        'dist/assets/i18n-jlCk2L7P.js',
        'dist/assets/mermaid--yCV60_z.js',
        'dist/assets/katex-DMBMzlHF.js',
        'dist/assets/pdf.worker-vPYiFSo6.js',
        'dist/assets/xterm-69Y62omV.js',
        'dist/assets/workspaceDiffHighlight.worker-M3kmC3nO.js',
        'dist/assets/openjpeg.wasm',
      ],
      sidecars: ['src-tauri/binaries/claude-sidecar-x86_64-pc-windows-msvc.exe'],
      unpackedPackages: ['@img/colour', 'detect-libc', 'node-pty', 'semver', 'sharp'],
      packedPackages: ['dist', 'electron-dist', 'package.json'],
      ...runtime,
    },
    ...overrides,
  }
}

describe('package manifest validator', () => {
  it('accepts a complete win32-x64 manifest', () => {
    const result = validatePackageManifest(manifest(), defaultPackageExpectations('windows', 'x64'))
    expect(result.issues).toEqual([])
    expect(result.valid).toBe(true)
  })

  it('accepts matching Sharp and libvips payloads on Linux and macOS', () => {
    for (const target of [
      { platform: 'linux' as const, arch: 'x64' as const, sharp: 'sharp-linux-x64', libvips: 'sharp-libvips-linux-x64', sidecar: 'claude-sidecar-x86_64-unknown-linux-gnu', pty: 'node-pty/build/Release/pty.node' },
      { platform: 'linux' as const, arch: 'x64' as const, sharp: 'sharp-linux-x64', libvips: 'sharp-libvips-linuxmusl-x64', sidecar: 'claude-sidecar-x86_64-unknown-linux-gnu', pty: 'node-pty/build/Release/pty.node' },
      { platform: 'macos' as const, arch: 'arm64' as const, sharp: 'sharp-darwin-arm64', libvips: 'sharp-libvips-darwin-arm64', sidecar: 'claude-sidecar-aarch64-apple-darwin', pty: 'node-pty/prebuilds/darwin-arm64/pty.node' },
    ]) {
      const result = validatePackageManifest(manifest(
        { platform: target.platform, arch: target.arch },
        {
          nodePtyPrebuilds: target.platform === 'linux' ? [] : [`darwin-${target.arch}`],
          sharpNativeDirs: [target.sharp, target.libvips],
          nativeModules: [`node_modules/${target.pty}`, `node_modules/@img/${target.sharp}/lib/${target.sharp}.node`],
          dlls: [],
          sidecars: [`src-tauri/binaries/${target.sidecar}`],
        },
      ), defaultPackageExpectations(target.platform, target.arch))
      expect(result.issues).toEqual([])
    }
  })

  it('rejects a missing libvips payload on non-Windows targets', () => {
    const result = validatePackageManifest(manifest(
      { platform: 'linux', arch: 'x64' },
      {
        nodePtyPrebuilds: [],
        sharpNativeDirs: ['sharp-linux-x64'],
        nativeModules: ['node-pty/build/Release/pty.node', '@img/sharp-linux-x64/lib/sharp-linux-x64.node'],
        dlls: [],
        sidecars: ['src-tauri/binaries/claude-sidecar-x86_64-unknown-linux-gnu'],
      },
    ), defaultPackageExpectations('linux', 'x64'))
    expect(result.issues.some(issue => issue.code === 'wrong-arch' && issue.message.includes('libvips'))).toBe(true)
  })

  it('rejects the wrong architecture (foreign prebuilds or missing target payload)', () => {
    const wrongArch = manifest({ arch: 'arm64' }, { nodePtyPrebuilds: ['win32-arm64'], sharpNativeDirs: ['sharp-win32-arm64'] })
    const result = validatePackageManifest(wrongArch, defaultPackageExpectations('windows', 'x64'))
    expect(result.valid).toBe(false)
    const codes = result.issues.map(issue => issue.code)
    expect(codes).toContain('wrong-arch')
    const messages = result.issues.map(issue => issue.message).join('\n')
    expect(messages).toContain('win32-x64')
    expect(messages).toContain('sharp-win32-x64')

    const foreign = validatePackageManifest(
      manifest({}, { nodePtyPrebuilds: ['win32-x64', 'win32-arm64'], sharpNativeDirs: ['sharp-win32-x64', 'sharp-win32-ia32'] }),
      defaultPackageExpectations('windows', 'x64'),
    )
    expect(foreign.valid).toBe(false)
    expect(foreign.issues.filter(issue => issue.code === 'wrong-arch')).toHaveLength(2)
  })

  it('rejects missing DLL payloads on Windows', () => {
    const result = validatePackageManifest(manifest({}, { dlls: [] }), defaultPackageExpectations('windows', 'x64'))
    expect(result.valid).toBe(false)
    expect(result.issues.some(issue => issue.code === 'missing-dll')).toBe(true)
    const noConpty = validatePackageManifest(
      manifest({}, { dlls: ['node_modules/other/foo.dll'] }),
      defaultPackageExpectations('windows', 'x64'),
    )
    expect(noConpty.issues.some(issue => issue.code === 'missing-dll' && issue.message.includes('conpty.dll'))).toBe(true)
  })

  it('rejects missing fonts', () => {
    const result = validatePackageManifest(
      manifest({}, { fonts: ['dist/assets/SomeOtherFont.ttf'] }),
      defaultPackageExpectations('windows', 'x64'),
    )
    expect(result.valid).toBe(false)
    expect(result.issues.some(issue => issue.code === 'missing-font' && issue.message.includes('KaTeX_Main-Regular'))).toBe(true)
  })

  it('rejects missing dynamic resources', () => {
    const result = validatePackageManifest(
      manifest({}, { dynamicResources: ['dist/index.html'], wasm: [] }),
      defaultPackageExpectations('windows', 'x64'),
    )
    expect(result.valid).toBe(false)
    const messages = result.issues.filter(issue => issue.code === 'missing-dynamic-resource').map(issue => issue.message).join('\n')
    expect(messages).toContain('mermaid-')
    expect(messages).toContain('pdf.worker-')
    expect(messages).toContain('workspaceDiffHighlight.worker-')
    expect(messages).toContain('.wasm')
  })

  it('rejects forbidden bundled-only packages that leak back into node_modules', () => {
    const result = validatePackageManifest(
      manifest({}, { packedPackages: ['dist', 'mermaid'], unpackedPackages: ['node-pty', 'sharp', '@img/colour'] }),
      defaultPackageExpectations('windows', 'x64'),
    )
    expect(result.valid).toBe(false)
    expect(result.issues.some(issue => issue.code === 'forbidden-package-present' && issue.message.includes('mermaid'))).toBe(true)
  })

  it('builds a manifest from a real directory layout and validates it', () => {
    const root = mkdtempSync(join(tmpdir(), 'package-manifest-'))
    try {
      const resources = join(root, 'resources')
      const unpacked = join(resources, 'app.asar.unpacked')
      const files: Record<string, string> = {
        'app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64/pty.node': 'pty',
        'app.asar.unpacked/node_modules/node-pty/build/Release/conpty/conpty.dll': 'dll',
        'app.asar.unpacked/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node': 'sharp',
        'app.asar.unpacked/node_modules/@img/colour/package.json': '{}',
        'app.asar.unpacked/node_modules/sharp/package.json': '{}',
        'app.asar.unpacked/node_modules/detect-libc/package.json': '{}',
        'app.asar.unpacked/node_modules/semver/package.json': '{}',
        'app.asar.unpacked/dist/index.html': '<html/>',
        'app.asar.unpacked/dist/m/index.html': '<html/>',
        'app.asar.unpacked/dist/assets/KaTeX_Main-Regular-B22Nviop.woff2': 'font',
        'app.asar.unpacked/dist/fonts/ui.woff2': 'font',
        'app.asar.unpacked/dist/assets/i18n-jlCk2L7P.js': 'js',
        'app.asar.unpacked/dist/assets/mermaid--yCV60_z.js': 'js',
        'app.asar.unpacked/dist/assets/katex-DMBMzlHF.js': 'js',
        'app.asar.unpacked/dist/assets/pdf.worker-vPYiFSo6.js': 'js',
        'app.asar.unpacked/dist/assets/xterm-69Y62omV.js': 'js',
        'app.asar.unpacked/dist/assets/workspaceDiffHighlight.worker-M3kmC3nO.js': 'js',
        'app.asar.unpacked/dist/assets/openjpeg.wasm': 'wasm',
        'app.asar.unpacked/src-tauri/binaries/claude-sidecar-x86_64-pc-windows-msvc.exe': 'exe',
      }
      for (const [relative, content] of Object.entries(files)) {
        const target = join(resources, ...relative.split('/'))
        mkdirSync(join(target, '..'), { recursive: true })
        writeFileSync(target, content)
      }
      // Minimal asar header with a packed file and an unpacked marker.
      const header = Buffer.from(JSON.stringify({
        files: {
          'package.json': { size: 12 },
          'node_modules': { files: { 'node-pty': { files: { 'prebuilds': { files: { 'win32-x64': { files: { 'pty.node': { size: 3, unpacked: true } } } } } } } } },
        },
      }))
      const headerPickleSize = 16 + header.length
      const asar = Buffer.alloc(16 + header.length)
      asar.writeUInt32LE(4, 0)
      asar.writeUInt32LE(headerPickleSize, 4)
      asar.writeUInt32LE(headerPickleSize - 4, 8)
      asar.writeUInt32LE(header.length, 12)
      header.copy(asar, 16)
      writeFileSync(join(resources, 'app.asar'), asar)
      const built = buildPackageManifest({ resourcesDir: resources, platform: 'windows', arch: 'x64', includeEntries: false })
      expect(built.runtime.nodePtyPrebuilds).toEqual(['win32-x64'])
      expect(built.runtime.packedPackages).not.toContain('mermaid')
      expect(built.runtime.nodePtyPrebuilds).toEqual(['win32-x64'])
      const validation = validatePackageManifest(built, defaultPackageExpectations('windows', 'x64'))
      expect(validation.issues.map(issue => `${issue.code}: ${issue.message}`)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Windows offline Electron distribution', () => {
  it('removes the Electron demo only after the application archive is present', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'electron-offline-'))
    const resources = join(appOutDir, 'resources')
    const demo = join(resources, 'default_app.asar')
    const app = join(resources, 'app.asar')
    const context = { appOutDir, electronPlatformName: 'win32', arch: 1 }
    try {
      mkdirSync(resources)
      writeFileSync(demo, 'electron')
      await afterPack(context)
      expect(existsSync(demo)).toBe(true)
      writeFileSync(app, 'cloudspire')
      await afterPack({ ...context, electronPlatformName: 'linux' })
      expect(existsSync(demo)).toBe(true)
      await afterPack(context)
      expect(existsSync(demo)).toBe(false)
      await afterPack(context)
      expect(readFileSync(app, 'utf8')).toBe('cloudspire')
    } finally {
      rmSync(appOutDir, { recursive: true, force: true })
    }
  })
})

describe('afterPack runtime native pruning', () => {
  function createFixture() {
    const root = mkdtempSync(join(tmpdir(), 'afterpack-'))
    for (const path of [
      '@img/colour/package.json',
      '@img/sharp-win32-x64/lib/sharp-win32-x64.node',
      '@img/sharp-win32-x64/lib/index.js.map',
      '@img/sharp-win32-ia32/lib/sharp-win32-ia32.node',
      '@img/sharp-win32-arm64/lib/sharp-win32-arm64.node',
      '@img/sharp-linux-x64/lib/sharp-linux-x64.node',
      '@img/sharp-libvips-linux-x64/lib/libvips.so',
      '@img/sharp-libvips-linuxmusl-x64/lib/libvips.so',
      '@img/sharp-libvips-linux-arm64/lib/libvips.so',
      '@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node',
      '@img/sharp-libvips-darwin-arm64/lib/libvips.dylib',
      'sharp/lib/index.js',
      'sharp/lib/index.d.ts',
      'sharp/src/common.h',
      'node-pty/package.json',
      'node-pty/lib/index.js',
      'node-pty/lib/index.js.map',
      'node-pty/lib/terminal.test.js',
      'node-pty/prebuilds/win32-x64/pty.node',
      'node-pty/prebuilds/win32-x64/conpty/conpty.dll',
      'node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
      'node-pty/prebuilds/win32-arm64/pty.node',
      'node-pty/prebuilds/darwin-arm64/pty.node',
      'node-pty/build/Release/pty.node',
      'node-pty/build/Release/conpty/conpty.dll',
      'node-pty/build/Release/conpty/OpenConsole.exe',
      'node-pty/third_party/conpty/conpty.dll',
      'node-pty/deps/winpty/src/foo.cc',
      'node-pty/src/win/foo.cc',
    ]) {
      const full = join(root, ...path.split('/'))
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, path)
    }
    return root
  }

  it('keeps only win32-x64 native payloads for an x64 Windows build', () => {
    const root = createFixture()
    try {
      const result = afterPack.pruneRuntimeNatives(root, { platform: 'win32', arch: 1 })
      expect(result.kept).toContain('@img/sharp-win32-x64')
      expect(result.kept).toContain('node-pty/prebuilds/win32-x64')
      expect(existsSync(join(root, '@img', 'sharp-win32-x64', 'lib', 'sharp-win32-x64.node'))).toBe(true)
      expect(existsSync(join(root, '@img', 'sharp-win32-x64', 'lib', 'index.js.map'))).toBe(false)
      expect(existsSync(join(root, '@img', 'sharp-win32-ia32'))).toBe(false)
      expect(existsSync(join(root, '@img', 'sharp-win32-arm64'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'prebuilds', 'win32-x64', 'pty.node'))).toBe(true)
      expect(existsSync(join(root, 'node-pty', 'prebuilds', 'win32-arm64'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'prebuilds', 'darwin-arm64'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'build', 'Release', 'pty.node'))).toBe(true)
      expect(existsSync(join(root, 'node-pty', 'third_party'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'deps'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'lib', 'index.js'))).toBe(true)
      expect(existsSync(join(root, 'node-pty', 'lib', 'index.js.map'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'lib', 'terminal.test.js'))).toBe(false)
      expect(existsSync(join(root, 'node-pty', 'prebuilds', 'win32-x64', 'conpty', 'conpty.dll'))).toBe(true)
      expect(existsSync(join(root, 'node-pty', 'build', 'Release', 'conpty'))).toBe(false)
      expect(existsSync(join(root, 'sharp', 'lib', 'index.js'))).toBe(true)
      expect(existsSync(join(root, 'sharp', 'lib', 'index.d.ts'))).toBe(false)
      expect(existsSync(join(root, 'sharp', 'src'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps Sharp and its matching libvips payload on Linux and macOS', () => {
    for (const target of [
      { platform: 'linux', arch: 'x64', sharp: 'sharp-linux-x64', libvips: 'sharp-libvips-linux-x64' },
      { platform: 'linux', arch: 'x64', sharp: 'sharp-linux-x64', libvips: 'sharp-libvips-linuxmusl-x64' },
      { platform: 'darwin', arch: 'arm64', sharp: 'sharp-darwin-arm64', libvips: 'sharp-libvips-darwin-arm64' },
    ]) {
      const root = createFixture()
      try {
        const result = afterPack.pruneRuntimeNatives(root, target)
        expect(result.kept).toContain(`@img/${target.sharp}`)
        expect(result.kept).toContain(`@img/${target.libvips}`)
        expect(existsSync(join(root, '@img', target.sharp))).toBe(true)
        expect(existsSync(join(root, '@img', target.libvips))).toBe(true)
        expect(existsSync(join(root, '@img', 'sharp-win32-x64'))).toBe(false)
        expect(existsSync(join(root, '@img', 'sharp-libvips-linux-arm64'))).toBe(false)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })
})

describe('packaging exclusion patterns', () => {
  it('excludes every bundled-only production dependency from node_modules', () => {
    const desktopRoot = join(testDir, '..')
    const pkg = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      build: { files: string[]; asarUnpack: string[] }
    }
    const patterns = pkg.build.files.filter(pattern => pattern.startsWith('!') && pattern.startsWith('!node_modules/'))
    expect(patterns.length).toBeGreaterThan(10)
    const { Minimatch } = require('../node_modules/minimatch') as { Minimatch: new (pattern: string, options?: { dot?: boolean }) => { match(path: string): boolean } }
    // Mirrors app-builder-lib minimatchAll: a positive "**/*" seeds match=true,
    // then negated patterns are applied in order until one excludes the path.
    const filters = ['**/*', ...patterns].map(pattern => new Minimatch(pattern, { dot: true }))
    const excludedByPatterns = (path: string) => !filters.every(filter => filter.match(path))
    const runtimePackages = new Set(['node-pty', 'sharp', 'detect-libc', 'semver', '@img/colour', '@napi-rs/canvas'])
    const readDeps = (name: string): string[] => {
      try {
        const p = JSON.parse(readFileSync(join(desktopRoot, 'node_modules', ...name.split('/'), 'package.json'), 'utf8'))
        return Object.keys(p.dependencies ?? {})
      } catch {
        return []
      }
    }
    const seen = new Set<string>()
    const queue = Object.keys(pkg.dependencies)
    while (queue.length > 0) {
      const name = queue.pop()!
      if (seen.has(name)) continue
      seen.add(name)
      for (const dep of readDeps(name)) queue.push(dep)
    }
    const excluded = (pkgName: string) => excludedByPatterns(`node_modules/${pkgName}/package.json`)
    const bundledOnly = [...seen].filter(name => !runtimePackages.has(name) && !name.startsWith('@img/sharp-'))
    expect(bundledOnly.length).toBeGreaterThan(100)
    const leaks = bundledOnly.filter(name => !excluded(name))
    expect(leaks).toEqual([])
    // Runtime packages must not be matched by any exclusion pattern.
    for (const keep of runtimePackages) {
      expect(excluded(keep)).toBe(false)
    }
    // Native target packages are pruned by afterPack, never excluded wholesale here.
    expect(excluded('@img/sharp-win32-x64')).toBe(false)

    // The standalone sidecar reads both manifests and loads the renderer from
    // app.asar.unpacked. The platform bindings are optionalDependencies, so the
    // production dependency walk above cannot catch a filter dropping them.
    const unpack = pkg.build.asarUnpack.map(pattern => new Minimatch(pattern, { dot: true }))
    const assertUnpacked = (file: string) => {
      const path = `node_modules/@napi-rs/${file}`
      expect(excludedByPatterns(path), path).toBe(false)
      expect(unpack.some(pattern => pattern.match(path)), path).toBe(true)
    }
    const canvas = require('@napi-rs/canvas/package.json') as { version: string; optionalDependencies: Record<string, string> }
    expect(pkg.dependencies['@napi-rs/canvas']).toBe(canvas.version)
    for (const file of ['package.json', 'index.js', 'js-binding.js', 'geometry.js', 'load-image.js']) {
      assertUnpacked(`canvas/${file}`)
    }
    for (const target of [
      'win32-x64-msvc', 'win32-arm64-msvc', 'darwin-x64', 'darwin-arm64', 'linux-x64-gnu', 'linux-arm64-gnu',
    ]) {
      expect(canvas.optionalDependencies[`@napi-rs/canvas-${target}`]).toBe(canvas.version)
      assertUnpacked(`canvas-${target}/package.json`)
      assertUnpacked(`canvas-${target}/skia.${target}.node`)
    }
  })

  it('configures platform-specific electronLanguages matching macOS .lproj and Windows/Linux .pak conventions', () => {
    const desktopRoot = join(testDir, '..')
    const pkg = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'))
    expect(pkg.build.electronLanguages).toBeUndefined()
    expect(pkg.build.mac.electronLanguages).toEqual(['en', 'zh_CN', 'zh_TW', 'ja', 'ko'])
    expect(pkg.build.win.electronLanguages).toEqual(['en-US', 'zh-CN', 'zh-TW', 'ja', 'ko'])
    expect(pkg.build.linux.electronLanguages).toEqual(['en-US', 'zh-CN', 'zh-TW', 'ja', 'ko'])
  })

  it('enables maximum solid compression for NSIS and ULFO format for macOS DMG', () => {
    const desktopRoot = join(testDir, '..')
    const pkg = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'))
    expect(pkg.build.compression).toBe('maximum')
    expect(pkg.build.nsis.differentialPackage).toBe(false)
    expect(pkg.build.dmg.format).toBe('ULFO')
  })

  it('generates fresh blockmaps for unsigned and prepackaged solid NSIS installers', async () => {
    const desktopRoot = join(testDir, '..')
    const { build } = JSON.parse(readFileSync(join(desktopRoot, 'package.json'), 'utf8'))
    const { resolveFunction } = require('app-builder-lib/out/util/resolve')
    const onArtifact = await resolveFunction('module', join(desktopRoot, build.artifactBuildCompleted), 'artifactBuildCompleted')
    const root = mkdtempSync(join(tmpdir(), 'electron-blockmaps-'))
    try {
      const installers = ['x64', 'arm64'].map(arch =>
        join(root, build.nsis.artifactName.replace('${version}', '1.2.3').replace('${arch}', arch).replace('${ext}', 'exe')),
      )
      const emitted: string[] = []
      const packager = {
        info: {
          async emitArtifactBuildCompleted(event: { file: string }) {
            emitted.push(event.file)
            await onArtifact(event)
          },
        },
      }
      const target = { name: build.win.target }
      const payload = Buffer.alloc(65_536, 'unsigned installer')
      writeFileSync(`${installers[1]}.blockmap`, 'stale bootstrap installer blockmap')
      for (const file of installers) {
        writeFileSync(file, payload)
        const event = { target, packager, file, updateInfo: undefined }
        await onArtifact(event)
        expect(event.updateInfo).toMatchObject({
          size: payload.length,
          sha512: createHash('sha512').update(payload).digest('base64'),
        })
        const { files } = JSON.parse(gunzipSync(readFileSync(`${file}.blockmap`)).toString())
        expect(files[0].sizes.reduce((sum: number, size: number) => sum + size, 0)).toBe(payload.length)
        await onArtifact(event)
      }
      await onArtifact({ file: join(root, 'portable.exe'), target: { name: 'portable' }, packager })
      expect(emitted).toEqual(installers.map(file => `${file}.blockmap`))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 20_000)
})
