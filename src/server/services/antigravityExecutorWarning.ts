export type AntigravityExecutorWarning = {
  message: string
  retryable: boolean
  errorStatus: number | null
  errorType: string
}

const EXECUTOR_WARNING_LINE_RE = /^\n?⚠[ \t]+([^\r\n]+)\n?$/

/**
 * Recognizes standalone upstream executor error chunks injected by `agy acp`
 * (e.g. `\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n`) while
 * leaving ordinary assistant prose containing `⚠` untouched.
 */
export function parseAntigravityExecutorWarning(text: string): AntigravityExecutorWarning | null {
  const match = EXECUTOR_WARNING_LINE_RE.exec(text)
  if (!match) return null
  const message = match[1]!.trim()
  if (!message) return null
  if (
    /\bNOT_FOUND\s*\(code\s+404\):\s*Requested entity was not found\.?/i.test(message) ||
    /\btransport error\s*\(NotFound,\s*HTTP\s*404\)/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 404, errorType: 'not_found' }
  }
  if (
    /\b(?:Individual|Third-party)\s+quota reached\b/i.test(message) ||
    /\bRESOURCE_EXHAUSTED\s*\(code\s+429\)/i.test(message) ||
    /\bexhausted your (?:quota|capacity)\b/i.test(message)
  ) {
    return { message, retryable: false, errorStatus: 429, errorType: 'rate_limit' }
  }
  if (/\bprepaid balance is insufficient\b|\bprepaid wallet is empty\b/i.test(message)) {
    return { message, retryable: false, errorStatus: 402, errorType: 'billing_error' }
  }
  if (/\bINVALID_ARGUMENT\s*\(code\s+400\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 400, errorType: 'api_error' }
  }
  if (/\bUNAUTHENTICATED\s*\(code\s+401\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 401, errorType: 'authentication_error' }
  }
  if (/\bPERMISSION_DENIED\s*\(code\s+403\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 403, errorType: 'permission_error' }
  }
  if (
    /\bUNAVAILABLE\s*\(code\s+503\)/i.test(message) ||
    /^agent executor error:.*\bService Unavailable\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 503, errorType: 'overloaded_error' }
  }
  if (
    /\bINTERNAL\s*\(code\s+500\)/i.test(message) ||
    /^agent executor error:.*\bInternal Server Error\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 500, errorType: 'api_error' }
  }
  if (
    /\bDEADLINE_EXCEEDED\s*\(code\s+504\)/i.test(message) ||
    /^agent executor error:.*\bGateway Timeout\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 504, errorType: 'timeout_error' }
  }
  if (/^agent executor error:.*\bBad Gateway\b/i.test(message)) {
    return { message, retryable: true, errorStatus: 502, errorType: 'api_error' }
  }
  if (
    /^There was a network issue connecting to the server,\s*please try again\.?$/i.test(message) ||
    /^agent executor error:.*(?:request failed|connection reset|unexpected EOF|TLS handshake timeout|timeout)/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: null, errorType: 'connection_error' }
  }
  return null
}
