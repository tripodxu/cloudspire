import { fingerprint } from '../../services/research/context/history.js'
import type { StudySources } from './sources.js'

type Location = {
  role: 'reference' | 'estimate' | 'baseline' | 'read' | 'program' | 'output'
  anchor: string
  row?: number
  rows?: readonly number[]
}
type Proof = { id: string; via: string; row?: number; programRead?: string; sameInputRun?: string }
type Review = { action: string; assessments?: { links: Proof[] }[] }

// A locator reopens bytes already present in this conversation. Neither
// the receipt ID nor the opaque anchor grants access to files or tools.
export function locateReview(review: Review, sources: StudySources): Record<string, unknown> {
  if (!review.assessments) return review
  function locate(link: Proof) {
    const source = sources.get(link.id)
    if (!source || source.superseded) return link
    const locations: Location[] = []
    function add(role: Location['role'], id?: string, row?: number) {
      const item = id && sources.get(id)
      if (!item || !item.displayKey || item.superseded || item.state !== 'ok' ||
          (item.kind !== 'read' && item.kind !== 'command')) return
      const rows = role === 'read' && row === undefined ? source?.matchedRows : undefined
      const anchor = fingerprint([item.displayKey, item.digest, ...(rows ? [rows] : [])]).slice(0, 24)
      locations.push({ role, anchor, ...(row !== undefined && { row }), ...(rows && { rows }) })
    }
    if (source.kind === 'calculation') {
      const inputs = source.tableInputs
      if (inputs?.length === 3) {
        add('reference', inputs[0])
        add('estimate', inputs[1])
        add('baseline', inputs[2])
      } else if (inputs?.length === 1) {
        add('read', inputs[0], link.row)
      }
    } else if (source.kind === 'read') {
      add('read', link.id)
    }
    const run = source.kind === 'command' ? source : link.sameInputRun && sources.get(link.sameInputRun)
    if (run && run.kind === 'command' && !run.superseded) {
      add('output', run.id)
      add('program', link.programRead ?? run.programRead)
    }
    return locations.length ? { ...link, locations } : link
  }

  const assessments = review.assessments.map(item => ({ ...item, links: item.links.map(locate) }))
  const result = { ...review, assessments }
  // Optional navigation must never make a complete review too large for
  // the native 20k result limit. Legacy receipts remain readable without it.
  return JSON.stringify(result).length <= 20_000 ? result : review
}
