// Installed lazily by the local research API. Normal chat never initializes a
// selection, a reader or any of the research stores.
export const researchLifecycle: {
  revoke?(sessionId: string): void
  disconnect?(sessionId: string, reason?: 'tab-idle'): void
  close?(): void
} = {}
