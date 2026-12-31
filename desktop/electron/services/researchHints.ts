import type { FileHandle } from 'node:fs/promises'
import { resourceHint, type LocalResearchResource } from '../../src/lib/desktopHost/researchResources'

const MAX_PREFIX = 4096

async function chunk(source: FileHandle, size: number, start = 0) {
  const bytes = Buffer.alloc(Math.min(MAX_PREFIX, size - start))
  const { bytesRead } = await source.read(bytes, 0, bytes.length, start)
  return bytes.subarray(0, bytesRead)
}

function hints(title: unknown, tags: unknown) {
  const heading = resourceHint(title)
  const terms: unknown[] = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[,;，；、]/) : []
  const keywords = terms.map(term => resourceHint(term, 40)).filter((term): term is string => !!term).slice(0, 8)
  return { ...(heading && { title: heading }), ...(keywords.length && { keywords }) }
}

// Literal fields in an uncompressed PDF dictionary are search hints only.
// Do not expand streams, launch a viewer or substitute the first page as a
// paper title. Encoded/ambiguous entries can be resolved by the PDF reader.
function pdfHints(bytes: Buffer) {
  const text = bytes.toString('latin1')
  for (const match of text.matchAll(/<<([^<>]{1,2048})>>/g)) {
    const dict = match[1]!
    const title = /\/Title\s*\(([^()\\\r\n]{1,120})\)/.exec(dict)?.[1]
    const keywords = /\/Keywords\s*\(([^()\\\r\n]{1,256})\)/.exec(dict)?.[1]
    if (!title && !keywords) continue
    const decode = (raw?: string) => {
      if (!raw) return
      const encoding = raw.startsWith('\xfe\xff') ? 'utf-16be' : 'utf-8'
      try { return new TextDecoder(encoding, { fatal: true }).decode(Buffer.from(raw, 'latin1')) } catch { return }
    }
    return hints(decode(title), decode(keywords))
  }
}

function textHints(text: string, code: boolean) {
  let title: string | undefined
  let tags: string | undefined
  for (const line of text.split(/\r?\n/, 24)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#!')) continue
    const comment = /^(?:#{1,6}|\/\/|\/\*+|\*|%|!|;)\s+(.+)$/.exec(trimmed)?.[1]
    if (!comment && code) break
    const body = (comment ?? trimmed).replace(/\s*\*\/$/, '')
    const key = /^(?:keywords?|tags?|关键词|关键字|标签)\s*[:：]\s*(.+)$/i.exec(body)
    if (key) tags ??= key[1]
    else title ??= /^(?:title|标题|题目)\s*[:：]\s*(.+)$/i.exec(body)?.[1] ??
      (comment && !/^(?:copyright|license|coding|encoding)\b/i.test(body) ? body : undefined)
  }
  return hints(title, tags)
}

export async function resourceHints(source: FileHandle, item: LocalResearchResource) {
  const bytes = await chunk(source, item.size)
  if (item.kind === 'paper') {
    if (!/^%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 8))) return null
    const first = pdfHints(bytes)
    if (first || item.size <= MAX_PREFIX) return first ?? {}
    return pdfHints(await chunk(source, item.size, item.size - MAX_PREFIX)) ?? {}
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: bytes.length < item.size })
    if (/\.ipynb$/i.test(item.name)) {
      if (bytes.length < item.size) return {}
      const notebook = JSON.parse(text)
      const first = notebook?.cells?.[0]
      const heading = first?.cell_type === 'markdown' && Array.isArray(first.source) ? first.source[0] : undefined
      return hints(notebook?.metadata?.title ?? (typeof heading === 'string' && /^#\s+(.+)/.exec(heading)?.[1]),
        notebook?.metadata?.keywords)
    }
    return textHints(text, item.kind === 'code')
  } catch {
    return {}
  }
}
