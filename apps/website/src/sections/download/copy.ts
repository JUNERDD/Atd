import { site } from '../../content/site.ts';
import { WINDOWS_REQUIREMENTS } from '../../content/windows-downloads.ts';
import type { Lang, Localized } from '../../i18n/lang';

export type DownloadSpecId = 'requires' | 'arch' | 'latest' | 'license';

export interface DownloadSpec {
  id: DownloadSpecId;
  label: string;
  value: string;
  href?: string;
}

interface DownloadCopy {
  title: string;
  lede: string;
  /** Names the pair of download keys for assistive technology. */
  choose: string;
  /** The label of the key that downloads the installer for one chip family. */
  key: (chip: string) => string;
  /** How to tell which chip a Mac has, in one line. */
  which: string;
  /** Readouts beside the board; one with an `href` links to what it names. */
  specs: DownloadSpec[];
  /** Signing, notarization and install guidance under the download keys, in one line. */
  firstLaunch: string;
  /** Leads the preview line, before each chip family's name linking to its preview download. */
  preview: string;
}

interface WindowsDownloadCopy {
  lede: string;
  choose: string;
  key: (label: string) => string;
  which: string;
  firstLaunch: string;
  other: string;
  switchTo: string;
  specs: (info: { processors: string; version?: string | undefined }) => DownloadSpec[];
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

function chips(lang: Lang): string {
  return site.downloads.map((download) => download.chip[lang]).join(' · ');
}

export const downloadCopy = {
  en: {
    title: 'Ready when you are.',
    lede: 'Download Atd, connect a model in Settings → Models, then press ⌘ ⇧ Space to start.',
    choose: 'Download for Mac',
    key: (chip) => `Download for ${chip}`,
    which: 'Not sure which? About This Mac lists a Chip on Apple silicon, a Processor on Intel.',
    specs: [
      { id: 'requires', label: 'Requires', value: requires('en') },
      { id: 'arch', label: 'Chip', value: chips('en') },
      { id: 'latest', label: 'Latest', value: `v${site.version}` },
      { id: 'license', label: 'License', value: site.license, href: site.licenseUrl },
    ],
    firstLaunch:
      'Developer ID signed and notarized by Apple. Open the DMG and drag Atd to Applications.',
    preview: 'Preview: ',
  },
  zh: {
    title: '随时待命。',
    lede: '下载 Atd，在「设置 → 模型」中连接模型，再按下 ⌘ ⇧ Space 开始。',
    choose: '下载 Mac 版',
    key: (chip) => `下载 ${chip}版`,
    which: '不确定选哪个？“关于本机”显示“芯片”即 Apple 芯片，显示“处理器”即 Intel。',
    specs: [
      { id: 'requires', label: '系统要求', value: requires('zh') },
      { id: 'arch', label: '芯片', value: chips('zh') },
      { id: 'latest', label: '最新版本', value: `v${site.version}` },
      { id: 'license', label: '开源许可', value: site.license, href: site.licenseUrl },
    ],
    firstLaunch:
      '已使用 Apple Developer ID 签名并通过 Apple 公证。打开 DMG，将 Atd 拖入“应用程序”即可。',
    preview: '预览版：',
  },
} satisfies Localized<DownloadCopy>;

export const windowsCopy = {
  en: {
    lede: 'Install Atd, connect a model in Settings → Models, then press Ctrl + Shift + Space to start.',
    choose: 'Download for Windows',
    key: (label) => `Download for ${label}`,
    which: 'Find your system type in Settings → System → About.',
    firstLaunch: 'Run Setup.exe to install Atd for your Windows user account.',
    other: 'Downloads for macOS',
    switchTo: 'Downloads for Windows',
    specs: ({ processors, version }) => [
      { id: 'requires', label: 'Requires', value: WINDOWS_REQUIREMENTS },
      { id: 'arch', label: 'Processor', value: processors },
      { id: 'latest', label: 'Latest', value: version ? `v${version}` : '' },
      { id: 'license', label: 'License', value: site.license, href: site.licenseUrl },
    ],
  },
  zh: {
    lede: '安装 Atd，在「设置 → 模型」中连接模型，再按 Ctrl + Shift + Space 开始。',
    choose: '下载 Windows 版',
    key: (label) => `下载 ${label}`,
    which: '在「设置 → 系统 → 系统信息」中查看系统类型。',
    firstLaunch: '运行 Setup.exe，为当前用户安装 Atd。',
    other: '下载 macOS 版',
    switchTo: '下载 Windows 版',
    specs: ({ processors, version }) => [
      { id: 'requires', label: '系统要求', value: WINDOWS_REQUIREMENTS },
      { id: 'arch', label: '处理器', value: processors },
      { id: 'latest', label: '最新版本', value: version ? `v${version}` : '' },
      { id: 'license', label: '开源许可', value: site.license, href: site.licenseUrl },
    ],
  },
} satisfies Localized<WindowsDownloadCopy>;
