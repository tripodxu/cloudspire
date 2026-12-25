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

// Vite builds the ES worker separately. Identical self-contained Shiki
// grammars can therefore get two different hashed names in the same folder.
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
      const grammars = new Map<string, string>()
      const loaders = new Map<string, string>()
      for (const file of files) {
        if (file.type !== 'chunk' || posix.dirname(file.fileName) !== dir ||
          file.imports.length || file.dynamicImports.length) continue
        const id = file.facadeModuleId?.replaceAll('\\', '/')
        if (id?.includes('/@shikijs/langs/dist/')) {
          grammars.set(file.code, file.fileName)
        } else if (id?.endsWith('/shiki/dist/wasm.mjs') || id?.endsWith('/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs')) {
          const key = wasmLoaderKey(file.code)
          if (key) loaders.set(key, file.fileName)
        }
      }
      if (!grammars.size && !loaders.size) return
      const ts = await import('typescript')
      const code = Buffer.from(worker.source).toString()
      const tree = ts.createSourceFile(worker.fileName, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
      const edits: { start: number; end: number; source: string; target: string }[] = []
      function visit(node: import('typescript').Node) {
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0]
          if (!arg || !ts.isStringLiteralLike(arg) || !/^\.\/[\w.-]+\.js$/.test(arg.text)) return
          const source = posix.join(dir, arg.text)
          const asset = bundle[source]
          if (asset?.type !== 'asset') return
          const sourceCode = Buffer.from(asset.source).toString()
          const target = grammars.get(sourceCode) ?? loaders.get(wasmLoaderKey(sourceCode) ?? '')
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
      // Other workers may still use the original asset. Keep it in that case.
      const references = new Set<string>()
      for (const file of files) {
        if (!/\.(?:[cm]?js|html|json)$/.test(file.fileName)) continue
        const text = file.type === 'chunk' ? file.code : Buffer.from(file.source).toString()
        for (const ref of text.match(/[\w.-]+\.js\b/g) ?? []) references.add(ref)
      }
      for (const { source } of edits) {
        if (!references.has(posix.basename(source))) delete bundle[source]
      }
    },
  }
}
