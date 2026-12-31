import { claimedInstants } from './paperScope.js'
import { rowReferenceIssues, sampleRows, type SeriesSamples } from './rowReferences.js'
import type { StudySources } from './sources.js'

type Link = { id: string, via: string, metric?: string, value?: number, utc?: string, row?: number }

// Detect explicit conclusions only. A question, proposed mechanism or a
// limitation on inference must not be treated as asserting the mechanism.
const qualified = /\b(?:not|cannot|could|may|might|would|if|whether|uncertain|unknown|hypothes(?:is|ized)|insufficient|no evidence|unable to|too little to|untested|refuted|unsupported)\b|n['’]t\b|尚未|无法|不能|不足以|未能|不排除|不代表|并非|没有证据|无证据|可能|假设|是否|待检验|不应|不等于|不意味着|不支持|未(?:证实|证明)|反方原文|待验证|证据不足|不成立|[?？]/iu
const exclusion = /\b(?:no|without)\s+(?:(?:obvious|clear|significant|apparent|detectable)\s+)?(?:anomal(?:y|ies)|outliers?)\b|\b(?:ruled? out|excluded?)\s+(?:any |all )?(?:anomal(?:y|ies)|outliers?)\b|\b(?:anomal(?:y|ies)|outliers?) (?:were|are|was|have been) ruled out\b/iu
const exclusionZh = /(?:排除|无|没有|未发现|未见|不存在)(?:了|全部|所有|任何|明显|显著|可疑|的)*(?:异常|离群)|(?:异常|离群)(?:点|值)?(?:已|已经)?被?排除/u
const attribution = /\b(?:cause[sd]|driven by|attribut(?:ed|able) (?:solely )?to|(?:proves?|establishes?|demonstrates?) (?:causality|a causal (?:link|relationship)))\b|导致|造成|归因于|(?:证实|证明|确定|确认)(?:了)?(?:二者的)?因果|因果(?:关系|联系)?(?:已|已经)?被?(?:证实|证明|确认)/iu
const noHits = /\b(?:no|zero|0) (?:threshold )?(?:hits?|exceedances?)\b|\b(?:no \w+|none) (?:crossed|exceeded)\b|未超限|未越限|无超限|(?:零|0)\s*次(?:命中|超限)|(?:均未|没有记录)(?:超过|达到|命中)/iu
const operator: Record<string, string> = { '>': 'gt', '<': 'lt', '>=': 'gte', '≥': 'gte', '<=': 'lte', '≤': 'lte', '=': 'eq', '==': 'eq' }

function testedRule(sentence: string) {
  const rules = [...sentence.matchAll(/(>=|<=|==|[<>=≤≥]|exceeded (?:the )?threshold of)\s*([+−-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+−-]?\d+)?)/giu)]
  if (rules.length !== 1) return
  const [, symbol, value] = rules[0]!
  return { op: operator[symbol!] ?? 'gt', value: Number(value!.replaceAll('−', '-')) }
}

function inference(clause: string) {
  const prose = clause.replace(/[*_]/gu, '')
  if (qualified.test(prose)) return
  if (exclusion.test(prose) || exclusionZh.test(prose)) return 'Descriptive values cannot rule out anomalies. Report only the tested criterion, its coverage and observed hit count, or keep the wider inference inconclusive.'
  if (attribution.test(prose)) return 'These measurements or scores cannot establish causality. Report the association and identify the alternative mechanism and discriminating test.'
}

// Require an explicit implication between adjacent clauses. An interval
// containing zero can still exclude a prespecified meaningful effect. Do not
// reject that narrower conclusion, an equivalence test or a quoted argument.
const nonDetection = /(?:区间(?:跨(?:过)?|包含|覆盖)(?:了)?(?:零|0)|(?:差异|效应|结果|系数|趋势)(?:在统计上)?不显著|\b(?:interval|ci) (?:crosses|includes|contains) (?:zero|0)|\b(?:was |is )?(?:not (?:statistically )?significant|non-?significant))\s*$/iu
const absence = /^(?:(?:所以|因此|故|则|就)(?:可(?:以)?|足以|说明|证明)?(?:(?:否定|证伪|排除)(?:了)?(?:这个|该|此)?(?:机制|效应|假说)|(?:这个|该|此)?(?:机制|效应|假说)(?:已经|已)?(?:被证伪|不成立|不存在))|(?:so|thus|therefore|hence) (?:there is no effect|(?:we |this )(?:ruled? out|disproves?) the (?:effect|mechanism)|the (?:mechanism|effect) (?:does not exist|(?:is|was) (?:disproved|ruled out))))\s*$/iu

