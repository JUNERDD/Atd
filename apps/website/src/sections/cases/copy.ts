import type { Localized } from '../../i18n/lang';

interface CasesCopy {
  title: string;
  lede: string;
  /** Names the numbered case steps, each of which goes straight to its image. */
  index: string;
  imageUnavailable: string;
}

export const casesCopy = {
  en: {
    title: 'At hand, in every detail.',
    lede: 'Ask in Chrome, find a plugin, or build an app of your own.',
    index: 'Atd interfaces',
    imageUnavailable: 'This image could not be loaded.',
  },
  zh: {
    title: '每一步，都顺手。',
    lede: '在 Chrome 里提问、探索插件市场，也能创建自己的应用。',
    index: 'Atd 界面',
    imageUnavailable: '图片暂时无法加载。',
  },
} satisfies Localized<CasesCopy>;
