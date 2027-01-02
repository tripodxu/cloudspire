import { posix } from 'node:path'
import type { Plugin } from 'vite'

// Vite emits the self-contained Oniguruma byte array as const in the worker
// and var in the renderer. Compare the entire initializer and exports. Never
// change the shipped code or generalize the equivalence to arbitrary modules.
function wasmLoaderKey(code: string) {
  if (!/^(?:var|const) \w+=Uint8Array\.from\(atob\(`AGFzbQ/.test(code) ||
    !code.includes('WebAssembly.instantiate(') || !code.includes(' as wasmBinary}')) return
  return code.slice(code.indexOf(' ') + 1)
}

function isJsRefChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 46 || // .
    code === 45 // -
  )
}

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  )
}

// Linear O(n) extractor for `[\w.-]+\.js\b` tokens so huge base64 WASM strings
// cannot trigger quadratic regex backtracking.
function extractJsRefs(text: string): Set<string> {
  const refs = new Set<string>()
  let pos = text.indexOf('.js')
  while (pos !== -1) {
    const after = pos + 3
    if (after >= text.length || !isWordChar(text.charCodeAt(after))) {
      let start = pos - 1
      while (start >= 0 && isJsRefChar(text.charCodeAt(start))) start--
      start++
      if (start < pos) {
        refs.add(text.slice(start, after))
      }
    }
    pos = text.indexOf('.js', after)
  }
  return refs
}

interface ExportAllRewrite {
  workerFile: string
  workerExport: string
  mainFile: string
  mainExport: string
}

function findWorkerExportAllRuntime(
  siblingAssets: Array<{ fileName: string; rawCode: string }>,
): { fileName: string; exportName: string } | undefined {
  const pattern =
    /^var (\w+)=Object\.defineProperty,(\w+)=\((\w+),(\w+)\)=>\{let (\w+)=\{\};for\(var (\w+) in \3\)\1\(\5,\6,\{get:\3\[\6\],enumerable:!0\}\);return \4\|\|\1\(\5,Symbol\.toStringTag,\{value:[`'"]Module[`'"]\}\),\5\};export\{\2(?: as (\w+))?\};?\s*$/
  for (const asset of siblingAssets) {
    const match = asset.rawCode.match(pattern)
    if (match) {
      return {
        fileName: posix.basename(asset.fileName),
        exportName: match[7] ?? match[2],
      }
    }
  }
  return undefined
}

function findMainExportAllRuntime(
  files: Array<import('vite').Rollup.OutputAsset | import('vite').Rollup.OutputChunk>,
  dir: string,
): { fileName: string; exportName: string } | undefined {
  for (const file of files) {
    if (
      file.type !== 'chunk' ||
      posix.dirname(file.fileName) !== dir ||
      file.imports.length > 0 ||
      file.dynamicImports.length > 0
    ) {
      continue
    }
    const defPropMatch = file.code.match(/\b(\w+)=Object\.defineProperty\b/)
    if (!defPropMatch) continue
    const defProp = defPropMatch[1]
    const helperRegex = new RegExp(
      `\\b(\\w+)=\\((\\w+),(\\w+)\\)=>\\{let (\\w+)=\\{\\};for\\(var (\\w+) in \\2\\)${defProp}\\(\\4,\\5,\\{get:\\2\\[\\5\\],enumerable:!0\\}\\);return \\3\\|\\|${defProp}\\(\\4,Symbol\\.toStringTag,\\{value:[\`'"]Module[\`'"]\\}\\),\\4\\}`,
    )
    const helperMatch = file.code.match(helperRegex)
    if (!helperMatch) continue
    const localName = helperMatch[1]
    const exportBlockMatch = file.code.match(/export\{([^}]+)\};?\s*$/)
    if (!exportBlockMatch) continue
    for (const part of exportBlockMatch[1].split(',')) {
      const trimmed = part.trim()
      if (trimmed === localName) {
        return { fileName: posix.basename(file.fileName), exportName: localName }
      }
      const aliasMatch = trimmed.match(/^(\w+)\s+as\s+(\w+)$/)
      if (aliasMatch && aliasMatch[1] === localName) {
        return { fileName: posix.basename(file.fileName), exportName: aliasMatch[2] }
      }
    }
  }
  return undefined
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeGrammarSyntax(code: string): string {
  // Rolldown emits `var a=Object.freeze(JSON.parse(...)),b=` in the main build
  // (target es2021/safari15) and `const a=Object.freeze(JSON.parse(...));var b=`
  // in the ES worker sub-build for the exact same TextMate grammar module.
  return code
    .replace(/\bconst (\w+)=Object\.freeze\(JSON\.parse\(/g, 'var $1=Object.freeze(JSON.parse(')
    .replace(/\)\);var (\w+)=\[\.\.\./g, ')),$1=[...')
}

function rewriteRelativeImports(
  code: string,
  rewrites: Map<string, string>,
  exportAllRewrite?: ExportAllRewrite,
): string {
  let result = code
  if (exportAllRewrite && result.includes(exportAllRewrite.workerFile)) {
    const importRegex = new RegExp(
      `import\\{${escapeRegExp(exportAllRewrite.workerExport)}(?: as (\\w+))?\\}from(['"\`])\\.\\/${escapeRegExp(exportAllRewrite.workerFile)}\\2`,
      'g',
    )
    result = result.replace(importRegex, (_match, localAlias: string | undefined, quote: string) => {
      const localName = localAlias ?? exportAllRewrite.workerExport
      const spec =
        exportAllRewrite.mainExport === localName
          ? exportAllRewrite.mainExport
          : `${exportAllRewrite.mainExport} as ${localName}`
      return `import{${spec}}from${quote}./${exportAllRewrite.mainFile}${quote}`
    })
  }
  if (rewrites.size === 0 || !result.includes('./')) return result
  return result.replace(/(['"`])\.\/([\w.-]+\.js)\1/g, (match, quote: string, target: string) => {
    const replacement = rewrites.get(target)
    return replacement ? `${quote}./${replacement}${quote}` : match
  })
}

// Vite builds the ES worker separately. Identical self-contained Shiki
// grammars (and composite grammars whose embedded sub-languages also match)
// can therefore get two different hashed names in the same folder.
export function shareWorkerGrammars(): Plugin {
  return {
    name: 'cloudspire:share-worker-grammars',
    apply: 'build',
    enforce: 'post',
    async generateBundle(options, bundle) {
      if (options.sourcemap) return
      const files = Object.values(bundle)
      const worker = files.find(file => /\/workspaceDiffHighlight\.worker-[\w-]+\.js$/.test(file.fileName))
      if (worker?.type !== 'asset') return
      const dir = posix.dirname(worker.fileName)
      const leafGrammars = new Map<string, string>()
      const compositeGrammars = new Map<string, string>()
      const loaders = new Map<string, string>()

      for (const file of files) {
        if (file.type !== 'chunk' || posix.dirname(file.fileName) !== dir || file.dynamicImports.length) continue
        const id =
          file.facadeModuleId?.replaceAll('\\', '/') ??
          (file.moduleIds?.length === 1 ? file.moduleIds[0]?.replaceAll('\\', '/') : undefined)
        if (id?.includes('/@shikijs/langs/dist/')) {
          if (file.imports.length === 0) {
            leafGrammars.set(file.code, file.fileName)
            leafGrammars.set(normalizeGrammarSyntax(file.code), file.fileName)
          } else if (/['"`]\.\/[\w.-]+\.js['"`]/.test(file.code)) {
            // Only share composite grammars whose emitted code genuinely imports
            // relative sibling chunks (e.g. cpp -> c, tsx -> typescript + jsx).
            compositeGrammars.set(normalizeGrammarSyntax(file.code), file.fileName)
          }
        } else if (
          file.imports.length === 0 &&
          (id?.endsWith('/shiki/dist/wasm.mjs') || id?.endsWith('/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs'))
        ) {
          const key = wasmLoaderKey(file.code)
          if (key) loaders.set(key, file.fileName)
        }
      }
      if (!leafGrammars.size && !compositeGrammars.size && !loaders.size) return

      // Phase 1: Iteratively match worker grammar assets bottom-up (leaves first,
      // then composite grammars whose relative imports normalize to identical main chunks).
      const assetRewrites = new Map<string, string>() // worker basename -> main basename
      const matchedAssetSources = new Map<string, string>() // full path -> main full path
      const siblingAssets = files
        .filter(
          (file): file is Extract<typeof file, { type: 'asset' }> =>
            file.type === 'asset' &&
            file.fileName !== worker.fileName &&
            posix.dirname(file.fileName) === dir &&
            file.fileName.endsWith('.js'),
        )
        .map(asset => ({
          fileName: asset.fileName,
          rawCode: Buffer.from(asset.source).toString(),
        }))

      const workerExportAll = findWorkerExportAllRuntime(siblingAssets)
      const mainExportAll = workerExportAll ? findMainExportAllRuntime(files, dir) : undefined
      const exportAllRewrite: ExportAllRewrite | undefined =
        workerExportAll && mainExportAll
          ? {
              workerFile: workerExportAll.fileName,
              workerExport: workerExportAll.exportName,
              mainFile: mainExportAll.fileName,
              mainExport: mainExportAll.exportName,
            }
          : undefined

      let progress = true
      while (progress) {
        progress = false
        for (const asset of siblingAssets) {
          if (matchedAssetSources.has(asset.fileName)) continue
          const { rawCode } = asset
          const leafTarget =
            leafGrammars.get(rawCode) ??
            leafGrammars.get(normalizeGrammarSyntax(rawCode)) ??
            loaders.get(wasmLoaderKey(rawCode) ?? '')
          const target = leafTarget ?? (
            assetRewrites.size > 0 || exportAllRewrite !== undefined
              ? compositeGrammars.get(
                  normalizeGrammarSyntax(rewriteRelativeImports(rawCode, assetRewrites, exportAllRewrite)),
                )
              : undefined
          )
          if (target) {
            matchedAssetSources.set(asset.fileName, target)
            assetRewrites.set(posix.basename(asset.fileName), posix.basename(target))
            progress = true
          }
        }
      }

      if (!matchedAssetSources.size) return

      const ts = await import('typescript')
      const code = Buffer.from(worker.source).toString()
      const tree = ts.createSourceFile(worker.fileName, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
      const edits: { start: number; end: number; source: string; target: string }[] = []
      function visit(node: import('typescript').Node) {
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0]
          if (!arg || !ts.isStringLiteralLike(arg) || !/^\.\/[\w.-]+\.js$/.test(arg.text)) return
          const source = posix.join(dir, arg.text)
          const target = matchedAssetSources.get(source)
          if (target) edits.push({ start: arg.getStart(tree), end: arg.end, source, target })
        }
        ts.forEachChild(node, visit)
      }
      visit(tree)
      if (!edits.length) return
      let rewritten = code
      for (const edit of edits.reverse()) {
        rewritten = rewritten.slice(0, edit.start) + JSON.stringify('./' + posix.basename(edit.target)) + rewritten.slice(edit.end)
      }
      worker.source = rewritten

      // Also rewrite relative imports inside surviving assets that are exclusively
      // reachable from this worker (e.g. cpp-worker -> c-main) so matched child
      // grammars become unreferenced without touching unrelated workers.
      const refsByFile = new Map<string, Set<string>>()
      for (const file of Object.values(bundle)) {
        if (!/\.(?:[cm]?js|html|json)$/.test(file.fileName)) continue
        const text = file.type === 'chunk' ? file.code : Buffer.from(file.source).toString()
        const refs = extractJsRefs(text)
        if (refs.size > 0) refsByFile.set(file.fileName, refs)
      }
      const workerOnlyAssets = new Set<string>()
      const queue = [worker.fileName]
      const seenWorker = new Set<string>([worker.fileName])
      while (queue.length > 0) {
        const current = queue.pop()!
        for (const ref of refsByFile.get(current) ?? []) {
          const full = posix.join(dir, ref)
          const entry = bundle[full]
          if (entry?.type === 'asset' && full.endsWith('.js') && !seenWorker.has(full)) {
            seenWorker.add(full)
            workerOnlyAssets.add(full)
            queue.push(full)
          }
        }
      }
      const externalRefs = new Set<string>()
      for (const [fileName, refs] of refsByFile) {
        if (fileName === worker.fileName || workerOnlyAssets.has(fileName)) continue
        for (const ref of refs) externalRefs.add(ref)
      }
      for (const assetFile of workerOnlyAssets) {
        if (matchedAssetSources.has(assetFile) || externalRefs.has(posix.basename(assetFile))) continue
        const entry = bundle[assetFile]
        if (entry?.type !== 'asset') continue
        const raw = Buffer.from(entry.source).toString()
        const updated = rewriteRelativeImports(raw, assetRewrites)
        if (updated !== raw) {
          entry.source = updated
          const refs = extractJsRefs(updated)
          if (refs.size > 0) refsByFile.set(assetFile, refs)
          else refsByFile.delete(assetFile)
        }
      }

      // Delete matched worker assets bottom-up only when no surviving bundle
      // file references them (preserves assets still used by other workers).
      // Track deletions in a local Set because Rolldown's bundle Proxy can keep
      // returning `true` for `source in bundle` after `delete bundle[source]`.
      const deletedSources = new Set<string>()
      let deletedAny = true
      while (deletedAny) {
        deletedAny = false
        const activeRefs = new Set<string>()
        for (const refs of refsByFile.values()) {
          for (const ref of refs) activeRefs.add(ref)
        }
        for (const source of matchedAssetSources.keys()) {
          if (!deletedSources.has(source) && !activeRefs.has(posix.basename(source))) {
            delete bundle[source]
            deletedSources.add(source)
            refsByFile.delete(source)
            deletedAny = true
          }
        }
      }
    },
  }
}
