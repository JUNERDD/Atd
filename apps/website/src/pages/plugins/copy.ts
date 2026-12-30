import type { PluginShelf } from '../../content/plugin-listing.ts';
import type { PluginCategory } from '../../content/plugins-market-schema.ts';
import type { PluginPlaceId } from '../../content/plugins-schema.ts';
import type { Localized } from '../../i18n/routes.ts';

interface PluginsSearchCopy {
  open: string;
  title: string;
  browse: string;
  loading: string;
  failed: string;
  empty: (query: string) => string;
  count: (count: number) => string;
  close: string;
  move: string;
  select: string;
  dismiss: string;
}

/** The parts of a plugin's one-line trust summary (`trust.ts`). */
interface PluginTrustCopy {
  noCode: string;
  code: string;
  permissions: (count: number) => string;
  /** The network part, set after another part, so it starts in lower case in English. */
  offline: string;
  hosts: (hosts: string) => string;
  manyHosts: (count: number) => string;
  anyHost: string;
  web: string;
  /** Joins a list of hosts (`a and b`). */
  join: (items: readonly string[]) => string;
}

interface PluginInstallCopy {
  cta: string;
  more: string;
  fallbackTitle: string;
  fallbackText: string;
  copyUrl: string;
  copiedUrl: string;
  downloadAtd: string;
  archive: (size: string) => string;
}

interface PluginsCopy {
  title: string;
  lede: string;
  headDescription: string;
  pluginTitle: (title: string) => string;
  back: string;
  allPlugins: string;
  shelvesLabel: string;
  shelves: Record<PluginShelf, string>;
  categoryNames: Record<PluginCategory, string>;
  showing: (shelf: string, visible: number, total: number) => string;
  emptyShelf: string;
  loadMore: string;
  previousPage: string;
  listingTitle: (shelf: string | null, page: number) => string;
  listingDescription: (shelf: string | null, names: string) => string;
  noPlugins: string;
  featured: string;
  details: string;
  showsUpIn: string;
  places: Record<PluginPlaceId, string>;
  trust: PluginTrustCopy;
  installHeading: string;
  installLede: string;
  installSteps: readonly { title: string; text: string }[];
  buildHeading: string;
  buildLede: string;
  buildLink: string;
  missing: string;
  search: PluginsSearchCopy;
  install: PluginInstallCopy;
}

const enCategoryNames: Record<PluginCategory, string> = {
  business: 'Business',
  developer: 'Developer',
  data: 'Data',
  productivity: 'Productivity',
  design: 'Design',
  science: 'Science',
  safety: 'Safety',
  appearance: 'Appearance',
};

const zhCategoryNames: Record<PluginCategory, string> = {
  business: '商业',
  developer: '开发',
  data: '数据',
  productivity: '效率',
  design: '设计',
  science: '科研',
  safety: '安全',
  appearance: '外观',
};

