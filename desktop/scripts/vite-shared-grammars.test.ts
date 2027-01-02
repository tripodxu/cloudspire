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

it('shares composite grammars bottom-up once their leaf sub-language imports match', async () => {
  const build = shareWorkerGrammars().generateBundle
  if (typeof build !== 'function') throw new Error('Missing build hook')
  const files: Record<string, any> = {
    'assets/c-main.js': {
      type: 'chunk', fileName: 'assets/c-main.js', facadeModuleId: '/vendor/@shikijs/langs/dist/c.mjs',
      imports: [], dynamicImports: [], code: 'export const c = 1;',
    },
    'assets/cpp-main.js': {
      type: 'chunk', fileName: 'assets/cpp-main.js', facadeModuleId: '/vendor/@shikijs/langs/dist/cpp.mjs',
      imports: ['assets/c-main.js'], dynamicImports: [], code: 'import { c } from "./c-main.js";export default c + 1;',
    },
    'assets/c-worker.js': {
      type: 'asset', fileName: 'assets/c-worker.js', source: 'export const c = 1;',
    },
    'assets/cpp-worker.js': {
      type: 'asset', fileName: 'assets/cpp-worker.js', source: 'import { c } from "./c-worker.js";export default c + 1;',
    },
    'assets/workspaceDiffHighlight.worker-xyz.js': {
      type: 'asset', fileName: 'assets/workspaceDiffHighlight.worker-xyz.js',
      source: "import('./c-worker.js');import('./cpp-worker.js')",
    },
  }
  await Reflect.apply(build, {}, [{}, files, false])
  const workerSource = files['assets/workspaceDiffHighlight.worker-xyz.js'].source as string
  expect(workerSource).toContain('./c-main.js')
  expect(workerSource).toContain('./cpp-main.js')
  expect(files['assets/c-worker.js']).toBeUndefined()
  expect(files['assets/cpp-worker.js']).toBeUndefined()
})

it('shares grammars whose only diff is Rolldown __exportAll runtime chunk vs worker runtime', async () => {
  const build = shareWorkerGrammars().generateBundle
  if (typeof build !== 'function') throw new Error('Missing build hook')
  const files: Record<string, any> = {
    'assets/chunk-mainrt.js': {
      type: 'chunk', fileName: 'assets/chunk-mainrt.js', facadeModuleId: null,
      imports: [], dynamicImports: [],
      code: 'var e=Object.create,t=Object.defineProperty,c=(e,n)=>{let r={};for(var i in e)t(r,i,{get:e[i],enumerable:!0});return n||t(r,Symbol.toStringTag,{value:`Module`}),r};export{c as r};',
    },
    'assets/rolldown-runtime-wrk.js': {
      type: 'asset', fileName: 'assets/rolldown-runtime-wrk.js',
      source: 'var e=Object.defineProperty,t=(t,n)=>{let r={};for(var i in t)e(r,i,{get:t[i],enumerable:!0});return n||e(r,Symbol.toStringTag,{value:`Module`}),r};export{t};',
    },
    'assets/ts-main.js': {
      type: 'chunk', fileName: 'assets/ts-main.js', facadeModuleId: null,
      moduleIds: ['/vendor/@shikijs/langs/dist/typescript.mjs'],
      imports: ['assets/chunk-mainrt.js'], dynamicImports: [],
      code: 'import{r as e}from"./chunk-mainrt.js";var t=e({default:()=>n}),n=[1];export{t as n,n as t};',
    },
    'assets/ts-worker.js': {
      type: 'asset', fileName: 'assets/ts-worker.js',
      source: 'import{t as e}from"./rolldown-runtime-wrk.js";var t=e({default:()=>n}),n=[1];export{t as n,n as t};',
    },
    'assets/workspaceDiffHighlight.worker-rt.js': {
      type: 'asset', fileName: 'assets/workspaceDiffHighlight.worker-rt.js',
      source: "import('./ts-worker.js').then(e=>e.n)",
    },
  }
  await Reflect.apply(build, {}, [{}, files, false])
  const workerSource = files['assets/workspaceDiffHighlight.worker-rt.js'].source as string
  expect(workerSource).toContain('./ts-main.js')
  expect(files['assets/ts-worker.js']).toBeUndefined()
})
