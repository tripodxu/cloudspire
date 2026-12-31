import { currentResearchRequest, stripResearchGuidance } from './researchRequest.js'

// Only a direct empirical request can contradict a design-only plan. A file
// name, retrieved text, model-selected purpose or public index cannot do so.
// This is a scope check, never permission to read, run or publish anything.
export function requestsAnalysis(prompt: string | undefined): boolean {
  if (!prompt || !currentResearchRequest(prompt)) return false
  const task = stripResearchGuidance(prompt).content
  if (task.length > 4096) return false
  const text = task.normalize('NFKC').trim()
  // A later instruction can veto execution. File lists, excerpts and
  // background paragraphs must never supply a missing positive request.
  const wait = /[审審]批|[确確][认認]|等我|同意|稍[后後]|[暂暫]停|停止|[仅僅只](?:列|看|[给給]|[讨討][论論])|\b(?:approval|confirm\w*|wait|later|go-ahead|pause|stop|hold off|defer)\b/iu
  const limited = /(?:别|別|不(?:要|用|准|必)?|禁止|勿|[无無]需)[^，。；\n]{0,24}(?:算|跑|[动動]手|[运運]行|[执執]行|分析|[检檢][验驗]|[验驗][证證]|[处處]理|[实實][验驗])|[仅僅只](?:要|需|做|提供|需要)(?:(?:[资資]料)?[盘盤][点點]|方法|[设設][计計]|方案|思路|[计計][划劃]|假[设設])/u
  const denied = /\b(?:do not|don['’]t|must not|never|without|no) (?:actually |any |actual )?(?:perform\w*|comput\w*|calculat\w*|analy[sz]\w*|execut\w*|run\w*|use (?:any )?tools?)\b/iu
  const onlyAdvice = /\b(?:only|just) (?:(?:want|need|give me) )?(?:a |the )?(?:propos\w*|describe|explain|outline|plan|design|methods?|inventory)\b/iu
  if (wait.test(text) || limited.test(text) || denied.test(text) || onlyAdvice.test(text)) return false

  const opening = text.split(/\n[ \t]*\n/u, 1)[0]!
    .replace(/["“「『][^"”」』\n]*["”」』]/gu, ' ')
    .replace(/\b(?:(?:without (?:using |accessing )?|(?:do not|don['’]t) (?:use|access) )(?:the )?(?:network|internet|web)|no (?:external|internet|network|web) access)\b/giu, ' ')
    .replace(/可(?:[检檢][验驗]|[验驗][证證]|[证證][伪偽])的?/gu, '')
  // "First inventory the data" can be the entire task. Treat it as a
  // prelude only when the user goes on to request a distinct next step.
  if (/先(?:列|[盘盤][点點])/u.test(opening) && !/[，,。;；\n]\s*(?:再|然[后後]|接[着著])/u.test(opening)) return false
  const proposal = /方案|思路|(?:核|估|[测測]|推|[计計])算(?:的)?方法|[设設][计計]|[计計][划劃]|代[码碼]|[脚腳]本|示例|教程|翻[译譯]|概述|[总總][结結]|[给給]我.{0,24}假[设設]/u
  const advice = /\b(?:propos\w*|design|plan|protocol|example|code|script|summari[sz]e|translate|inventory|without|not|never|don['’]t|no)\b/iu
  if (proposal.test(opening) || advice.test(opening)) return false

  // A later question about interpretation cannot erase a preceding
  // calculation request. Keep stop conditions above scoped to the full turn.
  const inquiry = /如何|怎[样樣么麼]|能否|可否|[解說说][释釋明]|\b(?:how|what|explain|would|should)\b/iu
  const clauses = opening.split(/[，,。;；\n]/u)
  const question = clauses.findIndex(part => inquiry.test(part))
  const command = clauses.slice(0, question < 0 ? clauses.length : question)
    .filter(part => !/文[献獻]|[论論]文|\b(?:literature|papers?)\b/iu.test(part)).join(' ')

  const data = /[数數][据據]|[观觀][测測]|[资資]料|[记記][录錄]|[样樣]本|[这這]份表|\b(?:data(?:sets?)?|observations?|measurements?|records?|samples?|table|csv|tsv)\b/iu
  if (!data.test(command)) return false
  return /[计計实實复復重验驗核估测測推]算|算(?:出|一下)|求出|(?:^|[请請]|重新|帮我|幫我)分析|[执執]行|[复復]核|[检檢][验驗]|[验驗][证證]|[开開]展(?:[实實][证證]|科[研學学])?(?:研究|探索|分析)|(?:根[据據]|基[于於]|利用|用).{0,64}(?:分析|研究)/u.test(command) ||
    /\b(?:calculate|compute|recompute|recalculate|analy[sz]e|verify|recheck|quantify|run|test|evaluate)\b/iu.test(command)
}

export const analysisGoal = 'Keep purpose=analysis for requested empirical work even if data are missing. ' +
  'Start with the smallest permitted test that distinguishes the explanations. If blocked, identify the checks made, missing input and what would let you resume. A design alone does not complete a test.'
