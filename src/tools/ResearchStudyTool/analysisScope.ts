import { claimedInstants } from './paperScope.js'
import type { TimelineInput } from './seriesEvidence.js'
import type { StudySources } from './sources.js'

type Link = { id: string, via: string, metric?: string, value?: number, utc?: string }
type Samples = ReadonlyMap<string, { series?: TimelineInput['series'] }>

// Detect explicit conclusions only. A question, proposed mechanism or a
// limitation on inference must not be treated as asserting the mechanism.
const qualified = /\b(?:not|cannot|could|may|might|would|if|whether|uncertain|unknown|hypothes(?:is|ized)|insufficient|no evidence|unable to|too little to)\b|n['’]t\b|尚未|无法|不能|不足以|未能|不排除|不代表|并非|没有证据|无证据|可能|假设|是否|待检验|[?？]/iu
const exclusion = /\b(?:no|without)\s+(?:(?:obvious|clear|significant|apparent|detectable)\s+)?(?:anomal(?:y|ies)|outliers?)\b|\b(?:ruled? out|excluded?)\s+(?:any |all )?(?:anomal(?:y|ies)|outliers?)\b|\b(?:anomal(?:y|ies)|outliers?) (?:were|are|was|have been) ruled out\b/iu
const exclusionZh = /(?:排除|无|没有|未发现|未见|不存在)(?:了|全部|所有|任何|明显|显著|可疑|的)*(?:异常|离群)|(?:异常|离群)(?:点|值)?(?:已|已经)?被?排除/u
const attribution = /\b(?:cause[sd]|driven by|attribut(?:ed|able) (?:solely )?to|(?:proves?|establishes?|demonstrates?) causality)\b|导致|造成|归因于|(?:证实|证明|确定)(?:了)?因果/iu
const noHits = /\b(?:no|zero|0) (?:threshold )?(?:hits?|exceedances?)\b|\b(?:no \w+|none) (?:crossed|exceeded)\b|未超限|未越限|无超限|(?:零|0)\s*次(?:命中|超限)|(?:均未|没有记录)(?:超过|达到|命中)/iu
const operator: Record<string, string> = { '>': 'gt', '<': 'lt', '>=': 'gte', '≥': 'gte', '<=': 'lte', '≤': 'lte', '=': 'eq', '==': 'eq' }

function testedRule(sentence: string) {
  const rules = [...sentence.matchAll(/(>=|<=|==|[<>=≤≥]|exceeded (?:the )?threshold of)\s*([+−-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+−-]?\d+)?)/giu)]
  if (rules.length !== 1) return
  const [, symbol, value] = rules[0]!
  return { op: operator[symbol!] ?? 'gt', value: Number(value!.replaceAll('−', '-')) }
}

// Numbers are the audited links, never text copied from a study response.
// Threshold parameters come from the replayed inputs, not the metric namespace.
export function analysisScopeIssue(claim: string, links: readonly Link[], samples: Samples, sources: StudySources) {
  const points = links.filter(link => link.utc && samples.get(link.id)?.series?.stamp === 'instant')
  if (points.length) {
    for (const { instant, value } of claimedInstants(claim)) {
      const matches = points.filter(point => point.value === value)
      if (matches.length && !matches.some(point => Date.parse(point.utc!) === instant)) {
        return 'Match each observed reading to the linked row and UTC instant. Recheck the offset or locate the correct reading before drawing a conclusion.'
      }
    }
  }
  // A plain excerpt can cross-check a reading, not promote it to an experiment.
  // Program runs and located papers require their own methods review.
  if (!links.some(link => link.metric) || links.some(link => !link.metric && link.via !== 'excerpt')) return
  for (const sentence of claim.split(/(?<=[。！？!?;；\n])|(?<=\.)(?=\s)/u)) {
    for (const clause of sentence.split(/[,，]|\bbut\b|但是?/iu)) {
      if (qualified.test(clause)) continue
      if (exclusion.test(clause) || exclusionZh.test(clause)) return 'Descriptive values cannot rule out anomalies. Report only the tested criterion, its coverage and observed hit count, or keep the wider inference inconclusive.'
      if (attribution.test(clause)) return 'These measurements or scores cannot establish causality. Report the association and identify the alternative mechanism and discriminating test.'
      if (!noHits.test(clause) || !/(?:threshold|阈值|判据)/iu.test(sentence)) continue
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
