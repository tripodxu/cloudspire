import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import { createElectronHost } from '../src/lib/desktopHost/electronHost'
import type { DesktopHostUnlisten } from '../src/lib/desktopHost/types'
import type { ElectronEventChannel, ElectronIpcChannel } from './ipc/channels'

try {
  const electronHost = createElectronHost({
    getPathForFile(file) {
      return webUtils.getPathForFile(file)
    },
    invoke<T>(channel: ElectronIpcChannel, payload?: unknown): Promise<T> {
      return ipcRenderer.invoke(channel, payload) as Promise<T>
    },
    subscribe<T>(
      channel: ElectronEventChannel,
      handler: (payload: T) => void,
    ): Promise<DesktopHostUnlisten> {
      const listener = (_event: Electron.IpcRendererEvent, payload: T) => handler(payload)
      ipcRenderer.on(channel, listener)
      return Promise.resolve(() => {
        ipcRenderer.removeListener(channel, listener)
      })
    },
  })

  contextBridge.exposeInMainWorld('desktopHost', electronHost)
} catch (error) {
  const message = (error instanceof Error ? error.message : String(error)).trim()
  try {
    contextBridge.exposeInMainWorld('__CLOUDSPIRE_DESKTOP_HOST_ERROR__', message || 'Preload initialization failed')
  } catch {
    // The main process marked the renderer URL before preload ran.
  }
  throw error
}

// Release decoded Blink caches (fonts/images/stylesheets/scripts) once startup
// settles, whenever the window is minimized/hidden, and (throttled) after
// closing sessions so long multi-session runs do not retain dead native buffers.
let lastRendererTrimAt = 0
function trimRendererMemoryCache(force = false) {
  const now = Date.now()
  if (!force && now - lastRendererTrimAt < 10_000) return
  lastRendererTrimAt = now
  try {
    webFrame.clearCache()
  } catch {
    // Ignore when frame is already tearing down.
  }
}

const startupTrimTimer = setTimeout(() => trimRendererMemoryCache(true), 25_000)
const onVisibilityChange = () => {
  if (document.visibilityState === 'hidden') {
    trimRendererMemoryCache(true)
  }
}
const onTrimMemoryCache = () => {
  trimRendererMemoryCache(false)
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', onVisibilityChange)
}
window.addEventListener('cloudspire:trim-memory-cache', onTrimMemoryCache)
window.addEventListener('unload', () => {
  clearTimeout(startupTrimTimer)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  window.removeEventListener('cloudspire:trim-memory-cache', onTrimMemoryCache)
})
