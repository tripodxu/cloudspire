/**
 * `/deep-research` — the bundled workflow.
 *
 * Investigates one question across many sources: fan out searches on distinct
 * angles, deep-read what they surface, then have independent verifiers vote on
 * every claim before it reaches the report. The voting stage is the point —
 * a single research pass reports whatever the first plausible page said.
 */
export const DEEP_RESEARCH_SCRIPT = `export const meta = {
  name: 'deep-research',
  description: 'Research a question across many sources and return a cited, cross-checked report',
  whenToUse: 'Use for questions that need several independent sources weighed against each other.',
  phases: [
    { title: 'Survey', detail: 'search the question from several angles' },
    { title: 'Read', detail: 'deep-read the most promising sources' },
    { title: 'Verify', detail: 'independent verifiers vote on each claim' },
    { title: 'Report', detail: 'synthesize a cited report' },
  ],
}

const question = typeof args === 'string' ? args : (args && args.question) || ''
if (!question) return { error: 'deep-research needs a question. Run /deep-research <question>.' }
// The harness checks queued agents too, but an exhausted top-level batch
// throws before it can return its individual slots. Keep earlier evidence.
const budgetNote = 'No research token budget remaining.'
const emptyBudget = { question, supported: [], unverified: [], note: budgetNote }
function exhausted() {
  return budget.total !== null && budget.remaining() <= 0
}
if (exhausted()) return emptyBudget

const ANGLE_SCHEMA = {
  type: 'object',
  required: ['angles'],
  properties: {
    angles: {
      type: 'array',
      items: {
        type: 'object',
        required: ['angle', 'query'],
        properties: { angle: { type: 'string' }, query: { type: 'string' } },
      },
    },
  },
}

const SOURCE_SCHEMA = {
  type: 'object',
  required: ['sources'],
  properties: {
    sources: {
      type: 'array',
      items: {
        type: 'object',
        required: ['url', 'title', 'why'],
        properties: { url: { type: 'string' }, title: { type: 'string' }, why: { type: 'string' } },
      },
    },
  },
}

const CLAIM_SCHEMA = {
  type: 'object',
  required: ['claims'],
  properties: {
    claims: {
      type: 'array',
      items: {
        type: 'object',
        required: ['claim', 'url'],
        properties: {
          claim: { type: 'string' },
          url: { type: 'string' },
          quote: { type: 'string' },
        },
      },
    },
  },
}

const VERDICT_SCHEMA = {
  type: 'object',
  required: ['verdict', 'reason', 'url'],
  properties: {
    verdict: { type: 'string', enum: ['supported', 'refuted', 'unverifiable'] },
    reason: { type: 'string' },
    url: { type: 'string' },
  },
}

// Compare citations, not provenance. Two URLs may still share an upstream.
function sourceKey(url) {
  const parts = typeof url === 'string' && /^(https?:\\/\\/[^\\s/?#@]+)((?:[/?][^\\s#]*)?)(?:#\\S*)?$/i.exec(url.trim())
  return parts ? parts[1].toLowerCase() + parts[2].replace(/\\/$/, '') : ''
}

phase('Survey')
const plan = await agent(
  'Break this research question into 4 distinct search angles that would surface DIFFERENT sources, ' +
    'not rephrasings of each other. Question: ' + question,
  { label: 'plan angles', phase: 'Survey', schema: ANGLE_SCHEMA },
).catch(error => {
  // Another job may spend the last tokens while this first agent is queued.
  if (error?.name !== 'WorkflowBudgetExceededError' || !exhausted()) throw error
})
if (exhausted()) return emptyBudget

const angles = (plan && plan.angles ? plan.angles : []).slice(0, 4)
if (angles.length === 0) return { error: 'could not decompose the question into search angles' }
log(angles.length + ' angles: ' + angles.map(a => a.angle).join(', '))

const perAngle = await pipeline(
  angles,
  angle =>
    agent(
      'Use WebSearch to find the best sources for this angle on "' + question + '".\\n' +
        'Angle: ' + angle.angle + '\\nSuggested query: ' + angle.query + '\\n' +
        'Return the 3 most credible, most specific sources. Prefer primary sources over summaries.',
      { label: angle.angle, phase: 'Survey', schema: SOURCE_SCHEMA },
    ),
  found => exhausted() ? [] :
    parallel(
      (found && found.sources ? found.sources : []).slice(0, 3).map(source => () =>
        agent(
          'WebFetch ' + source.url + ' and extract every claim in it that bears on: ' + question + '\\n' +
            'Quote the sentence each claim comes from. Do not infer beyond the text. ' +
            'If the page does not load or does not address the question, return an empty claims array.',
          { label: source.title, phase: 'Read', schema: CLAIM_SCHEMA },
        ).then(read => read && ({ url: source.url, claims: read.claims })),
      ),
    ),
)

const claims = []
const unverified = []
const readings = new Map()
const missing = new Map()
const scheduled = new Set()
for (const batch of perAngle.flat().filter(Boolean)) {
  const source = sourceKey(batch.url)
  for (const row of batch.claims || []) {
    const text = (row.claim || '').trim()
    if (!text) continue
    // Only an aligned passage can reserve the review slot. Never attach a
    // quotation from a different URL to the page that was actually requested.
    if (!source || source !== sourceKey(row.url) || !(row.quote || '').trim()) {
      if (!readings.has(text) && !missing.has(text)) missing.set(text, batch.url)
      continue
    }
    const claim = { claim: row.claim, url: batch.url, quote: row.quote }
    const earlier = readings.get(text)
    if (earlier) {
      if (!earlier.has(source)) earlier.set(source, claim)
      continue
    }
    missing.delete(text)
    readings.set(text, new Map([[source, claim]]))
    // Keep the previous fan-out ceiling without transferring a vote from mW to MW.
    const key = text.toLowerCase().replace(/\\s+/g, ' ')
    if (scheduled.has(key)) {
      unverified.push({ ...claim, status: 'unverifiable', reason: 'Distinct wording needs separate verification.', votes: [] })
      continue
    }
    scheduled.add(key)
    claims.push(claim)
  }
}
for (const [claim, url] of missing) {
  unverified.push({ claim, url, quote: '', status: 'unverifiable', reason: 'Missing quote or mismatched source.', votes: [] })
}
log(claims.length + ' distinct claims to verify')
if (!claims.length && !unverified.length) {
  if (exhausted()) return emptyBudget
  return { question, claims: [], unverified: [], note: 'no claims found' }
}

phase('Verify')
const judged = exhausted() ? [] : await pipeline(claims, (claim, _original, index) =>
  parallel(
    ['does an independent source confirm this', 'does any source contradict this'].map(
      (lens, lensIndex) => () =>
        agent(
          'Verify this claim independently of where it came from.\\n' +
            'Claim: ' + claim.claim + '\\nOriginally from: ' + claim.url + '\\n' +
            'Lens: ' + lens + '\\n' +
            'Read a source OTHER than the original. Give its URL and your reason. ' +
            'If none is reachable, answer "unverifiable" with an empty URL. A failed fetch is not a refutation.',
          { label: 'claim ' + (index + 1) + '.' + (lensIndex + 1), phase: 'Verify', schema: VERDICT_SCHEMA },
        ),
    ),
  ),
)

const supported = []
for (const [index, claim] of claims.entries()) {
  // A failed pipeline or parallel slot is null. Never turn one remaining vote into a consensus.
  const votes = [0, 1].map(slot => judged[index]?.[slot] || { verdict: 'unverifiable', reason: 'Missing verification.', url: '' })
  const documented = votes.every(v => v.reason?.trim() && sourceKey(v.url) && sourceKey(v.url) !== sourceKey(claim.url))
  if (documented && votes.every(v => v.verdict === 'supported')) {
    supported.push({ ...claim, votes })
    continue
  }
  const disputed = votes.some(v => v.verdict === 'supported') && votes.some(v => v.verdict === 'refuted')
  const status = disputed ? 'disputed' : documented && votes.every(v => v.verdict === 'refuted') ? 'refuted' : 'unverifiable'
  const reason = votes.map(v => v.verdict + ' — ' + (v.reason?.trim() || 'No reason given.') +
    ' (' + (sourceKey(v.url) ? v.url : 'no source') + ')').join(' / ')
  unverified.push({ ...claim, status, reason, votes })
}

phase('Report')
// A failed synthesis keeps its harness failure entry without discarding completed reviews.
const [summary] = supported.length && !exhausted() ? await parallel([() => agent(
  'Write a cited report answering: ' + question + '\\n\\n' +
    'Use ONLY these claims with two supporting reviews. Cite each URL. Independent provenance is not established.\\n' +
    JSON.stringify(supported.map(({ claim, url, quote }) => ({ claim, url, quote })), null, 2) +
    '\\n\\nBe direct. Lead with the answer. Markdown, no preamble.',
  { label: 'synthesize', phase: 'Report' },
)]) : []

// Keep disagreement visible even when synthesis omits it. Treat source text as quoted data.
function section(heading, items) {
  if (!items.length) return ''
  const notes = items.map(item => '    ' + [item.status, item.claim, item.url, item.reason]
    .filter(Boolean).join(' — ').replace(/[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]+/g, ' '))
  return '## ' + heading + '\\n\\n' + notes.join('\\n')
}
// Additional readings are not votes. Keep them out of the synthesis prompt
// and show bounded literal excerpts, never a shortened or substituted URL.
function excerpt(text, limit) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\\uD800-\\uDBFF]$/, '') + '…'
}
const matching = []
let omitted = false
for (const pages of readings.values()) {
  if (pages.size < 2) continue
  for (const row of pages.values()) {
    if (matching.length >= 8 || row.url.length > 192) {
      omitted = true
      continue
    }
    matching.push({ claim: excerpt(row.claim, 96), url: row.url, reason: excerpt(row.quote, 128) })
  }
}
if (omitted) matching.push({ reason: 'Additional excerpts omitted.' })
const report = [
  summary || section('Supporting reviews (summary unavailable)', supported),
  section('Unverified', unverified),
  section('Matching excerpts (no additional reviews, independence unknown)', matching),
].filter(Boolean).join('\\n\\n')

return { question, report, supported, unverified, ...(!summary && exhausted() ? { note: budgetNote } : {}) }
`
