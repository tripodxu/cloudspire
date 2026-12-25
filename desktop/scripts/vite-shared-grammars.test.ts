// @vitest-environment node
import { expect, it } from 'vitest'
import { shareWorkerGrammars } from './vite-shared-grammars'

it('shares the isolated Oniguruma loader across declaration transforms only for identical payloads', async () => {
  const build = shareWorkerGrammars().generateBundle
  if (typeof build !== 'function') throw new Error('Missing build hook')
  const wasm = 'const e=Uint8Array.from(atob(`AGFzbQEAAAA=`),e=>e.charCodeAt(0)),t=async t=>WebAssembly.instantiate(e,t).then(e=>e.instance.exports);export{t as default,t as getWasmInstance,e as wasmBinary};'
  const worker = {
    fileName: 'assets/workspaceDiffHighlight.worker-test.js', type: 'asset',
    source: "import('./wasm-a.js');import('./wasm-b.js');import('./wasm-c.js')",
  }
  const files: Record<string, any> = {
    [worker.fileName]: worker,
    'assets/wasm-main.js': {
      type: 'chunk', fileName: 'assets/wasm-main.js', facadeModuleId: '/node_modules/shiki/dist/wasm.mjs',
      imports: [], dynamicImports: [], code: wasm.replace('const ', 'var '),
    },
    'assets/wasm-a.js': { type: 'asset', fileName: 'assets/wasm-a.js', source: wasm },
    'assets/wasm-b.js': { type: 'asset', fileName: 'assets/wasm-b.js', source: wasm.replace('AGFz', 'AGFy') },
    'assets/wasm-c.js': { type: 'asset', fileName: 'assets/wasm-c.js', source: wasm.replace('wasmBinary', 'binary') },
  }
  await Reflect.apply(build, {}, [{}, files, false])
  expect(worker.source).toContain('./wasm-main.js')
  expect(files['assets/wasm-a.js']).toBeUndefined()
  expect(files['assets/wasm-b.js'].source).toContain('AGFy')
  expect(files['assets/wasm-c.js'].source).toContain('as binary')
})

it('shares only identical leaf grammars and keeps other worker references intact', async () => {
  const plugin = shareWorkerGrammars()
  const build = plugin.generateBundle
  if (typeof build !== 'function') throw new Error('Missing build hook')
  const files: Record<string, any> = {}
  const asset = (name: string, source: string) => {
    const fileName = 'assets/' + name
    return files[fileName] = { fileName, type: 'asset', source }
  }
  for (const lang of ['python', 'less', 'rust', 'go']) {
    const fileName = 'assets/' + lang + '-main.js'
    files[fileName] = {
      fileName, type: 'chunk', facadeModuleId: '/vendor/@shikijs/langs/dist/' + lang + '.mjs',
      imports: lang === 'go' ? ['dependency.js'] : [], dynamicImports: [],
      code: 'export default "' + lang + '"',
    }
    asset(lang + '-worker.js', lang === 'rust' ? 'export default "different"' : files[fileName].code)
  }
  const worker = asset('workspaceDiffHighlight.worker-abcd.js',
    "import('./python-worker.js');import(\x60./less-worker.js\x60);import('./rust-worker.js');import('./go-worker.js')")
  asset('other.js', "import('./less-worker.js')")
  await Reflect.apply(build, {}, [{}, files, false])
  expect(worker.source).toContain('./python-main.js')
  expect(worker.source).toContain('./less-main.js')
  expect(worker.source).toContain('./rust-worker.js')
  expect(worker.source).toContain('./go-worker.js')
  expect(files['assets/python-worker.js']).toBeUndefined()
  for (const lang of ['less', 'rust', 'go']) expect(files['assets/' + lang + '-worker.js']).toBeDefined()
})
