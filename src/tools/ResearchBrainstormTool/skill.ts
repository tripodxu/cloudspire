import type { BundledSkillDefinition } from '../../skills/bundledSkills.js'

const offline = 'python3 -I -B replay_local_trial.py --calculate local-trial-plan.json SAMPLE NEW.md'

const steps = {
  zh: [
    '在科研创新对话里发送「研究树：你的课题」。选中节点可补充依据、继续探索并查看独立复核。返回同一对话后，按实际编号发送「研究树 #2：换一个区域还成立吗？」即可核对路径和追问草稿。打开草稿不调用模型。',
    '选择会话后，零预算可整理材料、核对原文。文献和仓库版本在对应页面确认。选择“本机复算”可单独导入一份 UTF-8 CSV 或 TSV，不调用模型。请先核对时间、单位和样本，再导出。',
    '提出假设时，问题和选定材料会发给所选模型。私有访问复验和发送分开授权。先比较反例，导出前复查。关闭功能会停止任务并清除临时正文。',
    '样本在 Linux 或 HPC 上时，先选“导出参数”。在数据所在环境用配套脚本运行，SAMPLE 为域内样本，NEW.md 为新文件。',
    offline,
    '如需把候选带到复算表单，可在问题末尾另起一行写明允许发送的参数。草稿不含样本，确认后才运行。示例',
    '本机复算：24 小时累计降水量 ≥ 30 mm；截至 2024-07-02T00:00Z',
    '本机复算：MAE 降低量 ≥ 1 K；4 对，每 6 小时；截至 2024-07-02T08:00+08:00',
  ].join('\n'),
  'zh-TW': [
    '在科研創新對話中傳送「研究樹：你的課題」。選取節點可補充依據、繼續探索並查看獨立複核。回到同一對話後，依實際編號傳送「研究樹 #2：換個區域還成立嗎？」即可檢視路徑與追問草稿。開啟草稿不會呼叫模型。',
    '選擇對話後，零預算可整理資料、核對原文。請在對應頁面確認文獻及儲存庫版本。選擇「本機重算」可單獨匯入一份 UTF-8 CSV 或 TSV，不呼叫模型。匯出前請核對時間、單位及樣本。',
    '提出假設時，問題與所選資料會傳送給指定模型。私有存取複驗及傳送須分別授權。先比較反例，匯出前再次查證。關閉功能會停止工作並清除暫存原文。',
    '樣本在 Linux 或 HPC 上時，先選「匯出參數」。在資料所在環境用配套指令碼執行，SAMPLE 為本地樣本，NEW.md 為新檔案。',
    offline,
    '如需從候選建立重算草稿，可在問題末尾另起一行寫明允許傳送的參數。草稿不含樣本，確認後才執行。範例',
    '本機重算：24 小時累積降水量 ≥ 30 mm；截至 2024-07-02T00:00Z',
    '本機重算：MAE 降低量 ≥ 1 K；4 對，每 6 小時；截至 2024-07-02T08:00+08:00',
  ].join('\n'),
  en: [
    'Send “Research tree: your question”. Check evidence and reviews at a node. Back in chat, use its number in “Research tree #2: Does it generalize?” to draft a follow-up locally.',
    'With zero budget, compare excerpts and check source versions. Local calculation uses one UTF-8 CSV or TSV without a model. Check times, units and rows before export.',
    'Set limits before sharing questions and excerpts with a model. Authorize private access checks separately. Test counterexamples before export. Disabling stops work and clears temporary text.',
    'On Linux or HPC, export parameters and run where SAMPLE lives. Use a new NEW.md file.',
    offline,
    'End your question with shareable parameters on a new line. Drafts omit samples and wait for you to run them.',
    'Local trial: 24-hour rainfall ≥ 30 mm; end 2024-07-02T00:00Z',
    'Local trial: MAE reduction ≥ 1 K; 4 pairs every 6 h; end 2024-07-02T08:00+08:00',
  ].join('\n'),
  jp: [
    'チャットで「研究ツリー：研究課題」と送信し、各ノードに根拠を加え、独立した検証結果を確認します。同じチャットで実際の番号を使い「研究ツリー #2：別の地域でも成立する？」と送ると、モデルを呼び出さずに下書きが開きます。',
    'セッションを選択します。予算ゼロで資料と原文を照合できます。論文やリポジトリの版は各ページで確認します。「ローカル再計算」ではモデルを使わずに UTF-8 の CSV または TSV を 1 件読み込めます。時刻・単位・標本を確認してから書き出してください。',
    '仮説を立てる際は質問と許可した抜粋が選択したモデルに送信されます。非公開資料の再確認と送信は個別に許可してください。反例を比較し、書き出し前に再確認します。機能をオフにすると処理を停止し、一時データを消去します。',
    'Linux や HPC 上の標本には「パラメーターを出力」を選びます。標本 SAMPLE のある環境で付属スクリプトを実行してください。NEW.md は新規ファイルです。',
    offline,
    '候補から再計算の下書きを作るには、送信できる条件だけを質問の末尾に改行して記入します。標本は含まれず、自動では実行されません。記入例',
    'ローカル再計算：24 時間積算降水量 ≥ 30 mm；終了 2024-07-02T00:00Z',
    'ローカル再計算：MAE 改善幅 ≥ 1 K；4 組、6 時間間隔；終了 2024-07-02T08:00+08:00',
  ].join('\n'),
  kr: [
    '연구 대화에서 “연구 트리: 연구 주제”를 보낸 다음 각 노드에 근거를 추가하고 독립 검토 결과를 확인하세요. 같은 대화에서 실제 노드 번호를 넣어 “연구 트리 #2: 다른 지역에서도 성립하나요?”를 보내면 모델 호출 없이 초안이 열립니다.',
    '세션을 선택하세요. 예산이 0이면 자료와 원문을 대조할 수 있습니다. 논문과 저장소 버전은 해당 페이지에서 확인하세요. ‘로컬 재계산’은 모델을 호출하지 않고 UTF-8 CSV 또는 TSV 파일 하나를 읽습니다. 내보내기 전에 시간, 단위와 표본을 확인하세요.',
    '가설을 제안할 때는 선택한 모델에 질문과 허용된 발췌문을 보냅니다. 비공개 접근 재확인과 전송은 따로 허용합니다. 반례를 비교하고 내보내기 전에 다시 검증하세요. 기능을 끄면 작업이 중지되고 임시 원문이 삭제됩니다.',
    '표본이 Linux 또는 HPC에 있으면 ‘매개변수 내보내기’를 선택하세요. 표본 SAMPLE이 있는 환경에서 제공된 스크립트를 실행하세요. NEW.md는 새 파일이어야 합니다.',
    offline,
    '후보에서 재계산 초안을 만들려면 전송할 수 있는 조건만 질문 끝에 새 줄로 입력하세요. 초안은 표본을 포함하지 않으며 직접 실행해야 합니다. 입력 예시',
    '로컬 재계산: 24시간 누적 강수량 ≥ 30 mm; 종료 2024-07-02T00:00Z',
    '로컬 재계산: MAE 감소량 ≥ 1 K; 4쌍, 6시간 간격; 종료 2024-07-02T08:00+08:00',
  ].join('\n'),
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
