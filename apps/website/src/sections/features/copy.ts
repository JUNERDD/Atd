import type { Localized } from '../../i18n/lang';

export const FEATURE_IDS = [
  'computer',
  'providers',
  'extensions',
  'memory',
  'permissions',
  'local',
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

interface FeaturesCopy {
  title: string;
  items: Record<FeatureId, { title: string; body: string }>;
}

export const featuresCopy = {
  en: {
    title: 'Your setup, your rules, your Mac.',
    items: {
      computer: {
        title: 'Computer use',
        body: 'Let Atd work in Chrome and Mac apps with your permission.',
      },
      providers: {
        title: 'Models',
        body: 'Connect cloud or local models and see supported plan usage.',
      },
      extensions: {
        title: 'Extensions',
        body: 'Explore the marketplace and connect tools and skills.',
      },
      memory: { title: 'Memory', body: 'Atd learns your habits. You review what it keeps.' },
      permissions: {
        title: 'Permissions',
        body: 'Grant access as needed. Stop or revoke it anytime.',
      },
      local: {
        title: 'Runs locally',
        body: 'Connect directly to your models without an Atd account.',
      },
    },
  },
  zh: {
    title: '你的配置，你的规则，你的 Mac。',
    items: {
      computer: { title: '电脑操作', body: '经你授权，Atd 可以操作 Chrome 和 Mac 应用。' },
      providers: { title: '模型', body: '接入云端或本机模型，查看支持的套餐用量。' },
      extensions: { title: '扩展', body: '探索插件市场，接入工具和技能。' },
      memory: { title: '记忆', body: 'Atd 学习你的习惯，记住什么由你审核。' },
      permissions: { title: '权限', body: '按需授权，随时停止操作或撤销授权。' },
      local: { title: '本地运行', body: '无需 Atd 账号，直连你选择的模型。' },
    },
  },
} satisfies Localized<FeaturesCopy>;
