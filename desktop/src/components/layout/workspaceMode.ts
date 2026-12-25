import { createContext } from 'react'

// A mode change must never recreate the editor or replace a pending draft.
export const SwiftMode = createContext(false)
