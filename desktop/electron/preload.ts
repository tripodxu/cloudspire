import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import { createElectronHost } from '../src/lib/desktopHost/electronHost'
import type { DesktopHostUnlisten } from '../src/lib/desktopHost/types'
import type { ElectronEventChannel, ElectronIpcChannel } from './ipc/channels'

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

// Release decoded Blink caches (fonts/images/stylesheets/scripts) once startup
// settles and whenever the window is minimized/hidden, keeping idle RAM low
// without disturbing live React state.
function trimRendererMemoryCache() {
  try {
    webFrame.clearCache()
  } catch {
    // Ignore when frame is already tearing down.
  }
}

const startupTrimTimer = setTimeout(trimRendererMemoryCache, 25_000)
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      trimRendererMemoryCache()
    }
  })
}
window.addEventListener('unload', () => {
  clearTimeout(startupTrimTimer)
})
