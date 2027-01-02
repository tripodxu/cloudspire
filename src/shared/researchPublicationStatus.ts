// A printed notice describes this copy only. Absence is not evidence
// that the publisher or an external index has checked the latest status.
export type PublicationNotice = { kind: 'withdrawn' | 'correction', line: number }

const opening = /^(?:\d+(?:\.\d+)*[.)、]?\s*)?(?:abstract|summary|introduction|background|methods?|methodology|materials and methods|results?|discussion|conclusions?|references|bibliography|摘要|引言|前言|背景|正文|方法|研究方法|[结結]果|[讨討][论論]|[结結][论論]|[参參]考文[献獻])(?:$|\s*[:：])/iu
const withdrawn = /^(?:retracted|withdrawn|已撤稿|已撤回|已撤銷|已撤销)$/iu
const correction = /^(?:corrected|corrigendum|erratum|correction|已更正|已勘误|已勘誤)$/iu

function marker(value: string): PublicationNotice['kind'] | undefined {
  if (withdrawn.test(value)) return 'withdrawn'
  if (correction.test(value)) return 'correction'
}

// Only standalone editorial labels or explicit self-declarations count.
// An ordinary title about retractions and a cited paper's status do not.
export function noticeLine(line: string): PublicationNotice['kind'] | undefined {
  const text = line.trim().normalize('NFKC').replace(/[.。]$/u, '').trim()
  const status = /^(?:(?:publication |article |paper )?status|(?:文献|文獻|文章|[论論]文|出版)[状狀][态態])\s*:\s*(.+)$/iu.exec(text)
  if (status) return marker(status[1]!)
  const self = /^(?:this (?:article|paper|preprint) (?:has been|was|is) |(?:本文|本稿|该文|該文|该论文|該論文))(.*?)(?: by the (?:authors?|editors?|publisher))?$/iu.exec(text)
  if (self) return marker(self[1]!)
  return marker(text.replace(/^(?:\[(.+)\]|【(.+)】|\((.+)\))$/u, '$1$2$3'))
}

function titleNotice(value: string) {
  const title = value.normalize('NFKC').replace(/^(?:title|[题題]名|[标標][题題])\s*:\s*/iu, '')
  const label = /^(?:\[([^\]]+)\]|【([^】]+)】|([^:]+):)\s*\S/u.exec(title) ??
    /\S\s*(?:\[([^\]]+)\]|【([^】]+)】|\(([^)]+)\))$/u.exec(title)
  if (label) return marker((label[1] ?? label[2] ?? label[3]!).trim())
}

export function publicationNotice(text: string): PublicationNotice | undefined {
  const limit = 4096
  const lines = text.slice(0, limit).split(/\r\n?|\n|\f/u)
  if (text.length > limit) lines.pop()
  let notice: PublicationNotice | undefined
  let first = true
  for (const [i, raw] of lines.slice(0, 24).entries()) {
    const line = raw.trim().replace(/^#{1,6}\s+/u, '')
    if (!line) continue
    if (opening.test(line)) break
    const kind = noticeLine(line) ?? (first ? titleNotice(line) : undefined)
    if (kind === 'withdrawn') return { kind, line: i + 1 }
    if (kind) notice ??= { kind, line: i + 1 }
    first = false
  }
  return notice
}
