import type { WorkspaceDiffFile } from './workspaceDiffModel'
import { highlightWorkspaceCode, highlightWorkspaceDiff } from './workspaceDiffHighlighter'

type HighlightRequest =
  | {
      kind?: 'diff'
      id: number
      files: WorkspaceDiffFile[]
      path: string
    }
  | {
      kind: 'code'
      id: number
      value: string
      language: string
    }

self.onmessage = async (event: MessageEvent<HighlightRequest>) => {
  const data = event.data
  try {
    if (data.kind === 'code') {
      const result = await highlightWorkspaceCode({
        value: data.value,
        language: data.language,
      })
      self.postMessage({ id: data.id, result })
      return
    }
    const result = await highlightWorkspaceDiff({ files: data.files, path: data.path })
    self.postMessage({ id: data.id, result })
  } catch (error) {
    self.postMessage({
      id: data.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
