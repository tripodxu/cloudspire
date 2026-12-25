#!/usr/bin/env bun
/**
 * Build a four-layer inventory for a packaged Windows installer (W1).
 *
 * Layers:
 *  1. NSIS installer (the .exe archive)
 *  2. inner application 7z ($PLUGINSDIR/app-64.7z)
 *  3. resources/app.asar (counted once as its own file)
 *  4. resources/app.asar.unpacked (loose native/runtime files)
 *
 * Solid 7z archives do not expose per-file compressed sizes; per-file raw
 * sizes and the containing archive compressed size are reported instead.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

type Layer = 'nsis' | 'inner7z' | 'asar' | 'unpacked' | 'app-loose'

type FileEntry = {
  path: string
  layer: Layer
  rawBytes: number
  compressedBytes: number | null
}

type AsarFileNode = { files?: Record<string, AsarFileNode>; size?: number; unpacked?: boolean; link?: string }

function parseArgs(argv: string[]) {
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (!key?.startsWith('--')) throw new Error(`unexpected argument: ${key}`)
    const value = argv[i + 1]
    if (!value) throw new Error(`missing value for ${key}`)
    args[key.slice(2)] = value
    i += 1
  }
  for (const required of ['label', 'installer', 'nsis-dir', 'app-dir', 'out']) {
    if (!args[required]) throw new Error(`missing --${required}`)
  }
  return args
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function walkFiles(root: string, base = root, out: Array<{ path: string; size: number }> = []) {
  if (!existsSync(root)) return out
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) walkFiles(full, base, out)
    else if (entry.isFile()) out.push({ path: relative(base, full).split(sep).join('/'), size: statSync(full).size })
  }
  return out
}

function readAsarFiles(asarPath: string): Array<{ path: string; size: number; unpacked: boolean }> {
  if (!existsSync(asarPath)) return []
  const buffer = readFileSync(asarPath)
  const headerSize = buffer.readUInt32LE(12)
  const header = JSON.parse(buffer.subarray(16, 16 + headerSize).toString('utf8')) as AsarFileNode
  const files: Array<{ path: string; size: number; unpacked: boolean }> = []
  const walk = (node: AsarFileNode, prefix: string) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = prefix ? `${prefix}/${name}` : name
      if (child.files) walk(child, path)
      else if (!child.link) files.push({ path, size: child.size ?? 0, unpacked: Boolean(child.unpacked) })
    }
  }
  walk(header, '')
  return files
}

function top20(entries: FileEntry[]) {
  return [...entries].sort((a, b) => b.rawBytes - a.rawBytes).slice(0, 20)
}

function sum(entries: FileEntry[]) {
  return entries.reduce((total, entry) => total + entry.rawBytes, 0)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const installer = args.installer!
  const nsisDir = args['nsis-dir']!
  const appDir = args['app-dir']!
  const outDir = args.out!
  mkdirSync(outDir, { recursive: true })

  const installerBytes = statSync(installer).size
  const nsisFiles = walkFiles(nsisDir).map<FileEntry>(file => ({
    path: file.path,
    layer: 'nsis',
    rawBytes: file.size,
    compressedBytes: file.path.endsWith('.7z') ? file.size : null,
  }))
  const inner7zEntry = nsisFiles.find(file => file.path.endsWith('app-64.7z'))
  const inner7zSize = inner7zEntry?.rawBytes ?? 0

  const appFiles = walkFiles(appDir)
  const asarPath = join(appDir, 'resources', 'app.asar')
  const unpackedDir = join(appDir, 'resources', 'app.asar.unpacked')
  const asarBytes = existsSync(asarPath) ? statSync(asarPath).size : 0
  const asarEntries = readAsarFiles(asarPath)
  const asarPackedEntries = asarEntries.filter(entry => !entry.unpacked)
  const unpackedEntries = appFiles
    .filter(file => file.path.startsWith('resources/app.asar.unpacked/'))
    .map<FileEntry>(file => ({
      path: file.path,
      layer: 'unpacked',
      rawBytes: file.size,
      compressedBytes: null,
    }))
  const appLooseEntries = appFiles
    .filter(file => file.path !== 'resources/app.asar' && !file.path.startsWith('resources/app.asar.unpacked/'))
    .map<FileEntry>(file => ({
      path: file.path,
      layer: 'app-loose',
      rawBytes: file.size,
      compressedBytes: null,
    }))

  // Inner-7z top items: app.asar is one item; unpacked/loose files are separate.
  const innerTopItems: FileEntry[] = [
    ...(asarBytes > 0 ? [{ path: 'resources/app.asar', layer: 'asar' as const, rawBytes: asarBytes, compressedBytes: null }] : []),
    ...unpackedEntries,
    ...appLooseEntries,
  ]
  const asarTopItems: FileEntry[] = asarPackedEntries.map(entry => ({
    path: entry.path,
    layer: 'asar',
    rawBytes: entry.size,
    compressedBytes: null,
  }))

  // Group application content by top-level area for before/after diffing.
  const groups = new Map<string, number>()
  const addGroup = (key: string, bytes: number) => groups.set(key, (groups.get(key) ?? 0) + bytes)
  for (const file of appLooseEntries) {
    const key = file.path.includes('/') ? file.path.split('/').slice(0, 1).join('/') : '(root runtime files)'
    addGroup(key, file.rawBytes)
  }
  addGroup('resources/app.asar', asarBytes)
  for (const file of unpackedEntries) {
    const rest = file.path.slice('resources/app.asar.unpacked/'.length)
    const parts = rest.split('/')
    const key = rest.startsWith('node_modules/')
      ? `resources/app.asar.unpacked/node_modules/${parts[1]?.startsWith('@') ? `${parts[1]}/${parts[2]}` : parts[1]}`
      : `resources/app.asar.unpacked/${parts[0]}`
    addGroup(key, file.rawBytes)
  }

  const report = {
    schemaVersion: 1,
    label: args.label,
    generatedAt: new Date().toISOString(),
    installer: {
      path: installer,
      bytes: installerBytes,
      sha256: sha256(installer),
    },
    layers: {
      nsis: {
        archiveBytes: installerBytes,
        extractedBytes: sum(nsisFiles),
        files: nsisFiles.length,
        entries: nsisFiles,
      },
      inner7z: {
        archiveBytes: inner7zSize,
        archiveSha256: inner7zEntry ? sha256(join(nsisDir, inner7zEntry.path)) : null,
        extractedBytes: appFiles.reduce((total, file) => total + file.size, 0),
        files: appFiles.length,
        entries: innerTopItems,
      },
      asar: {
        fileBytes: asarBytes,
        packedFiles: asarPackedEntries.length,
        packedPayloadBytes: asarPackedEntries.reduce((total, entry) => total + entry.size, 0),
        entries: asarTopItems,
        note: 'ASAR counted once as resources/app.asar; individual packed entries are listed for inventory only and excluded from application totals.',
      },
      unpacked: {
        bytes: sum(unpackedEntries),
        files: unpackedEntries.length,
        entries: unpackedEntries,
      },
    },
    totals: {
      applicationFilesBytes: asarBytes + sum(unpackedEntries) + sum(appLooseEntries),
      inner7zExtractedBytes: appFiles.reduce((total, file) => total + file.size, 0),
      installerBytes,
      top20Inner: top20(innerTopItems),
      top20Asar: top20(asarTopItems),
    },
    groups: Object.fromEntries([...groups.entries()].sort((a, b) => b[1] - a[1])),
  }

  writeFileSync(join(outDir, 'package-manifest.json'), JSON.stringify(report, null, 2))
  const lines = [
    `# Package inventory: ${args.label}`,
    '',
    `- Installer bytes: ${installerBytes}`,
    `- Installer SHA-256: ${report.installer.sha256}`,
    `- Inner app-64.7z bytes: ${inner7zSize}`,
    `- Inner app-64.7z SHA-256: ${report.layers.inner7z.archiveSha256 ?? 'n/a'}`,
    `- Inner 7z extracted bytes: ${report.layers.inner7z.extractedBytes} (${report.layers.inner7z.files} files)`,
    `- app.asar bytes: ${asarBytes} (${asarPackedEntries.length} packed entries, ${report.layers.asar.packedPayloadBytes} payload bytes)`,
    `- app.asar.unpacked bytes: ${sum(unpackedEntries)} (${unpackedEntries.length} files)`,
    `- Application files bytes (ASAR once + unpacked + loose): ${report.totals.applicationFilesBytes}`,
    '',
    '## Top 20 inner items (app.asar counted once)',
    '',
    '| Rank | Raw bytes | Layer | Path |',
    '| --- | ---: | --- | --- |',
    ...top20(innerTopItems).map((item, index) => `| ${index + 1} | ${item.rawBytes} | ${item.layer} | ${item.path} |`),
    '',
    '## Top 20 app.asar packed entries',
    '',
    '| Rank | Raw bytes | Path |',
    '| --- | ---: | --- |',
    ...top20(asarTopItems).map((item, index) => `| ${index + 1} | ${item.rawBytes} | ${item.path} |`),
    '',
  ]
  writeFileSync(join(outDir, 'package-manifest.md'), lines.join('\n'))
  console.log(`[package-inventory] ${args.label}: installer=${installerBytes} inner7z=${inner7zSize} appFiles=${report.totals.applicationFilesBytes}`)
}

main()