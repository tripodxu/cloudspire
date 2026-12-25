import { browserHost } from './browserHost'
import { expectsDesktopHost } from './rendererEntry'
import type { DesktopHost } from './types'

export class DesktopHostInitializationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DesktopHostInitializationError'
  }
}

export type DesktopHostEnvironment = {
  electronHost: DesktopHost | null
  desktopHostError?: string | null
}

type DesktopHostWindow = Window & {
  __CLOUDSPIRE_DESKTOP_HOST_ERROR__?: unknown
}

export function detectDesktopHostEnvironment(): DesktopHostEnvironment {
  if (typeof window === 'undefined') {
    return { electronHost: null }
  }

  const electronHost = window.desktopHost ?? null
  if ('__CLOUDSPIRE_DESKTOP_HOST_ERROR__' in window) {
    const hostError = (window as DesktopHostWindow).__CLOUDSPIRE_DESKTOP_HOST_ERROR__
    return {
      electronHost,
      desktopHostError: typeof hostError === 'string' ? hostError.trim() : '',
    }
  }
  if (!electronHost && window.location && expectsDesktopHost(window.location)) {
    return { electronHost: null, desktopHostError: 'Electron preload bridge unavailable' }
  }
  return { electronHost }
}

export function createDesktopHost(
  environment: DesktopHostEnvironment = detectDesktopHostEnvironment(),
): DesktopHost {
  if (environment.desktopHostError != null) {
    throw new DesktopHostInitializationError(
      `Desktop host failed to initialize: ${environment.desktopHostError.trim() || 'Preload initialization failed'}`,
    )
  }
  return environment.electronHost ?? browserHost
}

export function getDesktopHost(): DesktopHost {
  return createDesktopHost(detectDesktopHostEnvironment())
}

export const desktopHost = getDesktopHost()

export type * from './types'
