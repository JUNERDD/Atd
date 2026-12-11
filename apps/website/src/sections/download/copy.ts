import { site } from '../../content/site';
import type { Lang, Localized } from '../../i18n/lang';

interface DownloadCopy {
  title: string;
  lede: string;
  /** Names the pair of download keys for assistive technology. */
  choose: string;
  /** The label of the key that downloads the installer for one chip family. */
  key: (chip: string) => string;
  /** Installer details. A value with an `href` links to its source. */
  specs: { label: string; value: string; href?: string }[];
  /** Leads the preview line, before each chip family's name linking to its preview download. */
  preview: string;
}

/**
 * The supported macOS range, read from the installers: one figure while every architecture shares
 * it, otherwise each chip family with its own.
 */
function requires(lang: Lang): string {
  const versions = new Set(site.downloads.map((download) => download.minMacOS));
  if (versions.size === 1) return `macOS ${site.downloads[0].minMacOS}+`;
  return site.downloads
    .map((download) => `${download.chip[lang]} macOS ${download.minMacOS}+`)
    .join(' · ');
}

export const downloadCopy = {
  en: {
    title: 'Download Atd for Mac',
    lede: 'Connect a model in Settings → Models. Press ⌘\u00a0⇧\u00a0Space whenever you need Atd.',
    choose: 'Download for Mac',
    key: (chip) => `Download for ${chip}`,
    specs: [
      { label: 'Requires', value: requires('en') },
      { label: 'Latest', value: `v${site.version}` },
      { label: 'License', value: site.license, href: site.licenseUrl },
    ],
    preview: 'Preview: ',
  },
  zh: {
    title: '下载 Atd',
    lede: '在「设置 → 模型」中连接模型，需要时按 ⌘\u00a0⇧\u00a0Space 唤起 Atd。',
    choose: '下载 Mac 版',
    key: (chip) => `下载 ${chip}版`,
    specs: [
      { label: '系统要求', value: requires('zh') },
      { label: '最新版本', value: `v${site.version}` },
      { label: '开源许可', value: site.license, href: site.licenseUrl },
    ],
    preview: '预览版：',
  },
} satisfies Localized<DownloadCopy>;