// Keep punctuation and neighbouring measurements. Quoted words are not a
// new assertion, and the caller handles code blocks and inline code.
export function unsupportedInferences(text: string, descriptive = true) {
  const prose = text.replace(/[“"«「『‘][^“”"«»「」『』‘’\n]+[”"»」』’]/gu, quote => ' '.repeat(quote.length))
  const spans: { start: number, end: number }[] = []
  let start = 0
  let nullPremise = false
  for (const end of prose.matchAll(/[。；;！？!?\n\r，,|]|\.(?!\d)|\bbut\b|但是?|$/giu)) {
    const clause = prose.slice(start, end.index)
    const words = clause.replace(/[*_]/gu, '').trim()
    const overreach = nullPremise && absence.test(words)
    nullPremise = /[,，]/u.test(end[0]) && nonDetection.test(words)
    if (!/[?？]/u.test(end[0]) && (overreach || descriptive && inference(clause))) {
      const prefix = /^[ \t]*(?:(?:#{1,6}|[-+*]|\d+[.)])\s+)?/u.exec(clause)![0].length
      spans.push({ start: start + prefix, end: start + clause.trimEnd().length })
    }
    start = end.index + end[0].length
  }
  return spans
}

export function descriptiveLinks(links: readonly Pick<Link, 'metric' | 'via'>[]) {
  return links.some(link => link.metric) && links.every(link => link.metric || link.via === 'excerpt')
}

// Numbers are the audited links, never text copied from a study response.
// Threshold parameters come from the replayed inputs, not the metric namespace.
export function analysisScopeIssue(claim: string, links: readonly Link[], samples: SeriesSamples, sources: StudySources) {
  const points = links.filter(link => link.utc && samples.get(link.id)?.series?.stamp === 'instant')
  if (points.length) {
    for (const { instant, value } of claimedInstants(claim)) {
      const matches = points.filter(point => point.value === value)
      if (matches.length && !matches.some(point => Date.parse(point.utc!) === instant)) {
        return 'Match each observed reading to the linked row and UTC instant. Recheck the offset or locate the correct reading before drawing a conclusion.'
      }
    }
  }
  if ((points.length || links.some(link => link.metric === 'combined.value')) &&
      rowReferenceIssues(claim, sampleRows(samples, sources, links)).length) {
    return 'Recheck the linked instant and source row. The receipt counts data rows from one. Subtract one for a zero-based data index. Count the header separately for a physical file line.'
  }
  if (unsupportedInferences(claim, false).length) {
    return 'A non-detection alone does not rule out a mechanism. Report the uncertainty and distinguish an inconclusive result from exclusion of a prespecified effect size.'
  }
  // A plain excerpt can cross-check a reading, not promote it to an experiment.
  // Program runs and located papers require their own methods review.
  if (!descriptiveLinks(links)) return
  for (const sentence of claim.split(/(?<=[。！？!?;；\n])|(?<=\.)(?=\s)/u)) {
    for (const clause of sentence.split(/[,，]|\bbut\b|但是?/iu)) {
      const issue = inference(clause)
      if (issue) return issue
      if (!noHits.test(clause) || qualified.test(clause) || !/(?:threshold|阈值|判据)/iu.test(sentence)) continue
      const rule = testedRule(sentence)
      const validOnly = /\bvalid (?:rows|samples|observations|records)\b|有效(?:记录|样本|观测)/iu.test(clause)
      if (!rule || !links.every(link => {
        const criterion = samples.get(link.id)?.series?.threshold
        const source = sources.get(link.id)
        if (!criterion || criterion.op !== rule.op || criterion.value !== rule.value ||
            link.metric !== 'threshold.matches' || link.value !== 0 || source?.kind !== 'calculation') return false
        const { rows, valid, missingSteps } = JSON.parse(source.text)
        return validOnly || (rows === valid && missingSteps === 0)
      })) return 'For zero exceedances, cite threshold.matches on both records and state the exact tested operator and limit. Restrict incomplete series to valid observations or keep the result inconclusive.'
    }
  }
}
