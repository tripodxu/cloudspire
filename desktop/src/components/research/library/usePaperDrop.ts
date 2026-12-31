import { useState, type DragEvent } from 'react'

// Staging only. Files share the picker’s validation and are not read until
// the user confirms import in the dialog.
export function usePaperDrop(enabled: boolean, stage: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false)
  return {
    dragging: enabled && dragging,
    events: {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
        setDragging(enabled)
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      },
      onDrop(event: DragEvent<HTMLElement>) {
        setDragging(false)
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        event.stopPropagation()
        if (enabled) stage(Array.from(event.dataTransfer.files))
      },
    },
  }
}
