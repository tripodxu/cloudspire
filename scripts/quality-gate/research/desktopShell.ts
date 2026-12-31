import { readFileSync } from 'node:fs'
import { buildDesktopUiSmokeBootstrap } from '../desktop-smoke/deterministic'
import { assistantFiles, type AssistantFile } from './desktopAssistant'

export const paper = 'Alpha encoding reduces transfer delay for archive chunks.'
export const releaseBody = 'Alpha encoding does not reduce transfer delay for archive chunks. Public counterexample.'

export const viewports = [{ width: 1440, height: 1040 }, { width: 760, height: 800 }] as const

// Read the product dictionaries without importing a renderer store or desktop host.
export async function appearanceCases() {
  const { isLocaleLoaded, preloadAllLocales, translate } = await import('../../../desktop/src/i18n/catalog')
  await preloadAllLocales()
  const languages = [['en', 'en'], ['zh', 'zh-CN'], ['zh-TW', 'zh-TW'], ['jp', 'ja'], ['kr', 'ko']] as const
  return languages.flatMap(([locale, lang]) => {
    if (!isLocaleLoaded(locale)) throw Error('Missing locale ' + locale)
    const label = (key: Parameters<typeof translate>[1]) => translate(locale, key)
    const labels = {
      group: label('research.workspace.title'),
      papers: label('research.library.title'), enablePapers: label('research.library.enable'),
      empty: label('research.library.empty'), import: label('research.library.import'),
      data: label('research.library.data'), disablePapers: label('research.library.disable'),
      tracking: label('research.github.title'), enableTracking: label('research.github.enable'),
      nothing: label('research.github.nothing'), add: label('research.github.add'),
      local: label('research.github.offline'), disableTracking: label('research.github.disable'),
      brainstorm: label('research.workspace.brainstorm'), toggle: label('research.brainstorm.title'),
      question: label('research.brainstorm.question'),
      compare: label('research.brainstorm.start'),
    }
    return (['white', 'dark'] as const).map(theme => ({ locale, lang, theme, labels }))
  })
}

export type Appearance = Awaited<ReturnType<typeof appearanceCases>>[number]

// These are the app's existing preferences, in the disposable browser profile only.
// Reload after writing so the product initializes the locale and paints its own theme.
export function appearanceSetup({ locale, theme }: Pick<Appearance, 'locale' | 'theme'>) {
  return [
    'localStorage.setItem("cloudspire-locale",' + JSON.stringify(locale) + ')',
    'localStorage.setItem("cloudspire-follow-system-theme","0")',
    'localStorage.setItem("cloudspire-theme",' + JSON.stringify(theme) + ')',
  ].join(';')
}

// Only the host bridge is synthetic. The desktop entry, stores, lazy pages,
// WebSocket, local bearer protocol and authenticated fetches are the product.
export function shell(html: string, sessionId: string, base: string, token: string,
  appearance?: Pick<Appearance, 'locale' | 'theme'>, file?: AssistantFile | { folderBridge: string }) {
  // Mirror Electron's raw package version. The renderer owns the display label.
  const manifest = new URL('../../../desktop/package.json', import.meta.url)
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'))
  if (typeof version !== 'string' || !version) throw Error('Missing desktop package version')
  const entry = '<script type="module" src="/src/main.tsx"></script>'
  if (html.split(entry).length !== 2) throw Error('Desktop entry changed')
  return html.replace(entry, `<script type="module">
    import { browserHost } from '/src/lib/desktopHost/browserHost.ts'
    import 'pdfjs-dist/legacy/build/pdf.worker.mjs?url'
    if (!sessionStorage.getItem('research-smoke-seeded')) {
      ${buildDesktopUiSmokeBootstrap(sessionId)}
      ${appearance ? appearanceSetup(appearance) : ''}
      sessionStorage.setItem('research-smoke-seeded','yes')
    }
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      ${file ? 'files: { ...browserHost.files, ...' + ('folderBridge' in file ? file.folderBridge : assistantFiles(file)) + ' },' : ''}
      app: {
        ...browserHost.app,
        async getVersion() { return ${JSON.stringify(version)} },
      },
      runtime: {
        async getServerUrl() { return ${JSON.stringify(base)} },
        async getLocalAccessToken() { return ${JSON.stringify(token)} },
      },
      serverProfiles: {
        ...browserHost.serverProfiles,
        async getState() { return { activeMode: 'local', activeProfileId: 'local', profiles: [], localSidecarRunning: true } },
      },
      notifications: {
        ...browserHost.notifications,
        async permissionState() { return 'denied' },
        async requestPermission() { return 'denied' },
        async send() { throw Error('OS notifications disabled in smoke') },
      },
      shell: {
        ...browserHost.shell,
        async open() { throw Error('External links disabled in smoke') },
      },
    }
    Object.defineProperty(window, 'Notification', { configurable: true, value: undefined })
    window.open = () => null
    await import('/src/main.tsx')
  </script>`)
}

// Serve only this fixture HTML through the normal desktop Vite configuration.
// There is no temporary file in desktop/ or edit to the real index.html.
export const viteSource = `
  import { readFileSync } from 'node:fs'
  import { createServer } from 'vite'
  const html = readFileSync(process.env.SMOKE_HTML, 'utf8')
  const api = process.env.VITE_DESKTOP_SERVER_URL
  const route = process.env.SMOKE_FOLDER_ROUTE
  const target = process.env.SMOKE_FOLDER_HOST
  if (route && (!/^\\/research-folder-[a-f0-9-]{36}$/.test(route) || !/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(target))) {
    throw Error('Invalid local folder fixture')
  }
  const policy = [
    "connect-src 'self' " + api + ' ' + api.replace('http:', 'ws:') + ' blob: data:',
    "img-src 'self' data: blob:", "media-src 'self' data: blob:", "frame-src 'self' blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'",
  ].join('; ')
  const vite = await createServer({
    envFile: false,
    cacheDir: process.env.SMOKE_CACHE,
    // Prebundle the PDF fallback before opening a document. Late optimizer
    // invalidation also breaks unrelated routes loaded later in the same run.
    optimizeDeps: { include: ['pdfjs-dist/legacy/build/pdf.worker.mjs'] },
    server: { host: '127.0.0.1', port: Number(process.env.SMOKE_PORT), strictPort: true, hmr: false, cors: false,
      ...(route && { proxy: { [route]: { target } } }) },
    plugins: [{
      name: 'research-desktop-fixture',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== process.env.SMOKE_PAGE) return next()
          try {
            const transformed = await server.transformIndexHtml('/index.html', html)
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
              'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer',
            })
            res.end(transformed)
          } catch (error) { next(error) }
        })
      },
    }],
  })
  await vite.listen()
`
