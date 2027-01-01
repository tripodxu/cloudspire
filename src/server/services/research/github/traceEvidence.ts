import { isScalar, LineCounter, parseDocument } from 'yaml'
import { normalizeArxiv, normalizeDoi } from '../../../../shared/researchIdentifiers.js'
import { hash } from './domain.js'
import { encodePath } from './normalize.js'
import type { TraceInput } from './trace.js'

export type TraceFile = { path: string; text: string; blob?: string; eventRevision?: string }
type Anchor = { line: number; text: string; url: string }
type Setting = { line: number; value: number | boolean }

export function paperId(value: string) {
  const preprint = normalizeArxiv(value)
  if (preprint) return 'arXiv:' + preprint
  const doi = normalizeDoi(value)
  if (doi) return 'doi:' + doi
}

function locate(root: string, path: string, text: string, line: number): Anchor {
  return { line, text, url: root + '/' + encodePath(path) + '#L' + line }
}

// Reject underflow and decimal digits lost to IEEE rounding before comparing
// two documented settings. Equivalent exponent spellings still compare equal.
function decimal(text: string) {
  const canonical = (literal: string) => {
    const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal)
    if (!match) return
    const digits = (match[2]! + (match[3] ?? '')).replace(/^0+/, '')
    if (!digits) return '0'
    const significant = digits.replace(/0+$/, '')
    return match[1]! + significant + 'e' + (
      Number(match[4] ?? 0) - (match[3]?.length ?? 0) + digits.length - significant.length)
  }
  if (text.length > 128) return
  const number = Number(text)
  if (Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)) &&
      canonical(text) === canonical(String(number))) return number
}

// A literal is comparable only at its full key path. Do not evaluate scripts,
// interpolation or merge keys to guess a runtime default. Avoid alias expansion.
function setting(file: TraceFile, key: string): Setting | undefined {
  if (!/\.(?:ya?ml|json)$/iu.test(file.path) || file.text.length > 131_072) return
  try {
    if (/\.json$/iu.test(file.path)) JSON.parse(file.text)
    const lineCounter = new LineCounter()
    const doc = parseDocument(file.text, { lineCounter, strict: true, uniqueKeys: true })
    if (doc.errors.length || doc.warnings.length) return
    const node = doc.getIn(key.split('.'), true)
    if (!isScalar(node) || !node.range) return
    const value = typeof node.value === 'number' ? decimal(node.source ?? '') : node.value
    if (typeof value === 'number' || typeof value === 'boolean') {
      return { line: lineCounter.linePos(node.range[0]).line, value }
    }
  } catch { /* Unsupported or malformed configuration has no verified setting. */ }
}

function mentions(text: string, key: string) {
  const ident = /[\w.-]/
  for (let start = text.indexOf(key); start >= 0; start = text.indexOf(key, start + key.length)) {
    if (!ident.test(text[start - 1] ?? '') && !ident.test(text[start + key.length] ?? '')) return true
  }
  return false
}

// One citation is an exact whole line, never a generated paraphrase. A line
// relocation is harmless when the same focused text is found at the new SHA.
function excerpts(root: string, identity: string, file: TraceFile | undefined,
  input: TraceInput, kind: 'source' | 'readme', parsed?: Setting) {
  if (!file) return
  const { path, blob, eventRevision } = file
  const anchors: Anchor[] = []
  const key = input.parameter
  const line = kind === 'source' ? input.line : undefined
  const leaf = kind === 'readme' && key?.includes('.') ? key.split('.').at(-1) : undefined
  let shorthand = false
  let incomplete = false
  for (const [i, text] of file.text.split(/\r?\n/).entries()) {
    if (line && i + 1 !== line) continue
    if (!text.trim() || (parsed && i + 1 !== parsed.line)) continue
    if (!parsed && key && !mentions(text, key)) {
      if (!leaf || !mentions(text, leaf)) continue
      shorthand = true
    }
    if (text.length > 512 || anchors.length === 4) { incomplete = true; continue }
    anchors.push(locate(root, path, text, i + 1))
    if (!key || line || parsed) break
  }
  const status = incomplete ? 'partial' : anchors.length ? 'located' : 'no-match'
  // The same line in a broken configuration is now a text hit, not a
  // verified value. Preserve line-move tolerance while binding that distinction.
  const focus = kind === 'source' && key ? [key, parsed ? 'config' : 'term', parsed?.value] : key
  const fingerprint = status === 'located' ? hash(identity, kind, path, focus, line, anchors.map(item => item.text)) : undefined
  const prior = input.previous?.[kind]
  return {
    status, path, anchors, blob, eventRevision, fingerprint,
    ...(kind === 'source' && anchors.length && { match: parsed ? 'config' : key ? 'term' : line ? 'line' : 'excerpt' }),
    ...(shorthand && { match: 'short-name' }),
    ...(prior && { previous: !fingerprint ? 'unavailable' : prior === fingerprint ? 'same' : 'changed' }),
  }
}

