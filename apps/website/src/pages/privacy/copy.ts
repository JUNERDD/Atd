import type { Localized } from '../../i18n/routes.ts';

/** Labels around the privacy policy content (`content/privacy-policy/`). */
interface PrivacyLabels {
  contents: string;
  release: (version: string) => string;
  download: string;
  controls: string;
  source: string;
}

export const privacyLabels = {
  en: {
    contents: 'On this page',
    release: (version) => `Atd ${version}`,
    download: 'Download for Mac',
    controls: 'Privacy and control',
    source: 'Audit on GitHub',
  },
  zh: {
    contents: '目录',
    release: (version) => `Atd ${version}`,
    download: '下载 Mac 版',
    controls: '隐私与控制',
    source: '在 GitHub 审阅源码',
  },
} satisfies Localized<PrivacyLabels>;
