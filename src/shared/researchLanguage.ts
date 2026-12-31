export type ResearchLanguage = 'en' | 'zh' | 'zh-TW' | 'jp' | 'kr'

export const researchDirections = {
  zh: ['采用了哪些方法、数据和基线？', '哪些条件会改变结论？', '什么观察能推翻预期？'],
  'zh-TW': ['採用了哪些方法、資料和基準？', '哪些條件會改變結論？', '什麼觀察能推翻預期？'],
  en: ['Which methods, datasets and baselines were used?', 'Under what conditions do the results differ?', 'What observation would refute the prediction?'],
  jp: ['手法、データ、基準は何か？', 'どの条件で結果が異なるか？', '何が予測を覆すか？'],
  kr: ['방법, 데이터와 기준선은 무엇인가요?', '어떤 조건에서 결과가 다른가요?', '어떤 관찰로 예측을 반박할 수 있나요?'],
} as const

export const researchCheckLabels = {
  en: ['Citation', 'Derivation', 'Calculation', 'pass', 'fail', 'missing', 'not applicable'],
  zh: ['引文', '推导', '计算', '通过', '未通过', '缺少依据', '不适用'],
  'zh-TW': ['引文', '推導', '計算', '通過', '未通過', '缺少依據', '不適用'],
  jp: ['引用', '導出', '計算', '合格', '不合格', '根拠不足', '対象外'],
  kr: ['인용', '추론', '계산', '통과', '실패', '근거 부족', '해당 없음'],
} as const

const names: Record<ResearchLanguage, string> = {
  en: 'English', zh: 'Simplified Chinese (简体中文)', 'zh-TW': 'Traditional Chinese (繁體中文)',
  jp: 'Japanese (日本語)', kr: 'Korean (한국어)',
}

// Model input still contains the unmodified request. Avoid letting an embedded
// paper title, code block or local path choose the language of the surrounding prose.
export function researchLanguage(question: string, fallback: ResearchLanguage): ResearchLanguage {
  const prose = question.slice(0, 8192)
    .replace(/```[\s\S]*?```|`[^`\n]+`|“[^”\n]+”|「[^」\n]+」|《[^》\n]+》|"[^"\n]+"/gu, ' ')
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|(?:^|\s)[~/\\])\S+/giu, ' ')
  const explicit = prose.match(/(?:请|請|^|[\s，,。])(?:使用|用|以)(繁[體体](?:中文)?|简体中文|簡體中文|中文|英文|英语|英語|日文|日语|韩文|韩语)(?:来|來)?(?:作答|回答|回复|回覆|输出|輸出|写作|撰写|报告|总结|說明|说明)|\b(?:answer|respond|reply|write|output|report)\s+in\s+(traditional chinese|simplified chinese|chinese|english|japanese|korean)\b/iu)
  const target = explicit?.[1] ?? explicit?.[2]
  if (target) {
    if (/^(?:繁|traditional)/iu.test(target)) return 'zh-TW'
    if (/^(?:英|english)/iu.test(target)) return 'en'
    if (/^(?:日|japanese)/iu.test(target)) return 'jp'
    if (/^(?:韩|korean)/iu.test(target)) return 'kr'
    return 'zh'
  }

  if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(prose)) return 'jp'
  if (/\p{Script=Hangul}/u.test(prose)) return 'kr'
  if (/\p{Script=Han}{2}/u.test(prose)) return fallback === 'zh-TW' ? 'zh-TW' : 'zh'
  // A product code, unit or filename alone offers little language evidence.
  if ((prose.match(/\b[A-Za-z][a-z]{2,}\b/gu)?.length ?? 0) >= 2) return 'en'
  return fallback
}

export function researchLanguageInstruction(language: ResearchLanguage): string {
  return 'Write every user-facing prose field in ' + names[language] +
    ', including questions, hypotheses, tests, alternatives, reasoning and reviews. ' +
    'Keep exact source titles, quotes, identifiers, units, numbers, code, schema keys and enums unchanged. '
}

// Display-only translation is optional. Leave source identifiers, code, units
// and already-localized or mixed-language manual notes alone.
export function needsChineseTranslation(text: string, language: ResearchLanguage) {
  return (language === 'zh' || language === 'zh-TW') && !/\p{Script=Han}/u.test(text) &&
    researchLanguage(text, language) === 'en'
}
