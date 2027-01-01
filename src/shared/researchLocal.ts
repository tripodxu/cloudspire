// Both source routing and preflight must honor the same local-only instructions.
const refusal = /(?:不(?:要|得|能|可|准|[许許]|允[许許]|需要|用)?|禁止|[严嚴]禁|[请請切]勿|勿|[别別])/.source
const service = /(?:外部|外[网網]|[远遠]程|[线線]上|在[线線]|[云雲]端|第三方)/.source
const transfer = /(?:上[传傳]|外[发發传傳]|向外[传傳]|[传傳]出)/.source
const material = /(?:(?:把|[将將])?\s*(?:(?:[这這]些?|本|全部|所有|原始|研究|私有|我的)\s*){0,2}(?:[档檔]案|文件|[数數][据據]|[资資]料|[记記][录錄]|[论論]文|[内內]容|[报報]告|[结結]果|附件|消息|[问問][题題]))/.source
const localDirectives = [
  // A private network is still outside the scope of public discovery or a
  // model call. A station on that network alone is not an access instruction.
  /(?<!不|非|不是)(?:[只仅僅](?:限[于於]?|可|能|允[许許])?|[严嚴]格(?:限[于於]?)?|全程)\s*(?:[在从從]|使用|用|[访訪][问問])?\s*[内內][网網]/gu,
  /(?<!不|非|不是)(?:[严嚴]格(?:限[于於]?)?|[只仅僅]限[于於]|全程)\s*在?\s*(?:本[机機地]|[离離][线線])/gu,
  /(?:不(?:要|得|能|可|准|许|允[许許])?|禁止|[严嚴]禁|[请請]勿|勿|[别別])\s*(?:[离離][开開][内內][网網]|出[内內][网網]|(?:[访訪][问問]|[连連]接|使用|上)?公[网網])/gu,
  /[请請]?保持[离離][线線]|[离離][线線](?=\s*(?:完成|[执執]行|研究|比[较較]|[验驗][证證]))/gu,
  /(?:不(?:要|得|能|可|允许|准|许)?|禁止|请勿|勿|[别別])\s*(?:[离離][开開]本[机機地]|出域|[发發]到[云雲]端)|(?:只|仅|僅)限?\s*(?:用|使用|参考|依[据據])?\s*本[机機地](?=\s*(?:[资資]料|[数數][据據]|[观觀][测測]|文件))/gu,
  /\bonly(?=\s+(?:(?:use|read|access|consider|search)\s+)?(?:from\s+)?(?:(?:the|my|our)\s+)?(?:local|on[ -]device|provided|supplied|attached|existing)\b)/giu,
  /(?:只|仅|僅)(?:在|从|從|限|用|看|查[看找询詢]?|搜索|检索|檢索|使用|扫描|掃描){0,3}(?:这[个個]|這個|该|該|指定的?|当前|當前|本)?(?:目录|目錄|文件夹|資料夾|文件夾|文件中|資料中|本项目|本專案)/gu,
  /\b(?:only (?:use |search |look in |read |scan )?|(?:use|search|read|scan) only )(?:the |my |this |these )?(?:local |specified |provided )?(?:folder|directory|project|files?)\b/giu,
  // Keep the reading verb available to scope the request after the local
  // restriction has been recognized, even without a new path or attachment.
  /[只仅僅](?:限|可|能|允[许許])?(?=\s*(?:使用|用|[从從]|查[看找]?|看|[阅閱]?[读讀]取?|[访訪][问問]|根[据據]|基[于於]|[检檢]索|搜索)\s*(?:已授[权權]的?)?本[机機地])/gu,
  /本[机機地](?=\s*(?:文[献獻]|[论論]文|[检檢]索|搜[索尋]|查找|追溯))|本[机機地]\s*只[读讀]/gu,
  /[只仅僅](?:允[许許]|可|能)\s*(?:[在从從]\s*)?本[机機地]|(?:^|[\s，。；;：:,])限本[机機地]/gu,
  /(?:[只仅僅]需要?在?|[纯純]|在)本[机機地](?=\s*(?:分析|[读讀]取|[计計]算|研究|核[对對实實查算]|[复復複][核查算]))|全程[离離][线線]/gu,
  // "Offline evaluation" can describe the method. Match a request to check
  // something offline without treating every mention of 离线 as a directive.
  /[离離][线線](?=\s*(?:[检檢]索|搜[索尋]|查找|追溯|文[献獻]|核[对對实實查算]|[复復複][核查算]))|(?<=[检檢]索|查找|搜索)[离離][线線]/gu,
  /(?<![\w./\\-])(?:offline|local)(?=\s+(?:papers?|pdfs?|articles?|sources?|documents?|(?:literature\s+)?search)\b)|(?<=\bsearch\s)offline(?![\w/\\-])/giu,
  /(?<=\bsearch\s+(?:(?:the|my|our)\s+)?)local(?=\s+library\b)/giu,
  /(?:请|請)?(?:勿|禁止|不(?:许|准|得|可|要|允许|需要|用)?)\s*(?:对外|對外|向外|外)(?:[传傳][输輸]?|[发發]送?|分享)|(?:请|請)?[离離][线線](?=\s*(?:分析|处理|處理|[统統][计計]|[计計]算|[检檢]查|[读讀]取))/gu,
  /\b(?:analy[sz]e|process|check|summari[sz]e)\s+offline\b|\bkeep\s+(?:it|this|everything|(?:(?:the|my|our|all|these|this)\s+){0,2}(?:raw\s+)?(?:data(?:sets?)?|files?|documents?|records?|materials?|inputs?))\s+(?:local(?:ly)?|offline|on[ -]device|on (?:this|my|our|the) (?:machine|device|computer))\b/giu,
  /(?:请|請)?(?:帮我|幫我)?(?:仅|僅|只)(?:限|在)?(?:本[机機地]|离线|離線)(?:处理|處理)?|(?:^|[\s，。；;：:,])(?:请|請)?(?:帮我|幫我)?在?本[机機地](?:处理|處理|试算|試算|计算|計算)|不出域|ローカルのみ|로컬에서만/gu,
  // A restriction can name the destination, the action or the data to withhold.
  // Leave separate instructions such as “do not read” for the local router.
  new RegExp(String.raw`${refusal}\s*(?:[上联聯连連][网網]|[调調]用(?:大|外部)?模型|(?:[调調]用|使用|用|接入|[访訪][问問])\s*${service}\s*(?:大?模型|服[务務]|接口|AI|API|LLM))`, 'giu'),
  new RegExp(String.raw`${refusal}(?:${material})?\s*(?:${transfer}|出(?:本[机機]|域|本地(?![区區]|[范範][围圍]))|[发發传傳](?:送|[输輸])?(?:[给給到至]|往)\s*${service})`, 'giu'),
  new RegExp(String.raw`${refusal}\s*(?:把|[将將])?[^，。；,;\n]{0,24}?[发發传傳提交](?:送|交)?[给給到至]\s*(?:${service}\s*)?(?:大?模型|AI|API|LLM)`, 'giu'),
  /[离離][线線](?:模式下?)?(?=\s*(?:查[看询詢]?|[检檢][视視]|[浏瀏][览覽]|[阅閱][读讀]|[总總][结結]|[对對]比|[，。；：,:;]|https?:\/\/|github\b|$))/giu,
  /[只仅僅]限?\s*(?:(?:使用|用|看|查[看询詢]?|[从從在]|[读讀]取?)\s*)?(?:本[机機地]|[离離][线線])?(?:已有|[现現]有|已)?(?:[缓緩]存|快取)/gu,
  new RegExp(String.raw`${refusal}\s*(?:[访訪][问問]|[连連]接|使用)\s*(?:外[网網]|[网網][络路絡]|互[联聯][网網]|GitHub)`, 'giu'),
  /(?:不(?:要|得|用|允许|需要|能|准)?|禁止|严禁|嚴禁|请勿|請勿|勿|[别別])\s*(?:对外[发發]送|對外發送|外[发發传傳]|(?:上[传傳]|[发發]送)到?(?:外部|云端|雲端))/gu,
  /(?:[请請]保密|(?:[数數][据據]|[资資]料|文件|[内內]容|附件)(?:必[须須]|需要?|[请請])?保密)(?=\s*(?:[，。；;：:,！!]|$))/gu,
  /\bkeep\s+(?:this|it|everything|(?:these|the|my|our) (?:files?|data|records?))\s+(?:private|confidential)\b/giu,
  /\bno\s+(?:data|files?|records?)\s+(?:(?:may|can|should|must)\s+)?leaves?\s+(?:this|my|our|the)\s+(?:machine|device|computer|network)\b/giu,
  /\b(?:do not|don['’]t|never)\s+(?:send|transmit|forward|post)\b[^.,;\n]{0,48}\b(?:externally|outside|online|off[ -]site|to (?:the )?cloud|to (?:a |the )?(?:(?:remote|external|online|cloud) )?(?:provider|model|llm|api))\b/giu,
  /\b(?:no|without)\s+(?:(?:external|remote|online|cloud)\s+)?(?:uploads?|(?:llm|model|api)(?:\s+(?:calls?|requests?)\b|(?=\s*(?:[;,:.!?，。；：！？]|$))))\b/giu,
  /\b(?:no|without)\s+(?:external|remote|online|cloud)\s+(?:calls?|requests?|services?)\b/giu,
  // Do not interpret names like team/offline or lab/cache-only as directives.
  /(?<![\w./\\-])(?<!\b(?:not|never|isn['’]t|aren['’]t)\s+)(?:(?:strictly|exclusively)(?:\s+|-)(?:local(?:ly)?|on[ -]device|offline)|intranet[ -]only)(?![\w/\\-])/giu,
  /(?<![\w./\\-])(?:local[ -]read[ -]?only|read[ -]?only[ -]local)(?![\w/\\-])/giu,
  /\b(?:only (?:work|run|process|analy[sz]e) locally|locally only)\b/giu,
  /(?<![\w./\\-])(?:local|on[ -]device)\s+(?:files?|data(?:sets?)?|observations?|records?|sources?)\s+only\b/giu,
  /(?<![\w./\\-])(?:local|offline|cached?)[ -]only(?![\w/\\-])/giu,
  /(?<![\w./\\-])offline(?=\s*(?:[.,;:!?，。；：]|https?:\/\/|github\b|$)|\s+(?:mode|view|read|review|browse|inspect|compare)\b)/giu,
  /(?<![\w./\\-])(?:(?:only\s+(?:(?:use|read|search)\s+)?|(?:use|read|from)\s+only\s+)(?:the\s+)?(?:local\s+)?cached?|cached\s+[\w-]+\s+only)\b/giu,
  /\b(?:no|without)\s+(?:network|internet)(?:\s+(?:access|requests?|calls?))?\b/giu,
  /\b(?:do not|don['’]t|never)\s+(?:upload|share|go online|(?:connect to|access|use)\s+(?:the\s+)?(?:network|internet|github)|(?:send|call|use)\b[^.,\n]{0,48}\b(?:model|llm|api))\b/giu,
]

export function withoutLocalDirectives(value: string) {
  return localDirectives.reduce((text, rule) => text.replace(rule, ' '), value)
}
