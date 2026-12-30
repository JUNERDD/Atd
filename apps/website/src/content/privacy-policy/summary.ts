/** Shared by the Privacy feature page and its matching FAQ. */
export const telemetryAnswer = {
  en: [
    'Basic usage, performance and resources, advanced feature usage, and crash and error summaries are off by default. Earlier consent doesn’t carry over to the new format. Choose each category in the welcome guide or Settings › Privacy. Turning one off cancels uploads and clears its pending summaries.',
    'After the UTC day ends, Atd sends each metric separately to telemetry.atd.best. Each summary has a random code used only to recognize retries for up to eight days. Summaries exclude prompts, files, browsing history and device IDs. Settings › Privacy shows the fields and a JSON preview with the code hidden. See atd.best/privacy.',
  ],
  zh: [
    '基础使用情况、性能与资源、高级功能使用情况、崩溃与错误摘要默认全部关闭。旧版授权不会沿用到新格式。你可以在欢迎引导或“设置 › 隐私”中逐项选择。关闭一项会中止发送并清除该项待发送的汇总。',
    '每天结束后（按 UTC 计算），Atd 向 telemetry.atd.best 分开发送各项指标的计数。每份汇总附带独立的随机码，仅用于识别重发的汇总，最多有效 8 天。汇总不含提示词、文件、浏览记录或设备标识。你可以在“设置 › 隐私”中查看字段和隐藏了去重码的 JSON 预览。详见 atd.best/zh/privacy。',
  ],
} as const;
