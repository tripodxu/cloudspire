type KatexApi = typeof import('katex').default

let katexModule: KatexApi | null = null
let katexModulePromise: Promise<KatexApi> | null = null
const katexLoadedListeners = new Set<() => void>()

export function getLoadedKatex(): KatexApi | null {
  return katexModule
}

export function subscribeKatexLoaded(listener: () => void): () => void {
  katexLoadedListeners.add(listener)
  return () => {
    katexLoadedListeners.delete(listener)
  }
}

export function ensureKatexLoaded(): Promise<KatexApi> {
  if (katexModule) return Promise.resolve(katexModule)
  if (!katexModulePromise) {
    katexModulePromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      katexModule = mod.default
      for (const listener of katexLoadedListeners) listener()
      katexLoadedListeners.clear()
      return katexModule
    }).catch((error) => {
      katexModulePromise = null
      throw error
    })
  }
  return katexModulePromise
}
