import type { BundledSkillDefinition } from '../../skills/bundledSkills.js'

const steps = {
  zh: '先选会话，输入问题并添加材料。要用文献或仓库，请先在对应页面确认版本。零预算只整理原文，点引文可核对出处。要提出假设，另选模型可读的来源和限额，私有复验与发送分别确认。比较反例后再保留或淘汰候选，导出前重新查证。关闭会停止任务并清除临时正文。',
  'zh-TW': '先選對話，輸入問題並加入資料。文獻或儲存庫請先在對應頁面確認版本。零預算只整理原文，點引文可核對出處。要提出假設，另選模型可讀的來源與額度，私有複驗與傳送分別確認。比較反例後再保留或淘汰候選，匯出前重新查證。關閉會停止工作並清除暫存原文。',
  en: 'Choose a session, enter a question and add materials. Confirm paper or repository versions on their own pages. With zero budget, inspect excerpts and open their original locations. To propose hypotheses, select model inputs and limits. Private access checks and sending are separate choices. Compare counterexamples, keep or reject candidates, then recheck before export. Closing stops work and clears temporary text.',
  jp: 'セッションを選び、問いと資料を追加します。文献・リポジトリの版は各ページで確認します。予算ゼロでは原文を整理し、引用から出典を確認できます。仮説生成には送信範囲と上限を指定します。非公開資料の再確認と送信は別々に許可します。反例を比較し、候補を選んで再確認後に書き出します。閉じると処理を停止し、一時データを消去します。',
  kr: '세션을 고르고 질문과 자료를 추가하세요. 논문과 저장소 버전은 해당 페이지에서 확인합니다. 예산이 0이면 원문을 정리하고 인용 위치를 확인할 수 있습니다. 가설을 만들려면 모델에 보낼 자료와 한도를 선택하세요. 비공개 접근 재확인과 전송은 별도로 허용합니다. 반례를 비교하고 후보를 선택한 후 다시 검증해 내보내세요. 닫으면 실행을 멈추고 임시 본문을 지웁니다.',
}

/** A user-invoked guide only. The local renderer consumes the same Skill without creating a chat turn. */
export const brainstormSkill = {
  name: 'research-brainstorm',
  description: 'Use Research Brainstorm with an explicitly chosen session and evidence.',
  allowedTools: [], disableModelInvocation: true, userInvocable: true,
  async getPromptForCommand(language: string) {
    const key = Object.hasOwn(steps, language) ? language as keyof typeof steps : 'en'
    return [{ type: 'text' as const, text: steps[key] }]
  },
} satisfies BundledSkillDefinition

export async function brainstormGuide() {
  const guide = { ...steps }
  for (const key of Object.keys(steps) as (keyof typeof steps)[]) {
    guide[key] = (await brainstormSkill.getPromptForCommand(key))[0]!.text
  }
  return guide
}
