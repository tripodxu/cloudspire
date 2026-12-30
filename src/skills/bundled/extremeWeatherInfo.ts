// Keep discovery small. The server can list this skill without loading the
// workflow, helper scripts or any local user settings.
export const extremeWeatherDiagnosis = {
  name: 'extreme-weather-diagnosis',
  description: '对台风、极端降水和其他极端天气过程做可复现的观测诊断、来源核验、数据检查和报告审计。适用于个例研究，不用于数值模拟或一般科普。',
  argumentHint: '[研究问题或资料位置]',
} as const
