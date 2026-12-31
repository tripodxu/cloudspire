// The server starts this entry in the throwaway project instead of the echo
// SDK. Fail closed before importing the real CLI or reading model settings.
import { installQuestionNetwork } from './desktopQuestion'

if (!import.meta.main) throw Error('Private question CLI runner')
installQuestionNetwork(false)
await import(new URL('../../../preload.ts', import.meta.url).href)
await import(new URL('../../../src/entrypoints/cli.tsx', import.meta.url).href)
