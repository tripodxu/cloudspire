import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { createSandboxedTestEnvironment, removeTestSandbox } from '../../scripts/pr/test-environment'
import { isBuildInput } from '../../scripts/mobile-release'

const root = resolve(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const moduleDir = 'modules/cloudspire-updater/android'

function autolinkedProjects(platform: 'android' | 'apple') {
  const sandbox = mkdtempSync(join(tmpdir(), 'mobile-updater-build-config-'))
  try {
    const output = execFileSync(process.execPath, [
      '--no-env-file', join(root, 'node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js'),
      'resolve', '--platform', platform, '--json',
    ], {
      cwd: root,
      env: { ...createSandboxedTestEnvironment(sandbox, { CI: '1', EXPO_NO_DOTENV: '1', NO_COLOR: '1' }), NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    })
    const modules = JSON.parse(output.toString()).modules as {
      packageName: string
      projects?: { name: string, sourceDir: string, modules?: { classifier: string }[] }[]
    }[]
    return modules.flatMap(module => (module.projects ?? []).map(project => ({
      packageName: module.packageName,
      name: project.name,
      sourceDir: project.sourceDir,
      classifiers: project.modules?.map(module => module.classifier),
    })))
  } finally {
    removeTestSandbox(sandbox, 'mobile updater config')
  }
}

describe('Android APK updater native wiring', () => {
  test('the Android-only bridges resolve to the same modules exposed to JavaScript', () => {
    const android = autolinkedProjects('android')
    const apple = autolinkedProjects('apple').map(project => project.packageName)
    for (const name of ['Duty', 'Updater']) {
      const id = name.toLowerCase()
      const packageName = `cloudspire-${id}`
      const dir = `modules/${packageName}`
      const classifier = `app.cloudspire.${id}.${name}Module`
      expect(android).toContainEqual({
        packageName,
        name: packageName,
        sourceDir: join(root, dir, 'android'),
        classifiers: [classifier],
      })
      expect(apple).not.toContain(packageName)
      const kotlin = read(`${dir}/android/src/main/java/${classifier.replaceAll('.', '/')}.kt`)
      expect(kotlin).toContain(`package app.cloudspire.${id}`)
      const bridgeName = kotlin.match(/\bName\("([^"]+)"\)/)?.[1]
      expect(bridgeName).toBe(`Cloudspire${name}`)
      expect(read(`${dir}/index.ts`)).toContain(`('${bridgeName}')`)
    }
  }, 40000)

  test('manifest declares REQUEST_INSTALL_PACKAGES, isolated FileProvider and APK query', () => {
    const manifest = read(`${moduleDir}/src/main/AndroidManifest.xml`)
    expect(manifest).toContain('android.permission.REQUEST_INSTALL_PACKAGES')
    expect(manifest).toContain('android:name="app.cloudspire.updater.UpdaterFileProvider"')
    expect(manifest).toContain('android:authorities="${applicationId}.updater.fileprovider"')
    expect(manifest).toContain('android:exported="false"')
    expect(manifest).toContain('android:grantUriPermissions="true"')
    expect(manifest).toContain('android:resource="@xml/cloudspire_updater_paths"')
    expect(manifest).toContain('application/vnd.android.package-archive')

    const pathsXml = read(`${moduleDir}/src/main/res/xml/cloudspire_updater_paths.xml`)
    expect(pathsXml).toContain('<cache-path name="apk_updates" path="cloudspire-updates/" />')
  })

  test('release shrinking keeps the updater module and FileProvider', () => {
    expect(read(`${moduleDir}/build.gradle`)).toContain("consumerProguardFiles 'proguard-rules.pro'")
    const proguard = read(`${moduleDir}/proguard-rules.pro`)
    expect(proguard).toContain('-keep class app.cloudspire.updater.UpdaterModule { *; }')
    expect(proguard).toContain('-keep class app.cloudspire.updater.UpdaterFileProvider { *; }')
  })

  test('mobile release fingerprint tracks the updater native sources', () => {
    expect(isBuildInput('mobile/modules/cloudspire-updater/index.ts')).toBe(true)
    expect(isBuildInput('mobile/modules/cloudspire-updater/expo-module.config.json')).toBe(true)
    expect(isBuildInput('mobile/modules/cloudspire-updater/android/src/main/AndroidManifest.xml')).toBe(true)
    expect(isBuildInput('mobile/modules/cloudspire-updater/android/src/main/java/app/cloudspire/updater/UpdaterModule.kt')).toBe(true)
  })

  test('UpdaterModule matches installed expo-modules-core Kotlin APIs and AOSP 9-13 signature workaround', () => {
    const coded = read('node_modules/expo-modules-core/android/src/main/java/expo/modules/kotlin/exception/CodedException.kt')
    expect(coded).toContain('constructor(code: String?, message: String?, cause: Throwable?)')
    const mod = read('node_modules/expo-modules-core/android/src/main/java/expo/modules/kotlin/modules/Module.kt')
    expect(mod).toContain('fun sendEvent(name: String, body: Map<String, Any?>)')
    const afb = read('node_modules/expo-modules-core/android/src/main/java/expo/modules/kotlin/functions/AsyncFunctionBuilder.kt')
    expect(afb).toContain('AsyncFunctionBuilder.Coroutine(')

    // Guard AOSP #243324820 (Android 13) & #159537841 (Android 9-12) signingInfo null workaround.
    const verifier = read(`${moduleDir}/src/main/java/app/cloudspire/updater/ApkVerifier.kt`)
    expect(verifier).toContain('PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES')
    expect(verifier).toContain('selectCurrentSignerBytes')

    // Guard against blocking China / LAN / VPN devices on Google captive-portal validation.
    const ctx = read('src/state/AndroidUpdateContext.tsx')
    expect(ctx).not.toContain('state.isInternetReachable')
  })
})