// Require a literal scoped by BOTH repository path and key on one line. An
// example in a tutorial or a similarly named setting in another file is not
// enough to diagnose a conflict. Preserve the original lines for manual review.
function documented(anchor: Anchor, path: string, key: string) {
  const unquote = (value: string) => value.replace(/^\x60([^\x60]+)\x60$/, '$1')
  const text = unquote(anchor.text.trim().replace(/^[-*]\s+/, ''))
  const prefix = [path + ':', '`' + path + '`:'].find(part => text.startsWith(part))
  if (!prefix) return
  const [name, value, extra] = unquote(text.slice(prefix.length).trim()).split(/[=:]/).map(piece => unquote(piece.trim()))
  if (name !== key || !value || extra !== undefined) return
  if (value === 'true' || value === 'false') return value === 'true'
  return decimal(value)
}

const family = (id: string) => id.startsWith('arXiv:') ? id.replace(/v\d+$/, '') : id

function difference(a: string, b: string) {
  if (a === b) return
  if (family(a) !== family(b)) return 'different-id'
  return family(a) === a || family(b) === b ? 'version-unconfirmed' : 'version-conflict'
}

function literature(root: string, file: TraceFile | undefined, expected?: string) {
  if (!file) return { status: 'not-read', expected }
  // A mention is a lead only, never evidence that the work was implemented.
  const references = new Map<string, Anchor>()
  const editions = new Set<string>()
  let incomplete = false
  for (const [i, line] of file.text.split(/\r?\n/).entries()) {
    // Consume whole URLs, including query strings, so only the resolver path
    // supplies an identifier. Keep the original line untouched for citations.
    const candidates = line.matchAll(/(?<!\w)(\*{1,3}|_{1,3}|~~)?((?:https?:\/\/|10\.\d{4,9}(?:\.\d+)*\/|arxiv\s*:\s*)[^\s<>"'\x60\[\]，。；、！？：“”‘’（）【】]+)/giu)
    for (const [, emphasis, raw] of candidates) {
      let token = raw!.replace(/[.,;]+$/u, '')
      if (emphasis && token.endsWith(emphasis)) token = token.slice(0, -emphasis.length)
      const id = paperId(token.replace(/\)$/, s => token.includes('(') ? s : ''))
      if (!id || (expected && family(id) !== family(expected)) || references.has(id)) continue
      // Two distinct identifiers in this family suffice to rule out a
      // unique edition, even if one of their lines is too long to cite.
      if (expected && editions.size < 2) editions.add(id)
      if (line.length > 512 || references.size >= 4) { incomplete = true; continue }
      references.set(id, locate(root, file.path, line, i + 1))
    }
  }
  const candidates = [...references].map(([id, anchor]) => ({ id, anchor }))
  if (!expected) return { status: 'unverified', candidates, incomplete }
  if (editions.size > 1) return { status: 'version-unconfirmed', expected, candidates, incomplete }
  const observed = references.keys().next().value
  if (!observed) return { status: incomplete ? 'partial' : 'no-match', expected }
  const status = difference(expected, observed) ?? 'mentioned'
  return { status, expected, observed, anchor: references.get(observed), incomplete }
}

export function inspectLines(root: string, identity: string, input: TraceInput,
  file?: TraceFile, doc?: TraceFile, project?: string) {
  const parameter = input.parameter
  const parsed = file && parameter ? setting(file, parameter) : undefined
  const source = excerpts(root, identity, file, input, 'source', parsed)
  const readme = excerpts(root, identity, doc, input, 'readme')
  const literal = parameter && file && readme?.status === 'located' && !readme.match && readme.anchors.length === 1
    ? documented(readme.anchors[0]!, file.path, parameter) : undefined
  const comparison = parameter && parsed && source?.status === 'located' && literal !== undefined &&
    typeof literal === typeof parsed.value
    ? { status: literal === parsed.value ? 'same-literal' : 'different-literals', parameter, source: parsed.value, readme: literal }
    : { status: 'unresolved' }
  const expected = input.paper ? paperId(input.paper) : project
  const association = project && expected ? difference(project, expected) : undefined
  return { source, readme, comparison, paper: { ...literature(root, doc, expected), project, association } }
}