export const pluginsCopy = {
  en: {
    title: 'Plugins',
    lede: 'Teach Atd new tricks: stop risky commands, get a ping when long tasks finish, see GitHub in your menu bar, or give it new colors. Every plugin shows what it can do before you turn it on.',
    headDescription:
      'Official plugins for Atd on macOS: safety guardrails, pings when long tasks finish, GitHub in the menu bar, a morning brief and color themes. See what each one does, then install it in one click.',
    pluginTitle: (title) => `${title} — Atd Plugins`,
    back: 'Back to all plugins',
    allPlugins: 'All plugins',
    shelvesLabel: 'Show plugins for',
    shelves: { all: 'All', ...enCategoryNames },
    categoryNames: enCategoryNames,
    showing: (shelf, visible, total) => `${shelf}, showing ${visible} of ${total}`,
    emptyShelf: 'Nothing on this shelf yet.',
    loadMore: 'Load more',
    previousPage: 'Previous page',
    listingTitle: (shelf, page) =>
      `${shelf ? shelf + ' plugins' : 'Plugins'}${page > 1 ? ' · Page ' + page : ''} — Atd`,
    listingDescription: (shelf, names) =>
      `Browse ${shelf ? shelf + ' plugins' : 'plugins'} for Atd on macOS, including ${names}. Review permissions before installing.`,
    noPlugins: 'The first plugins are on their way.',
    featured: 'Featured',
    details: 'See details',
    showsUpIn: 'Shows up in',
    places: {
      menuBar: 'Menu bar',
      taskPanel: 'Task panel',
      slashMenu: '/ menu',
      homeScreen: 'Home screen',
      selectionToolbar: 'Selection toolbar',
      screenshots: 'Screen captures',
      window: 'Its own window',
      notifications: 'Notifications',
      agent: 'The agent itself',
      background: 'In the background',
      appearance: 'Color themes',
      commands: 'Commands',
    },
    trust: {
      noCode: 'No code',
      code: 'Sandboxed code',
      permissions: (count) =>
        count === 0
          ? 'No permissions'
          : count === 1
            ? 'Asks for 1 permission'
            : `Asks for ${count} permissions`,
      offline: 'never goes online',
      hosts: (hosts) => `connects to ${hosts}`,
      manyHosts: (count) => `connects to ${count} websites`,
      anyHost: 'can connect to any website',
      web: 'searches the web through Atd',
      join: (items) =>
        items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`,
    },
    installHeading: 'How installing works',
    installLede: 'You stay in charge from the first click. Nothing runs until you say so.',
    installSteps: [
      {
        title: 'Install in Atd',
        text: 'Click Install and Atd opens with the plugin ready to add. Nothing runs while it installs.',
      },
      {
        title: 'Review what it can do',
        text: 'Atd lists every part, the websites it may reach and each permission it will ask for, in plain words.',
      },
      {
        title: 'Turn it on',
        text: 'Plugins start off. Turn one on in Settings › Extensions. Each permission is asked once, and you can take it back there anytime.',
      },
    ],
    buildHeading: 'Build your own',
    buildLede:
      'Turn the way you work into a plugin: rules, commands, menu bar items, themes or sandboxed code. Ask Atd’s agent to write it, or build it in your project with the atd command — share the built bundle via Git or npm, or open a GitHub pull request to submit it to this marketplace.',
    buildLink: 'Read the plugin guide',
    missing: 'There is no plugin at this address.',
    search: {
      open: 'Search plugins',
      title: 'Search plugins',
      browse: 'All plugins',
      loading: 'Loading search…',
      failed: 'Search couldn’t load. Check your connection, then open search again.',
      empty: (query) => `No plugins matching “${query}”`,
      count: (count) => (count === 1 ? '1 plugin' : `${count} plugins`),
      close: 'Close',
      move: 'to move',
      select: 'to open',
      dismiss: 'to close',
    },
    install: {
      cta: 'Install in Atd',
      more: 'Other ways to install',
      fallbackTitle: 'Atd didn’t open?',
      fallbackText:
        'Copy the plugin’s address and paste it in Settings › Extensions › Add › Install plugin, or download Atd first. You review the plugin before anything is added.',
      copyUrl: 'Copy address',
      copiedUrl: 'Copied',
      downloadAtd: 'Download Atd',
      archive: (size) => `Download the plugin (${size})`,
    },
  },
  zh: {
    title: '插件',
    lede: '让 Atd 学会新本领：拦下危险命令、长任务结束时提醒你、在菜单栏里看 GitHub，或者换一套配色。每个插件在你打开之前，都会先说清楚它能做什么。',
    headDescription:
      '适用于 macOS 版 Atd 的官方插件：危险操作防护、长任务完成提醒、菜单栏里的 GitHub、每日简报和配色主题。先看清每个插件能做什么，再一键安装。',
    pluginTitle: (title) => `${title} — Atd 插件`,
    back: '返回全部插件',
    allPlugins: '全部插件',
    shelvesLabel: '按类别查看插件',
    shelves: { all: '全部', ...zhCategoryNames },
    categoryNames: zhCategoryNames,
    showing: (shelf, visible, total) => `${shelf}，共 ${total} 个，已显示 ${visible} 个`,
    emptyShelf: '这个类别还没有插件。',
    loadMore: '加载更多',
    previousPage: '上一页',
    listingTitle: (shelf, page) =>
      `${shelf ?? ''}插件${page > 1 ? ' · 第 ' + page + ' 页' : ''} — Atd`,
    listingDescription: (shelf, names) =>
      `浏览 Atd 的${shelf ?? ''}插件，了解 ${names} 的功能和使用场景，在安装前查看所需权限。`,
    noPlugins: '首批插件即将上线。',
    featured: '精选',
    details: '查看详情',
    showsUpIn: '出现在',
    places: {
      menuBar: '菜单栏',
      taskPanel: '任务面板',
      slashMenu: '/ 菜单',
      homeScreen: '主屏幕',
      selectionToolbar: '选择文字工具栏',
      screenshots: '屏幕截取',
      window: '独立窗口',
      notifications: '通知',
      agent: '智能体本身',
      background: '后台',
      appearance: '颜色主题',
      commands: '命令',
    },
    trust: {
      noCode: '不含代码',
      code: '沙盒中运行代码',
      permissions: (count) => (count === 0 ? '无需权限' : `需要 ${count} 项权限`),
      offline: '从不联网',
      hosts: (hosts) => `只连接 ${hosts}`,
      manyHosts: (count) => `连接 ${count} 个网站`,
      anyHost: '可连接任意网站',
      web: '通过 Atd 搜索网页',
      join: (items) => items.join('、'),
    },
    installHeading: '安装是怎么进行的',
    installLede: '从第一次点击起，一切都由你决定。你点头之前，什么都不会运行。',
    installSteps: [
      {
        title: '在 Atd 中安装',
        text: '点击“安装”，Atd 会打开并准备好这个插件。安装过程中不会运行任何东西。',
      },
      {
        title: '看清它能做什么',
        text: 'Atd 会用平实的话列出它包含的每个部分、可能访问的网站，以及会向你申请的每项权限。',
      },
      {
        title: '打开它',
        text: '插件安装后默认关闭，在“设置 › 扩展”中打开即可。每项权限只询问一次，之后随时可以在那里撤销。',
      },
    ],
    buildHeading: '构建你自己的插件',
    buildLede:
      '把你的工作习惯做成插件：规则、命令、菜单栏项目、颜色主题或沙盒代码。可以让 Atd 的智能体来写，也可以在自己的项目里用 atd 命令构建——直接通过 Git 或 npm 分享构建产物，或提交 GitHub PR 申请收录到官方插件市场。',
    buildLink: '阅读插件开发指南',
    missing: '这个地址没有对应的插件。',
    search: {
      open: '搜索插件',
      title: '搜索插件',
      browse: '全部插件',
      loading: '正在加载搜索…',
      failed: '搜索加载失败。请检查网络连接，然后重新打开搜索。',
      empty: (query) => `没有与“${query}”相关的插件`,
      count: (count) => `${count} 个插件`,
      close: '关闭',
      move: '移动',
      select: '打开',
      dismiss: '关闭',
    },
    install: {
      cta: '在 Atd 中安装',
      more: '其他安装方式',
      fallbackTitle: 'Atd 没有打开？',
      fallbackText:
        '复制插件地址，粘贴到“设置 › 扩展 › 添加 › 安装插件”；如果还没有 Atd，请先下载。添加之前，你都会先审阅这个插件。',
      copyUrl: '复制地址',
      copiedUrl: '已复制',
      downloadAtd: '下载 Atd',
      archive: (size) => `下载插件包（${size}）`,
    },
  },
} satisfies Localized<PluginsCopy>;

/** Formats a package size (`2.4 KB` / `888 B`). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
