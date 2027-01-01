import { withoutLocalDirectives } from '../../../src/shared/researchLocal'

// The research router also accepts paths and starts local studies. This chat
// already has a fixed source set. Only its reviewed question goes to the model.
// Strip recognized notation only for validation, never from the actual draft.
const notation = /(?<![\w./\\])(?:\d{1,8}\/\d{1,8}|(?:\d{1,8}(?:\.\d{1,8})?)?(?:mm|cm|km|m|kg|°[CF]|K|W|MJ|J|g|hPa|毫米|米|千米)\/(?:s|min|h|hr|d|day|yr|year|decade|kg|m[23](?:\/s)?|秒|分[钟鐘]|小[时時]|天|年)|10\.\d{4,9}\/[a-z0-9][\w.-]{0,159})(?![\w/\\])/giu
const privateInput = /[\\@\p{Cf}]|\b(?:file|https?|[a-z](?=:\S)):|[.](?:pdf|bib|docx?|md|xlsx?|csv|tsv|nc4?|grib2?|tiff?|py|parquet|txt|zip|json|env)\b|保密|涉密|不公[开開]|\b(?:private data|confidential|passwd|password|token|api[_ -]?key|secret|bearer)\b/iu

export function isSelectionQuestion(text: string) {
  const value = text.normalize('NFKC').trim()
  if (!value || withoutLocalDirectives(value) !== value) return false
  const body = value.replace(/^\/paper-library(?=\s|$)/u, '')
  return !privateInput.test(body) && !body.replace(notation, ' ').includes('/')
}
