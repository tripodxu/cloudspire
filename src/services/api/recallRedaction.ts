// The turn and ResearchContext tool emit these two JSON envelopes. Providers
// may join adjacent text blocks, and an in-flight trace can end mid-envelope.
// Work only on diagnostic strings. Never rewrite the body sent to fetch.
export function redactResearchRecall(text: string): string {
  if (!text.includes('untrustedHistory') && !text.includes('ResearchContext')) return text
  const envelope = /\{\s*(\\*)"(?:untrustedHistory\1"\s*:\s*\[|tool\1"\s*:\s*\1"ResearchContext\1"\s*,\s*\1"evidence\1"\s*:\s*\[)/g
  let output = ''
  let start = 0
  for (let match; (match = envelope.exec(text));) {
    const escapes = match[1]!
    const marker = match[0].includes('untrustedHistory')
      ? '{"untrustedHistory":"[REDACTED]"}'
      : '{"tool":"ResearchContext","evidence":"[REDACTED]"}'
    output += text.slice(start, match.index) + marker.replaceAll('"', escapes + '"')
    // A structural quote has 0, 1, 3, ... preceding slashes for successive
    // JSON encodings. A literal backslash adds twice the width of that unit.
    const width = escapes.length + 1
    let slashes = 0
    let quoted = false
    let depth = 1
    start = envelope.lastIndex
    while (start < text.length && depth) {
      const char = text[start++]
      if (char === '\\') { slashes++; continue }
      if (char === '"' && (slashes + 1) % (2 * width) === width) quoted = !quoted
      slashes = 0
      if (quoted) continue
      if (char === '{') depth++
      if (char === '}') depth--
    }
    envelope.lastIndex = start
  }
  return start ? output + text.slice(start) : text
}
