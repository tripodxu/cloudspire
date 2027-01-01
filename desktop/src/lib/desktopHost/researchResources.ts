import { isResearchDirectoryPath } from '../../../electron/ipc/researchPaths'
import { hasDatasetName } from './researchDataset'

export type ResourceKind = 'paper' | 'table' | 'dataset' | 'analysis' | 'code' | 'note'
export type ResourceCoverage = {
  directories: number
  scanned: number
  candidates: number
  skipped: number
  truncated: boolean
}
export type LocalResearchResource = {
  kind: ResourceKind
  /** Relative to the submitted directory. Always uses forward slashes. */
  name: string
  size: number
  /** Local selection binding only. Older hosts may omit it. */
  version?: string
  title?: string
  keywords?: string[]
}
export type ResearchResourceListing = { resources: LocalResearchResource[]; coverage: ResourceCoverage }
export type ResearchResourcePreview = { version: string; text: string; truncated: boolean }
export type ResearchResourceSelection = { directory: string; name: string; version: string; table?: true }
export type ResearchResourceScope = 'data' | 'citations'
export const researchPreviewBytes = 32 * 1024
export const researchTableBytes = 12 * 1024

export const resourceLimits = { depth: 4, directories: 80, scanned: 2000, candidates: 256 } as const

// Do not infer that a directory containing failed experiments, old results or
// negative findings is disposable. Only skip known non-source directories.
const generated = /^(?:node_modules|__pycache__|__MACOSX|venv|site-packages|build|build-artifacts|cmake-build-[\w-]+|dist|target|\$recycle\.bin|system volume information)$/i
const alias = /^[^.~]{1,6}~\d{1,6}(?:\.[^.]+)?$/i
const sensitive = /^(?:credentials?|passwords?|private[-_]?key|secrets?|id_rsa|tokens?)(?:[._-]|$)/i

function visible(name: string, windows: boolean) {
  return !!name && name[0] !== '.' && !name.startsWith('~$') && !/[\p{Cc}\p{Cf}]/u.test(name) &&
    (!windows || !alias.test(name))
}

export function isResearchResourceDirectory(value: unknown): value is string {
  if (!isResearchDirectoryPath(value)) return false
  const windows = /^[a-z]:/i.test(value)
  return value.slice(windows ? 3 : 1).replace(/[\\/]$/, '').split(/[\\/]/)
    .every(part => visible(part, windows) && !generated.test(part))
}

export function isResourceRequest(value: unknown): value is string | { directory: string; scope: ResearchResourceScope } {
  return isResearchResourceDirectory(value) || !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === 2 && 'scope' in value && (value.scope === 'data' || value.scope === 'citations') &&
    'directory' in value && isResearchResourceDirectory(value.directory)
}

export function isCitationIndex(name: string) {
  return /(?:^|\/)(?:references|bibliography|papers|index|citations|[参參]考文[献獻]|文[献獻]索引|[书書]目)\.(?:json|md|markdown|txt)$/iu.test(name)
}

export function resourceKind(name: string): ResourceKind | undefined {
  const file = name.split('/').at(-1)!
  if (sensitive.test(file)) return
  if (/\.pdf$/i.test(file)) return 'paper'
  if (/\.[ct]sv$/i.test(file)) return 'table'
  if (hasDatasetName(file)) return 'dataset'
  if (isCitationIndex(file)) return 'note'
  if (/\.(?:ipynb|rmd|qmd)$/i.test(file)) return 'analysis'
  if (/\.(?:py|r|jl|m|ncl|f(?:or|77|90|95)?|c|cpp|sh|ts|js)$/i.test(file) && !/\.(?:min|generated)\.[jt]s$/i.test(file)) return 'code'
  if (/\.(?:md|markdown|txt|rst)$/i.test(file)) {
    return /(?:^|[ _.-])(?:analys[ie]s|reports?|results?|findings?|diagnos[ie]s|negative|failed|failures?)(?:[ _.-]|$)|报告|结果|分析|诊断|阴性|失败/iu.test(file)
      ? 'analysis' : 'note'
  }
}

/** Validate the relative label again in the renderer before rebuilding a
 * path. A response can never introduce another drive, parent or device. */
export function resourcePath(root: string, name: string) {
  if (typeof name !== 'string' || name.length > 1500 || name.includes('\\') || !isResearchResourceDirectory(root)) return
  const parts = name.split('/')
  const windows = /^[a-z]:/i.test(root)
  if (parts.length > resourceLimits.depth + 1 || parts.some(part => !visible(part, windows) || part.length > 255) ||
    parts.slice(0, -1).some(part => generated.test(part))) return
  const path = root.replace(/[\\/]$/, '') + '/' + name
  if (!isResearchDirectoryPath(path)) return
  return windows && root.includes('\\') ? path.replace(/\//g, '\\') : path
}

const sensitivePart = /(?:^|[ ._-])(?:api[ _-]?keys?|credentials?|passwords?|passwd|private[ _-]?keys?|secrets?|tokens?|id_(?:rsa|dsa|ecdsa|ed25519)|密钥|密码|令牌)(?:[ ._-]|$)/i

export function readableResourceName(directory: string, name: string) {
  return !!resourcePath(directory, name) && !name.split('/').some(part => sensitivePart.test(part)) &&
    !directory.split(/[\\/]/).some(part => sensitivePart.test(part))
}

/** Only relative names from a bounded listing. No generic absolute text reader. */
export function isResourceSelection(value: unknown, paper: boolean): value is ResearchResourceSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !Object.hasOwn(value, 'directory') || !Object.hasOwn(value, 'name') || !Object.hasOwn(value, 'version')) return false
  const { directory, name, version, table } = value as Partial<ResearchResourceSelection>
  if (typeof directory !== 'string' || typeof name !== 'string' || typeof version !== 'string' ||
    !/^[0-9a-f]{64}$/.test(version) || !readableResourceName(directory, name)) return false
  const kind = resourceKind(name)
  if (kind === 'table') return !paper && table === true && Object.hasOwn(value, 'table') && Object.keys(value).length === 4
  if (Object.keys(value).length !== 3) return false
  return paper ? kind === 'paper' : (kind === 'analysis' || kind === 'code' || kind === 'note') && !/\.ipynb$/i.test(name)
}

// These are optional, untrusted title/keyword hints. Never forward code,
// assignment lines, paths, credentials or contact details as a title.
export function resourceHint(value: unknown, limit = 120) {
  if (typeof value !== 'string' || value.length > limit || !value.trim() ||
    /[\p{Cc}\p{Cf}<>@=\\\/{};]|(?:\b(?:token|passwd|password|bearer|secret|credential|api[_ -]?key|gh[opusr]_|github_pat_|sk-)|密钥|密码|令牌)|[a-z\d_-]{32,}/iu.test(value)) return
  return value.trim()
}
