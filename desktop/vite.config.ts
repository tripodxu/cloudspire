import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import { pdfjsAssets } from './scripts/vite-pdfjs-assets'
import { shareWorkerGrammars } from './scripts/vite-shared-grammars'

const host = process.env.TAURI_DEV_HOST

/**
 * Strip legacy .woff and .ttf @font-face fallbacks from KaTeX's stylesheet.
 * Electron (Chromium) and every supported H5 browser (Safari 15+, Chrome, Firefox)
 * natively support woff2, so shipping 20 .woff + 20 .ttf fallbacks (~816 KiB)
 * adds dead bytes with zero runtime benefit while all 20 .woff2 math fonts remain.
 */
function katexWoff2Only(): Plugin {
  return {
    name: 'cloudspire:katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css(?:$|\?)/.test(id)) return null
      const transformed = code.replace(
        /,url\(fonts\/KaTeX_[^)]+\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
        '',
      )
      return transformed === code ? null : { code: transformed, map: null }
    },
  }
}

/**
 * The app supplies custom theme objects and a curated 64-language Shiki grammar
 * set. Keep react-shiki's two defaults in the automatic theme registry and drop
 * ~170 niche grammars (exotic languages smoothly fall back to Prism).
 */
function stripUnusedShikiBundles(): Plugin {
  return {
    name: 'cloudspire:strip-unused-shiki-themes',
    apply: 'build',
    enforce: 'pre',
    transform: {
      filter: {
        id: /[\\/]shiki[\\/]dist[\\/](?:index|bundle-full|langs)\.mjs(?:$|\?)/,
      },
      handler(code, id) {
        const normalizedId = id.replace(/\\/g, '/')
        if (!/\/shiki\/dist\/(?:index|bundle-full|langs)\.mjs(?:$|\?)/.test(normalizedId)) return null
        const transformed = code.replace(
          /import\s*\{[^}]+\}\s*from\s*["']\.\/langs-bundle-full-[^"']+\.mjs["']\s*;?/,
          'import { bundledLanguages, bundledLanguagesAlias, bundledLanguagesBase, bundledLanguagesInfo } from "./langs.mjs";',
        )
        return transformed === code ? null : { code: transformed, map: null }
      },
    },
    resolveId: {
      filter: {
        id: /^\.\/(?:themes|langs)\.mjs$/,
      },
      handler(source, importer) {
        if (!importer) return null
        const normalizedImporter = importer.replace(/\\/g, '/')
        if (source === './themes.mjs' && normalizedImporter.includes('/shiki/dist/')) {
          return path.resolve(__dirname, 'scripts/shiki-themes.ts')
        }
        if (source === './langs.mjs' && normalizedImporter.includes('/shiki/dist/')) {
          return path.resolve(__dirname, 'scripts/shiki-langs.ts')
        }
        return null
      },
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), pdfjsAssets(), katexWoff2Only(), stripUnusedShikiBundles(), shareWorkerGrammars()],
  worker: {
    // workspaceDiffHighlightRuntime constructs `new Worker(..., { type: 'module' })`.
    // Using ES worker output lets the worker share Shiki grammar chunks and onig.wasm
    // with the main renderer bundle instead of inlining a ~3 MiB duplicate IIFE.
    format: 'es',
  },
  build: {
    // Vite 8 defaults to baseline-widely-available (safari16.4+), which
    // requires macOS 13+. Tauri on macOS 12 uses Safari 15 WebView.
    target: ['es2021', 'safari15'],
    chunkSizeWarningLimit: 2200,
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code === 'INEFFECTIVE_DYNAMIC_IMPORT') return
        warn(warning)
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  // Vite options tailored for Tauri development
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
})
