import type { Locale } from '../../src/i18n/locale'

/**
 * Exact mirror of the 11 `power.*` notification strings from
 * `desktop/src/i18n/locales/{en,zh,zh-TW,jp,kr}.ts`.
 *
 * Keeping this table separate avoids bundling all five 6,100-key renderer
 * locale dictionaries (~2.5 MiB) into Electron's main-process `main.cjs`,
 * cutting cold-start parse time, main-process heap, and app.asar size.
 * `idlePowerHost.test.ts` enforces exact parity against all five source locales.
 */
export const IDLE_POWER_STRINGS: Record<Locale, Record<string, string>> = {
  en: {
    'power.action.none': 'Do nothing',
    'power.action.lock': 'Lock screen',
    'power.action.sleep': 'Sleep',
    'power.action.hibernate': 'Hibernate',
    'power.action.shutdown': 'Shut down',
    'power.countdown': '{action} in {seconds} seconds.',
    'power.cancelled.user-activity': 'Idle action cancelled because keyboard or mouse activity was detected.',
    'power.cancelled.new-work': 'Idle action cancelled because new work started.',
    'power.cancelled.cancelled': 'Idle action cancelled.',
    'power.cancelled.unavailable': 'Idle action cancelled because it is unavailable on this computer.',
    'power.cancelled.failed': 'The idle action request failed.',
  },
  zh: {
    'power.action.none': '不执行操作',
    'power.action.lock': '锁屏',
    'power.action.sleep': '睡眠',
    'power.action.hibernate': '休眠',
    'power.action.shutdown': '关机',
    'power.countdown': '{seconds} 秒后{action}。',
    'power.cancelled.user-activity': '检测到键盘或鼠标活动，已取消本次操作。',
    'power.cancelled.new-work': '有新任务开始，已取消本次操作。',
    'power.cancelled.cancelled': '已取消本次操作。',
    'power.cancelled.unavailable': '此电脑不支持当前操作，已取消本次操作。',
    'power.cancelled.failed': '系统操作请求失败。',
  },
  'zh-TW': {
    'power.action.none': '不執行操作',
    'power.action.lock': '鎖定螢幕',
    'power.action.sleep': '睡眠',
    'power.action.hibernate': '休眠',
    'power.action.shutdown': '關機',
    'power.countdown': '{seconds} 秒後{action}。',
    'power.cancelled.user-activity': '偵測到鍵盤或滑鼠活動，已取消本次操作。',
    'power.cancelled.new-work': '有新任務開始，已取消本次操作。',
    'power.cancelled.cancelled': '已取消本次操作。',
    'power.cancelled.unavailable': '此電腦不支援目前的操作，已取消本次操作。',
    'power.cancelled.failed': '系統操作請求失敗。',
  },
  jp: {
    'power.action.none': '何もしない',
    'power.action.lock': '画面をロック',
    'power.action.sleep': 'スリープ',
    'power.action.hibernate': '休止状態',
    'power.action.shutdown': 'シャットダウン',
    'power.countdown': '{seconds} 秒後に{action}。',
    'power.cancelled.user-activity': 'キーボードまたはマウスの操作を検出したため、今回の操作を中止しました。',
    'power.cancelled.new-work': '新しいタスクが開始されたため、今回の操作を中止しました。',
    'power.cancelled.cancelled': '今回の操作を中止しました。',
    'power.cancelled.unavailable': 'このコンピューターでは利用できないため、今回の操作を中止しました。',
    'power.cancelled.failed': 'システム操作の要求に失敗しました。',
  },
  kr: {
    'power.action.none': '아무 동작 안 함',
    'power.action.lock': '화면 잠금',
    'power.action.sleep': '절전 모드',
    'power.action.hibernate': '최대 절전 모드',
    'power.action.shutdown': '시스템 종료',
    'power.countdown': '{seconds}초 후 {action}.',
    'power.cancelled.user-activity': '키보드 또는 마우스 활동이 감지되어 이번 동작을 취소했습니다.',
    'power.cancelled.new-work': '새 작업이 시작되어 이번 동작을 취소했습니다.',
    'power.cancelled.cancelled': '이번 동작을 취소했습니다.',
    'power.cancelled.unavailable': '이 컴퓨터에서 사용할 수 없는 동작이므로 취소했습니다.',
    'power.cancelled.failed': '시스템 동작 요청에 실패했습니다.',
  },
}
